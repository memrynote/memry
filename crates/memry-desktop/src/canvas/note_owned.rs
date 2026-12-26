//! A note's whiteboards go with the note (#6668). Deleting a note tombstones every canvas it
//! owns, conflict copies included, so no device keeps a board nothing can reach.
//!
//! The note's file goes to the OS trash, and a note put back from there comes back under a new
//! id with its `![whiteboard](memry://canvas/<id>)` line still naming the deleted canvas. So the
//! canvas documents are not trashed: they move to `.memry/deleted-canvases/<id>.excalidraw`,
//! where either main's put-back ingest or the whiteboard block finds them and brings the board
//! back under a deterministic id derived from `(deleted_canvas_id, restored_note_id)` ([`restore`]).
//! The old id stays a tombstone, and stashed documents expire after [`RELEASE_GRACE_MS`], as long
//! as their images are kept.

mod restore;

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, UNIX_EPOCH};

use memry_core::api::errors::StorageError;
use memry_core::domain::canvas::{self, edges};
use memry_core::seams::secure_store::SecureStore;
use memry_core::sync::attachments::plan::RELEASE_GRACE_MS;
use rusqlite::{Connection, params};

pub use restore::{RestoredCanvas, restored_canvas_id};

use super::reconcile::now_ms;
use super::scene_file::resolve_canvas_file;
use super::service::{CanvasError, CanvasService, Found, Trash, Written};
use crate::session::OpenVault;
use crate::vault::consumer::{NoteDeleted, NoteDeleting, NotePutBack};
use crate::vault::layout::CANVAS_FILE_EXT;

const SCOPE: &str = "NoteCanvases";

/// A local `meta` row (never synced) per note whose removal has started and whose canvases have
/// not all followed it yet. The note goes first and its canvases after, so a crash in between
/// would otherwise leave boards owned by a note that is gone (#6703).
const PENDING_REMOVAL_PREFIX: &str = "canvas.note_removal_pending.v1:";

fn pending_removal_key(note_id: &str) -> String {
    format!("{PENDING_REMOVAL_PREFIX}{note_id}")
}

fn stash_dir(vault: &Path) -> PathBuf {
    vault.join(".memry").join("deleted-canvases")
}

fn stash_path(vault: &Path, canvas_id: &str) -> Option<PathBuf> {
    if canvas_id.is_empty()
        || canvas_id.contains(['/', '\\', '\0'])
        || canvas_id == "."
        || canvas_id == ".."
    {
        return None;
    }
    Some(stash_dir(vault).join(format!("{canvas_id}{CANVAS_FILE_EXT}")))
}

fn is_expired(file: &Path, now_ms: i64) -> io::Result<bool> {
    let mtime_ms = fs::metadata(file)?
        .modified()?
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX));
    Ok(mtime_ms < now_ms.saturating_sub(RELEASE_GRACE_MS))
}

/// Drops stashed documents past [`RELEASE_GRACE_MS`], whose images are released.
pub fn prune_note_canvas_stash(vault: &Path, now_ms: i64) {
    let dir = stash_dir(vault);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        match is_expired(&path, now_ms) {
            Ok(true) => {
                if let Err(error) = fs::remove_file(&path)
                    && error.kind() != io::ErrorKind::NotFound
                {
                    tracing::warn!(scope = SCOPE, kind = ?error.kind(), "could not prune a stashed canvas");
                }
            }
            Ok(false) => {}
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => {
                tracing::warn!(scope = SCOPE, kind = ?error.kind(), "could not stat a stashed canvas");
            }
        }
    }
}

/// Moves a deleted note's canvas document to `.memry/deleted-canvases/<id>.excalidraw`, stamping
/// its mtime to `now_ms`. Falls back to the OS trash if the move fails so the drawing is not lost.
fn stash_document(vault: &Path, absolute: &Path, id: &str, now_ms: i64, trash: Trash) {
    let Some(target) = stash_path(vault, id) else {
        let _ = trash(absolute);
        return;
    };
    let moved = target
        .parent()
        .map_or(Ok(()), fs::create_dir_all)
        .and_then(|()| fs::rename(absolute, &target));
    match moved {
        Ok(()) => {
            if let Ok(ms) = u64::try_from(now_ms) {
                let stamp = UNIX_EPOCH + Duration::from_millis(ms);
                if let Err(error) = fs::File::options()
                    .write(true)
                    .open(&target)
                    .and_then(|file| file.set_modified(stamp))
                {
                    tracing::warn!(scope = SCOPE, id, kind = ?error.kind(), "could not stamp a stashed canvas");
                }
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => {
            tracing::warn!(scope = SCOPE, id, kind = ?error.kind(), "could not stash a deleted note canvas; trashing it");
            if let Err(trash_error) = trash(absolute) {
                tracing::warn!(scope = SCOPE, id, %trash_error, "could not trash an unstashed note canvas");
            }
        }
    }
}

/// Records that `note_id` is being removed before its removal starts (#6703).
pub fn mark_note_canvases_for_removal_in(
    conn: &Connection,
    note_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, ?2)",
        params![pending_removal_key(note_id), now_ms.to_string()],
    )
    .map(drop)
    .map_err(failed)
}

/// The tier hook called before a note delete starts (in-app, journal day, folder delete, or
/// external removal): marks the note so vault open resumes a cascade a crash cut short (#6703).
pub fn deleting_hook() -> NoteDeleting {
    Arc::new(|view: &OpenVault, note_id: &str| {
        let id = note_id.to_owned();
        if let Err(error) = view
            .vault
            .db_handle()
            .call_blocking(move |conn| mark_note_canvases_for_removal_in(conn, &id, now_ms()))
        {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                %error,
                "could not record a note removal for its canvases"
            );
        }
    })
}

/// The tier hook called after any note delete (in-app, folder delete, or external removal):
/// stashes every canvas owned by the note and announces each deleted id.
pub fn deleted_hook(
    store: Arc<dyn SecureStore>,
    deleted: Arc<dyn Fn(String) + Send + Sync>,
) -> NoteDeleted {
    Arc::new(move |view: &OpenVault, note_id: &str| {
        let service = match CanvasService::open(view, store.clone()) {
            Ok(service) => service,
            Err(error) => {
                tracing::error!(scope = SCOPE, note_id, %error, "could not open canvas store for deleted note");
                return;
            }
        };
        for id in service.remove_note_canvases(note_id, now_ms()) {
            deleted(id);
        }
    })
}

/// The tier hook called when a newly-created note (put back from the Trash) arrives on disk:
/// restores stashed whiteboards referenced in its body, rewrites the file, and announces them.
pub fn put_back_hook(
    store: Arc<dyn SecureStore>,
    created: Arc<dyn Fn(Written) + Send + Sync>,
) -> NotePutBack {
    Arc::new(
        move |view: &OpenVault,
              note_id: &str,
              raw: &str,
              write: &mut dyn FnMut(&str) -> Result<(), String>| {
            let service = match CanvasService::open(view, store.clone()) {
                Ok(service) => service,
                Err(error) => {
                    tracing::error!(scope = SCOPE, note_id, %error, "could not open canvas store for put-back note");
                    return None;
                }
            };
            match service.restore_note_canvases_in_body(note_id, raw, write, now_ms()) {
                Ok((restored, announced)) => {
                    for written in announced {
                        created(written);
                    }
                    (restored != raw).then_some(restored)
                }
                Err(error) => {
                    tracing::error!(scope = SCOPE, note_id, %error, "could not bring back whiteboards of a put-back note");
                    None
                }
            }
        },
    )
}

impl CanvasService {
    /// Records that `note_id` is being removed, before its removal starts (#6703). A failed
    /// record is logged: it costs only the resume after a crash.
    pub fn mark_note_canvases_for_removal(&self, note_id: &str, now_ms: i64) {
        if let Err(error) = self.write::<_, StorageError>(|conn| {
            mark_note_canvases_for_removal_in(conn, note_id, now_ms)
        }) {
            tracing::warn!(
                scope = SCOPE,
                note_id,
                %error,
                "could not record a note removal for its canvases"
            );
        }
    }

    /// Finishes at vault open the canvas removals a crash or failure cut short (#6703).
    /// Only notes this device started removing are considered, and a note that is still live
    /// (its removal was refused or never ran) keeps its canvases: a note absent here for any
    /// other reason, such as one a sync has not delivered yet, is never treated as deleted.
    pub fn resume_note_canvas_removals(&self, now_ms: i64) -> Vec<String> {
        let pending = match self.write::<_, StorageError>(pending_note_removals) {
            Ok(pending) => pending,
            Err(error) => {
                tracing::warn!(scope = SCOPE, %error, "could not read pending note canvas removals");
                return Vec::new();
            }
        };
        let mut removed = Vec::new();
        for key in pending {
            let note_id = &key[PENDING_REMOVAL_PREFIX.len()..];
            let live = match self.write::<_, StorageError>(|conn| {
                let live = note_is_live(conn, note_id)?;
                if live {
                    conn.execute("DELETE FROM meta WHERE key = ?1", [&key])
                        .map_err(failed)?;
                }
                Ok(live)
            }) {
                Ok(live) => live,
                Err(error) => {
                    tracing::warn!(scope = SCOPE, note_id, %error, "could not check a pending note canvas removal");
                    continue;
                }
            };
            if !live {
                removed.extend(self.remove_note_canvases(note_id, now_ms));
            }
        }
        removed
    }

    /// Tombstones (if still live) and stashes every canvas owned by `note_id`, clearing their
    /// edges and releasing `canvas_files`. Never fails: a canvas that errors is logged and
    /// skipped so a finished note delete is never reported as failed. The pending removal
    /// record goes only once every board followed, so the next vault open retries the rest.
    pub fn remove_note_canvases(&self, note_id: &str, now_ms: i64) -> Vec<String> {
        prune_note_canvas_stash(&self.vault, now_ms);
        let mut failed_any = false;
        let targets = match self.write::<_, CanvasError>(|conn| {
            let candidates = owned_canvases_to_remove(conn, note_id)?;
            let mut out = Vec::with_capacity(candidates.len());
            for (id, live) in candidates {
                let path = match self.locate(conn, &id) {
                    Ok(Found::File { path, .. }) => Some(path),
                    Ok(Found::Outside | Found::None) => None,
                    Err(error) => {
                        failed_any = true;
                        tracing::error!(scope = SCOPE, id, %error, "could not locate a note's canvas; keeping it");
                        continue;
                    }
                };
                if live
                    && let Err(error) =
                        canvas::delete(conn, &id, self.canvases.device_id(), now_ms)
                {
                    failed_any = true;
                    tracing::error!(scope = SCOPE, id, %error, "could not delete a canvas with its note; keeping it");
                    continue;
                }
                out.push((id, path));
            }
            Ok(out)
        }) {
            Ok(targets) => targets,
            Err(error) => {
                tracing::error!(scope = SCOPE, note_id, %error, "could not look up canvases of a deleted note");
                return Vec::new();
            }
        };

        let mut deleted = Vec::with_capacity(targets.len());
        for (id, path) in targets {
            if let Err(error) = self.index.call_blocking(|index| edges::clear(index, &id)) {
                tracing::warn!(scope = SCOPE, id, %error, "could not clear edges of a deleted note canvas");
            }
            self.invalidate_token(&id);
            if let Some(path) = path
                && let Ok(absolute) = resolve_canvas_file(&self.vault, &path)
            {
                stash_document(&self.vault, &absolute, &id, now_ms, self.trash);
            }
            if let Err(error) = self.release_removed(std::slice::from_ref(&id)) {
                failed_any = true;
                tracing::warn!(scope = SCOPE, id, %error, "could not release path of a deleted note canvas");
            }
            deleted.push(id);
        }
        if !failed_any
            && let Err(error) = self.write::<_, StorageError>(|conn| {
                conn.execute(
                    "DELETE FROM meta WHERE key = ?1",
                    [pending_removal_key(note_id)],
                )
                .map(drop)
                .map_err(failed)
            })
        {
            tracing::warn!(scope = SCOPE, note_id, %error, "could not clear a finished note removal");
        }
        deleted
    }

    /// Vault-open sweep: prunes expired stashed canvases and stashes any note-owned canvas whose
    /// record was tombstoned with its note before the app could stash its `.excalidraw` file
    /// (e.g. an interrupted folder delete or crash). Locates each file by sidecar id as well as
    /// `canvas_files`, so a document moved outside the app is still stashed before adopt runs.
    pub(super) fn sweep_note_canvas_stash(&self, now_ms: i64) {
        prune_note_canvas_stash(&self.vault, now_ms);
        let pending = match self.write::<_, CanvasError>(|conn| {
            let ids = pending_deleted_owned_ids(conn)?;
            let mut out = Vec::with_capacity(ids.len());
            for id in ids {
                let path = match self.locate(conn, &id) {
                    Ok(Found::File { path, .. }) => Some(path),
                    Ok(Found::Outside | Found::None) => None,
                    Err(error) => {
                        tracing::warn!(scope = SCOPE, id, %error, "could not locate an unstashed note canvas");
                        continue;
                    }
                };
                out.push((id, path));
            }
            Ok(out)
        }) {
            Ok(pending) => pending,
            Err(error) => {
                tracing::warn!(scope = SCOPE, %error, "could not sweep unstashed note canvases");
                return;
            }
        };
        for (id, path) in pending {
            if let Err(error) = self.index.call_blocking(|index| edges::clear(index, &id)) {
                tracing::warn!(scope = SCOPE, id, %error, "could not clear edges of an unstashed note canvas");
            }
            self.invalidate_token(&id);
            if let Some(path) = path
                && let Ok(absolute) = resolve_canvas_file(&self.vault, &path)
            {
                stash_document(&self.vault, &absolute, &id, now_ms, self.trash);
            }
            let _ = self.release_removed(&[id]);
        }
    }
}

pub(super) fn note_is_live(conn: &Connection, note_id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM notes WHERE id = ?1 AND deleted_at IS NULL)
             OR EXISTS (SELECT 1 FROM journal_entries WHERE id = ?1 AND deleted_at IS NULL)",
        [note_id],
        |row| row.get(0),
    )
    .map_err(failed)
}

fn pending_note_removals(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn
        .prepare("SELECT key FROM meta WHERE substr(key, 1, length(?1)) = ?1 ORDER BY key")
        .map_err(failed)?;
    stmt.query_map([PENDING_REMOVAL_PREFIX], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Every canvas owned by `note_id` that needs tombstoning or stashing: live canvases, plus any
/// already tombstoned with this note that still has a `canvas_files` row or shares the note's
/// `deleted_at` timestamp (excluding canvases the user deleted on their own earlier).
fn owned_canvases_to_remove(
    conn: &Connection,
    note_id: &str,
) -> Result<Vec<(String, bool)>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT c.id, c.deleted_at IS NULL
             FROM canvases c
             WHERE c.owner_note_id = ?1
               AND (
                   c.deleted_at IS NULL
                   OR EXISTS (SELECT 1 FROM canvas_files f WHERE f.canvas_id = c.id)
                   OR c.deleted_at = (
                       SELECT deleted_at FROM sync_items
                       WHERE item_type IN ('note', 'journal') AND item_id = ?1
                   )
               )
             ORDER BY c.id",
        )
        .map_err(failed)?;
    stmt.query_map([note_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Deleted note-owned canvases whose file was not stashed before the app stopped.
fn pending_deleted_owned_ids(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT c.id
             FROM canvases c
             JOIN canvas_files f ON f.canvas_id = c.id
             JOIN sync_items n ON n.item_type IN ('note', 'journal') AND n.item_id = c.owner_note_id
             WHERE c.deleted_at IS NOT NULL
               AND c.owner_note_id IS NOT NULL
               AND n.deleted_at IS NOT NULL
             ORDER BY c.id",
        )
        .map_err(failed)?;
    stmt.query_map([], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: format!("note_owned_canvases: {error}"),
    }
}
