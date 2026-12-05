//! A file note's own uploads are among its references (`record_own_file`), and none of them is
//! downloaded into `attachments/<noteId>/`: the note's file is its only file, as Electron's
//! binary pull lands it (`note-handler.ts:309-425,734-797`) and `owedNoteDownloads` lists it
//! (#3535 RCA-FILENOTE-DUP-COPY). Device A pushes as a Tauri build does; device B is the fresh
//! desktop vault of `fresh.rs`.
//!
//! | Test                                                      | Electron                    |
//! | --------------------------------------------------------- | --------------------------- |
//! | a file note pulled on a fresh device lands one file        | `note-handler.ts:734-797`   |
//! | a replacement leaves the note's folder empty               | `note-handler.ts:309-425`   |
//! | opening a replaced file note asks only for its file        | `owedNoteDownloads`         |

use std::time::Duration;

use memry_core::domain::notes;
use memry_core::sync::attachments::store::files;
use memry_desktop::sync::attachments::{DownloadNoteFilesResult, download_note_files};
use serde_json::json;

use super::fresh::{FILE, Fresh, files_under};
use super::replace::{NOTE, Online, edit, online, upload};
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
