//! A locked note's file the watcher reports changed or removed: the lock answers first
//! ([`Locks::restore`]), so its outside change reaches neither the document nor the record. Any
//! file a lock covers that the watcher saw land from outside is made read-only again.

use super::super::Applied;
use super::super::rows::Lane;
use super::{Applier, SCOPE, Step};
use crate::locks::Locks;
use crate::vault::note_file::{NoteFile, read_note_lossy};
use crate::vault::watch::VaultEvent;

impl Applier {
    /// A file added, moved in or changed outside the app: read-only when a lock covers it, as
    /// Electron's watcher makes every add and change it did not cause (`protectLockedFile`).
    /// Under the rows' lane, as a lock change is, so a lock lifted meanwhile never leaves it
    /// read-only (#5910). The app's own writes are no such file: the watcher's echo guard drops
    /// them, and one it reports anyway went through [`Locks::write_through`], which left the
    /// file read-only with its record, so this changes nothing. Nor does it for a file already
    /// read-only, so the watcher's sight of the mode change ends here.
    pub(super) fn protected(&self, path: &str) {
        Locks::new(&self.root, &self.vault).protect_if_locked(path);
    }

    /// `Some` when the file is the lock's to answer: its locked text is back (`Done`), or that
    /// failed after its version was kept (`Retry`; a removal waits for the next open's rescan).
    /// `None` when it goes on as any file's.
    pub(super) fn restored(
        &self,
        lane: &Lane<'_>,
        note_id: &str,
        path: &str,
        changed: Option<&NoteFile>,
    ) -> Option<Step> {
        match Locks::new(&self.root, &self.vault).restore(note_id, path, changed) {
            Ok(Some(replaced)) => {
                let restored = Applied::LockRestored {
                    note_id: note_id.to_owned(),
                    path: path.to_owned(),
                };
                replaced.keep_late_writes(&self.vault, &self.rows, note_id, restored.clone());
                lane.publish(restored);
                Some(Step::Done)
            }
            Ok(None) => None,
            Err(error) => {
                tracing::error!(
                    scope = SCOPE,
                    note_id,
                    "a locked note's outside change was not put back: {error}"
                );
                Some(Step::Retry(path.to_owned()))
            }
        }
    }

    /// [`Self::restored`] for a locked note's file this build cannot read as text: one that is
    /// not UTF-8 is kept as the text Electron reads it as, then the locked text is written
    /// back. One past the read cap is left as it is: no version could hold it, and writing over
    /// it would lose it.
    pub(super) fn restored_unreadable(
        &self,
        lane: &Lane<'_>,
        note_id: &str,
        path: &str,
    ) -> Option<Step> {
        match self.vault.locks().is_note_locked(note_id, Some(path)) {
            Ok(true) => {}
            Ok(false) => return None,
            Err(error) => {
                tracing::error!(scope = SCOPE, note_id, "the lock was not read: {error}");
                return None;
            }
        }
        match read_note_lossy(&self.root, path) {
            Ok(Some(file)) => self.restored(lane, note_id, path, Some(&file)),
            Ok(None) => None,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "a locked note's file that cannot be read stays as it is: {error}"
                );
                None
            }
        }
    }
}

/// The file a watcher's fact says appeared outside the app: added, moved in, of a type the vault
/// does not index, or in a note's attachments folder. A change of a note's file is
/// `watched_change`'s, which lets go of the lane to wait for typing.
pub(super) fn outside_file(event: &VaultEvent) -> Option<String> {
    match event {
        VaultEvent::Added { path, .. }
        | VaultEvent::Unsupported { path }
        | VaultEvent::AttachmentFound { path }
        | VaultEvent::Renamed { new_path: path, .. } => Some(path.clone()),
        _ => None,
    }
}
