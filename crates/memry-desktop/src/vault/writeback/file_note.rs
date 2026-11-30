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
//! - **Who asks.** The write-back pass the pull schedules, and the attachment sync right before
//!   it asks for the note's own file ([`Pass::place_file_note`]), which the pull tells before the
//!   pass runs. Under the rows' lane, and not before the open walk ends: a file on disk may be
//!   the note's and have no row yet.

use super::{Keep, Outcome, Pass};
use crate::notes::create::free_path;
use crate::notes::error::NotesError;
use crate::vault::consumer::rows::{Lane, RowStat};
use crate::vault::consumer::{Applied, ChangeSource};
use crate::vault::file_types::{FileType, extension_for};

const SCOPE: &str = "vault_writeback";

impl Pass {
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
        self.forget_pulled(note_id);
        lane.publish(Applied::Added {
            note_id: note_id.to_owned(),
            path: rel,
            created: true,
            source: ChangeSource::App,
        });
        Outcome::Kept(Keep::NotMarkdown)
    }
}
