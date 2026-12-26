//! A canvas document removed outside the app becomes a canvas delete (Electron's
//! `canvas/delete.ts::trackExternalCanvasRemoval`): the vault watcher reports the removed path
//! once its rename window is over ([`crate::vault::watch::VaultEvent::CanvasGone`]), and the
//! vault-open reconcile replays the removals made while the app was closed
//! (`vault/watcher.ts:503-560`).
//!
//! The tombstone syncs to every device, so every doubt keeps the canvas: the vault must be
//! reachable, the document (and its iCloud placeholder) absent, and no document under
//! `canvases/` that no other live canvas owns may carry its id or be unreadable. A document moved
//! or renamed outside the app is therefore never a delete; the next open's reconcile re-points
//! the canvas to it, as in Electron. The check and the tombstone run in one writer call, so a
//! save, which writes its document inside the writer, either lands first and keeps the canvas
//! or finds it deleted.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use memry_core::domain::canvas::file_format::read_file_meta;
use memry_core::domain::canvas::folder_paths::canvas_path_key;
use memry_core::domain::canvas::{self, edges};
use memry_core::seams::secure_store::SecureStore;
use rusqlite::Connection;

use super::files;
use super::reconcile::{Reconciled, now_ms};
use super::scene_file::{list_canvas_files, read_canvas_file, resolve_canvas_file};
use super::service::{CanvasError, CanvasService};
use crate::session::OpenVault;
use crate::vault::consumer::CanvasGone;
use crate::vault::watch::gone::{is_gone_from_disk, is_vault_reachable};
use crate::vault::watch::{MASS_REMOVAL_MIN_COUNT, MASS_REMOVAL_MIN_SHARE};

const SCOPE: &str = "CanvasWatch";

/// The watcher's hook: each canvas a removed path deleted is handed to `deleted` (the
/// renderer's `canvas:deleted`).
pub fn gone_hook(
    store: Arc<dyn SecureStore>,
    deleted: Arc<dyn Fn(String) + Send + Sync>,
) -> CanvasGone {
    Arc::new(move |view: &OpenVault, path: &str| {
        let service = match CanvasService::open(view, store.clone()) {
            Ok(service) => service,
            Err(error) => {
                tracing::error!(scope = SCOPE, %error, "a canvas removed outside the app was kept: no canvas store");
                return;
            }
        };
        match service.removed_outside(path, now_ms()) {
            Ok(ids) => ids.into_iter().for_each(|id| deleted(id)),
            Err(error) => {
                tracing::error!(scope = SCOPE, %error, "a canvas removed outside the app was kept")
            }
        }
    })
}

impl CanvasService {
    /// Deletes each live canvas whose document was at `path`, or under it when `path` was a
    /// folder, and is gone for good. Returns the ids deleted.
    pub fn removed_outside(&self, path: &str, now_ms: i64) -> Result<Vec<String>, CanvasError> {
        if !is_vault_reachable(&self.vault) {
            return Ok(Vec::new());
        }
        let key = canvas_path_key(path);
        let below = format!("{key}/");
        let removed: Vec<(String, String)> = self
            .write(live_documents)?
            .into_iter()
            .filter(|(_, at)| {
                let at_key = canvas_path_key(at);
                at_key == key || at_key.starts_with(&below)
            })
            .collect();
        self.delete_gone(&removed, now_ms)
    }

    /// Vault open: every live canvas whose document this device had and is gone now, as a live
    /// unlink would have deleted it. Too many gone at once (a half-copied or half-restored
    /// vault looks like a mass delete) deletes none, as the watcher's rescan withholds them.
    pub(super) fn replay_missed_removals(
        &self,
        now_ms: i64,
        done: &mut Reconciled,
    ) -> Result<(), CanvasError> {
        if !is_vault_reachable(&self.vault) {
            return Ok(());
        }
        let rows = self.write(live_documents)?;
        let missing: Vec<(String, String)> = rows
            .iter()
            .filter(|(_, at)| self.document_gone(at))
            .cloned()
            .collect();
        if missing.len() > MASS_REMOVAL_MIN_COUNT
            && missing.len() as f64 > rows.len() as f64 * MASS_REMOVAL_MIN_SHARE
        {
            tracing::warn!(
                scope = SCOPE,
                missing = missing.len(),
                checked = rows.len(),
                "too many canvas documents are missing at once; deleting none until the next open"
            );
            done.removals_withheld = true;
            return Ok(());
        }
        done.removed += self.delete_gone(&missing, now_ms)?.len();
        Ok(())
    }

    /// Tombstones each canvas `(id, at)` whose document is still the one at `at` and still gone,
    /// and that no document may still be. Returns the ids deleted.
    fn delete_gone(
        &self,
        removed: &[(String, String)],
        now_ms: i64,
    ) -> Result<Vec<String>, CanvasError> {
        if removed.is_empty() {
            return Ok(Vec::new());
        }
        let mut failed = None;
        let deleted = self.write::<_, CanvasError>(|conn| {
            let mut gone = HashSet::new();
            for (id, at) in removed {
                // The app or a sync apply moved it meanwhile and re-pointed the row.
                if files::get(conn, id)?.is_some_and(|row| row.path == *at)
                    && self.document_gone(at)
                {
                    gone.insert(id.as_str());
                }
            }
            if gone.is_empty() {
                return Ok(Vec::new());
            }
            let live = live_documents(conn)?;
            let held = self.still_held(&live, &gone);
            let mut deleted = Vec::new();
            for (id, _) in removed {
                if !gone.contains(id.as_str()) || held.contains(id.as_str()) {
                    continue;
                }
                match canvas::delete(conn, id, self.canvases.device_id(), now_ms) {
                    Ok(true) => deleted.push(id.clone()),
                    Ok(false) => {}
                    // The canvases already deleted still get their edges and paths released.
                    Err(error) => {
                        failed = Some(error);
                        break;
                    }
                }
            }
            Ok(deleted)
        })?;
        for id in &deleted {
            self.index.call_blocking(|index| edges::clear(index, id))?;
        }
        self.release_removed(&deleted)?;
        match failed {
            Some(error) => Err(error.into()),
            None => Ok(deleted),
        }
    }

    /// Absent from a reachable vault. A path that resolves outside the vault is never gone.
    fn document_gone(&self, at: &str) -> bool {
        resolve_canvas_file(&self.vault, at).is_ok_and(|absolute| is_gone_from_disk(&absolute))
    }

    /// Which of the canvases `ids` a document under `canvases/` may still be
    /// (`mayStillHoldCanvas`): one that carries the id, or one that cannot be read or parsed,
    /// among the documents no other live canvas owns. Only a positive absence of the id deletes.
    /// Each document is read once, however many canvases a folder removal took.
    fn still_held<'a>(
        &self,
        live: &'a [(String, String)],
        ids: &HashSet<&'a str>,
    ) -> HashSet<&'a str> {
        let mut owners: HashMap<String, HashSet<&str>> = HashMap::new();
        for (id, at) in live {
            owners
                .entry(canvas_path_key(at))
                .or_default()
                .insert(id.as_str());
        }
        let mut held = HashSet::new();
        for at in list_canvas_files(&self.vault) {
            // A document owned by one of `ids` (a case-only rename on a case-sensitive volume)
            // may be that canvas only; one owned by any other live canvas is none of them.
            let may_be: HashSet<&str> = match owners.get(&canvas_path_key(&at)) {
                None => ids.clone(),
                Some(owned) if owned.len() == 1 => owned.intersection(ids).copied().collect(),
                Some(_) => continue,
            };
            if may_be.is_empty() {
                continue;
            }
            match read_canvas_file(&self.vault, &at) {
                Ok(None) => {}
                Ok(Some(document)) => match read_file_meta(&document.text, 0) {
                    Some(meta) => held.extend(may_be.get(meta.id.as_str())),
                    None if serde_json::from_str::<serde_json::Value>(&document.text).is_err() => {
                        held.extend(may_be)
                    }
                    None => {}
                },
                Err(error) => {
                    tracing::warn!(scope = SCOPE, %error, "a canvas document cannot be read; keeping the removed canvas");
                    held.extend(may_be);
                }
            }
            if held.len() == ids.len() {
                break;
            }
        }
        held
    }
}

/// `(canvas_id, document path)` of every live canvas this device keeps a document for.
fn live_documents(conn: &Connection) -> Result<Vec<(String, String)>, CanvasError> {
    Ok(files::all(conn)?
        .into_iter()
        .filter(|(_, _, live)| *live)
        .map(|(id, at, _)| (id, at))
        .collect())
}
