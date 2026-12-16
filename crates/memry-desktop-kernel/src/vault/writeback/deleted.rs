//! The files of deleted notes, moved to the OS trash as a pulled delete commits (`sync::disk`)
//! and by the open reconcile (the module invariants, "A deleted note's file goes to the OS
//! trash"). Electron removes a note's file when the deletion is pulled (`deleteSyncedVaultFile`
//! of desktop `note-handler.ts:975`); the reconcile catches the files such a removal never
//! reached, and both trash instead of unlinking. A file
//! whose frontmatter does not parse counts as read once its text was taken (#3750): it goes to
//! the trash with its block, which the note never held.

use std::collections::BTreeSet;
use std::path::Path;

use memry_core::domain::note_files::NoteFile;

use super::Pass;
use crate::vault::consumer::{Applied, ChangeSource};
use crate::vault::fs_atomic::RETRY_DELAYS_MS;
use crate::vault::note_file::read_note;

const SCOPE: &str = "vault_writeback";

/// What became of one deleted note's file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Leftover {
    /// In the trash, and the row removed.
    Trashed,
    /// The file was already gone; the row removed.
    Gone,
    /// The file holds bytes the note did not (edited since its row read it, or never taken),
    /// so it stays, with its row. A file whose frontmatter does not parse is not one of them
    /// once its text was taken: it is trashed.
    Kept,
    /// The trash or the row refused; the file and the row stay for the next open.
    Failed(String),
}

impl Pass {
    /// Moves the file of every tombstoned note whose bytes are still those its row read to
    /// the trash through `trash`, and removes the row. A note owed a move is among them only
    /// when the open's crossings left its file its own (`theirs`): a crossing a crash cut short
    /// leaves its record deleted and owed, with its row, and its file is the item the next
    /// crossing makes, not a deleted note's (#4258). Each row holds the rows' lane from its
    /// check to its removal, so no feed reads a file it moves; between rows the lane is free
    /// for the app, and a `stopped` consumer or a closed session ends the run, leaving the
    /// rest for the next open.
    pub fn trash_deleted(
        &self,
        theirs: &BTreeSet<String>,
        trash: &dyn Fn(&Path) -> Result<(), String>,
        stopped: &dyn Fn() -> bool,
    ) -> Vec<(String, Leftover)> {
        self.trash_rows(None, theirs, trash, stopped)
            .into_iter()
            .map(|(row, leftover)| (row.note_id, leftover))
            .collect()
    }

    /// [`Self::trash_deleted`] for the notes a pulled page deleted (`note_ids`), as the page
    /// commits (`sync::disk`, Electron's `deleteSyncedVaultFile` of `note-handler.ts:975`), by
    /// the same rules: a note owed a move keeps its file for the next open. Each row with what
    /// became of its file, for the caller to prune the folders the files left.
    pub(crate) fn trash_pulled_deletes(
        &self,
        note_ids: &BTreeSet<String>,
        trash: &dyn Fn(&Path) -> Result<(), String>,
    ) -> Vec<(NoteFile, Leftover)> {
        self.trash_rows(Some(note_ids), &BTreeSet::new(), trash, &|| false)
    }

    fn trash_rows(
        &self,
        only: Option<&BTreeSet<String>>,
        theirs: &BTreeSet<String>,
        trash: &dyn Fn(&Path) -> Result<(), String>,
        stopped: &dyn Fn() -> bool,
    ) -> Vec<(NoteFile, Leftover)> {
        let listed = match self.vault.note_files().rows_of_deleted_notes() {
            Ok(rows) => rows,
            Err(error) => {
                tracing::error!(
                    scope = SCOPE,
                    "the files of deleted notes could not be listed: {error}"
                );
                return Vec::new();
            }
        };
        let (rows, unsettled): (Vec<_>, Vec<_>) = listed
            .into_iter()
            .filter(|(row, _)| only.is_none_or(|ids| ids.contains(&row.note_id)))
            .partition(|(row, owed)| !owed || theirs.contains(&row.note_id));
        if !unsettled.is_empty() {
            let note_ids: Vec<&str> = unsettled
                .iter()
                .map(|(row, _)| row.note_id.as_str())
                .collect();
            tracing::warn!(
                scope = SCOPE,
                count = unsettled.len(),
                ?note_ids,
                "files of deleted notes owed a move the open did not settle stay, for a later open"
            );
        }
        let mut done = Vec::with_capacity(rows.len());
        let mut refused = 0;
        for (row, _) in rows {
            if stopped() {
                break;
            }
            let lane = (self.rows).lane_owed(self.session, "the deleted notes' files", stopped);
            let Ok(mut lane) = lane else {
                break;
            };
            // Read under the lane: a row moved or removed since the list is not this one.
            match lane.files().by_id(&row.note_id) {
                Ok(Some(now)) if now == row => {}
                _ => continue,
            }
            let leftover = match read_note(&self.root, &row.path) {
                Ok(None) => Leftover::Gone,
                Ok(Some(file)) if row.content_hash.as_deref() == Some(file.hash.as_str()) => {
                    self.echo.will_remove(&row.path);
                    match trash(&self.root.join(&row.path)) {
                        Ok(()) => Leftover::Trashed,
                        Err(error) => {
                            // Still there: a later removal of it is an outside one.
                            self.echo.cancel_removal(&row.path);
                            refused += 1;
                            Leftover::Failed(format!("the trash refused it: {error}"))
                        }
                    }
                }
                Ok(Some(_)) => Leftover::Kept,
                Err(error) => Leftover::Failed(format!("the file could not be read: {error}")),
            };
            let leftover = match leftover {
                Leftover::Trashed | Leftover::Gone => match lane.remove(&row.note_id) {
                    Ok(()) => {
                        lane.publish(Applied::Removed {
                            note_id: row.note_id.clone(),
                            path: row.path.clone(),
                            source: ChangeSource::App,
                        });
                        leftover
                    }
                    Err(error) => Leftover::Failed(format!("the row was not removed: {error}")),
                },
                other => other,
            };
            match &leftover {
                Leftover::Trashed | Leftover::Gone => {
                    tracing::info!(
                        scope = SCOPE,
                        note_id = row.note_id,
                        ?leftover,
                        "a deleted note's file"
                    );
                }
                // A file the document never took (one whose row holds no hash) is kept on every
                // open: that is no news.
                Leftover::Kept if row.content_hash.is_none() => tracing::debug!(
                    scope = SCOPE,
                    note_id = row.note_id,
                    "a deleted note's file was never read into it, so it stays"
                ),
                Leftover::Kept => tracing::warn!(
                    scope = SCOPE,
                    note_id = row.note_id,
                    "a deleted note's file was edited since it was read, so it stays"
                ),
                Leftover::Failed(reason) => tracing::error!(
                    scope = SCOPE,
                    note_id = row.note_id,
                    "a deleted note's file stays for the next open: {reason}"
                ),
            }
            done.push((row, leftover));
        }
        // Each refusal waited out the OS trash's retries under the rows' lane, and does again on
        // every open while the trash refuses it: one line per reconcile says what that cost.
        if refused > 0 {
            tracing::warn!(
                scope = SCOPE,
                count = refused,
                attempts_each = RETRY_DELAYS_MS.len() + 1,
                "the trash refused files of deleted notes after its retries; they stay for the \
                 next open"
            );
        }
        done
    }
}
