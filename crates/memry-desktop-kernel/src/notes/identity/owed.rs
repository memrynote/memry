use std::path::Path;
use std::sync::PoisonError;

use memry_core::api::notes_write::NotesWriter;
use memry_core::domain::notes::identity::Moved;

use super::{NotesIdentity, SCOPE, place};
use crate::notes::owed_moves::keeps_kind;
use crate::vault::journal_format::JournalDays;

impl NotesIdentity {
    /// A move was owed: the next ask settles the vault's owed moves again.
    pub(super) fn unsettle(&self, root: &Path) {
        self.settled
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .remove(root);
    }

    /// Applies the owed moves that keep what their file is (a crossing is the consumer's,
    /// [`crate::vault::consumer::identity::NoteIdentity::settle_crossings`]), but `skip`'s (whose
    /// move the caller is about to apply): once per open, at the open or at the first ask after it
    /// that reads the vault config, and again after a move is owed. A failure is logged and does
    /// not fail the ask it came with: the next open tries again.
    pub(super) fn settle_owed(
        &self,
        root: &Path,
        writer: &NotesWriter,
        journal: &JournalDays,
        skip: Option<&str>,
    ) {
        let first = self
            .settled
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(root.to_path_buf());
        if !first {
            return;
        }
        let owed = match writer.owed_places() {
            Ok(owed) => owed,
            Err(error) => {
                return tracing::error!(scope = SCOPE, "the owed moves could not be read: {error}");
            }
        };
        for owed in owed {
            if skip == Some(owed.note_id.as_str()) {
                continue;
            }
            match keeps_kind(journal, writer, &owed.note_id, &owed.path) {
                Ok(true) => {}
                Ok(false) => continue,
                Err(error) => {
                    tracing::error!(
                        scope = SCOPE,
                        note_id = owed.note_id,
                        "an owed move's record could not be read: {error}"
                    );
                    continue;
                }
            }
            // From the row's path: the record still says the owed one, and owing dropped the
            // note's slot there, so a slot at it now is another file's.
            let (folder_path, title) = place(&owed.path);
            let moved = Moved {
                old_path: &owed.path,
                new_path: &owed.path,
                title,
                folder_path,
            };
            if let Err(error) = writer.file_moved(&owed.note_id, moved) {
                tracing::error!(
                    scope = SCOPE,
                    note_id = owed.note_id,
                    "an owed move did not reach its note: {error}"
                );
            }
        }
    }
}
