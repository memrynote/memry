//! The records of folders made or removed outside the app while the vault is open
//! (`handleDirAdd`, `handleDirUnlink` of `vault/watcher.ts:958-1008`; `syncFolderConfigDiscovered`
//! and `syncFolderConfigDelete` of `notes/folder-config-effects.ts:38-43,125-138`). Sync ships
//! rows, not directories: without a record an empty folder made in a file manager reaches no
//! other device, and a record left behind by a folder removed there makes the folder again on
//! every device that applies it (#2850).
//!
//! Only folders the tree lists ([`tree_filter`]: not the journal folder unless the sidebar shows
//! it, `attachments`, `canvases`, excluded roots, hidden names) have records, the set the open's
//! backfill records. Nothing is written while an app folder move is unfinished, since its
//! records name the old path while the disk has the new one.
//!
//! A record names a folder in another case or Unicode form only while its own spelling still
//! resolves on disk (APFS and NTFS fold names; a case-sensitive volume does not, so an outside
//! `mv Work work` there gets a record for `work`, and `Work`'s goes). The deleted and gone
//! checks fold the same way. A found folder deleted in any form gets no record, as at the open's
//! backfill: the watcher reports a folder after its debounce and on any touch of it, so a delete
//! pulled meanwhile, whose folder the prune removes next, would be undone and pushed back. That
//! check and the create are one core transaction (`NotesWriter::record_found_folder`). A pulled
//! delete with no clock, of a folder that had no record here, leaves no tombstone to find, so its
//! prune holds the folder while it applies ([`DeletesApplying`]): Electron's prune removes it
//! all the same (#2512), and a record found meanwhile would keep it and push it back.

use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use memry_core::domain::folders::valid_path;

use super::{NotesIdentity, SCOPE};
use crate::notes::folders::tree_filter;
use crate::vault::app_move::on_disk;
use crate::vault::consumer::identity::{FolderDeleteHold, IdentityCtx, IdentityError};
use crate::vault::folder_file;
use crate::vault::path_key::folded_key;
use crate::vault::watch::gone::is_gone_from_disk;

/// Folders one found folder records at most; a bigger tree gets the rest at the next open's
/// backfill.
const MAX_FOUND: usize = 10_000;

impl NotesIdentity {
    /// The folder at `path` and each folder below it get a record, with the icon of their
    /// `.folder.md`, when no record names them. A folder that has one is not walked: Windows
    /// reports a parent on every change of a child, an autosave included.
    pub(super) fn record_found_folders(
        &self,
        ctx: &IdentityCtx<'_>,
        path: &str,
    ) -> Result<(), IdentityError> {
        let shown = tree_filter(ctx.root);
        if !listed(&shown, path) {
            return Ok(());
        }
        let recorded = Recorded::read(ctx)?;
        if recorded.names(path) {
            return Ok(());
        }
        let missing: Vec<String> = folders_from(ctx.root, path)
            .into_iter()
            .filter(|folder| listed(&shown, folder) && !recorded.names(folder))
            .collect();
        if missing.is_empty() {
            return Ok(());
        }
        let writer = self.writer(ctx)?;
        if !writer.pending_folder_moves()?.is_empty() {
            tracing::info!(
                scope = SCOPE,
                "a found folder's record waits for an unfinished folder move"
            );
            return Ok(());
        }
        // Held across the writes: a delete that starts to apply waits for them, so its prune
        // sees each record written before its hold, and none after it.
        let applying = self.deletes_applying.lock();
        for folder in missing {
            let key = folded_key(&folder);
            if (applying.iter()).any(|(root, held)| root == ctx.root && within(&key, held)) {
                tracing::info!(
                    scope = SCOPE,
                    "a found folder whose pulled delete applies gets no record"
                );
                continue;
            }
            if valid_path(&folder).is_err() {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder name no record can hold stays on this device"
                );
                continue;
            }
            let icon = file_icon(ctx.root, &folder);
            if !writer.record_found_folder(&folder, icon.as_deref())? {
                tracing::info!(
                    scope = SCOPE,
                    "a found folder whose record was deleted gets no record"
                );
            }
        }
        Ok(())
    }

    /// The folder records at `path` and below it, in any case or Unicode form, whose spelling no
    /// longer resolves on disk, are deleted when `path` is still gone. A note still under it (a
    /// note its removal kept, or one the core holds that has no file yet) keeps them: the note is
    /// still in that folder. Kept is an answer, not a failure, so it is not retried.
    pub(super) fn drop_gone_folder(
        &self,
        ctx: &IdentityCtx<'_>,
        path: &str,
    ) -> Result<(), IdentityError> {
        if !listed(&tree_filter(ctx.root), path) || resolves(ctx.root, path) {
            return Ok(());
        }
        let key = folded_key(path);
        let below = format!("{key}/");
        let mut gone: Vec<String> = (ctx.vault.notes().folders()?.into_iter())
            .map(|folder| folder.path)
            .filter(|at| {
                let at_key = folded_key(at);
                (at_key == key || at_key.starts_with(&below)) && !resolves(ctx.root, at)
            })
            .collect();
        if gone.is_empty() {
            return Ok(());
        }
        gone.sort();
        let mut tops: Vec<String> = Vec::new();
        for folder in gone {
            if !tops.iter().any(|top| within(&folder, top)) {
                tops.push(folder);
            }
        }
        let files = ctx.vault.note_files().list_paths()?;
        let held = |at: &str| within(at, path) || tops.iter().any(|top| within(at, top));
        if files.iter().any(|(_, at)| held(at)) {
            tracing::info!(
                scope = SCOPE,
                "a folder removed outside the app keeps its records for the notes kept in it"
            );
            return Ok(());
        }
        let writer = self.writer(ctx)?;
        if !writer.pending_folder_moves()?.is_empty() {
            tracing::info!(
                scope = SCOPE,
                "a removed folder's records wait for an unfinished folder move"
            );
            return Ok(());
        }
        for top in tops {
            if !writer.drop_gone_folder(&top)? {
                tracing::info!(
                    scope = SCOPE,
                    "a folder removed outside the app keeps its records for a note the core holds in it"
                );
            }
        }
        Ok(())
    }
}

/// The folders whose pulled delete applies, by vault root and folded key
/// ([`crate::vault::consumer::identity::NoteIdentity::hold_folder_delete`]).
#[derive(Default)]
pub(super) struct DeletesApplying(Arc<Mutex<Vec<(PathBuf, String)>>>);

impl DeletesApplying {
    pub(super) fn hold(&self, root: &Path, path: &str) -> FolderDeleteHold {
        let entry = (root.to_path_buf(), folded_key(path));
        self.lock().push(entry.clone());
        let held = Arc::clone(&self.0);
        FolderDeleteHold::new(move || {
            let mut held = held.lock().unwrap_or_else(PoisonError::into_inner);
            if let Some(at) = held.iter().position(|at| *at == entry) {
                held.swap_remove(at);
            }
        })
    }

    fn lock(&self) -> MutexGuard<'_, Vec<(PathBuf, String)>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// The live folder records by folded key.
struct Recorded<'a> {
    root: &'a Path,
    by_key: HashMap<String, Vec<String>>,
}

impl<'a> Recorded<'a> {
    fn read(ctx: &IdentityCtx<'a>) -> Result<Self, IdentityError> {
        let mut by_key: HashMap<String, Vec<String>> = HashMap::new();
        for folder in ctx.vault.notes().folders()? {
            by_key
                .entry(folded_key(&folder.path))
                .or_default()
                .push(folder.path);
        }
        Ok(Self {
            root: ctx.root,
            by_key,
        })
    }

    /// Whether a record names `folder`: one at its path, or one in another form whose spelling
    /// resolves on disk (the same folder on a volume that folds names).
    fn names(&self, folder: &str) -> bool {
        (self.by_key.get(&folded_key(folder)).into_iter().flatten())
            .any(|at| at == folder || resolves(self.root, at))
    }
}

/// Whether something is at `rel` on disk, in the spelling given or one the volume folds to it.
/// A path that cannot be looked at counts as there ([`is_gone_from_disk`]).
fn resolves(root: &Path, rel: &str) -> bool {
    !is_gone_from_disk(&on_disk(root, rel))
}

/// Whether `path` is `root` or below it.
fn within(path: &str, root: &str) -> bool {
    path.strip_prefix(root)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Whether the tree lists `folder`.
fn listed(shown: &impl Fn(&str) -> bool, folder: &str) -> bool {
    !folder.is_empty() && !folder.split('/').any(|name| name.starts_with('.')) && shown(folder)
}

/// `path` and the folders below it, each before its subfolders, as `listDirectories` finds them:
/// dot folders and links are not entered, and a name that is not UTF-8 is skipped.
fn folders_from(root: &Path, path: &str) -> Vec<String> {
    if !fs::symlink_metadata(on_disk(root, path)).is_ok_and(|meta| meta.is_dir()) {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut stack = vec![path.to_owned()];
    while let Some(folder) = stack.pop() {
        if found.len() == MAX_FOUND {
            tracing::info!(
                scope = SCOPE,
                "a found folder tree past {MAX_FOUND} folders gets the rest of its records at the next open"
            );
            break;
        }
        let entries = fs::read_dir(on_disk(root, &folder));
        for entry in entries.into_iter().flatten().flatten() {
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            if !name.starts_with('.') && entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                stack.push(format!("{folder}/{name}"));
            }
        }
        found.push(folder);
    }
    found
}

/// The icon of `folder`'s `.folder.md`; a file that cannot be read gives none (logged).
fn file_icon(root: &Path, folder: &str) -> Option<String> {
    folder_file::read(root, folder)
        .inspect_err(|error| {
            tracing::warn!(
                scope = SCOPE,
                "a found folder's settings are unread: {error}"
            )
        })
        .ok()
        .flatten()
        .and_then(|file| file.icon().map(str::to_owned))
}
