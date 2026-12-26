//! A landed download reaches the file text runner (#3517 B1), against the real Worker: the note
//! was indexed before its file existed, so the download tells the runner to compare the note's
//! files again (`fileTextNoteChanged`, `sync-attachment-handlers.ts:944-946`).
//!
//! | Test                                                    | Electron                       |
//! | ------------------------------------------------------- | ------------------------------ |
//! | a downloaded PDF's text is read and found under its note | `fileTextNoteChanged(noteId)` |

use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use memry_desktop::services::file_text::{PdfPages, PdfReader};
use memry_desktop::sync::attachments::AttachmentSync;
use memry_desktop::sync::attachments::vault_files::DesktopVaultFiles;

use super::file_text_env::{Ft, ft_with};
use super::service::{Network, wanted};
use super::{Device, Server};

const TEXT: &str = "Quarterly zeppelin figures";

/// Every PDF holds one page of [`TEXT`].
struct OnePage;

impl PdfReader for OnePage {
    fn open(&self, _: &Path) -> Result<Box<dyn PdfPages + '_>, String> {
        Ok(Box::new(OnePage))
    }

    fn release(&self) {}
}

impl PdfPages for OnePage {
    fn page_count(&self) -> u32 {
        1
    }

    fn page_text(&self, _: u32) -> Result<String, String> {
        Ok(TEXT.to_owned())
    }

    fn render_page(&self, _: u32, _: u32) -> Result<Vec<u8>, String> {
        Err("no page has to be rendered".to_owned())
    }

    fn close(self: Box<Self>) -> Result<(), String> {
        Ok(())
    }
}

/// Polls until the note's search row matches `word`.
async fn until_found(b: &Ft<OnePage>, word: &str, note_id: &str) {
    for _ in 0..600 {
        if b.found(word) == [note_id] {
            return;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!(
        "{word} never reached the note's search row: {:?}",
        b.text(note_id)
    );
}

/// B holds a note that embeds `doc.pdf` before the file exists, and its runner has compared
/// every file. A's upload of the file lands in the note's folder through B's attachment drivers,
/// wired to the file text service as `shell::account_sync` wires them, and the PDF's text
/// reaches the note's search row. Red without the hook: the runner owes no comparison once the
/// note is indexed, and the file is read only at the next full rescan.
#[tokio::test(flavor = "multi_thread")]
async fn a_downloaded_pdfs_text_is_read_and_found_under_its_note() {
    let server = Server::start();
    let a = Device::new(&server, 0);
    a.write("upload/doc.pdf", b"%PDF-1.4 one page");
    let id = a.upload("upload/doc.pdf", &[]).await.expect("the upload");

    let mut b = ft_with(&[], Arc::new(OnePage));
    let note = b.write_note("Paper.md", "# Paper\n");
    b.write_note(
        "Paper.md",
        &format!("# Paper\n\n![doc](attachments/{note}/doc.pdf)\n"),
    );
    b.scanned();
    assert_eq!(b.text(&note), "", "no file is there to read yet");

    // B's account on the server; its vault is the one `b` opened.
    let account = Device::new(&server, 1);
    let file_text = Arc::clone(&b.file_text);
    let auto = Arc::new(AtomicBool::new(true));
    let sync = AttachmentSync::new(
        b.e.core().db_handle(),
        Arc::new(DesktopVaultFiles::new(b.e.vault.clone())),
        Arc::new(move || auto.load(Ordering::SeqCst)),
        Arc::new(move |event| file_text.sync_event(event)),
        &Network::default(),
        tokio::runtime::Handle::current(),
    );
    sync.start(
        account.transfer().await,
        &account.clock_id,
        Arc::clone(&account.session),
        None,
    );
    sync.observer()
        .attachment_download_needed(&wanted(&note, &id));

    let landed = b.e.vault.join(format!("attachments/{note}/doc.pdf"));
    for _ in 0..600 {
        if landed.is_file() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(landed.is_file(), "the download landed in the note's folder");
    until_found(&b, "zeppelin", &note).await;
    assert!(b.text(&note).contains(TEXT));
}
