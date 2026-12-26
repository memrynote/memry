//! A note write uploads the vault files its body embeds at once, against the real Worker
//! (`AttachmentSync::watch_notes`).
//!
//! | Test                                                         | Electron                          |
//! | ------------------------------------------------------------ | --------------------------------- |
//! | a written note's embedded file uploads without a re-drive     | `queueEmbeddedVaultFiles`, `notes/domain.ts:85` |
//! | the open walk and a write-back's place change queue nothing   | `vault/watcher.ts:1454` only on a write |

use std::time::Duration;

use memry_core::api::errors::StorageError;
use memry_core::domain::notes;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_desktop::vault::consumer::{Applied, ChangeSource};
use tokio::sync::broadcast;

use super::service::{create_note, on, start, sync_of, until};
use super::{Device, Server};

const NOTE: &str = "note-1";
const EMBEDDED: &str = "sources/shot.txt";

async fn note_at(device: &Device, id: &'static str, path: &'static str) {
    create_note(device, id).await;
    device
        .db
        .call(move |conn| {
            conn.execute(
                "INSERT INTO note_files (note_id, path, indexed_at) VALUES (?1, ?2, 1)",
                [id, path],
            )
            .map(drop)
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })
        })
        .await
        .unwrap();
}

fn changed(note_id: &str, source: ChangeSource) -> Applied {
    Applied::Changed {
        note_id: note_id.to_owned(),
        path: format!("{note_id}.md"),
        content_hash: None,
        source,
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_written_nested_note_uploads_its_shared_cover_without_a_redrive() {
    const NESTED: &str = "nested/note-1.md";
    const SHARED: &str = "attachments/shared/cover.png";

    let server = Server::start();
    let a = Device::new(&server, 0);
    note_at(&a, NOTE, NESTED).await;
    a.write(NESTED, b"body");
    let sync = sync_of(&a, &on());
    let (facts, heard) = broadcast::channel(16);
    sync.watch_notes(heard);
    start(&a, &sync).await;
    // Time for the start round's backfill, which finds nothing to send.
    tokio::time::sleep(Duration::from_millis(500)).await;

    a.write(
        SHARED,
        include_bytes!("../fixtures/export/vault/attachments/dot.png"),
    );
    a.write(
        NESTED,
        b"---\ncover: ./attachments/shared/cover.png\n---\nbody",
    );
    facts
        .send(Applied::Changed {
            note_id: NOTE.to_owned(),
            path: NESTED.to_owned(),
            content_hash: None,
            source: ChangeSource::Save,
        })
        .unwrap();

    let id = until(&a, "the write's shared cover uploads", |conn| {
        let pending = upload_queue::has_pending(conn, NOTE, SHARED).unwrap();
        let id = notes::read_attachment_references(conn, NOTE).unwrap().pop();
        id.filter(|_| !pending)
    })
    .await;
    let path =
        a.db.call(move |conn| files::path_of(conn, NOTE, &id))
            .await
            .unwrap();
    assert_eq!(path.as_deref(), Some(SHARED));
}

#[tokio::test(flavor = "multi_thread")]
async fn the_open_walk_and_a_writebacks_place_change_queue_nothing() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    note_at(&a, NOTE, "note-1.md").await;
    note_at(&a, "note-2", "note-2.md").await;
    let sync = sync_of(&a, &on());
    let (facts, heard) = broadcast::channel(16);
    sync.watch_notes(heard);

    a.write(EMBEDDED, b"a file placed beside the note");
    a.write("note-1.md", b"![shot](sources/shot.txt)");
    a.write("sources/other.txt", b"a file placed beside the other note");
    a.write("note-2.md", b"![other](sources/other.txt)");
    facts.send(changed(NOTE, ChangeSource::Walk)).unwrap();
    facts.send(changed(NOTE, ChangeSource::Sync)).unwrap();
    // One task hears the facts in order: once the outside edit has queued, the two before it
    // were handled.
    facts
        .send(changed("note-2", ChangeSource::Watcher))
        .unwrap();
    let rows = until(&a, "an outside edit queues the file", |conn| {
        let rows = upload_queue::list_all(conn).unwrap();
        (!rows.is_empty()).then_some(rows)
    })
    .await;
    assert_eq!(
        rows,
        vec![("note-2".to_owned(), "sources/other.txt".to_owned())]
    );
}
