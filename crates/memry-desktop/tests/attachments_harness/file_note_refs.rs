//! A file note's own uploads are among its references (`record_own_file`), and none of them is
//! downloaded into `attachments/<noteId>/`: the note's file is its only file, as Electron's
//! binary pull lands it (`note-handler.ts:309-425,734-797`) and `owedNoteDownloads` lists it
//! (#3535 RCA-FILENOTE-DUP-COPY). Device A pushes as a Tauri build does; device B is the fresh
//! desktop vault of `fresh.rs`.
//!
//! | Test                                                      | Electron                    |
//! | --------------------------------------------------------- | --------------------------- |
//! | a file note pulled on a fresh device lands one file        | `note-handler.ts:734-797`   |
//! | a peer rename keeps the file, its identity and local edits | `note-handler.ts:310-413`   |
//! | a replacement leaves the note's folder empty               | `note-handler.ts:309-425`   |
//! | opening a replaced file note asks only for its file        | `owedNoteDownloads`         |

use std::fs;
use std::sync::Arc;
use std::time::Duration;

use memry_core::domain::notes;
use memry_core::sync::attachments::backfill::backfill;
use memry_core::sync::attachments::outbox::drain_uploads;
use memry_core::sync::attachments::store::{files, upload_queue};
use memry_core::sync::state::SyncState;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;
use memry_desktop::sync::attachments::{DownloadNoteFilesResult, download_note_files};
use same_file::Handle;
use serde_json::json;

use super::fresh::{FILE, Fresh, files_under};
use super::replace::{NOTE, Online, edit, online, upload};
use super::vault_env::WAIT;
use super::{Device, MIB, Server, content};

/// A, online, with `NOTE` created in `Scans` and naming no file yet.
async fn a_creates(a: &Device) -> Online {
    let online_a = online(a).await;
    let clock = a.clock_id.clone();
    a.db.call(move |conn| {
        let note = notes::NewNote {
            id: NOTE,
            title: "Scan",
            folder_path: Some("Scans"),
            content: "",
            tags: &[],
            properties: None,
            emoji: None,
        };
        notes::create(conn, &note, &clock, 1).map(|_| ())
    })
    .await
    .unwrap();
    online_a
}

/// A uploads `bytes` as `NOTE`'s file and pushes it, its id appended to `references` as
/// `record_own_file` appends it. Returns the id.
async fn a_names(
    a: &Device,
    online_a: &Online,
    bytes: &[u8],
    references: &mut Vec<String>,
) -> String {
    let id = upload(a, &format!("upload/v{}.pdf", references.len() + 1), bytes).await;
    references.push(id.clone());
    let file = vec![
        ("fileType", json!("pdf")),
        ("mimeType", json!("application/pdf")),
        ("attachmentId", json!(id)),
        ("attachmentReferences", json!(references)),
    ];
    edit(a, NOTE, file).await;
    online_a.pass().await;
    id
}

/// The paths B records for `NOTE`'s files.
fn recorded_paths(b: &Fresh) -> Vec<String> {
    let db = b.core().db_handle();
    let records = db.read_blocking(|conn| files::records(conn, NOTE)).unwrap();
    records.into_iter().map(|file| file.path).collect()
}

/// Nothing lands in, or is recorded under, the attachment store while B's downloads settle. A
/// folder download the pull asked for runs alongside the note's own one, so it lands about when
/// the note's file does.
async fn no_folder_copy(b: &Fresh) {
    for _ in 0..60 {
        assert_eq!(
            files_under(&b.env.vault.join("attachments")),
            Vec::<String>::new(),
            "no copy of the note's file in its attachment folder"
        );
        assert_eq!(recorded_paths(b), vec![FILE.to_owned()]);
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// Red without the fix: the pull asks for the own id twice, once onto the note's file and once
/// into `attachments/pdf-1/`, and both land.
#[tokio::test(flavor = "multi_thread")]
async fn a_file_note_pulled_on_a_fresh_device_lands_one_file() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let online_a = a_creates(&a).await;
    let bytes = content(MIB, 111);
    a_names(&a, &online_a, &bytes, &mut Vec::new()).await;

    let b = Fresh::new(&server, &[]).await;
    b.pass().await;

    b.until_holds(FILE, &bytes).await;
    b.until_recorded().await;
    no_folder_copy(&b).await;
}

async fn pull_to_head(b: &Fresh) {
    let pass = b.pass().await;
    assert!(pass.transitions.contains(&SyncState::Pulling), "{pass:?}");
    assert!(pass.error().is_none(), "{pass:?}");
    assert!(!pass.pull.refused && !pass.pull.has_more, "{pass:?}");
    assert!(b.env.tier.flush(WAIT));
}

/// #6175: the second pull changes only the title, after B has both the row and the bytes.
#[tokio::test(flavor = "multi_thread")]
async fn peer_rename_moves_the_landed_pdf_without_another_upload() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let online_a = a_creates(&a).await;
    let bytes = content(4096, 117);
    let attachment = a_names(&a, &online_a, &bytes, &mut Vec::new()).await;
    let occupied = "Scans/Final.pdf";
    let outside = content(2048, 119);
    let loose = "Scans/Loose.pdf";
    let local = content(3072, 120);
    let b = Fresh::new(&server, &[(occupied, &outside), (loose, &local)]).await;
    pull_to_head(&b).await;
    b.until_holds(FILE, &bytes).await;
    b.until_recorded().await;
    assert!(b.env.tier.flush(WAIT));

    let rows = b.core().note_files();
    let db = b.core().db_handle();
    let root = &b.env.vault;
    assert_eq!(rows.by_id(NOTE).unwrap().unwrap().path, FILE);
    let neighbor = rows.by_path(occupied).unwrap().unwrap().note_id;
    let landed = Handle::from_path(root.join(FILE)).unwrap();
    let mut old = FILE;
    for (title, now, expected) in [
        ("Receipt", 3, "Scans/Receipt.pdf"),
        ("Final", 4, "Scans/Final 1.pdf"),
        ("Loose", 5, "Scans/Loose 1.pdf"),
    ] {
        let clock = a.clock_id.clone();
        a.db.call(move |conn| notes::rename(conn, NOTE, title, &clock, now).map(drop))
            .await
            .unwrap();
        online_a.pass().await;
        if title == "Loose" {
            // Drop the reconciled path from both indexes without racing the PDF watcher.
            let owner = b.env.tier.rows();
            let session = owner.session_for(&b.core()).unwrap();
            let id = rows.by_path(loose).unwrap().unwrap().note_id;
            assert!(owner.remove(session, &id).unwrap());
            assert!(rows.by_path(loose).unwrap().is_none());
            assert!(fs::read(root.join(loose)).unwrap() == local);
        }

        for _ in 0..2 {
            pull_to_head(&b).await;
            let note = rows.listed_by_id(NOTE).unwrap().unwrap();
            assert_eq!(note.title, title, "B applied the peer title");
            assert_eq!(note.path, expected);
            assert_eq!(rows.by_path(&note.path).unwrap().unwrap().note_id, NOTE);
            assert_eq!(Handle::from_path(root.join(&note.path)).unwrap(), landed);
            assert_eq!(note.file_type, "pdf");
            assert_eq!(rows.own_file(NOTE).unwrap().as_ref(), Some(&attachment));
            assert!(rows.by_path(old).unwrap().is_none());
            assert!(!root.join(old).try_exists().unwrap());
            assert!(fs::read(root.join(&note.path)).unwrap() == bytes);
            assert_eq!(rows.by_path(occupied).unwrap().unwrap().note_id, neighbor);
            assert!(fs::read(root.join(occupied)).unwrap() == outside);
            assert!(fs::read(root.join(loose)).unwrap() == local);
            if title == "Loose" {
                assert!(rows.by_path(loose).unwrap().is_none());
            }
            assert_eq!(files_under(&root.join("Scans")).len(), 3);
            assert!(files_under(&root.join("attachments")).is_empty());
            assert_eq!(
                db.read_blocking(|conn| files::records(conn, NOTE)).unwrap(),
                [files::StoredFile {
                    path: note.path.clone(),
                    attachment_id: Some(attachment.clone()),
                }]
            );
            let vault = Arc::new(DesktopVaultFiles::new(root.clone()));
            let report = backfill(&db, vault).await.unwrap();
            assert!(report.errors.is_empty(), "{report:?}");
            assert!(
                !db.read_blocking(|conn| upload_queue::owner_has_pending(conn, NOTE))
                    .unwrap()
            );
            let refs = db
                .read_blocking(|conn| notes::read_attachment_references(conn, NOTE))
                .unwrap();
            assert_eq!(refs, std::slice::from_ref(&attachment));
        }
        old = expected;
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn peer_rename_preserves_an_unsent_edit_to_the_pdf() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let online_a = a_creates(&a).await;
    let bytes = content(4096, 121);
    let original = a_names(&a, &online_a, &bytes, &mut Vec::new()).await;
    let b = Fresh::new(&server, &[]).await;
    pull_to_head(&b).await;
    b.until_holds(FILE, &bytes).await;
    b.until_recorded().await;

    // Stop the attachment drain, not the sync driver. Backfill must see a real local edit.
    b.attachments.stop();
    let edited = content(8192, 123);
    let root = &b.env.vault;
    let landed = Handle::from_path(root.join(FILE)).unwrap();
    fs::write(root.join(FILE), &edited).unwrap();
    let db = b.core().db_handle();
    let vault = Arc::new(DesktopVaultFiles::new(root.clone()));
    let report = backfill(&db, vault.clone()).await.unwrap();
    assert!(report.errors.is_empty(), "{report:?}");
    let pending = || {
        db.read_blocking(|conn| upload_queue::list_pending(conn, 2))
            .unwrap()
    };
    assert_eq!(report.queued, 1);
    let queued = pending();
    assert_eq!(queued.len(), 1);
    assert_eq!(queued[0].owner_id, NOTE);
    assert_eq!(queued[0].disk_path, FILE);

    edit(&a, NOTE, vec![("title", json!("Receipt"))]).await;
    online_a.pass().await;
    for _ in 0..2 {
        pull_to_head(&b).await;
        let rows = b.core().note_files();
        let note = rows.listed_by_id(NOTE).unwrap().unwrap();
        assert_eq!(note.title, "Receipt");
        assert_eq!(note.path, FILE);
        assert_eq!(rows.own_file(NOTE).unwrap().as_ref(), Some(&original));
        assert_eq!(Handle::from_path(root.join(FILE)).unwrap(), landed);
        assert!(fs::read(root.join(FILE)).unwrap() == edited);
        assert_eq!(files_under(&root.join("Scans")).len(), 1);
        assert_eq!(pending(), queued);
    }

    // Drain B's real queue against the harness server with B's signing identity.
    let signer = Device::new(&server, 1);
    let drain = drain_uploads(
        db.clone(),
        Arc::new(signer.transfer().await),
        vault.clone(),
        signer.clock_id.into(),
        None,
    )
    .await
    .unwrap();
    assert_eq!(drain.uploaded, 1, "{drain:?}");
    assert!(pending().is_empty());
    let uploaded = b.core().note_files().own_file(NOTE).unwrap().unwrap();
    assert_ne!(uploaded, original);

    // Another upload of this owner must not block the deferred move on the next open.
    let other = format!("attachments/{NOTE}/other.pdf");
    fs::create_dir_all(root.join("attachments").join(NOTE)).unwrap();
    fs::write(root.join(&other), content(2048, 125)).unwrap();
    let report = backfill(&db, vault).await.unwrap();
    assert!(report.errors.is_empty(), "{report:?}");
    let unrelated = pending();
    assert_eq!(unrelated.len(), 1);
    assert_eq!(unrelated[0].owner_id, NOTE);
    assert_eq!(unrelated[0].disk_path, other);
    drop(db);
    let mut env = b
        .into_env()
        .restart(|store| Some(NotesIdentity::new(store)));
    env.open();
    env.after_reconcile();
    assert!(env.tier.flush(WAIT));
    let rows = env.core().note_files();
    let receipt = "Scans/Receipt.pdf";
    assert_eq!(rows.by_id(NOTE).unwrap().unwrap().path, receipt);
    assert!(rows.by_path(FILE).unwrap().is_none());
    assert!(!env.vault.join(FILE).try_exists().unwrap());
    assert_eq!(Handle::from_path(env.vault.join(receipt)).unwrap(), landed);
    assert!(fs::read(env.vault.join(receipt)).unwrap() == edited);
    assert_eq!(files_under(&env.vault.join("Scans")).len(), 1);
    let db = env.core().db_handle();
    assert_eq!(
        db.read_blocking(|conn| files::path_of(conn, NOTE, &uploaded))
            .unwrap()
            .as_deref(),
        Some(receipt)
    );
    assert_eq!(rows.own_file(NOTE).unwrap(), Some(uploaded));
    assert_eq!(
        db.read_blocking(|conn| upload_queue::list_pending(conn, 2))
            .unwrap(),
        unrelated
    );
}

/// Red without the fix: once v2 re-points the record of the note's file, v1 (or v2 before it
/// lands) is no longer held, and the pull downloads it into `attachments/pdf-1/`.
#[tokio::test(flavor = "multi_thread")]
async fn a_replacement_leaves_the_notes_folder_empty() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let online_a = a_creates(&a).await;
    let mut references = Vec::new();
    let v1 = content(MIB, 112);
    a_names(&a, &online_a, &v1, &mut references).await;
    let b = Fresh::new(&server, &[]).await;
    b.pass().await;
    b.until_holds(FILE, &v1).await;
    b.until_recorded().await;

    let v2 = content(MIB, 113);
    a_names(&a, &online_a, &v2, &mut references).await;
    b.pass().await;

    b.until_holds(FILE, &v2).await;
    b.until_recorded().await;
    no_folder_copy(&b).await;
}

/// Red without the fix: with auto-download off, the open lists v1 as owed and sends it into
/// `attachments/pdf-1/`.
#[tokio::test(flavor = "multi_thread")]
async fn opening_a_replaced_file_note_asks_only_for_its_file() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let online_a = a_creates(&a).await;
    let mut references = Vec::new();
    a_names(&a, &online_a, &content(MIB, 114), &mut references).await;
    let v2 = content(MIB, 115);
    a_names(&a, &online_a, &v2, &mut references).await;

    let b = Fresh::new(&server, &[]).await;
    b.auto_download(false);
    b.pass().await;
    assert!(b.env.tier.flush(Duration::from_secs(25)));
    let opened = download_note_files(
        &b.core().db_handle(),
        &b.env.vault,
        NOTE,
        false,
        Some(&b.attachments),
    )
    .await;

    assert_eq!(
        opened,
        DownloadNoteFilesResult {
            success: true,
            error: None,
            retry: None,
        }
    );
    assert_eq!(std::fs::read(b.env.vault.join(FILE)).unwrap(), v2);
    assert_eq!(
        files_under(&b.env.vault.join("attachments")),
        Vec::<String>::new(),
        "the open asked for the note's file only"
    );
    b.until_recorded().await;
    assert_eq!(recorded_paths(&b), vec![FILE.to_owned()]);
}
