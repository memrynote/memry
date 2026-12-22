//! A removed file's note goes after its record, unless a lock keeps it or the identity decides
//! the file did not hold the whole note. Split from `apply.rs` for the line ceiling.

use super::super::identity::Removal;
use super::super::rows::Lane;
use super::super::{Applied, ChangeSource};
use super::{Applier, SCOPE};

impl Applier {
    /// The record goes first; the row only once the identity deleted it. Returns `true` when the
    /// note was deleted and its row removed.
    pub(super) fn removed(&self, lane: &mut Lane<'_>, note_id: &str, path: &str) -> bool {
        match lane.files().by_id(note_id) {
            Ok(Some(_)) => {}
            Ok(None) => return false,
            Err(error) => {
                tracing::error!(
                    scope = SCOPE,
                    note_id,
                    "note_files could not be read: {error}"
                );
                return false;
            }
        }
        // A locked note's file comes back instead of a delete that would reach every device.
        if self.restored(lane, note_id, path, None).is_some() {
            return false;
        }
        // Before the note goes, so a crash before its whiteboards follow is resumed (#6703).
        if let Some(hook) = &self.canvas.note_deleting {
            hook(note_id);
        }
        match self.identity.on_removed(&self.ctx(), note_id, path) {
            Ok(Removal::Deleted) => {}
            Ok(Removal::Kept) => {
                // The row stays, naming a file that is gone: it names no text any more, so a
                // file that shows up at its path later is not taken for this note's.
                if let Err(error) = lane.forget_hash(note_id) {
                    tracing::error!(
                        scope = SCOPE,
                        note_id,
                        "a kept note's row kept its hash: {error}"
                    );
                }
                return false;
            }
            Err(error) => {
                // The row stays; the next open's rescan reports the removal again.
                tracing::error!(
                    scope = SCOPE,
                    note_id,
                    "a removed file's note was not deleted: {error}"
                );
                return false;
            }
        }
        if let Err(error) = lane.remove(note_id) {
            tracing::error!(scope = SCOPE, note_id, "the row was not removed: {error}");
            return false;
        }
        lane.publish(Applied::Removed {
            note_id: note_id.to_owned(),
            path: path.to_owned(),
            source: ChangeSource::Watcher,
        });
        self.report_removed(path);
        true
    }
}
