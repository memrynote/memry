//! The row of a pulled file note (a PDF, an image) that no row names (#6139). Electron's pull
//! names the file and indexes it before it asks for the download (`note-handler.ts:734-777`:
//! `generateFilePath`, `generateUniquePathSync`, `syncFileToCache` with size 0), so the download
//! of the note's own file has a path to land on. Without the row the download has no target and
//! a fresh device never receives the note's file.
//!
//! - **Where.** As a markdown note's first file ([`super::unfiled`]): its folder, else the vault
//!   root, under the first name no row holds and nothing on disk stands at, with the extension
//!   of its MIME type, else its type's ([`extension_for`]).
//! - **No byte is written here.** The attachment download writes the file, and its landing never
//!   writes over a file it did not see (`sync::attachments::own_file`).
//! - **The download is owed before the row is put** (`download_failures::owe`, due now). The
//!   pull's own request finds no file when the row comes later (the open walk had not ended), and
//!   the download re-drive asks for it once the row names the file, after a restart too. A quit
//!   before the row keeps the pull mark, whose next pass names it and owes it again.
//! - **Not in the attachment store.** A file note there is one an older Windows build made of an
//!   attachment file (#5607); Electron declines its record (`note-handler.ts:250-260`), and it
//!   gets no row and no copy of its file here.
//! - **Who asks.** The write-back pass the pull schedules, and the attachment sync right before
//!   it asks for the note's own file ([`Pass::place_file_note`]), which the pull tells before the
//!   pass runs. Under the rows' lane, and not before the open walk ends: a file on disk may be
//!   the note's and have no row yet.

use memry_core::domain::note_files::NoteFile;
use memry_core::domain::note_files::attachment_store::is_attachment_store_row;
use memry_core::domain::note_pulled_marks::PulledMark;
use memry_core::domain::notes::app_move;
use memry_core::sync::attachments::store::{download_failures, files, upload_queue};

use super::{Keep, Outcome, Pass};
use crate::notes::create::free_path;
use crate::notes::error::NotesError;
use crate::vault::consumer::rows::{Lane, RowStat, now_ms};
use crate::vault::consumer::{Applied, ChangeSource};
use crate::vault::file_types::{FileType, extension_for};
use crate::vault::layout::ATTACHMENTS_DIR;
use crate::vault::paths::open_vault_file;

const SCOPE: &str = "vault_writeback";

impl Pass {
    /// A title-only pull moves a landed binary without rewriting its bytes. An upload
    /// still owns its path: leave the pull marked for the next pass or open.
    pub(super) fn place_landed_file(
        &self,
        lane: &mut Lane<'_>,
        row: &NoteFile,
        held: Option<&PulledMark>,
    ) -> Outcome {
        let id = row.note_id.as_str();
        let old = row.path.as_str();
        let kept = Outcome::Kept(Keep::NotMarkdown);
        let Some(mark) = held else {
            return kept;
        };
        let Some(before) = mark.title_before.as_deref() else {
            self.forget_pulled(id, held);
            return kept;
        };
        if FileType::of_stored(&row.file_type).is_none()
            || is_attachment_store_row(&row.file_type, old)
        {
            self.forget_pulled(id, held);
            return kept;
        }
        let title = match self.vault.write_back().title(id) {
            Ok(Some(title)) if title != before => title,
            Ok(_) => {
                self.forget_pulled(id, held);
                return kept;
            }
            Err(error) => return Outcome::Failed(format!("file note title: {error}")),
        };
        let metadata = match open_vault_file(&self.root, old) {
            Ok(Some(file)) => match file.metadata() {
                Ok(metadata) => metadata,
                Err(error) => return Outcome::Failed(format!("file note metadata: {error}")),
            },
            Ok(None) => return Outcome::Kept(Keep::NoFile),
            Err(error) => return Outcome::Failed(format!("file note open: {error}")),
        };
        let folder = old.rsplit_once('/').map_or("", |(folder, _)| folder);
        let ready = self.vault.db_handle().call_blocking(|conn| {
            let Some(attachment) = app_move::landed_attachment(conn, id, old, &title)? else {
                return Ok(None);
            };
            let ready = !upload_queue::has_pending(conn, id, old)?
                && !upload_queue::has_pending(conn, id, &self.root.join(old).to_string_lossy())?
                && files::holds_recorded(conn, id, old, Some(&metadata))? == Some(true);
            Ok(ready.then_some(attachment))
        });
        let attachment = match ready {
            Ok(None) => return Outcome::Kept(Keep::FileAhead),
            Err(error) => return Outcome::Failed(format!("file note placement: {error}")),
            Ok(Some(attachment)) => attachment,
        };
        let pulled = app_move::PulledFile {
            title: &title,
            attachment: &attachment,
            pulls: mark.pulls,
        };
        match self.place(lane, row, folder, None, Some(pulled)) {
            // A committed move already settled its mark. A new pull can restart at one.
            Ok(Some(_)) => {}
            Ok(None) => self.forget_pulled(id, held),
            Err(why) => return Outcome::Failed(why),
        }
        kept
    }

    /// Records the row of the pulled file note `note_id` when none names it, for the attachment
    /// sync before it asks for the note's own file.
    pub(crate) fn place_file_note(&self, note_id: &str) {
        let mut lane = match self.rows.lane_of(self.session) {
            Ok(lane) => lane,
            Err(error) => {
                tracing::warn!(scope = SCOPE, note_id, %error, "a file note's row waits for its pass");
                return;
            }
        };
        if !self.rows.walked(&self.vault) {
            return;
        }
        let outcome = match lane.files().by_id(note_id) {
            Ok(Some(_)) => return,
            Ok(None) => self.file_note_row(&mut lane, note_id),
            Err(error) => Outcome::Failed(format!("note_files: {error}")),
        };
        if let Outcome::Failed(reason) | Outcome::Broken(reason) = outcome {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                "a file note's row was not recorded: {reason}"
            );
        }
    }

    /// Names the file of `note_id`, a live file note no row names, and records its row.
    pub(super) fn file_note_row(&self, lane: &mut Lane<'_>, note_id: &str) -> Outcome {
        let held = match self.held_mark(note_id) {
            Ok(held) => held,
            Err(why) => return Outcome::Failed(why),
        };
        let unfiled = match self.vault.note_files().unfiled_file(note_id) {
            Ok(Some(unfiled)) => unfiled,
            Ok(None) => return Outcome::Kept(Keep::NoRow),
            Err(error) => return Outcome::Failed(format!("the unfiled file note: {error}")),
        };
        // A type a newer build wrote: no extension to name its file with.
        let Some(file_type) =
            FileType::of_stored(&unfiled.file_type).filter(|kind| *kind != FileType::Markdown)
        else {
            return Outcome::Kept(Keep::NoRow);
        };
        let extension = extension_for(file_type, unfiled.mime_type.as_deref());
        let root = self.root.as_path();
        let folder = unfiled
            .folder_path
            .as_deref()
            .filter(|folder| !folder.is_empty());
        // `isInAttachmentStore` of the record's folder.
        let in_store = folder
            .map(|folder| folder.replace('\\', "/"))
            .is_some_and(|folder| {
                folder == ATTACHMENTS_DIR || folder.starts_with(&format!("{ATTACHMENTS_DIR}/"))
            });
        if in_store {
            self.forget_pulled(note_id, held.as_ref());
            return Outcome::Kept(Keep::NoRow);
        }
        let rel = match free_path(lane, root, root, &unfiled.title, extension, folder) {
            Ok(rel) => rel,
            Err(error) => {
                let reason = format!("no path for the file note: {error}");
                return match error {
                    NotesError::Io(_) => Outcome::Failed(reason),
                    _ => Outcome::Broken(reason),
                };
            }
        };
        if let Some(attachment_id) = unfiled.attachment_id {
            let owed = self.vault.db_handle().call_blocking(move |conn| {
                download_failures::owe(conn, note_id, &attachment_id, now_ms())
            });
            if let Err(error) = owed {
                return Outcome::Failed(format!("the file note's download: {error}"));
            }
        }
        let stat = RowStat {
            file_type,
            size: 0,
            content_hash: None,
            file_hash: None,
        };
        if let Err(error) = lane.put(note_id, &rel, stat) {
            return Outcome::Failed(format!("the file note's row: {error}"));
        }
        // The row takes the record's place: no pass is owed it.
        self.forget_pulled(note_id, held.as_ref());
        lane.publish(Applied::Added {
            note_id: note_id.to_owned(),
            path: rel,
            created: true,
            source: ChangeSource::App,
        });
        Outcome::Kept(Keep::NotMarkdown)
    }
}
