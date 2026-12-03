//! The records of folders made or removed outside the app while the vault is open
//! (`handleDirAdd`, `handleDirUnlink` of `vault/watcher.ts:958-1008`; `syncFolderConfigDiscovered`
//! and `syncFolderConfigDelete` of `notes/folder-config-effects.ts:38-43,125-138`). Sync ships
//! rows, not directories: without a record an empty folder made in a file manager reaches no
//! other device, and a record left behind by a folder removed there makes the folder again on
//! every device that applies it (#2850).
//!
//! Only folders the tree lists ([`tree_filter`]: not the journal folder unless the sidebar shows
//! it, `attachments`, `canvases`, excluded roots, hidden names) have records, the set the open's
//! backfill records. A folder whose record is a tombstone gets none, as at the open's backfill:
//! the watcher reports a folder after its debounce and on any touch of it, so a delete pulled
//! meanwhile, whose folder the prune removes next, would be undone and pushed back. Nothing is
//! written while an app folder move is unfinished, since its records name the old path while
//! the disk has the new one.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use memry_core::domain::folders::valid_path;

use super::{NotesIdentity, SCOPE};
use crate::notes::folders::tree_filter;
use crate::vault::app_move::on_disk;
use crate::vault::consumer::identity::{IdentityCtx, IdentityError};
use crate::vault::folder_file;
use crate::vault::path_key::folded_key;

/// Folders one found folder records at most; a bigger tree gets the rest at the next open's
/// backfill.
const MAX_FOUND: usize = 10_000;

impl NotesIdentity {
    /// The folder at `path` and each folder below it get a record, with the icon of their
    /// `.folder.md`, when no record names them in any case or Unicode form.
    pub(super) fn record_found_folders(
        &self,
        ctx: &IdentityCtx<'_>,
        path: &str,
    ) -> Result<(), IdentityError> {
        let shown = tree_filter(ctx.root);
        if !listed(&shown, path) {
            return Ok(());
        }
        let found = folders_from(ctx.root, path);
        if found.is_empty() {
            return Ok(());
        }
        let recorded: HashSet<String> = (ctx.vault.notes().folders()?.iter())
            .map(|folder| folded_key(&folder.path))
            .collect();
        let missing: Vec<String> = found
            .into_iter()
            .filter(|folder| listed(&shown, folder) && !recorded.contains(&folded_key(folder)))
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
        for folder in missing {
            if valid_path(&folder).is_err() {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder name no record can hold stays on this device"
                );
                continue;
            }
            if writer.folder_deleted(&folder)? {
                tracing::info!(
                    scope = SCOPE,
                    "a found folder whose record was deleted gets no record"
                );
                continue;
            }
            let icon = file_icon(ctx.root, &folder);
            writer.create_folder(folder, icon)?;
        }
        Ok(())
    }

    /// The folder records at `path` and below it are deleted, when `path` is still gone and a
    /// record names it or a folder below it. A note row still under it (a note its removal kept)
    /// keeps them: the note is still in that folder.
    pub(super) fn drop_gone_folder(
        &self,
        ctx: &IdentityCtx<'_>,
        path: &str,
    ) -> Result<(), IdentityError> {
        if !listed(&tree_filter(ctx.root), path)
            || fs::symlink_metadata(on_disk(ctx.root, path)).is_ok()
        {
            return Ok(());
        }
        let below = format!("{path}/");
        let within = |at: &str| at == path || at.starts_with(&below);
        if !(ctx.vault.notes().folders()?.iter()).any(|folder| within(&folder.path)) {
            return Ok(());
        }
        if (ctx.vault.note_files().list_paths()?.iter()).any(|(_, at)| within(at)) {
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
        writer.delete_folder(path.to_owned())?;
        Ok(())
    }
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
