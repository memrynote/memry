//! Folders removed outside the app while the vault is open (`handleDirUnlink`,
//! `vault/watcher.ts:984-1008`). A removed path that was no note's file waits
//! [`DIR_UNLINK_SETTLE`], so a remove-and-recreate (an editor's atomic swap) keeps its records,
//! and is reported only when it is still gone and the vault is there. The OS event kind is not
//! read: a folder moved to the trash or out of the vault arrives as a rename, not as a folder
//! removal, and the watcher does not read `data.db`, so the consumer decides whether the path
//! was a folder. A folder that showed up is reported by `Reconciler::dir_appeared`.

use std::time::{Duration, Instant};

use super::event::VaultEvent;
use super::gone::{is_gone_from_disk, is_vault_reachable};
use super::reconcile::Reconciler;
use super::rename::observed;
use crate::vault::layout::CANVAS_DIR;

/// `DIR_UNLINK_SETTLE_MS` (`vault/watcher.ts:129`).
pub const DIR_UNLINK_SETTLE: Duration = Duration::from_millis(1000);

impl Reconciler {
    /// Opens the settle window of a removed path that was no file the watcher knows of. The
    /// canvas folder and what is in it are the canvas service's, and the tree lists none of it.
    pub(super) fn track_folder_gone(&mut self, rel: &str, now: Instant) {
        if rel.split('/').next() == Some(CANVAS_DIR) {
            return;
        }
        let due = observed(now) + DIR_UNLINK_SETTLE;
        self.folders_gone.retain(|(path, _)| path != rel);
        self.folders_gone.push((rel.to_owned(), due));
    }

    /// Reports each removed path whose window is over and that is still gone.
    pub(super) fn settle_folders_gone(&mut self, now: Instant) {
        if self.folders_gone.iter().all(|(_, due)| *due > now) {
            return;
        }
        if !is_vault_reachable(&self.root) {
            self.go_away();
            return;
        }
        let (due, waiting): (Vec<_>, Vec<_>) = std::mem::take(&mut self.folders_gone)
            .into_iter()
            .partition(|(_, due)| *due <= now);
        self.folders_gone = waiting;
        for (path, _) in due {
            if is_gone_from_disk(&self.root.join(&path)) {
                self.emit(VaultEvent::FolderGone { path });
            }
        }
    }
}
