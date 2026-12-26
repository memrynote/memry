//! A file note's own upload names its bytes (#6222), with two devices on the real Worker. A's
//! upload re-drive sends the file of a new file note, and the note's `attachmentId` becomes the
//! uploaded id, as Electron's `recordOnNote` (`note-attachment-metadata.ts:122-133`) sets it. B
//! pulls the note and lands its file. A later edit of the file on B goes up on B's next re-drive,
//! as Electron's watcher queues it (`handleNonMarkdownFileChange` -> `onSaved`,
//! `vault/watcher.ts:1521-1564`), and A receives the new bytes. A file that holds the bytes its
//! note names is not offered again, nor one whose modification time is ahead of the clock. A file
//! note the vault tier adds while sync runs goes up at once, not at the re-drive's tick.

#[path = "case_twins.rs"]
mod case_twins;

use std::sync::Arc;
use std::time::{Duration, SystemTime};

use memry_core::api::errors::StorageError;
use memry_core::domain::notes;
use memry_core::storage::repositories::{Change, sync_items};
use memry_core::sync::attachments::backfill::backfill;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_desktop::sync::attachments::AttachmentSync;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::vault::consumer::{Applied, ChangeSource};
use serde_json::Value;
use tokio::sync::broadcast;

use super::landing::{NOTE, PATH, Passes, named, own_file};
use super::service::{create_note, on, recorded, start, sync_of, until};
use super::{Device, MIB, REL, Server, content};

/// A new PDF note on `device` that names no attachment yet, indexed at [`PATH`] as the vault
/// tier would.
async fn file_note(device: &Device) {
    let clock = device.clock_id.clone();
    device
        .db
        .call(move |conn| {
            let note = notes::NewNote {
                id: NOTE,
                title: "Scan",
                folder_path: Some("Scans"),
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            notes::create(conn, &note, &clock, 1)?;
            sync_items::apply_local_edit(
                conn,
                "note",
                NOTE,
                &[
                    ("fileType", Change::set("pdf")),
                    ("mimeType", Change::set("application/pdf")),
                ],
                1,
            )?;
            Ok(())
        })
        .await
        .unwrap();
    file_row(device).await;
}

/// The note's `note_files` row: the attachments harness has no vault tier.
async fn file_row(device: &Device) {
    device
        .db
        .call(|conn| {
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'pdf', 0)",
                [NOTE, PATH],
            )
            .map(drop)
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })
        })
        .await
        .unwrap();
}

/// The ids `device`'s uploads started, in order.
fn started(device: &Device) -> Vec<String> {
    device
        .wire
        .sent()
        .iter()
        .filter(|sent| sent.path == "/sync/attachments/upload/initiate")
        .map(|sent| {
            serde_json::from_slice::<Value>(&sent.body).unwrap()["attachmentId"]
                .as_str()
                .unwrap()
                .to_owned()
        })
        .collect()
}

/// The id the note names once it names one other than `old`.
async fn names_other_than(device: &Device, old: Option<String>) -> String {
    until(device, "the note names the uploaded file", move |conn| {
        let named: Option<String> = conn
            .query_row(
                "SELECT attachment_id FROM notes WHERE id = ?1",
                [NOTE],
                |row| row.get(0),
            )
            .unwrap();
        named.filter(|named| Some(named) != old.as_ref())
    })
    .await
}

/// What a backfill pass of `device` queues now.
async fn offered(device: &Device) -> usize {
    let vault = Arc::new(DesktopVaultFiles::new(device.vault.clone()));
    backfill(&device.db, vault).await.unwrap().queued
}

/// Two devices on one server, and what [`shared`] left them with.
struct Shared {
    a: Device,
    b: Device,
    passes: (Passes, Passes),
    sync_a: AttachmentSync,
    sync_b: AttachmentSync,
    /// The id A's upload named.
    id: String,
    /// The bytes it holds.
    first: Vec<u8>,
}

/// A uploads a new PDF note through its re-drive, which names the upload, and B pulls the note
/// and lands its file at [`PATH`].
async fn shared(server: &Server) -> Shared {
    let (a, b) = (Device::new(server, 0), Device::new(server, 1));
    let passes = (Passes::of(&a).await, Passes::of(&b).await);
    let first = content(MIB, 91);
    a.write(PATH, &first);
    file_note(&a).await;
    let sync_a = sync_of(&a, &on());
    start(&a, &sync_a).await;

    let id = names_other_than(&a, None).await;
    assert_eq!(
        started(&a),
        std::slice::from_ref(&id),
        "the note names its upload"
    );
    assert_eq!(
        until(&a, "A records its upload", recorded(NOTE, id.clone())).await,
        PATH
    );
    let references =
        a.db.call(|conn| notes::read_attachment_references(conn, NOTE))
            .await
            .unwrap();
    assert_eq!(references, std::slice::from_ref(&id));
    assert_eq!(
        offered(&a).await,
        0,
        "the uploaded file is not offered again"
    );

    passes.0.run().await;
    passes.1.run().await;
    assert_eq!(named(&b).await, Some(Some(id.clone())), "B pulled the note");
    file_row(&b).await;
    let sync_b = sync_of(&b, &on());
    start(&b, &sync_b).await;
    sync_b.observer().attachment_download_needed(&own_file(&id));
    assert_eq!(
        until(&b, "B lands the file", recorded(NOTE, id.clone())).await,
        PATH
    );
    assert!(std::fs::read(b.vault.join(PATH)).unwrap() == first);
    assert_eq!(offered(&b).await, 0, "a landed file is not offered");
    Shared {
        a,
        b,
        passes,
        sync_a,
        sync_b,
        id,
        first,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_note_names_its_own_upload_and_a_pulled_notes_edit_reaches_the_other_device() {
    let server = Server::start();
    let Shared {
        a,
        b,
        passes,
        sync_a,
        sync_b,
        id,
        ..
    } = shared(&server).await;

    // An edit after the landing's record: its modification time is past the record's.
    tokio::time::sleep(Duration::from_millis(20)).await;
    let edit = content(MIB, 93);
    b.write(PATH, &edit);
    sync_b.stop();
    let restarted = sync_of(&b, &on());
    start(&b, &restarted).await;

    let edited = names_other_than(&b, Some(id.clone())).await;
    assert_eq!(
        started(&b),
        std::slice::from_ref(&edited),
        "B's edit went up once"
    );
    until(&b, "B records its upload", recorded(NOTE, edited.clone())).await;
    assert_eq!(
        offered(&b).await,
        0,
        "the uploaded edit is not offered again"
    );

    passes.1.run().await;
    passes.0.run().await;
    assert_eq!(
        named(&a).await,
        Some(Some(edited.clone())),
        "A pulled the edit"
    );
    sync_a
        .observer()
        .attachment_download_needed(&own_file(&edited));
    until(&a, "A lands the edit", recorded(NOTE, edited.clone())).await;
    assert!(
        std::fs::read(a.vault.join(PATH)).unwrap() == edit,
        "A holds B's edit"
    );
    assert_eq!(offered(&a).await, 0, "the landed edit is not offered");
    assert_eq!(started(&a), [id], "A sent nothing more");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_dated_ahead_goes_up_once() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let file = a.write(PATH, &content(MIB, 95));
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(SystemTime::now() + Duration::from_secs(3600))
        .unwrap();
    file_note(&a).await;
    let sync = sync_of(&a, &on());
    start(&a, &sync).await;

    let id = names_other_than(&a, None).await;
    until(&a, "A records its upload", recorded(NOTE, id)).await;
    assert_eq!(
        offered(&a).await,
        0,
        "a file modified after the clock's now is not offered again"
    );
}

/// An edit that keeps an older modification time (Finder's drag-replace, `cp -p`, a restore from
/// backup) is still a change: Electron's watcher queues it (chokidar reports any change of the
/// modification time, `vault/watcher.ts:1521-1564`), and a peer's update never lands over it.
/// B's edit dates from a day before A's upload; A's next update reaches B before B's re-drive
/// sends the edit, and B keeps the edit, sends it, and A lands it.
#[tokio::test(flavor = "multi_thread")]
async fn an_edit_that_keeps_an_older_modification_time_goes_up_and_is_not_landed_over() {
    let server = Server::start();
    let Shared {
        a,
        b,
        passes,
        sync_a,
        sync_b,
        id,
        first,
    } = shared(&server).await;
    sync_b.stop();
    let restore = content(first.len(), 97);
    let file = b.write(PATH, &restore);
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(86_400))
        .unwrap();

    // A's update of the file, sent and pulled by B before B's re-drive runs.
    tokio::time::sleep(Duration::from_millis(20)).await;
    a.write(PATH, &content(MIB, 99));
    sync_a.stop();
    let sync_a = sync_of(&a, &on());
    start(&a, &sync_a).await;
    let update = names_other_than(&a, Some(id.clone())).await;
    until(&a, "A records its update", recorded(NOTE, update.clone())).await;
    passes.0.run().await;
    passes.1.run().await;
    assert_eq!(
        named(&b).await,
        Some(Some(update.clone())),
        "B pulled A's update"
    );

    let sync_b = sync_of(&b, &on());
    start(&b, &sync_b).await;
    sync_b
        .observer()
        .attachment_download_needed(&own_file(&update));
    let edited = names_other_than(&b, Some(update.clone())).await;
    assert_eq!(
        started(&b),
        std::slice::from_ref(&edited),
        "B's edit went up once"
    );
    until(&b, "B records its upload", recorded(NOTE, edited.clone())).await;
    assert!(
        std::fs::read(b.vault.join(PATH)).unwrap() == restore,
        "A's update did not land over B's edit"
    );

    passes.1.run().await;
    passes.0.run().await;
    assert_eq!(
        named(&a).await,
        Some(Some(edited.clone())),
        "A pulled B's edit"
    );
    sync_a
        .observer()
        .attachment_download_needed(&own_file(&edited));
    until(&a, "A lands B's edit", recorded(NOTE, edited.clone())).await;
    assert!(
        std::fs::read(a.vault.join(PATH)).unwrap() == restore,
        "A holds B's edit"
    );

    // B's upload stamped its file: going back in time once more is a change too.
    let file = b.write(PATH, &content(first.len(), 98));
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(2 * 86_400))
        .unwrap();
    assert_eq!(offered(&b).await, 1, "the next restore is offered");
}

/// Drops `device`'s record stamps, as an Electron-imported record or one written before data
/// migration 0051 has none (`attachment-files.ts` keeps no file identity).
async fn unstamp(device: &Device) {
    device
        .db
        .call(|conn| {
            conn.execute("DELETE FROM attachment_file_stamps", [])
                .map(drop)
                .map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })
        })
        .await
        .unwrap();
}

/// The attachment a record names at [`PATH`].
pub(super) fn recorded_at_path(
    conn: &rusqlite::Connection,
) -> Result<Option<String>, StorageError> {
    Ok(files::records(conn, NOTE)?
        .into_iter()
        .find(|row| row.path == PATH)
        .and_then(|row| row.attachment_id))
}

/// The id of A's update of the file once B pulled it, with A's sync restarted and B's stopped
/// (its replacement not started yet).
async fn update_reaches_b(shared: Shared) -> (Shared, String) {
    shared.sync_b.stop();
    tokio::time::sleep(Duration::from_millis(20)).await;
    shared.a.write(PATH, &content(MIB, 99));
    shared.sync_a.stop();
    let sync_a = sync_of(&shared.a, &on());
    start(&shared.a, &sync_a).await;
    let update = names_other_than(&shared.a, Some(shared.id.clone())).await;
    until(
        &shared.a,
        "A records its update",
        recorded(NOTE, update.clone()),
    )
    .await;
    shared.passes.0.run().await;
    shared.passes.1.run().await;
    assert_eq!(
        named(&shared.b).await,
        Some(Some(update.clone())),
        "B pulled A's update"
    );
    let sync_b = sync_of(&shared.b, &on());
    (
        Shared {
            sync_a,
            sync_b,
            ..shared
        },
        update,
    )
}

/// B's record has no stamp (imported from Electron), and B's file was restored with an older
/// modification time: no time tells it apart, so the content does. The record reads as changed,
/// A's update does not land over the file, and the restore goes up once.
#[tokio::test(flavor = "multi_thread")]
async fn an_unstamped_records_back_dated_restore_goes_up_and_is_not_landed_over() {
    let server = Server::start();
    let shared = shared(&server).await;
    unstamp(&shared.b).await;
    let (shared, update) = update_reaches_b(shared).await;
    let Shared {
        a,
        b,
        passes,
        sync_a,
        sync_b,
        first,
        ..
    } = shared;
    let restore = content(first.len(), 97);
    let file = b.write(PATH, &restore);
    std::fs::File::options()
        .write(true)
        .open(&file)
        .unwrap()
        .set_modified(SystemTime::now() - Duration::from_secs(86_400))
        .unwrap();

    start(&b, &sync_b).await;
    sync_b
        .observer()
        .attachment_download_needed(&own_file(&update));
    let edited = names_other_than(&b, Some(update.clone())).await;
    assert_eq!(
        started(&b),
        std::slice::from_ref(&edited),
        "B's restore went up once"
    );
    until(&b, "B records its upload", recorded(NOTE, edited.clone())).await;
    assert!(
        std::fs::read(b.vault.join(PATH)).unwrap() == restore,
        "A's update did not land over B's restore"
    );
    assert_eq!(
        offered(&b).await,
        0,
        "the uploaded restore is not offered again"
    );

    passes.1.run().await;
    passes.0.run().await;
    sync_a
        .observer()
        .attachment_download_needed(&own_file(&edited));
    until(&a, "A lands B's restore", recorded(NOTE, edited)).await;
    assert!(std::fs::read(a.vault.join(PATH)).unwrap() == restore);
}

/// B's record has no stamp and B's file still holds the bytes it names. B's re-drive compares
/// them with the recorded attachment, sends nothing, stamps the record, and does not push its
/// bytes over A's update, which then lands.
#[tokio::test(flavor = "multi_thread")]
async fn an_unstamped_unchanged_file_is_stamped_without_an_upload() {
    let server = Server::start();
    let shared = shared(&server).await;
    unstamp(&shared.b).await;
    let (shared, update) = update_reaches_b(shared).await;
    let Shared {
        a,
        b,
        passes,
        sync_b,
        id,
        ..
    } = shared;

    start(&b, &sync_b).await;
    let stamp = until(&b, "B stamps its record", |conn| {
        conn.query_row(
            "SELECT s.stamp FROM attachment_file_stamps s JOIN attachment_files f
               ON f.note_id = s.note_id AND f.path = s.path
             WHERE s.note_id = ?1 AND s.path = ?2",
            [NOTE, PATH],
            |row| row.get::<_, String>(0),
        )
        .ok()
        .filter(|_| !upload_queue::has_pending(conn, NOTE, PATH).unwrap())
    })
    .await;
    assert!(!stamp.is_empty());
    assert!(started(&b).is_empty(), "nothing went up");
    let recorded_id = b.db.call(|conn| recorded_at_path(conn)).await.unwrap();
    assert_eq!(
        recorded_id,
        Some(id),
        "the record keeps the attachment it named"
    );
    assert_eq!(
        named(&b).await,
        Some(Some(update.clone())),
        "B's unchanged bytes are not pushed over A's update"
    );
    assert_eq!(
        offered(&b).await,
        0,
        "the stamped file is not offered again"
    );

    sync_b
        .observer()
        .attachment_download_needed(&own_file(&update));
    until(&b, "B lands A's update", recorded(NOTE, update.clone())).await;
    assert!(std::fs::read(b.vault.join(PATH)).unwrap() == content(MIB, 99));
    passes.1.run().await;
    passes.0.run().await;
    assert_eq!(
        named(&a).await,
        Some(Some(update)),
        "B pushed nothing over it"
    );
}

/// A file note the vault tier adds while sync runs goes up at once, as Electron's watcher queues
/// the new file's upload (`attachmentEvents.emitSaved`, `vault/watcher.ts:1306`), and not at the
/// re-drive's five-minute tick.
#[tokio::test(flavor = "multi_thread")]
async fn a_file_note_the_vault_adds_while_sync_runs_goes_up_at_once() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let sync = sync_of(&a, &on());
    let (tier, applied) = broadcast::channel(8);
    sync.watch_file_notes(applied);
    // A queued file marks the start round's re-drive: once it is sent, that round is over.
    a.write(REL, &content(MIB, 61));
    create_note(&a, "note-1").await;
    a.db.call(|conn| upload_queue::enqueue(conn, "note-1", REL, 2))
        .await
        .unwrap();
    start(&a, &sync).await;
    until(&a, "the start round sent the queued file", |conn| {
        (!upload_queue::has_pending(conn, "note-1", REL).unwrap()).then_some(())
    })
    .await;

    a.write(PATH, &content(MIB, 62));
    file_note(&a).await;
    tier.send(Applied::Added {
        note_id: NOTE.to_owned(),
        path: PATH.to_owned(),
        created: true,
        source: ChangeSource::Watcher,
    })
    .unwrap();

    let id = names_other_than(&a, None).await;
    assert!(started(&a).contains(&id), "the file note's upload went out");
}
