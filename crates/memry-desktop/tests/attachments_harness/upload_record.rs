//! A file note's own upload against a note that moved on while it uploaded (#3535, SYNC-COORD
//! item 4), with two devices on the real Worker: A's upload of its edit to the note's file is held
//! at `/complete` on [`super::Wire::hold`] while the file changes on A or B's replacement reaches A
//! through a real push and pull. Electron keeps such an upload off the note
//! (`recordUploadedFile`, `note-attachment-metadata.ts:31-47`): its id joins the note only while
//! the note's file still holds the uploaded bytes and no peer's replacement came in meanwhile.
//!
//! | Test                                                          | Electron                     |
//! | ------------------------------------------------------------- | ---------------------------- |
//! | an upload of an unchanged note attaches its id                | `recordOnNote`               |
//! | an upload whose file changed meanwhile attaches only the newer | `fileHoldsUpload`, `onSaved` |
//! | an upload whose note was replaced meanwhile attaches nothing  | `holdsCaseTwinForeignBytes`  |

use memry_core::api::errors::StorageError;
use memry_core::domain::notes;
use memry_core::sync::attachments::backfill::backfill;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use serde_json::Value;

use super::landing::{NOTE, PATH, Passes, name_file, named};
use super::service::{on, start, sync_of, until};
use super::{Device, Gate, MIB, Server, content};

/// A's file note, named `old` and pulled by B, with A's edit of its file queued for upload and
/// that upload held at `/complete`.
struct Scene {
    _server: Server,
    a: Device,
    b: Device,
    passes: (Passes, Passes),
    edit: Vec<u8>,
    gate: std::sync::Arc<Gate>,
    _sync: memry_desktop::sync::attachments::AttachmentSync,
}

impl Scene {
    async fn new() -> Self {
        let server = Server::start();
        let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
        a.write(PATH, &content(MIB, 81));
        let old = a.upload(PATH, &[]).await.unwrap();
        let passes = (Passes::of(&a).await, Passes::of(&b).await);
        name_file(&a, &old, 1).await;
        passes.0.run().await;
        passes.1.run().await;
        assert_eq!(
            named(&b).await,
            Some(Some(old.clone())),
            "B pulled the note"
        );

        // The attachments harness has no vault tier: A's row for the note's file is seeded.
        let edit = content(MIB, 85);
        a.write(PATH, &edit);
        a.db.call(|conn| {
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'pdf', 0)",
                [NOTE, PATH],
            )
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })?;
            upload_queue::enqueue(conn, NOTE, PATH, 2)
        })
        .await
        .unwrap();
        a.wire.clear();
        let gate = a.wire.hold(|request| request.url.ends_with("/complete"));
        let sync = sync_of(&a, &on());
        start(&a, &sync).await;
        gate.reached().await;
        Self {
            _server: server,
            a,
            b,
            passes,
            edit,
            gate,
            _sync: sync,
        }
    }

    /// The ids A's queued uploads started, in order.
    fn started(&self) -> Vec<String> {
        self.a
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

    /// Releases the held upload and waits until A's queue row is gone.
    async fn settle(&self) {
        self.gate.release();
        until(&self.a, "the upload's row is gone", |conn| {
            (!upload_queue::has_pending(conn, NOTE, PATH).unwrap()).then_some(())
        })
        .await;
    }
}

async fn references(device: &Device) -> Vec<String> {
    device
        .db
        .call(|conn| notes::read_attachment_references(conn, NOTE))
        .await
        .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_of_an_unchanged_note_attaches_its_id() {
    let scene = Scene::new().await;
    scene.settle().await;
    let [id] = &scene.started()[..] else {
        panic!("one upload: {:?}", scene.started())
    };
    assert_eq!(references(&scene.a).await, std::slice::from_ref(id));
    let recorded = (NOTE, id.clone());
    let path = scene
        .a
        .db
        .call(move |conn| files::path_of(conn, recorded.0, &recorded.1))
        .await
        .unwrap();
    assert_eq!(
        path.as_deref(),
        Some(PATH),
        "the file is recorded under the id"
    );

    scene.passes.0.run().await;
    scene.passes.1.run().await;
    assert_eq!(
        references(&scene.b).await,
        std::slice::from_ref(id),
        "the push carries the id"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_whose_file_changed_meanwhile_attaches_only_the_newer_bytes() {
    let scene = Scene::new().await;
    let newer = content(MIB, 87);
    scene.a.write(PATH, &newer);
    scene.settle().await;

    let [stale, current] = &scene.started()[..] else {
        panic!("the newer bytes go up once more: {:?}", scene.started())
    };
    assert_eq!(
        references(&scene.a).await,
        std::slice::from_ref(current),
        "only the upload of the bytes the file holds is attached"
    );
    let ids = (stale.clone(), current.clone());
    let (stale_at, current_at) = scene
        .a
        .db
        .call(move |conn| {
            Ok((
                files::path_of(conn, NOTE, &ids.0)?,
                files::path_of(conn, NOTE, &ids.1)?,
            ))
        })
        .await
        .unwrap();
    assert_eq!(stale_at, None, "the stale id is not recorded for the file");
    assert_eq!(current_at.as_deref(), Some(PATH));
    assert!(std::fs::read(scene.a.vault.join(PATH)).unwrap() == newer);

    scene.passes.0.run().await;
    scene.passes.1.run().await;
    assert_eq!(
        references(&scene.b).await,
        std::slice::from_ref(current),
        "the push carries no stale id"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn an_upload_whose_note_was_replaced_meanwhile_attaches_nothing() {
    let scene = Scene::new().await;
    let (a, b) = (&scene.a, &scene.b);
    b.write(PATH, &content(MIB, 89));
    let replacement = b.upload(PATH, &[]).await.unwrap();
    name_file(b, &replacement, 2).await;
    scene.passes.1.run().await;
    scene.passes.0.run().await;
    assert_eq!(
        named(a).await,
        Some(Some(replacement.clone())),
        "A pulled the replacement"
    );
    scene.settle().await;

    let [held] = &scene.started()[..] else {
        panic!("one upload: {:?}", scene.started())
    };
    assert!(
        !references(a).await.contains(held),
        "the replaced note does not take the upload's id"
    );
    assert_eq!(
        named(a).await,
        Some(Some(replacement.clone())),
        "the note keeps naming the replacement"
    );
    let id = held.clone();
    let recorded =
        a.db.call(move |conn| files::path_of(conn, NOTE, &id))
            .await
            .unwrap();
    assert_eq!(recorded, None, "the upload is not recorded for the file");
    assert!(
        std::fs::read(a.vault.join(PATH)).unwrap() == scene.edit,
        "the edit stays on A's disk"
    );

    scene.passes.0.run().await;
    scene.passes.1.run().await;
    assert!(
        !references(b).await.contains(held),
        "the push carries no upload id"
    );
    assert_eq!(named(b).await, Some(Some(replacement)));
}

/// A's record names `old` with no stamp (imported from Electron), and its edit's upload is kept
/// off the note B replaced meanwhile ([`Recorded::Replaced`] writes no stamp). The unstamped record
/// reads as changed, so A's next re-drive sends the edit once more and records it; after that
/// nothing is offered, so the kept-off upload never loops.
///
/// [`Recorded::Replaced`]: memry_core::sync::attachments::records::Recorded::Replaced
#[tokio::test(flavor = "multi_thread")]
async fn a_kept_off_upload_of_an_unstamped_record_goes_up_once_more_and_stops() {
    let scene = Scene::new().await;
    let (a, b) = (&scene.a, &scene.b);
    let old = named(a).await.flatten().unwrap();
    a.db.call(move |conn| files::record(conn, NOTE, PATH, &old, None, i64::MAX))
        .await
        .unwrap();
    b.write(PATH, &content(MIB, 89));
    let replacement = b.upload(PATH, &[]).await.unwrap();
    name_file(b, &replacement, 2).await;
    scene.passes.1.run().await;
    scene.passes.0.run().await;
    assert_eq!(named(a).await, Some(Some(replacement.clone())));
    scene.settle().await;
    assert_eq!(scene.started().len(), 1, "the held upload was kept off");

    scene._sync.stop();
    let sync = sync_of(a, &on());
    start(a, &sync).await;
    until(a, "A records its edit with a stamp", |conn| {
        conn.query_row(
            "SELECT 1 FROM attachment_file_stamps WHERE note_id = ?1 AND path = ?2",
            [NOTE, PATH],
            |_| Ok(()),
        )
        .ok()
        .filter(|()| !upload_queue::has_pending(conn, NOTE, PATH).unwrap())
    })
    .await;
    let [_, again] = &scene.started()[..] else {
        panic!("the edit goes up once more: {:?}", scene.started())
    };
    let recorded =
        a.db.call(|conn| super::own_upload::recorded_at_path(conn))
            .await
            .unwrap();
    assert_eq!(recorded.as_ref(), Some(again));
    assert!(std::fs::read(a.vault.join(PATH)).unwrap() == scene.edit);
    let vault = std::sync::Arc::new(DesktopVaultFiles::new(a.vault.clone()));
    assert_eq!(
        backfill(&a.db, vault).await.unwrap().queued,
        0,
        "nothing is offered again"
    );
    sync.stop();
}
