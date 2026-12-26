//! A file note's own download against a note that moved on while it downloaded (#3535, SYNC-COORD
//! item 3), with two devices on the real Worker: A pushes the binary note, B pulls it and downloads
//! its file, and A's replacement or delete reaches B through a real pull while B's download of the
//! old bytes is held on [`super::Wire::hold`]. Electron drops that landing before the rename
//! (`assertOwnAttachmentLands`, `note-attachment-metadata.ts:231-239`) and clears only that id's
//! failure (`sync-attachment-handlers.ts:954-962`).
//!
//! | Test                                                     | Electron                          |
//! | -------------------------------------------------------- | --------------------------------- |
//! | a file note's own file lands at its path and is recorded | `beforeFileLands`, `recordFile`   |
//! | a download its note replaced meanwhile never lands        | `SupersededDownloadError` (#5580) |
//! | a download its note deleted meanwhile never lands         | `SupersededDownloadError` (REVIEW-5662) |

use std::sync::{Arc, Mutex};

use memry_core::api::errors::StorageError;
use memry_core::domain::notes;
use memry_core::storage::repositories::{Change, sync_items};
use memry_core::sync::attachments::store::download_failures::{self, FailureReason};
use memry_core::sync::attachments::store::files;
use memry_core::sync::driver::AttachmentDownload;
use memry_core::sync::state::PassTrigger;
use memry_desktop::session::at_rest_key::AtRestKeys;
use memry_desktop::sync::backend::{SyncBackend, SyncPasses, VaultSyncBackend};
use memry_desktop::sync::events::SyncEvent;

use super::service::{Network, recorded, start, sync_told, until};
use super::{Device, MIB, Server, VAULT_ID, content};

pub(super) const NOTE: &str = "scan-1";
/// Where a device's vault tier keeps the note's file.
pub(super) const PATH: &str = "Scans/scan.pdf";

/// One device's sync passes over the real Worker.
pub(super) struct Passes {
    _backend: VaultSyncBackend,
    driver: Arc<dyn SyncPasses>,
}

impl Passes {
    pub(super) async fn of(device: &Device) -> Self {
        device.core.bind_server_vault(VAULT_ID).unwrap();
        let backend = VaultSyncBackend::new(
            Arc::clone(&device.core),
            Arc::clone(&device.session),
            Arc::clone(&device.store),
            Arc::new(Network::default()),
            Vec::new(),
            Arc::new(|| (true, true)),
            AtRestKeys::new(Arc::clone(&device.store)),
        );
        let driver = backend.open(Vec::new()).await.unwrap();
        Self {
            _backend: backend,
            driver,
        }
    }

    pub(super) async fn run(&self) {
        let report = self.driver.run_pass(PassTrigger::Explicit).await;
        assert!(report.is_some(), "the pass ran");
    }
}

/// The device's binary note now names `attachment_id`, with its clock advanced for the push.
pub(super) async fn name_file(a: &Device, attachment_id: &str, now: i64) {
    let (clock, id) = (a.clock_id.clone(), attachment_id.to_owned());
    a.db.call(move |conn| {
        if now == 1 {
            let note = notes::NewNote {
                id: NOTE,
                title: "Scan",
                folder_path: None,
                content: "",
                tags: &[],
                properties: None,
                emoji: None,
            };
            notes::create(conn, &note, &clock, now)?;
        }
        sync_items::apply_local_edit(
            conn,
            "note",
            NOTE,
            &[
                ("fileType", Change::set("pdf")),
                ("mimeType", Change::set("application/pdf")),
                ("attachmentId", Change::set(id)),
            ],
            now,
        )?;
        notes::rename(conn, NOTE, &format!("Scan {now}"), &clock, now).map(drop)
    })
    .await
    .unwrap();
}

/// What the device's row names now: `None` when the row is gone.
pub(super) async fn named(b: &Device) -> Option<Option<String>> {
    b.db.call(|conn| {
        Ok(conn
            .query_row(
                "SELECT attachment_id FROM notes WHERE id = ?1 AND deleted_at IS NULL",
                [NOTE],
                |row| row.get::<_, Option<String>>(0),
            )
            .ok())
    })
    .await
    .unwrap()
}

fn failed(conn: &rusqlite::Connection, id: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM attachment_download_failures WHERE id = ?1",
        [download_failures::key(NOTE, id)],
        |_| Ok(()),
    )
    .is_ok()
}

pub(super) fn own_file(attachment_id: &str) -> AttachmentDownload {
    AttachmentDownload {
        owner_id: NOTE.into(),
        attachment_id: attachment_id.into(),
        hint: "note".into(),
        own_file: true,
    }
}

/// A server holding two versions of the note's file, and B holding A's note naming the first,
/// placed at [`PATH`] as B's vault tier would.
struct Scene {
    _server: Server,
    a: Device,
    b: Device,
    passes: (Passes, Passes),
    old: (String, Vec<u8>),
    new: String,
}

impl Scene {
    async fn new() -> Self {
        let server = Server::start();
        let (a, b) = (Device::new(&server, 0), Device::new(&server, 1));
        let old = content(MIB, 81);
        a.write(PATH, &old);
        let old_id = a.upload(PATH, &[]).await.unwrap();
        a.write(PATH, &content(MIB, 83));
        let new = a.upload(PATH, &[]).await.unwrap();
        let passes = (Passes::of(&a).await, Passes::of(&b).await);
        name_file(&a, &old_id, 1).await;
        passes.0.run().await;
        passes.1.run().await;
        assert_eq!(
            named(&b).await,
            Some(Some(old_id.clone())),
            "B pulled the note"
        );
        b.db.call(|conn| {
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'pdf', 0)",
                [NOTE, PATH],
            )
            .map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })
        })
        .await
        .unwrap();
        Self {
            _server: server,
            a,
            b,
            passes,
            old: (old_id, old),
            new,
        }
    }
}

type Told = Arc<Mutex<Vec<SyncEvent>>>;

fn materialized(told: &Told) -> usize {
    told.lock()
        .unwrap()
        .iter()
        .filter(|event| matches!(event, SyncEvent::AttachmentMaterialized { .. }))
        .count()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_file_notes_own_file_lands_at_its_path_and_is_recorded() {
    let scene = Scene::new().await;
    let (b, (old, bytes)) = (&scene.b, &scene.old);
    let told: Told = Arc::default();
    let sink = Arc::clone(&told);
    let sync = sync_told(
        b,
        Arc::new(move |event| sink.lock().unwrap().push(event.clone())),
    );
    start(b, &sync).await;

    sync.observer().attachment_download_needed(&own_file(old));

    let path = until(b, "the download is recorded", recorded(NOTE, old.clone())).await;
    assert_eq!(path, PATH);
    assert!(std::fs::read(b.vault.join(PATH)).unwrap() == *bytes);
    until(b, "the note is told", {
        let told = Arc::clone(&told);
        move |_| (materialized(&told) == 1).then_some(())
    })
    .await;
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_its_note_replaced_meanwhile_never_lands() {
    let scene = Scene::new().await;
    let new = scene.new.clone();
    superseded(&scene, |a| Box::pin(name_file(a, &new, 2))).await;
    assert_eq!(named(&scene.b).await, Some(Some(scene.new.clone())));
}

#[tokio::test(flavor = "multi_thread")]
async fn a_download_its_note_deleted_meanwhile_never_lands() {
    let scene = Scene::new().await;
    superseded(&scene, |a| {
        let clock = a.clock_id.clone();
        Box::pin(async move {
            a.db.call(move |conn| notes::delete(conn, NOTE, &clock, 2).map(drop))
                .await
                .unwrap();
        })
    })
    .await;
    assert_eq!(named(&scene.b).await, None);
}

type Edit<'a> = std::pin::Pin<Box<dyn std::future::Future<Output = ()> + 'a>>;

/// Holds B's download of the old file, lets `change` reach B through A's push and B's pull, then
/// releases it: the old bytes never land, nothing is recorded or told for them, their failure
/// mark clears, and the mark of the id the row names now stays.
async fn superseded<'a>(scene: &'a Scene, change: impl FnOnce(&'a Device) -> Edit<'a>) {
    let (a, b, (old, _)) = (&scene.a, &scene.b, &scene.old);
    let told: Told = Arc::default();
    let sink = Arc::clone(&told);
    let sync = sync_told(
        b,
        Arc::new(move |event| sink.lock().unwrap().push(event.clone())),
    );
    start(b, &sync).await;
    let manifest = format!("/sync/attachments/{old}/manifest");
    let gate = b.wire.hold(move |request| request.url.ends_with(&manifest));

    sync.observer().attachment_download_needed(&own_file(old));
    gate.reached().await;
    change(a).await;
    scene.passes.0.run().await;
    scene.passes.1.run().await;
    let (stale, current) = (old.clone(), scene.new.clone());
    b.db.call(move |conn| {
        for id in [&stale, &current] {
            download_failures::record_failure(conn, NOTE, id, FailureReason::Transient, "x", 1)?;
        }
        Ok(())
    })
    .await
    .unwrap();
    gate.release();

    let stale = old.clone();
    until(b, "the old download settles", move |conn| {
        (!failed(conn, &stale)).then_some(())
    })
    .await;
    let (stale, current) = (old.clone(), scene.new.clone());
    let (recorded, current_failed) =
        b.db.call(move |conn| Ok((files::path_of(conn, NOTE, &stale)?, failed(conn, &current))))
            .await
            .unwrap();
    assert_eq!(recorded, None, "the stale landing is not recorded");
    assert!(
        !b.vault.join(PATH).exists(),
        "the old bytes never land on the note's file"
    );
    let left: Vec<_> = std::fs::read_dir(b.vault.join("Scans"))
        .map(|dir| dir.map(|entry| entry.unwrap().file_name()).collect())
        .unwrap_or_default();
    assert!(left.is_empty(), "no partial is left behind: {left:?}");
    assert!(current_failed, "the mark of the id the row names stays");
    assert_eq!(materialized(&told), 0, "nothing is told for the old bytes");
}
