//! Pulled changes to the open vault's disk (#3534 L5): the write-back and lock observer of the
//! sync driver, registered for the vault the supervisor syncs.
//!
//! - **Bodies.** Every note or journal day whose record or body a committed page changed is
//!   scheduled for the write-back ([`VaultTier::schedule`], Step 12's contract
//!   3534#6469737347). The write-back's own rules decide what reaches the file: a file changed
//!   outside the app since its last read is kept, and a file it replaces is kept as a version
//!   first. A crash before the schedule loses nothing: the next open's reconcile writes every
//!   file left behind its body.
//! - **Pulled place.** Each pulled note or day is marked in `data.db` before its schedule
//!   ([`NoteFiles::mark_pulled`], migration 46): its pass gives the file the record's place and
//!   frontmatter, and the next open's reconcile schedules every mark a quit left.
//! - **Owed files.** When the pass's body step settled its debts (`bodies_settled`), every owed
//!   file is taken ([`VaultTier::take_owed_file`]), which schedules its write-back. Not on
//!   `bodies_applied`: the core tells that one before the pulled document's debt settles, so the
//!   take would still find the body owed. The same settle schedules again every note whose
//!   write-back kept its file for a body not pulled yet and no longer owed
//!   ([`VaultTier::schedule_body_waits`]): a body can settle with no `bodies_applied` of its own.
//! - **Deletes.** A pulled note or day delete moves its file to the trash and removes its row
//!   as the page commits ([`VaultTier::trash_pulled_deletes`], Electron's `deleteSyncedVaultFile`
//!   of `note-handler.ts:975`), by the open reconcile's rules: a file edited since its row read
//!   it stays. Then each folder a pulled `folder_config` delete names, and each folder a trashed
//!   file left, goes to the shell's prune ([`FolderPrune`], `scheduleDeletedFolderPrune` of
//!   `note-handler.ts:979`), which removes it once it holds nothing worth keeping.
//! - **Locks.** A pulled `vault_lock` record brings the disk in line with the locks
//!   ([`Locks::reconcile`], Electron's `onRemoteVaultLockApplied`), under the rows' lane, as a
//!   lock change of this device is ([`crate::locks::set`]): the write-back holds the lane from
//!   its lock check through its write, and the consumer through an attachment's protect, so a
//!   pulled lock or unlock never lands between a lock check and its chmod (#5924). The lane
//!   never waits on a pass: nothing that holds it awaits the pass gate. The reconcile takes no
//!   editor lock.
//!
//! Every call runs on the driver's blocking pool after its page committed, under the pass gate;
//! nothing here awaits a pass.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;

use memry_core::api::vault::Vault;
use memry_core::sync::driver::{AppliedOutcome, AppliedRecord, ApplyObserver};

#[cfg(doc)]
use memry_core::api::note_files::NoteFiles;

use crate::locks::Locks;
use crate::vault::consumer::VaultTier;
use crate::vault::trash::move_to_trash;

const SCOPE: &str = "sync_disk";

/// The record types whose files the write-back writes.
const FILE_TYPES: [&str; 2] = ["note", "journal"];
const LOCK_TYPE: &str = "vault_lock";
const FOLDER_TYPE: &str = "folder_config";

/// A folder a pulled delete may have left with nothing worth keeping, for the shell to prune
/// once the page committed (`folder_sync` of the Tauri shell).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FolderPrune {
    /// A pulled `folder_config` delete of the folder at this path.
    Deleted(String),
    /// A pulled note delete moved its file out of this folder.
    Left(String),
}

/// Told each [`FolderPrune`] of a committed page; it must not wait for the prune, which waits
/// for the folder to be left alone.
pub type FolderPruneHook = Arc<dyn Fn(FolderPrune) + Send + Sync>;

/// The disk side of one synced vault.
pub struct DiskObserver {
    tier: Arc<VaultTier>,
    root: PathBuf,
    vault: Arc<Vault>,
    on_folders: Option<FolderPruneHook>,
}

impl DiskObserver {
    pub fn new(tier: Arc<VaultTier>, root: PathBuf, vault: Arc<Vault>) -> Self {
        Self {
            tier,
            root,
            vault,
            on_folders: None,
        }
    }

    /// Tells `hook` the folders each page's deletes may have emptied.
    pub fn with_folders(mut self, hook: FolderPruneHook) -> Self {
        self.on_folders = Some(hook);
        self
    }

    /// The pulled deletes of `applied` on disk: the files of deleted notes and days to the trash,
    /// then each folder they or a deleted `folder_config` may have emptied to the prune hook.
    fn apply_deletes(&self, applied: &[&AppliedRecord]) {
        let deleted = |types: &[&str]| -> BTreeSet<String> {
            (applied.iter())
                .filter(|record| record.outcome == AppliedOutcome::Deleted)
                .filter(|record| types.contains(&record.item_type.as_str()))
                .map(|record| record.item_id.clone())
                .collect()
        };
        let notes = deleted(&FILE_TYPES);
        let left = if notes.is_empty() {
            BTreeSet::new()
        } else {
            (self.tier).trash_pulled_deletes(&self.vault, &notes, &move_to_trash)
        };
        let Some(hook) = &self.on_folders else {
            return;
        };
        let folders = deleted(&[FOLDER_TYPE]);
        for path in &folders {
            hook(FolderPrune::Deleted(path.clone()));
        }
        for path in left.difference(&folders) {
            hook(FolderPrune::Left(path.clone()));
        }
    }
}

impl DiskObserver {
    /// [`Locks::reconcile`] under the rows' lane of the open vault. With no rows session for this
    /// vault (its watcher did not start, or it is closing) no write of the lane runs on it, and
    /// the reconcile runs alone, as it did before the lane.
    fn reconcile_locks(&self) {
        let rows = self.tier.rows();
        let _lane = rows.lane_for(&self.vault).ok();
        if let Err(error) = Locks::new(&self.root, &self.vault).reconcile() {
            tracing::warn!(
                scope = SCOPE,
                "the locked files were not brought in line after a pulled lock: {error}"
            );
        }
    }
}

impl ApplyObserver for DiskObserver {
    fn name(&self) -> &str {
        "sync-disk"
    }

    fn records_applied(&self, batch: &[AppliedRecord]) {
        let applied: Vec<&AppliedRecord> = batch
            .iter()
            .filter(|record| record.outcome != AppliedOutcome::Skipped)
            .collect();
        self.apply_deletes(&applied);
        let mut locks = false;
        for record in applied {
            if FILE_TYPES.contains(&record.item_type.as_str()) {
                let (id, title_before) = (&record.item_id, record.title_before.as_deref());
                if let Err(error) = self.vault.note_files().mark_pulled(id, title_before) {
                    tracing::error!(
                        scope = SCOPE,
                        note_id = id,
                        "a pulled place was not marked; the file keeps its place until the next \
                         pull of the note: {error}"
                    );
                }
                // A deleted note has no file to write: its delete above took the file.
                if record.outcome != AppliedOutcome::Deleted {
                    self.tier.schedule(id);
                }
            }
            locks |= record.item_type == LOCK_TYPE;
        }
        if locks {
            self.reconcile_locks();
            self.tier.retry_task_status_after_unlock(&self.vault, None);
        }
    }

    fn bodies_applied(&self, doc_ids: &[String]) {
        for doc_id in doc_ids {
            self.tier.schedule(doc_id);
        }
    }

    fn bodies_settled(&self) {
        self.tier.schedule_body_waits(&self.vault);
        let owed = match self.vault.note_files().owed_file_bodies() {
            Ok(owed) => owed,
            Err(error) => {
                tracing::error!(scope = SCOPE, "the owed files were not listed: {error}");
                return;
            }
        };
        for note_id in owed {
            self.tier.take_owed_file(&self.vault, &note_id);
        }
    }
}
