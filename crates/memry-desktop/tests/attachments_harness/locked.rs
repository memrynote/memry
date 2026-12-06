//! A file note's own file that another program holds open (#3535 VERIFY-ATTACH-VM): a refused read
//! is no change made here. The download fails where the user sees it, keeps what it fetched, and
//! the re-drive lands it once the file can be read. Windows holds the file with no sharing, as an
//! open viewer does (os error 32); Unix takes its read permission away, the same refused read.
//!
//! | Test                                              | Electron                                    |
//! | ------------------------------------------------- | ------------------------------------------- |
//! | held while the replacement downloads (T1)          | rename fails, `attachments.ts:1022-1036`, `markDownloadFailed` transient |
//! | held before the replacement is pulled (T2)         | `sync-attachment-handlers.ts:985-1004`, re-driven |

use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use memry_core::sync::attachments::store::files;
use memry_desktop::sync::events::{AttachmentDirection, SyncEvent};
use rusqlite::{Connection, params};

use super::events::{Told, heard, listener};
use super::replace::{
    FILE, NOTE, Online, a_holds_v1, is_chunk_get, name_file, online, online_telling, partial_of,
    upload,
};
use super::service::{recorded, until};
use super::{Device, MIB, Server, content};

/// `path` held so no other program reads it, until dropped.
#[cfg(windows)]
struct Held(#[allow(dead_code)] std::fs::File);

#[cfg(windows)]
impl Held {
    fn new(path: &Path) -> Self {
        use std::os::windows::fs::OpenOptionsExt;
        let file = std::fs::File::options()
            .read(true)
            .share_mode(0)
            .open(path)
            .unwrap();
        assert!(std::fs::File::open(path).is_err(), "the file is held");
        Self(file)
    }
}

#[cfg(unix)]
struct Held(std::path::PathBuf, std::fs::Permissions);

#[cfg(unix)]
impl Held {
    fn new(path: &Path) -> Self {
        use std::os::unix::fs::PermissionsExt;
        let was = std::fs::metadata(path).unwrap().permissions();
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o000)).unwrap();
        assert!(std::fs::File::open(path).is_err(), "the file is held");
        Self(path.to_owned(), was)
    }
}

#[cfg(unix)]
impl Drop for Held {
    fn drop(&mut self) {
        // The vault may be gone already when a failed case unwinds.
        if let Err(error) = std::fs::set_permissions(&self.0, self.1.clone()) {
            eprintln!("the held file was not let go: {error}");
        }
    }
}

/// A's drivers again, telling what they do.
async fn restart_told(a: &Device, online_a: Online) -> (Online, Told) {
    online_a.sync.stop();
    let (told, on_event) = listener();
    (online_telling(a, on_event).await, told)
}

/// The failure row of `id`'s download onto the note's file: its reason and attempts.
fn failure_of(id: String) -> impl Fn(&Connection) -> Option<(String, i64)> + Clone {
    move |conn| {
        conn.query_row(
            "SELECT reason, attempts FROM attachment_download_failures
             WHERE owner_id = ?1 AND attachment_id = ?2",
            params![NOTE, id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .ok()
    }
}

/// The failed download was recorded for the re-drive and told with the note's file.
async fn failed_visibly(a: &Device, told: &Told, id: &str) {
    let (reason, attempts) = until(a, "the failure is recorded", failure_of(id.to_owned())).await;
    assert_eq!((reason.as_str(), attempts), ("transient", 1));
    let going = heard(told, |event| match event {
        SyncEvent::AttachmentFailed {
            note_id,
            disk_path,
            direction: AttachmentDirection::Download,
            ..
        } if note_id == NOTE => Some(disk_path.clone()),
        _ => None,
    })
    .await;
    assert!(going.ends_with(FILE), "{going}");
}

/// A minute passes, the file is let go, and A starts again: the re-drive lands `id`.
async fn retried(a: &Device, online_a: Online, held: Held, id: &str, bytes: &[u8]) -> Online {
    a.db.call(|conn| {
        conn.execute(
            "UPDATE attachment_download_failures SET next_attempt_at = 0",
            [],
        )
        .map(drop)
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .await
    .unwrap();
    drop(held);
    online_a.sync.stop();
    let online_a = online(a).await;
    let landed = until(a, "the retry lands", recorded(NOTE, id.to_owned())).await;
    assert_eq!(landed, FILE);
    assert!(std::fs::read(a.vault.join(FILE)).unwrap() == bytes);
    online_a
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_held_while_its_replacement_downloads_fails_visibly_and_lands_on_the_retry() {
    let server = Server::start();
    let (a, b, online_a, online_b, _first, _v1) = a_holds_v1(&server).await;
    let (online_a, told) = restart_told(&a, online_a).await;
    let v2 = content(MIB, 101);
    let second = upload(&b, "upload/v2.pdf", &v2).await;

    // A viewer opens the file while the replacement's bytes are on the wire: after the decision
    // read it, before the landing reads it again.
    let held: Arc<Mutex<Option<Held>>> = Arc::default();
    let (path, slot, fired) = (
        a.vault.join(FILE),
        Arc::clone(&held),
        AtomicBool::new(false),
    );
    a.wire.cut(move |request| {
        if is_chunk_get(request) && !fired.swap(true, Ordering::SeqCst) {
            *slot.lock().unwrap() = Some(Held::new(&path));
        }
        false
    });
    name_file(&b, &second).await;
    online_b.pass().await;
    online_a.pass().await;

    failed_visibly(&a, &told, &second).await;
    let held = held.lock().unwrap().take().expect("the file was held");
    assert!(
        partial_of(&a, &second).exists(),
        "the fetched bytes stay for the retry"
    );
    let landed = second.clone();
    let named =
        a.db.call(move |conn| files::path_of(conn, NOTE, &landed))
            .await
            .unwrap();
    assert_eq!(named, None, "the replacement is not recorded as landed");

    a.wire.clear();
    let _online_a = retried(&a, online_a, held, &second, &v2).await;
    assert!(
        !a.wire
            .sent()
            .iter()
            .any(|sent| sent.path.contains("/sync/attachments/chunks/")),
        "the retry fetched no chunk: it only renamed"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_held_before_its_replacement_is_pulled_fails_visibly_and_lands_on_the_retry() {
    let server = Server::start();
    let (a, b, online_a, online_b, _first, _v1) = a_holds_v1(&server).await;
    let (online_a, told) = restart_told(&a, online_a).await;
    let v2 = content(MIB, 102);
    let second = upload(&b, "upload/v2.pdf", &v2).await;

    let held = Held::new(&a.vault.join(FILE));
    name_file(&b, &second).await;
    online_b.pass().await;
    online_a.pass().await;

    failed_visibly(&a, &told, &second).await;
    assert!(
        !partial_of(&a, &second).exists(),
        "nothing is fetched over a file that cannot be read"
    );
    let _online_a = retried(&a, online_a, held, &second, &v2).await;
}
