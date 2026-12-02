//! The pull that brings a device's own push back, and a first sync, download no file the device
//! already holds, and a fresh device's first sync downloads each file once (#3535, SYNC-COORD
//! item 5). Two devices on the real Worker, the attachment observer wired into the sync driver as
//! `VaultSyncBackend` wires it. A pull asks again for every reference of a note it skips as
//! identical (`note-handler.ts:289-298`, #2294), so the own-upload guard is what stops the
//! download: Electron's `heldAtRecordedPath` (`sync-attachment-handlers.ts:886-891`), here the
//! `held` check of `runners::eager_download`.
//!
//! | Test                                                           | Electron                      |
//! | -------------------------------------------------------------- | ----------------------------- |
//! | our own echoed push downloads only the file that left the disk | `heldAtRecordedPath`          |
//! | a first sync downloads each file once, none the vault holds    | `heldAtRecordedPath`          |

use std::sync::Arc;

use memry_core::domain::notes;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_core::sync::driver::progress::SilentInitialSync;
use memry_core::sync::state::PassTrigger;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};

use super::service::{Network, create_note, on, recorded, sync_of, until};
use super::{Device, MIB, Sent, Server, VAULT_ID, chunk_gets, content};

/// The notes A uploads a file for, each file where A's vault keeps it. The first lives outside
/// its note's folder: an embed uploaded from where it lives.
const FILES: [(&str, &str); 3] = [
    ("echo-1", "Pictures/held.bin"),
    ("echo-2", "attachments/echo-2/left.bin"),
    ("echo-3", "attachments/echo-3/third.bin"),
];

/// One device's sync driver with its attachment drivers, wired as `account::vault_sync` wires
/// them: the driver's pulls reach the attachment observer.
struct Synced {
    _backend: VaultSyncBackend,
    driver: Arc<dyn SyncPasses>,
}

impl Synced {
    async fn of(device: &Device) -> Self {
        device.core.bind_server_vault(VAULT_ID).unwrap();
        let backend = VaultSyncBackend::new(
            Arc::clone(&device.core),
            Arc::clone(&device.session),
            Arc::clone(&device.store),
            Arc::new(Network::default()),
            Vec::new(),
            Arc::new(|| (true, true)),
            AtRestKeys::new(Arc::clone(&device.store)),
        )
        .with_attachments(sync_of(device, &on()));
        let driver = backend.open(Vec::new()).await.unwrap();
        Self {
            _backend: backend,
            driver,
        }
    }

    async fn pass(&self) {
        let report = self.driver.run_pass(PassTrigger::Explicit).await;
        assert!(report.is_some(), "the pass ran");
    }
}

/// A's notes, each naming the upload of its file, which A's upload re-drive sent and recorded
/// where the file lives. Answers the ids in [`FILES`] order.
async fn a_uploads(a: &Device) -> (Synced, Vec<String>) {
    for (seed, (note, rel)) in (0u64..).zip(FILES) {
        a.write(rel, &content(MIB, 61 + seed));
        create_note(a, note).await;
        a.db.call(move |conn| upload_queue::enqueue(conn, note, rel, 2))
            .await
            .unwrap();
    }
    let synced = Synced::of(a).await;
    let mut ids = Vec::new();
    for (note, rel) in FILES {
        let id = until(a, "A records its upload on the note", move |conn| {
            let pending = upload_queue::has_pending(conn, note, rel).unwrap();
            let id = notes::read_attachment_references(conn, note).unwrap().pop();
            id.filter(|_| !pending)
        })
        .await;
        assert_eq!(
            until(a, "A records the file", recorded(note, id.clone())).await,
            rel,
            "recorded where it lives"
        );
        ids.push(id);
    }
    (synced, ids)
}

#[tokio::test(flavor = "multi_thread")]
async fn our_own_echoed_push_downloads_only_the_file_that_left_the_disk() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let (synced, ids) = a_uploads(&a).await;
    // The control: the file A no longer holds is asked for and lands, so the echo reached the
    // observer. A held file's ask ends at one database read, long before that download lands.
    let (_, left) = FILES[1];
    let left_bytes = std::fs::read(a.vault.join(left)).unwrap();
    std::fs::remove_file(a.vault.join(left)).unwrap();
    a.wire.clear();

    synced.pass().await;
    synced.pass().await;
    until_holds(&a, left, &left_bytes).await;

    let sent = a.wire.sent();
    assert_eq!(
        downloads(&sent, &ids),
        [0, 1, 0],
        "only the file that left the disk is downloaded"
    );
    assert_eq!(chunk_gets(&sent).len(), 1, "one chunk: the file that left");
    assert_eq!(
        files_under(&a.vault.join("attachments/echo-1")),
        Vec::<String>::new(),
        "no copy beside the note"
    );
    assert_eq!(
        files_under(&a.vault.join("attachments/echo-3")),
        ["third.bin"]
    );
}

/// A first sync on `device`, with its attachment drivers.
async fn first_sync(device: &Device) -> Synced {
    let synced = Synced::of(device).await;
    synced
        .driver
        .first_sync(Arc::new(SilentInitialSync))
        .await
        .unwrap()
        .expect("an unpaused first sync");
    synced
}

/// How many times each of `ids` was downloaded: a download reads its manifest once.
fn downloads(sent: &[Sent], ids: &[String]) -> Vec<usize> {
    ids.iter()
        .map(|id| {
            let manifest = format!("/sync/attachments/{id}/manifest");
            sent.iter().filter(|sent| sent.path == manifest).count()
        })
        .collect()
}

/// B's first sync downloads each of A's files once. A2, A's device on a vault that holds A's
/// files and their records (signed back in, or an Electron vault whose records were imported),
/// downloads only the file that vault lost.
#[tokio::test(flavor = "multi_thread")]
async fn a_first_sync_downloads_each_file_once_and_none_the_vault_holds() {
    let server = Server::start();
    let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
    let (synced_a, ids) = a_uploads(&a).await;
    synced_a.pass().await;

    let synced_b = first_sync(&b).await;
    for ((note, rel), id) in FILES.into_iter().zip(&ids) {
        let landed = until(&b, "B records the file", recorded(note, id.clone())).await;
        let name = rel.rsplit('/').next().unwrap();
        assert_eq!(landed, format!("attachments/{note}/{name}"));
        assert!(
            std::fs::read(b.vault.join(&landed)).unwrap()
                == std::fs::read(a.vault.join(rel)).unwrap()
        );
    }
    synced_b.pass().await;
    let sent = b.wire.sent();
    assert_eq!(downloads(&sent, &ids), [1, 1, 1], "each file once");
    assert_eq!(chunk_gets(&sent).len(), FILES.len(), "one chunk per file");

    let a2 = Device::new(&server, 0);
    for ((note, rel), id) in FILES.into_iter().zip(&ids) {
        let (note, rel, id) = (note, rel.to_owned(), id.clone());
        a2.db
            .call(move |conn| files::record(conn, note, &rel, &id, None, 1))
            .await
            .unwrap();
    }
    for (_, rel) in [FILES[0], FILES[2]] {
        a2.write(rel, &std::fs::read(a.vault.join(rel)).unwrap());
    }
    let (_, lost) = FILES[1];
    let synced_a2 = first_sync(&a2).await;
    until_holds(&a2, lost, &std::fs::read(a.vault.join(lost)).unwrap()).await;
    synced_a2.pass().await;
    let sent = a2.wire.sent();
    assert_eq!(
        downloads(&sent, &ids),
        [0, 1, 0],
        "only the file the vault lost"
    );
    assert_eq!(chunk_gets(&sent).len(), 1);
    assert_eq!(
        files_under(&a2.vault.join("attachments/echo-1")),
        Vec::<String>::new(),
        "no copy beside the note"
    );
}

/// Polls until `rel` on `device` holds `bytes`.
async fn until_holds(device: &Device, rel: &str, bytes: &[u8]) {
    let path = device.vault.join(rel);
    for _ in 0..600 {
        if std::fs::read(&path).is_ok_and(|held| held == bytes) {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("{rel} never held its file");
}

fn files_under(dir: &std::path::Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut names: Vec<String> = entries
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}
