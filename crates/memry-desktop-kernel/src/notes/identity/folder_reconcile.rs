use std::collections::HashSet;
use std::fs;
use std::path::Path;

use super::folder_records::{awaits_import, listed, resolves, within};
use super::{NotesIdentity, SCOPE};
use crate::notes::folders::{directories, tree_filter};
use crate::vault::app_move::on_disk;
use crate::vault::config::read_vault_config_strict;
use crate::vault::consumer::identity::{IdentityCtx, IdentityError};
use crate::vault::journal_format::normalize_journal_folder;
use crate::vault::path_key::folded_key;
use crate::vault::watch::filter::WatchFilter;
use crate::vault::watch::gone::is_vault_reachable;
use crate::vault::watch::{MASS_REMOVAL_MIN_COUNT, MASS_REMOVAL_MIN_SHARE};

impl NotesIdentity {
    pub(super) fn refresh_observed_folders_from_disk(
        &self,
        ctx: &IdentityCtx<'_>,
    ) -> Result<Vec<String>, IdentityError> {
        if !is_vault_reachable(ctx.root) {
            return Ok(Vec::new());
        }
        if read_vault_config_strict(ctx.root).is_err() {
            return Ok(Vec::new());
        }
        let on_disk_dirs = match directories(ctx.root) {
            Ok(dirs) => dirs,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "cannot list vault directories for folder refresh: {error}"
                );
                return Ok(Vec::new());
            }
        };
        let shown = tree_filter(ctx.root);
        let listed_dirs: Vec<String> = on_disk_dirs
            .into_iter()
            .filter(|dir| listed(&shown, dir))
            .collect();
        Ok(self.observed_dirs.replace_diff(ctx.root, &listed_dirs))
    }

    pub(super) fn reconcile_gone_folders(
        &self,
        ctx: &IdentityCtx<'_>,
        removals_withheld: bool,
    ) -> Result<Vec<String>, IdentityError> {
        if !is_vault_reachable(ctx.root) {
            return Ok(Vec::new());
        }
        let config = match read_vault_config_strict(ctx.root) {
            Ok(config) => config,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "vault config unreadable; skipping offline folder reconciliation: {error}"
                );
                return Ok(Vec::new());
            }
        };
        let on_disk_dirs = match directories(ctx.root) {
            Ok(dirs) => dirs,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "cannot list vault directories for folder reconciliation: {error}"
                );
                return Ok(Vec::new());
            }
        };
        let shown = tree_filter(ctx.root);
        let listed_dirs: Vec<String> = on_disk_dirs
            .into_iter()
            .filter(|dir| listed(&shown, dir))
            .collect();
        self.observed_dirs.replace(ctx.root, &listed_dirs);

        let writer = self.writer(ctx)?;
        if awaits_import(ctx.root, &writer)? {
            tracing::info!(
                scope = SCOPE,
                "skipping offline folder reconciliation in an unimported Electron vault"
            );
            return Ok(Vec::new());
        }
        if !writer.pending_folder_moves()?.is_empty()
            || !writer.pending_folder_deletes()?.is_empty()
        {
            tracing::info!(
                scope = SCOPE,
                "offline folder reconciliation waits for an unfinished folder move or delete"
            );
            return Ok(Vec::new());
        }

        let journal = normalize_journal_folder(&config.journal_folder);
        let journal_key = folded_key(&journal);
        let watch_filter = WatchFilter::new(config.exclude_patterns);

        let live_folders: Vec<String> = ctx
            .vault
            .notes()
            .folders()?
            .into_iter()
            .map(|folder| folder.path)
            .collect();
        let live_set: HashSet<&str> = live_folders.iter().map(String::as_str).collect();
        let mut seen_on_disk: HashSet<String> = ctx
            .vault
            .note_files()
            .list_folders_on_disk()?
            .into_iter()
            .collect();

        let mut to_seed: Vec<String> = listed_dirs
            .iter()
            .filter(|dir| !seen_on_disk.contains(dir.as_str()))
            .cloned()
            .collect();
        for path in &live_folders {
            if listed(&shown, path)
                && !watch_filter.excludes(path)
                && !seen_on_disk.contains(path)
                && is_dir_on_disk(ctx.root, path)
            {
                to_seed.push(path.clone());
            }
        }
        if !to_seed.is_empty() {
            let _ = ctx.vault.note_files().mark_folders_on_disk(&to_seed)?;
            seen_on_disk.extend(to_seed);
        }

        if removals_withheld {
            tracing::info!(
                scope = SCOPE,
                "removals withheld; skipping offline folder delete reconciliation"
            );
            return Ok(Vec::new());
        }

        let stale_receipts: Vec<String> = seen_on_disk
            .iter()
            .filter(|path| !live_set.contains(path.as_str()) && !is_dir_on_disk(ctx.root, path))
            .cloned()
            .collect();
        if !stale_receipts.is_empty() {
            ctx.vault
                .note_files()
                .unmark_folders_on_disk(&stale_receipts)?;
            for stale in &stale_receipts {
                seen_on_disk.remove(stale);
            }
        }

        let is_journal_protected = |path: &str| {
            if journal_key.is_empty() {
                return false;
            }
            let key = folded_key(path);
            within(&journal_key, &key) || within(&key, &journal_key)
        };
        let tracked: Vec<&String> = live_folders
            .iter()
            .filter(|path| {
                listed(&shown, path)
                    && !watch_filter.excludes(path)
                    && !is_journal_protected(path)
                    && seen_on_disk.contains(path.as_str())
            })
            .collect();
        let missing_set: HashSet<&str> = tracked
            .iter()
            .filter(|path| !resolves(ctx.root, path))
            .map(|path| path.as_str())
            .collect();
        if missing_set.is_empty() {
            return Ok(Vec::new());
        }

        if missing_set.len() > MASS_REMOVAL_MIN_COUNT
            && (missing_set.len() as f64) > (tracked.len() as f64) * MASS_REMOVAL_MIN_SHARE
        {
            tracing::warn!(
                scope = SCOPE,
                missing = missing_set.len(),
                tracked = tracked.len(),
                "too many folders missing at once; withholding offline folder deletes"
            );
            return Ok(Vec::new());
        }

        let mut eligible: Vec<String> = missing_set
            .iter()
            .copied()
            .filter(|candidate| {
                !live_folders
                    .iter()
                    .any(|other| within(other, candidate) && !missing_set.contains(other.as_str()))
            })
            .map(str::to_owned)
            .collect();
        eligible.sort();
        let mut tops: Vec<String> = Vec::new();
        for folder in eligible {
            if !tops.iter().any(|top| within(&folder, top)) {
                tops.push(folder);
            }
        }

        let files = ctx.vault.note_files().list_paths()?;
        let mut tombstoned = Vec::new();
        for top in tops {
            let top_key = folded_key(&top);
            let held = files.iter().any(|(_, at)| {
                if within(at, &top) {
                    return true;
                }
                if !within(&folded_key(at), &top_key) {
                    return false;
                }
                let parent = at.rsplit_once('/').map_or("", |(p, _)| p);
                parent.is_empty() || !resolves(ctx.root, parent)
            });
            if held {
                tracing::info!(
                    scope = SCOPE,
                    "an offline-removed folder keeps its records for notes held in it"
                );
                continue;
            }
            if resolves(ctx.root, &top) {
                continue;
            }
            if writer.drop_gone_seen_folder(&top)? {
                tombstoned.push(top);
            } else {
                tracing::info!(
                    scope = SCOPE,
                    "an offline-removed folder keeps its records for a note or unseen child"
                );
            }
        }
        Ok(tombstoned)
    }
}

fn is_dir_on_disk(root: &Path, rel: &str) -> bool {
    fs::symlink_metadata(on_disk(root, rel)).is_ok_and(|meta| meta.is_dir())
}
