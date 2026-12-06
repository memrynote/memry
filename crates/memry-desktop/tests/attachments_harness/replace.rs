//! A peer replaces a file note's bytes (#5592, #3535 SYNC-COORD item 1): two desktops, real pushes
//! and pulls through the Worker, the pull observer asking and the runner deciding.
//!
//! | Test                                                      | Electron                                  |
//! | --------------------------------------------------------- | ----------------------------------------- |
//! | a peer's replacement lands on this device's file           | `peer-binary-replace.ts:40`, `note-handler.ts:311,413-414` |
//! | an unchanged file is not downloaded again after a restart  | `peer-binary-replace.ts:40` (same id)     |
//! | this device's own upload, echoed back, is not downloaded   | `peer-binary-replace.ts:40` (same id)     |
//! | a change made here that is on no server is not overwritten | `peer-binary-replace.ts:46-58`            |
//! | ... also when it keeps an older modification time         | `vault/watcher.ts:1521-1564` (chokidar)   |
//! | a save made while the replacement downloads is kept, uploaded | `case-twin-landing.ts:62-88`, `attachments.ts:1020-1030` |
//! | an older replacement never lands over a newer record       | `note-attachment-metadata.ts:231-240` (`SupersededDownloadError`) |

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

use memry_core::domain::notes;
use memry_core::seams::transport::HttpRequest;
use memry_core::storage::repositories::{Change, sync_items};
use memry_core::sync::attachments::download::DownloadTarget;
use memry_core::sync::attachments::resume::partial_paths;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_core::sync::outbox;
use memry_core::sync::state::PassTrigger;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::attachments::AttachmentSync;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};
use memry_desktop::sync::events::OnSyncEvent;
use memry_desktop::vault::paths::sanitize_filename;
use serde_json::{Value, json};

use super::service::{Network, on, recorded, sync_telling, until};
use super::{Device, MIB, Server, VAULT_ID, content};

pub(super) const NOTE: &str = "pdf-1";
pub(super) const FILE: &str = "Scan.pdf";
const SENTINEL: &str = "note-s";

/// One device online: its attachment drivers started and its sync driver open.
pub(super) struct Online {
    pub(super) sync: AttachmentSync,
    driver: Arc<dyn SyncPasses>,
}

pub(super) async fn online(device: &Device) -> Online {
    online_telling(device, Arc::new(|_| {})).await
}

/// [`online`], its drivers telling `on_event` what they did.
pub(super) async fn online_telling(device: &Device, on_event: OnSyncEvent) -> Online {
    device.core.bind_server_vault(VAULT_ID).unwrap();
    let network = Arc::new(Network::default());
    let sync = sync_telling(device, &on(), &network, on_event);
    // The backend's open starts the drivers, once, as the app's does. A second start here would
    // leave the first one's re-drive downloading beside the second's.
    let backend = VaultSyncBackend::new(
        Arc::clone(&device.core),
        Arc::clone(&device.session),
        Arc::clone(&device.store),
        network,
        Vec::new(),
        Arc::new(|| (true, true)),
        AtRestKeys::new(Arc::clone(&device.store)),
    )
    .with_attachments(sync.clone());
    let driver = backend.open(Vec::new()).await.unwrap();
    Online { sync, driver }
}

impl Online {
    pub(super) async fn pass(&self) -> memry_core::sync::engine::PassReport {
        self.driver
            .run_pass(PassTrigger::Explicit)
            .await
            .expect("an unpaused pass")
    }
}

/// A local edit of `note` on `device`, with its clock ticked past every device's: one push.
pub(super) async fn edit(device: &Device, note: &'static str, changes: Vec<(&'static str, Value)>) {
    let clock_id = device.clock_id.clone();
    device
        .db
        .call(move |conn| {
            outbox::commit(conn, &outbox::Change::upsert("note", note), 2, |tx| {
                let stored = sync_items::load(tx, "note", note)?.and_then(|row| row.clock);
                let mut clock: serde_json::Map<String, Value> = stored
                    .and_then(|clock| serde_json::from_str(&clock).ok())
                    .unwrap_or_default();
                let tick = clock.get(&clock_id).and_then(Value::as_u64).unwrap_or(0) + 1;
                clock.insert(clock_id, json!(tick));
                let mut all: Vec<(&str, Change)> = changes
                    .into_iter()
                    .map(|(key, value)| (key, Change::Set(value)))
                    .collect();
                all.push(("clock", Change::Set(Value::Object(clock))));
                sync_items::apply_local_edit_in(tx, "note", note, &all, 2).map(|_| ())
            })
            .map(|_| ())
        })
        .await
        .unwrap();
}

fn now_ms() -> i64 {
    let since = SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap();
    i64::try_from(since.as_millis()).unwrap()
}

async fn create(device: &Device, id: &'static str) {
    let clock = device.clock_id.clone();
    device
        .db
        .call(move |conn| {
            let note = notes::NewNote {
                id,
                title: "Scan",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            notes::create(conn, &note, &clock, 1).map(|_| ())
        })
        .await
        .unwrap();
}

/// `device` makes `NOTE` a PDF note whose file is the attachment `id`, as Electron pushes one.
pub(super) async fn name_file(device: &Device, id: &str) {
    edit(
        device,
        NOTE,
        vec![
            ("fileType", json!("pdf")),
            ("mimeType", json!("application/pdf")),
            ("attachmentId", json!(id)),
        ],
    )
    .await;
}

/// B uploads `bytes` and returns their attachment id.
pub(super) async fn upload(device: &Device, rel: &str, bytes: &[u8]) -> String {
    device.write(rel, bytes);
    device.upload(rel, &[]).await.unwrap()
}

/// Whether any request `device` sent since its wire was cleared named attachment `id`.
fn asked_for(device: &Device, id: &str) -> bool {
    device
        .wire
        .sent()
        .iter()
        .any(|sent| sent.path.contains(id) || String::from_utf8_lossy(&sent.body).contains(id))
}

/// The partial file a download of `id` onto `FILE` writes before it lands.
pub(super) fn partial_of(device: &Device, id: &str) -> PathBuf {
    partial_paths(&device.vault.join(FILE), id, sanitize_filename).0
}

/// The attachment `attachment_files` records `FILE` under, when it is none of `except`.
fn file_recorded_except(
    except: Vec<String>,
) -> impl Fn(&rusqlite::Connection) -> Option<String> + Clone {
    move |conn| {
        let id: Option<String> = conn
            .query_row(
                "SELECT attachment_id FROM attachment_files WHERE note_id = ?1 AND path = ?2",
                rusqlite::params![NOTE, FILE],
                |row| row.get(0),
            )
            .ok()
            .flatten();
        id.filter(|id| !except.contains(id))
    }
}

pub(super) fn is_chunk_get(request: &HttpRequest) -> bool {
    request.method == "GET" && request.url.contains("/sync/attachments/chunks/")
}

/// B pushes a markdown note referencing a fresh upload; A's pull downloads it into its folder.
/// Downloads of one pull start together: once this one landed, a decision on the file note
/// taken in the same pull has been made.
async fn sentinel(b: &Device, seed: u64) -> String {
    create(b, SENTINEL).await;
    let id = upload(
        b,
        &format!("attachments/{SENTINEL}/s.bin"),
        &content(64, seed),
    )
    .await;
    let (refs, clock) = (id.clone(), b.clock_id.clone());
    b.db.call(move |conn| {
        files::record(
            conn,
            SENTINEL,
            &format!("attachments/{SENTINEL}/s.bin"),
            &refs,
            None,
            now_ms(),
        )?;
        notes::add_attachment_reference(conn, SENTINEL, &refs, &clock, 3).map(|_| ())
    })
    .await
    .unwrap();
    id
}

/// B creates `NOTE` with `v1`; A, whose vault indexed the note's file at `FILE`, pulls and lands
/// `v1` there. Returns the devices online and `v1`'s id.
pub(super) async fn a_holds_v1(
    server: &Server,
) -> (Device, Device, Online, Online, String, Vec<u8>) {
    let (a, b) = (Device::new(server, 0), Device::new(server, 1));
    let (online_a, online_b) = (online(&a).await, online(&b).await);
    let v1 = content(MIB, 81);
    let first = upload(&b, "upload/v1.pdf", &v1).await;
    create(&b, NOTE).await;
    name_file(&b, &first).await;
    online_b.pass().await;

    a.db.call(|conn| {
        conn.execute(
            "INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES (?1, ?2, 'pdf', 1)",
            rusqlite::params![NOTE, FILE],
        )
        .map(|_| ())
        .map_err(|error| memry_core::api::errors::StorageError::Failed {
            what: error.to_string(),
        })
    })
    .await
    .unwrap();
    online_a.pass().await;
    let landed = until(
        &a,
        "v1 lands on the note's file",
        recorded(NOTE, first.clone()),
    )
    .await;
    assert_eq!(landed, FILE);
    assert!(std::fs::read(a.vault.join(FILE)).unwrap() == v1);
    (a, b, online_a, online_b, first, v1)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_peers_replacement_lands_on_this_devices_file() {
    let server = Server::start();
    let (a, b, online_a, online_b, _first, _v1) = a_holds_v1(&server).await;

    let v2 = content(MIB, 82);
    let second = upload(&b, "upload/v2.pdf", &v2).await;
    name_file(&b, &second).await;
    online_b.pass().await;
    online_a.pass().await;

    let landed = until(
        &a,
        "v2 lands on the note's file",
        recorded(NOTE, second.clone()),
    )
    .await;
    assert_eq!(
        landed, FILE,
        "the replacement is recorded where the file is"
    );
    assert!(
        std::fs::read(a.vault.join(FILE)).unwrap() == v2,
        "A's file holds B's new bytes"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unchanged_file_is_not_downloaded_again_after_a_restart() {
    let server = Server::start();
    let (a, b, online_a, online_b, first, v1) = a_holds_v1(&server).await;
    // After a restart: the running drivers' memory of what landed is gone.
    online_a.sync.stop();
    let online_a = online(&a).await;

    edit(&b, NOTE, vec![("emoji", json!("x"))]).await;
    let marker = sentinel(&b, 83).await;
    online_b.pass().await;
    a.wire.clear();
    online_a.pass().await;
    until(&a, "the sentinel lands", recorded(SENTINEL, marker)).await;

    assert!(
        !asked_for(&a, &first),
        "the file A holds is not fetched again"
    );
    assert!(std::fs::read(a.vault.join(FILE)).unwrap() == v1);
}

#[tokio::test(flavor = "multi_thread")]
async fn this_devices_own_upload_echoed_back_is_not_downloaded() {
    let server = Server::start();
    let (a, b, online_a, online_b, _first, _v1) = a_holds_v1(&server).await;

    // A replaces its file and uploads it from where it lives, as the uploader records it.
    let v3 = content(MIB, 84);
    let own = upload(&a, FILE, &v3).await;
    let held = own.clone();
    a.db.call(move |conn| files::record(conn, NOTE, FILE, &held, None, now_ms()))
        .await
        .unwrap();
    name_file(&a, &own).await;
    online_a.pass().await;

    let marker = sentinel(&b, 85).await;
    online_b.pass().await;
    a.wire.clear();
    let echoed = online_a.pass().await;
    until(&a, "the sentinel lands", recorded(SENTINEL, marker)).await;

    assert!(echoed.pull.skipped >= 1, "A pulled its own record back");
    assert!(!asked_for(&a, &own), "A's own upload is not fetched back");
    assert!(std::fs::read(a.vault.join(FILE)).unwrap() == v3);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_made_here_that_is_on_no_server_is_not_overwritten() {
    not_overwritten(SystemTime::now() + Duration::from_secs(60)).await;
}

/// Finder's drag-replace, `cp -p` or a restore from backup keep an older modification time; the
/// change is still on no server (Electron's watcher sees any change of the modification time).
#[tokio::test(flavor = "multi_thread")]
async fn a_change_that_keeps_an_older_modification_time_is_not_overwritten() {
    not_overwritten(SystemTime::now() - Duration::from_secs(86_400)).await;
}

/// A's file changes here after v1 landed, dated `modified`, before the watcher queued an upload;
/// B's replacement is not fetched over it.
async fn not_overwritten(modified: SystemTime) {
    let server = Server::start();
    let (a, b, online_a, online_b, _first, _v1) = a_holds_v1(&server).await;

    // Edited here after the landing, the same size.
    let edited = content(MIB, 86);
    let file = std::fs::File::options()
        .write(true)
        .open(a.vault.join(FILE))
        .unwrap();
    std::io::Write::write_all(&mut &file, &edited).unwrap();
    file.set_modified(modified).unwrap();
    drop(file);

    let second = upload(&b, "upload/v2.pdf", &content(MIB, 87)).await;
    name_file(&b, &second).await;
    let marker = sentinel(&b, 88).await;
    online_b.pass().await;
    a.wire.clear();
    online_a.pass().await;
    until(&a, "the sentinel lands", recorded(SENTINEL, marker)).await;

    assert!(
        !asked_for(&a, &second),
        "nothing is fetched over the change"
    );
    assert!(
        std::fs::read(a.vault.join(FILE)).unwrap() == edited,
        "A's change stays on its file"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_save_made_while_the_replacement_downloads_is_kept_and_uploaded() {
    let server = Server::start();
    let (a, b, online_a, online_b, first, _v1) = a_holds_v1(&server).await;
    let second = upload(&b, "upload/v2.pdf", &content(MIB, 91)).await;

    // The user saves the file while the replacement's bytes are on the wire: after the decision,
    // before the rename.
    let saved = content(MIB, 92);
    let (path, bytes, fired) = (
        a.vault.join(FILE),
        saved.clone(),
        Arc::new(AtomicBool::new(false)),
    );
    let fire = Arc::clone(&fired);
    a.wire.cut(move |request| {
        if is_chunk_get(request) && !fire.swap(true, Ordering::SeqCst) {
            std::fs::write(&path, &bytes).unwrap();
        }
        false
    });
    name_file(&b, &second).await;
    online_b.pass().await;
    online_a.pass().await;
    let partial = partial_of(&a, &second);
    until(&a, "the replacement's download ends", move |_| {
        (fired.load(Ordering::SeqCst) && !partial.exists()).then_some(())
    })
    .await;

    assert!(
        std::fs::read(a.vault.join(FILE)).unwrap() == saved,
        "the save made while it downloaded stays on the file"
    );
    let landed = second.clone();
    let recorded =
        a.db.call(move |conn| files::path_of(conn, NOTE, &landed))
            .await
            .unwrap();
    assert_eq!(recorded, None, "the replacement is not recorded as landed");

    // The watcher queues the save; the next upload round sends it.
    a.db.call(|conn| upload_queue::enqueue(conn, NOTE, FILE, 2))
        .await
        .unwrap();
    online_a.sync.stop();
    let _online_a = online(&a).await;
    let sent = until(
        &a,
        "the save is uploaded",
        file_recorded_except(vec![first, second]),
    )
    .await;
    let check = b.vault.join("check");
    let fetched = b
        .transfer()
        .await
        .download_to_file(&sent, DownloadTarget::Dir(check))
        .await
        .unwrap();
    assert!(
        std::fs::read(fetched.path).unwrap() == saved,
        "the upload carries the save, not the peer's bytes"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_older_replacement_never_lands_over_a_newer_record() {
    let server = Server::start();
    let (a, b, online_a, online_b, _first, v1) = a_holds_v1(&server).await;
    let v3 = content(MIB, 94);
    let second = upload(&b, "upload/v2.pdf", &content(MIB, 93)).await;
    let third = upload(&b, "upload/v3.pdf", &v3).await;

    // v2's download waits on the wire until A applied v3's record and decided on v3; v3's waits
    // until v2's ended, so the older one reaches its landing first.
    let newer_decided = Arc::new(AtomicBool::new(false));
    let older_done = Arc::new(AtomicBool::new(false));
    let older_fetched = Arc::new(AtomicBool::new(false));
    let asked_newer = Arc::new(AtomicBool::new(false));
    {
        let (second, third) = (second.clone(), third.clone());
        let (decided, done, fetched, asked) = (
            Arc::clone(&newer_decided),
            Arc::clone(&older_done),
            Arc::clone(&older_fetched),
            Arc::clone(&asked_newer),
        );
        a.wire.cut(move |request| {
            if request.url.contains(&third) {
                asked.store(true, Ordering::SeqCst);
                return !done.load(Ordering::SeqCst);
            }
            if request.url.contains(&second) {
                return !decided.load(Ordering::SeqCst);
            }
            if is_chunk_get(request) && decided.load(Ordering::SeqCst) {
                fetched.store(true, Ordering::SeqCst);
            }
            false
        });
    }
    name_file(&b, &second).await;
    online_b.pass().await;
    online_a.pass().await;
    name_file(&b, &third).await;
    online_b.pass().await;
    online_a.pass().await;
    let asked = Arc::clone(&asked_newer);
    until(&a, "A asks for v3", move |_| {
        asked.load(Ordering::SeqCst).then_some(())
    })
    .await;

    newer_decided.store(true, Ordering::SeqCst);
    let partial = partial_of(&a, &second);
    until(&a, "v2's download ends", move |_| {
        (older_fetched.load(Ordering::SeqCst) && !partial.exists()).then_some(())
    })
    .await;
    assert!(
        std::fs::read(a.vault.join(FILE)).unwrap() == v1,
        "v2 did not land: the note names v3"
    );

    older_done.store(true, Ordering::SeqCst);
    let landed = until(&a, "v3 lands", recorded(NOTE, third.clone())).await;
    assert_eq!(landed, FILE);
    assert!(std::fs::read(a.vault.join(FILE)).unwrap() == v3);
}
