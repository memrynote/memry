//! The records of folders made or removed outside the app while the vault is open
//! (`handleDirAdd`, `handleDirUnlink` of `vault/watcher.ts:958-1008`; `syncFolderConfigDiscovered`
//! and `syncFolderConfigDelete` of `notes/folder-config-effects.ts:38-43,125-138`), and of the
//! folders each open finds with none ([`record_unrecorded_folders`], `backfillFolderConfigs`
//! of `folder-config-effects.ts:146-168`): made in a file manager while the app was closed,
//! copied in with the vault, or made by a build before records existed. Sync ships
//! rows, not directories: without a record an empty folder made in a file manager reaches no
//! other device, and a record left behind by a folder removed there makes the folder again on
//! every device that applies it (#2850).
//!
//! Only folders the tree lists ([`tree_filter`]: not the journal folder unless the sidebar shows
//! it, `attachments`, `canvases`, excluded roots, hidden names) have records, the set the open's
//! backfill records. Nothing is written while an app folder move or delete is unfinished, since its
//! records name the old path while the disk has the new one. Nor while the vault is an Electron
//! vault whose notes were not imported ([`awaits_import`]).
//!
//! A record names a folder in another case or Unicode form only while its own spelling still
//! resolves on disk (APFS and NTFS fold names; a case-sensitive volume does not, so an outside
//! `mv Work work` there gets a record for `work`, and `Work`'s goes). The deleted and gone
//! checks fold the same way. A found folder deleted in any form gets no record, as at the open's
//! backfill: the watcher reports a folder after its debounce and on any touch of it, so a delete
//! pulled meanwhile, whose folder the prune removes next or keeps for the files in it, would be
//! undone and pushed back. That check and the create are one core transaction
//! (`NotesWriter::record_found_folder`), and a pulled delete with no clock counts as well.
//! User-visible cost, accepted by Kaan on 3 Dec: an empty folder made outside the app at a path
//! whose delete this device holds gets no record and does not reach other devices; Electron
//! records every found folder (`folder-config-effects.ts:38-43`).

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::api::notes_write::NotesWriter;
use memry_core::api::vault::Vault;
use memry_core::domain::folders::valid_path;

use super::{NotesIdentity, SCOPE, electron_db_beside};
use crate::notes::error::NotesError;
use crate::notes::folders::{directories, tree_filter};
use crate::session::{OpenVault, Session};
use crate::vault::app_move::on_disk;
use crate::vault::consumer::identity::{IdentityCtx, IdentityError};
use crate::vault::consumer::rows::RowOwner;
use crate::vault::device::Device;
use crate::vault::folder_file;
use crate::vault::path_key::folded_key;
use crate::vault::watch::gone::is_gone_from_disk;

/// Folders one found folder records at most; a bigger tree gets the rest at the next open's
/// backfill.
const MAX_FOUND: usize = 10_000;

impl NotesIdentity {
    pub(super) fn seed_seen_dirs_from_disk(&self, root: &Path) {
        let shown = tree_filter(root);
        let dirs = match directories(root) {
            Ok(dirs) => dirs
                .into_iter()
                .filter(|dir| listed(&shown, dir))
                .collect::<Vec<_>>(),
            Err(_) => Vec::new(),
        };
        self.observed_dirs.replace(root, &dirs);
    }

    /// The folder at `path` and each folder below it get a record, with the icon of their
    /// `.folder.md`, when no record names them. A folder that has an exact record is not walked:
    /// Windows reports a parent on every change of a child, an autosave included.
    pub(super) fn record_found_folders(
        &self,
        ctx: &IdentityCtx<'_>,
        path: &str,
    ) -> Result<bool, IdentityError> {
        let shown = tree_filter(ctx.root);
        if !listed(&shown, path)
            || !fs::symlink_metadata(on_disk(ctx.root, path)).is_ok_and(|meta| meta.is_dir())
        {
            return Ok(false);
        }
        let recorded = Recorded::read(ctx.root, ctx.vault)?;
        if recorded.names(path) {
            if !self.observed_dirs.needs_record(ctx.root, path) {
                return Ok(false);
            }
            let _ = self.mark_found_on_disk_if_allowed(ctx, &[path.to_owned()])?;
            let observed = self.observed_dirs.record(ctx.root, path);
            return Ok(observed.inserted || observed.pruned_folded_twin);
        }
        let found: Vec<String> = folders_from(ctx.root, path)
            .into_iter()
            .filter(|folder| listed(&shown, folder))
            .collect();
        if found.is_empty() {
            return Ok(false);
        }
        let missing: Vec<String> = found
            .iter()
            .filter(|folder| !recorded.names(folder))
            .cloned()
            .collect();
        let writer = self.writer(ctx)?;
        if awaits_import(ctx.root, &writer)? {
            tracing::info!(
                scope = SCOPE,
                "a found folder in an Electron vault whose notes were not imported gets no record"
            );
            return Ok(self.record_observed_dirs(ctx.root, &found));
        }
        if !writer.pending_folder_moves()?.is_empty()
            || !writer.pending_folder_deletes()?.is_empty()
        {
            tracing::info!(
                scope = SCOPE,
                "a found folder's record waits for an unfinished folder move or delete"
            );
            return Ok(self.record_observed_dirs(ctx.root, &found));
        }
        let _ = ctx.vault.note_files().mark_folders_on_disk(&found)?;
        let mut wrote_any = false;
        for folder in missing {
            if valid_path(&folder).is_err() {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder name no record can hold stays on this device"
                );
                continue;
            }
            let (icon, icon_color) = file_appearance(ctx.root, &folder);
            if writer.record_found_folder_with_color(
                &folder,
                icon.as_deref(),
                icon_color.as_deref(),
            )? {
                wrote_any = true;
            } else {
                tracing::info!(
                    scope = SCOPE,
                    "a found folder whose record was deleted gets no record"
                );
            }
        }
        let newly_seen = self.record_observed_dirs(ctx.root, &found);
        Ok(wrote_any || newly_seen)
    }

    fn mark_found_on_disk_if_allowed(
        &self,
        ctx: &IdentityCtx<'_>,
        paths: &[String],
    ) -> Result<bool, IdentityError> {
        let writer = self.writer(ctx)?;
        if awaits_import(ctx.root, &writer)?
            || !writer.pending_folder_moves()?.is_empty()
            || !writer.pending_folder_deletes()?.is_empty()
        {
            return Ok(false);
        }
        Ok(ctx.vault.note_files().mark_folders_on_disk(paths)?)
    }

    fn record_observed_dirs(&self, root: &Path, folders: &[String]) -> bool {
        let mut newly_seen = false;
        for folder in folders {
            let observed = self.observed_dirs.record(root, folder);
            newly_seen |= observed.inserted || observed.pruned_folded_twin;
        }
        newly_seen
    }

    /// The folder records at `path` and below it, in any case or Unicode form, whose spelling no
    /// longer resolves on disk, are deleted when `path` is still gone. A note still under it (a
    /// note its removal kept, or one the core holds that has no file yet) keeps them: the note is
    /// still in that folder. Kept is an answer, not a failure, so it is not retried.
    pub(super) fn drop_gone_folder(
        &self,
        ctx: &IdentityCtx<'_>,
        path: &str,
    ) -> Result<bool, IdentityError> {
        if !listed(&tree_filter(ctx.root), path) || resolves(ctx.root, path) {
            return Ok(false);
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
            let writer = self.writer(ctx)?;
            if writer.pending_folder_moves()?.is_empty()
                && writer.pending_folder_deletes()?.is_empty()
                && !ctx
                    .vault
                    .note_files()
                    .list_paths()?
                    .iter()
                    .any(|(_, at)| within(at, path))
            {
                ctx.vault.note_files().unmark_folder_tree_on_disk(path)?;
            }
            return Ok(self.observed_dirs.remove_tree(ctx.root, path));
        }
        gone.sort();
        let mut tops: Vec<String> = Vec::new();
        for folder in gone {
            if !tops.iter().any(|top| within(&folder, top)) {
                tops.push(folder);
            }
        }
        let writer = self.writer(ctx)?;
        if !writer.pending_folder_moves()?.is_empty()
            || !writer.pending_folder_deletes()?.is_empty()
        {
            tracing::info!(
                scope = SCOPE,
                "a removed folder's records wait for an unfinished folder move or delete"
            );
            return Ok(false);
        }
        let files = ctx.vault.note_files().list_paths()?;
        let mut deleted_any = false;
        let mut kept_any = false;
        for top in tops {
            let same_folded = folded_key(&top) == key;
            let held = files
                .iter()
                .any(|(_, at)| within(at, &top) || (same_folded && within(at, path)));
            if held {
                kept_any = true;
                tracing::info!(
                    scope = SCOPE,
                    "a folder removed outside the app keeps its records for the notes kept in it"
                );
                continue;
            }
            if writer.drop_gone_folder(&top)? {
                deleted_any = true;
                self.observed_dirs.remove_tree(ctx.root, &top);
                if same_folded {
                    self.observed_dirs.remove_tree(ctx.root, path);
                }
            } else {
                kept_any = true;
                tracing::info!(
                    scope = SCOPE,
                    "a folder removed outside the app keeps its records for a note the core holds in it"
                );
            }
        }
        if !kept_any && !files.iter().any(|(_, at)| within(at, path)) {
            ctx.vault.note_files().unmark_folder_tree_on_disk(path)?;
        }
        let removed_observed = self.observed_dirs.remove_tree(ctx.root, path);
        Ok(deleted_any || removed_observed)
    }
}

/// Folders the open's backfill writes under one take of the rows' lane, in one core
/// transaction: app operations go ahead between two takes.
const BACKFILL_CHUNK: usize = 200;

/// `backfillFolderConfigs`: each folder the tree lists that no record names gets one, with the
/// icon of its `.folder.md`, by the found-folder rules above: a folder deleted in any form, here
/// or pulled, gets none (Electron kept no tombstone and wrote it again), nor does a name no record
/// can hold, nor any folder while an app folder move or delete is unfinished or the vault awaits
/// its Electron import (`awaits_import`). The disk and the icons are read first. Then each
/// [`BACKFILL_CHUNK`] folders take the rows' lane, where an app folder move or delete is over or
/// not begun: the records are read again, a folder named or gone meanwhile is left, and the rest
/// go to the core in one transaction ([`NotesWriter::record_found_folders`]), so the pass is
/// linear in the folders and records and holds the lane one chunk at a time. A second run writes
/// nothing. Returns how many it wrote; `stopped` ends it between chunks, and a core failure ends
/// it (the next open goes on).
pub fn record_unrecorded_folders(
    open: &OpenVault,
    rows: &RowOwner,
    writer: &NotesWriter,
    stopped: &dyn Fn() -> bool,
) -> Result<usize, NotesError> {
    let root = open.path.as_path();
    if awaits_import(root, writer)? {
        tracing::info!(
            scope = SCOPE,
            "an Electron vault whose notes were not imported gets no folder records"
        );
        return Ok(0);
    }
    let shown = tree_filter(root);
    let listed_dirs: Vec<String> = directories(root)?
        .into_iter()
        .filter(|folder| listed(&shown, folder))
        .collect();
    let session = rows.session_for(&open.vault)?;
    if !listed_dirs.is_empty() && !stopped() {
        let _lane = rows.lane_owed(session, "the folder disk receipts' backfill", stopped)?;
        if !writer.pending_folder_moves()?.is_empty()
            || !writer.pending_folder_deletes()?.is_empty()
        {
            tracing::info!(
                scope = SCOPE,
                "the folder records' backfill waits for an unfinished folder move or delete"
            );
            return Ok(0);
        }
        let present_dirs: Vec<String> = listed_dirs
            .iter()
            .filter(|folder| {
                fs::symlink_metadata(on_disk(root, folder)).is_ok_and(|meta| meta.is_dir())
            })
            .cloned()
            .collect();
        let _ = open
            .vault
            .note_files()
            .mark_folders_on_disk(&present_dirs)?;
    }
    let recorded = Recorded::read(root, &open.vault)?;
    let (missing, unholdable): (Vec<String>, Vec<String>) = (listed_dirs.into_iter())
        .filter(|folder| !recorded.names(folder))
        .partition(|folder| valid_path(folder).is_ok());
    if !unholdable.is_empty() {
        tracing::warn!(
            scope = SCOPE,
            count = unholdable.len(),
            "folder names no record can hold stay on this device"
        );
    }
    if missing.is_empty() {
        return Ok(0);
    }
    let found: Vec<(String, Option<String>, Option<String>)> = (missing.into_iter())
        .map(|folder| {
            let (icon, icon_color) = file_appearance(root, &folder);
            (folder, icon, icon_color)
        })
        .collect();
    let (mut written, mut deleted) = (0, 0);
    for chunk in found.chunks(BACKFILL_CHUNK) {
        if stopped() {
            break;
        }
        let _lane = rows.lane_owed(session, "the folder records' backfill", stopped)?;
        if !writer.pending_folder_moves()?.is_empty()
            || !writer.pending_folder_deletes()?.is_empty()
        {
            tracing::info!(
                scope = SCOPE,
                "the folder records' backfill waits for an unfinished folder move or delete"
            );
            break;
        }
        let recorded = Recorded::read(root, &open.vault)?;
        let chunk: Vec<(String, Option<String>, Option<String>)> = (chunk.iter())
            .filter(|(folder, _, _)| {
                !recorded.names(folder)
                    && fs::symlink_metadata(on_disk(root, folder)).is_ok_and(|meta| meta.is_dir())
            })
            .cloned()
            .collect();
        let answers = writer.record_found_folders_with_color(&chunk)?;
        let created = answers.iter().filter(|created| **created).count();
        written += created;
        deleted += answers.len() - created;
    }
    if deleted > 0 {
        tracing::info!(
            scope = SCOPE,
            count = deleted,
            "folders on disk a record or a delete names get no record"
        );
    }
    Ok(written)
}

/// Runs [`record_unrecorded_folders`] in the background of every open, as `device` writes. A
/// close meanwhile leaves the rest to the next open.
pub(crate) fn record_unrecorded_folders_at_open(
    session: &Session,
    device: Device,
    rows: Arc<RowOwner>,
) {
    session.on_background(
        "folder-record-backfill",
        Arc::new(move |open, cancel| {
            let stopped = || cancel.is_cancelled();
            if stopped() {
                return Ok(());
            }
            let writer = (device.notes_writer(&open.vault))
                .map_err(|error| format!("the folder records' backfill has no writer: {error}"))?;
            match record_unrecorded_folders(open, &rows, &writer, &stopped) {
                Ok(0) | Err(NotesError::Closed) => Ok(()),
                Err(_) if stopped() => Ok(()),
                Ok(written) => {
                    tracing::info!(
                        scope = SCOPE,
                        written,
                        "recorded folders that had no record"
                    );
                    Ok(())
                }
                Err(error) => Err(format!("the folder records' backfill failed: {error}")),
            }
        }),
    );
}

/// Whether the vault is an Electron vault whose notes were not imported: by the core's rule
/// (`identity::mints_beside_electron`), as its files get no note ([`NoteIdentity::leaves_vault`]).
/// A folder record there would make the empty core hold the user's rows, so the re-import is no
/// longer offered (`electron_import::orchestrator::reimport`), and would reach the server before
/// the notes it holds. The import brings Electron's folders; the open after it records the rest.
///
/// [`NoteIdentity::leaves_vault`]: crate::vault::consumer::identity::NoteIdentity::leaves_vault
pub(super) fn awaits_import(root: &Path, writer: &NotesWriter) -> Result<bool, StorageError> {
    Ok(electron_db_beside(root) && !writer.mints_beside_electron()?)
}

/// The live folder records by folded key.
struct Recorded<'a> {
    root: &'a Path,
    by_key: HashMap<String, Vec<String>>,
}

impl<'a> Recorded<'a> {
    fn read(root: &'a Path, vault: &Vault) -> Result<Self, StorageError> {
        let mut by_key: HashMap<String, Vec<String>> = HashMap::new();
        for folder in vault.notes().folders()? {
            by_key
                .entry(folded_key(&folder.path))
                .or_default()
                .push(folder.path);
        }
        Ok(Self { root, by_key })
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
pub(super) fn resolves(root: &Path, rel: &str) -> bool {
    !is_gone_from_disk(&on_disk(root, rel))
}

/// Whether `path` is `root` or below it.
pub(super) fn within(path: &str, root: &str) -> bool {
    path.strip_prefix(root)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with('/'))
}

/// Whether the tree lists `folder`.
pub(super) fn listed(shown: &impl Fn(&str) -> bool, folder: &str) -> bool {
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

/// The `(icon, iconColor)` of `folder`'s `.folder.md`; an unread file gives `(None, None)` (logged).
fn file_appearance(root: &Path, folder: &str) -> (Option<String>, Option<String>) {
    folder_file::read(root, folder)
        .inspect_err(|error| {
            tracing::warn!(
                scope = SCOPE,
                "a found folder's settings are unread: {error}"
            )
        })
        .ok()
        .flatten()
        .map_or((None, None), |file| {
            (
                file.icon().map(str::to_owned),
                file.icon_color().map(str::to_owned),
            )
        })
}
