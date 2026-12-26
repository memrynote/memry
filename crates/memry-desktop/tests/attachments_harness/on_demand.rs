//! With attachment auto-download off, a pulled note's files stay on the server until the note is
//! opened, and opening it downloads them ahead of the background ones
//! (`sync:download-note-files`, `ipc/sync-attachment-handlers.ts:566-591`, #5616). Device B is
//! the fresh desktop vault of `fresh.rs`, wired as `account::vault_sync` wires it.
//!
//! | Test                                                      | Electron                          |
//! | --------------------------------------------------------- | --------------------------------- |
//! | opening a PDF note downloads its file                     | `owedNoteDownloads`, binary note  |
//! | opening a note downloads the attachment it embeds          | `owedNoteDownloads`, embeds       |

use std::path::Path;
use std::time::Duration;

use memry_core::domain::notes;
use memry_desktop::sync::attachments::{DownloadNoteFilesResult, download_note_files};
use serde_json::json;

use super::fresh::{FILE, Fresh, a_creates_a_pdf_note};
use super::replace::{NOTE, edit, online, upload};
use super::{Device, MIB, Server, content};

const EMBEDS: &str = "embeds-1";

fn landed() -> DownloadNoteFilesResult {
    DownloadNoteFilesResult {
        success: true,
        error: None,
        retry: None,
    }
}

/// B opens `note`, as the note page does.
async fn open(b: &Fresh, note: &str) -> DownloadNoteFilesResult {
    download_note_files(
        &b.core().db_handle(),
        &b.env.vault,
        note,
        false,
        Some(&b.attachments),
    )
    .await
}

/// B with background downloads off, after a pass that pulled what A pushed.
async fn b_pulls_with_auto_download_off(server: &Server) -> Fresh {
    let b = Fresh::new(server, &[]).await;
    b.auto_download(false);
    b.pass().await;
    assert!(b.env.tier.flush(Duration::from_secs(25)));
    b
}

/// Red without the on-demand download: the pull leaves the file on the server, and opening the
/// note asks for nothing.
#[tokio::test(flavor = "multi_thread")]
async fn opening_a_pdf_note_downloads_its_file() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(MIB, 97);
    a_creates_a_pdf_note(&a, &bytes).await;

    let b = b_pulls_with_auto_download_off(&server).await;
    assert!(!b.env.vault.join(FILE).exists(), "off means off");

    assert_eq!(open(&b, NOTE).await, landed());
    assert_eq!(std::fs::read(b.env.vault.join(FILE)).unwrap(), bytes);
    b.until_recorded().await;
    // Nothing is owed now: a second open asks for nothing.
    assert_eq!(open(&b, NOTE).await, landed());
}

/// Red without the on-demand download: the embedded file never reaches B's note folder.
#[tokio::test(flavor = "multi_thread")]
async fn opening_a_note_downloads_the_attachment_it_embeds() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    let bytes = content(64 * 1024, 98);
    let online_a = online(&a).await;
    let id = upload(&a, "upload/photo.png", &bytes).await;
    let clock = a.clock_id.clone();
    a.db.call(move |conn| {
        let note = notes::NewNote {
            id: EMBEDS,
            title: "Photo",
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
    edit(&a, EMBEDS, vec![("attachmentReferences", json!([id]))]).await;
    online_a.pass().await;

    let b = b_pulls_with_auto_download_off(&server).await;
    let folder = b.env.vault.join("attachments").join(EMBEDS);
    assert!(files_in(&folder).is_empty(), "off means off");

    assert_eq!(open(&b, EMBEDS).await, landed());
    let held = files_in(&folder);
    assert_eq!(
        held.len(),
        1,
        "one file landed in the note's folder: {held:?}"
    );
    assert_eq!(std::fs::read(&held[0]).unwrap(), bytes);
}

fn files_in(dir: &Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .map(|entries| entries.map(|entry| entry.unwrap().path()).collect())
        .unwrap_or_default()
}
