//! Deterministic-id idempotent restore of stashed note-owned whiteboards (#6668).
//! Split from `note_owned.rs` for the module line ceiling.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::io;
use std::path::Path;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use memry_core::api::errors::StorageError;
use memry_core::domain::canvas::file_format::{read_file_meta, strip_file_meta, with_file_meta};
use memry_core::domain::canvas::{
    self, CanvasEdit, NewCanvas, Updated, canonical_scene, sync_hold,
};
use memry_core::markdown::schema::blocks::embeds::parse_whiteboard_line;
use memry_core::markdown::shared::markdown_code::{LegacyReading, mask_markdown_code};
use rusqlite::{Connection, OptionalExtension, params};
use sha2::{Digest as _, Sha256};

use super::{SCOPE, failed, is_expired, note_is_live, stash_path};
use crate::canvas::files::{self, FileRow};
use crate::canvas::scene_file::{
    Expect, WriteError, allocate_canvas_path, folder_of_canvas_path, list_canvas_files,
    read_canvas_file, resolve_canvas_file, write_canvas_file,
};
use crate::canvas::service::{CanvasError, CanvasService, Written, meta, written};
use crate::canvas::views::CanvasSummaryView;

const RESTORE_PENDING_PREFIX: &str = "canvas.restore_pending.v1:";

/// What a successful whiteboard restore produced.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RestoredCanvas {
    pub summary: CanvasSummaryView,
    /// `Some` on the one call that should announce `canvas:created` (and `canvas:too-large`
    /// when over cap) to the renderer; `None` if already announced or deleted since.
    pub announce: Option<Written>,
}

/// A board prepared for restore, before its stash is dropped and its creation announced.
struct Restore {
    written: Written,
    /// The stash still existed when this restore began: no restore of the stash had finished.
    unfinished: bool,
}

/// Metadata of a deleted canvas needed to bring it back.
struct DeletedRow {
    title: Option<String>,
    folder: Option<String>,
    icon: Option<String>,
    icon_color: Option<String>,
}

fn pending_key(canvas_id: &str) -> String {
    format!("{RESTORE_PENDING_PREFIX}{canvas_id}")
}

/// Deterministic id for bringing `canvas_id` back for `note_id`: SHA-256 base64url truncated to
/// 21 chars (the `generateId` alphabet and length), matching Electron's `restoredCanvasId`.
pub fn restored_canvas_id(canvas_id: &str, note_id: &str) -> String {
    let digest =
        Sha256::digest(format!("memry-note-canvas-restore\0{canvas_id}\0{note_id}").as_bytes());
    URL_SAFE_NO_PAD.encode(digest).chars().take(21).collect()
}

impl CanvasService {
    /// The whiteboard block's restore: brings back a canvas deleted with its note for `note_id`,
    /// idempotently under [`restored_canvas_id`], announcing it at most once.
    pub fn restore_note_canvas(
        &self,
        canvas_id: &str,
        note_id: &str,
        now_ms: i64,
    ) -> Result<Option<RestoredCanvas>, CanvasError> {
        let Some(restore) = self.begin_note_canvas_restore(canvas_id, note_id, now_ms)? else {
            return Ok(None);
        };
        Ok(Some(self.finish_restore(canvas_id, restore)?))
    }

    /// Brings back every stashed board named by a whole `![whiteboard](memry://canvas/<id>)`
    /// line outside code in `body`, writes the rewritten body through `write` leaving every
    /// other byte untouched, then announces each newly restored board and drops its stash.
    pub fn restore_note_canvases_in_body<F>(
        &self,
        note_id: &str,
        body: &str,
        mut write: F,
        now_ms: i64,
    ) -> Result<(String, Vec<Written>), CanvasError>
    where
        F: FnMut(&str) -> Result<(), String>,
    {
        if !body.contains("memry://canvas/") {
            return Ok((body.to_owned(), Vec::new()));
        }
        let masked = mask_markdown_code(body, LegacyReading::default());
        let mut restores: HashMap<String, Option<Restore>> = HashMap::new();
        let mut order: Vec<String> = Vec::new();
        let mut out_lines: Vec<String> = Vec::new();
        let mut changed = false;
        for (orig, mask) in body.split('\n').zip(masked.split('\n')) {
            let trimmed = mask.strip_suffix('\r').unwrap_or(mask);
            if let Some(old_id) = parse_whiteboard_line(trimmed) {
                if !restores.contains_key(old_id) {
                    let begun = self.begin_note_canvas_restore(old_id, note_id, now_ms)?;
                    restores.insert(old_id.to_owned(), begun);
                    order.push(old_id.to_owned());
                }
                if let Some(Some(restore)) = restores.get(old_id) {
                    changed = true;
                    let cr = if orig.ends_with('\r') { "\r" } else { "" };
                    out_lines.push(format!(
                        "![whiteboard](memry://canvas/{}){cr}",
                        restore.written.canvas.summary.id
                    ));
                    continue;
                }
            }
            out_lines.push(orig.to_owned());
        }
        if !changed {
            return Ok((body.to_owned(), Vec::new()));
        }
        let restored = out_lines.join("\n");
        write(&restored).map_err(CanvasError::PutBackWrite)?;
        let mut announced = Vec::new();
        for old_id in order {
            if let Some(Some(restore)) = restores.remove(&old_id) {
                let done = self.finish_restore(&old_id, restore)?;
                if let Some(written) = done.announce {
                    announced.push(written);
                }
            }
        }
        Ok((restored, announced))
    }

    fn begin_note_canvas_restore(
        &self,
        canvas_id: &str,
        note_id: &str,
        now_ms: i64,
    ) -> Result<Option<Restore>, CanvasError> {
        let Some(stashed) = stash_path(&self.vault, canvas_id) else {
            return Ok(None);
        };
        let id = restored_canvas_id(canvas_id, note_id);
        let begun = self.write::<_, CanvasError>(|conn| {
            let Some(deleted) = deleted_canvas_row(conn, canvas_id)? else {
                return Ok(None);
            };
            if !note_is_live(conn, note_id)? {
                return Ok(None);
            }
            let unfinished = stashed.exists();
            let prior: Option<Option<i64>> = conn
                .query_row(
                    "SELECT deleted_at FROM canvases WHERE id = ?1",
                    [&id],
                    |row| row.get(0),
                )
                .optional()
                .map_err(failed)?;
            let (out, created_here) = if let Some(prior_deleted_at) = prior {
                // Deleted since it came back: the user's delete stands.
                if prior_deleted_at.is_some() {
                    return Ok(None);
                }
                let Some(mut live) = canvas::get(conn, &id)? else {
                    return Ok(None);
                };
                if live.owner_note_id.as_deref() != Some(note_id) {
                    // A run cut short between the document and its row leaves a file that
                    // reconcile adopts as a free-standing canvas: give it back to this note.
                    let edit = CanvasEdit {
                        owner_note_id: Some(Some(note_id)),
                        ..CanvasEdit::default()
                    };
                    if let Updated::Saved(saved) =
                        canvas::update(conn, &id, &edit, self.canvases.device_id(), now_ms)?
                    {
                        live = saved.canvas;
                    }
                }
                let scene = live.scene.clone();
                let sync = sync_hold(&scene);
                (written(live, scene, sync), false)
            } else {
                match is_expired(&stashed, now_ms) {
                    Ok(true) => {
                        let _ = fs::remove_file(&stashed);
                        return Ok(None);
                    }
                    Ok(false) => {}
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                    Err(error) => return Err(CanvasError::Write(WriteError::Io(error))),
                }
                let content = match fs::read_to_string(&stashed) {
                    Ok(content) => content,
                    Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                    Err(error) => return Err(CanvasError::Write(WriteError::Io(error))),
                };
                let scene = canonical_scene(&strip_file_meta(&content))?;
                // Reuse the document an earlier interrupted restore of this deterministic id left
                // on disk without a row, so a retry never mints a second file that reconcile would
                // adopt as a second canvas (#6703).
                let orphan = find_canvas_file_by_id(&self.vault, &id);
                let (path, expect, reused) = match &orphan {
                    Some((orphan_path, orphan_sha256)) => (
                        orphan_path.clone(),
                        Expect::Unchanged(orphan_sha256.as_str()),
                        true,
                    ),
                    None => (
                        allocate_canvas_path(
                            &self.vault,
                            deleted.title.as_deref(),
                            &HashSet::new(),
                            None,
                            deleted.folder.as_deref(),
                        )?,
                        Expect::New,
                        false,
                    ),
                };
                let folder = folder_of_canvas_path(&path);
                let text = with_file_meta(&scene, &meta(&id, now_ms, now_ms));
                let sha256 = write_canvas_file(&self.vault, &path, &text, expect)?;
                let record = NewCanvas {
                    id: Some(&id),
                    title: deleted.title.as_deref(),
                    folder: folder.as_deref(),
                    icon: deleted.icon.as_deref(),
                    icon_color: deleted.icon_color.as_deref(),
                    owner_note_id: Some(note_id),
                    scene: Some(&scene),
                };
                let saved = canvas::create(
                    conn,
                    &record,
                    self.canvases.vault_id(),
                    self.canvases.device_id(),
                    now_ms,
                )
                .inspect_err(|_| {
                    if !reused && let Ok(abs) = resolve_canvas_file(&self.vault, &path) {
                        let _ = fs::remove_file(abs);
                    }
                })?;
                let row = FileRow {
                    path,
                    sha256: sha256.clone(),
                    record_sha256: Some(files::scene_sha256(&saved.canvas.scene)),
                };
                files::put(conn, &id, &row, now_ms)?;
                conn.execute(
                    "INSERT OR REPLACE INTO meta (key, value) VALUES (?1, '1')",
                    [pending_key(&id)],
                )
                .map_err(failed)?;
                let out = written(saved.canvas, strip_file_meta(&text), saved.sync);
                if let Some(token) = out.canvas.sha256.as_deref() {
                    self.cache_token(&id, &sha256, token);
                }
                (out, true)
            };
            if unfinished {
                // Images resolve through rows keyed by canvas id; copied again on a reuse in
                // case a prior run stopped between creating the canvas and copying its rows.
                copy_canvas_assets(conn, canvas_id, &id)?;
            }
            Ok(Some((
                Restore {
                    written: out,
                    unfinished,
                },
                created_here,
            )))
        })?;
        let Some((restore, created_here)) = begun else {
            return Ok(None);
        };
        if created_here {
            self.rewrite_edges(
                &restore.written.canvas.summary.id,
                &restore.written.canvas.scene,
            )?;
        }
        Ok(Some(restore))
    }

    fn finish_restore(
        &self,
        old_id: &str,
        restore: Restore,
    ) -> Result<RestoredCanvas, CanvasError> {
        let summary = restore.written.canvas.summary.clone();
        if !restore.unfinished {
            return Ok(RestoredCanvas {
                summary,
                announce: None,
            });
        }
        let id = summary.id.clone();
        let should_announce = self.write::<_, StorageError>(|conn| {
            let live = canvas::get(conn, &id)?.is_some();
            let claimed = conn
                .execute("DELETE FROM meta WHERE key = ?1", [pending_key(&id)])
                .map_err(failed)?;
            Ok(live && claimed > 0)
        })?;
        if let Some(stashed) = stash_path(&self.vault, old_id)
            && let Err(error) = fs::remove_file(&stashed)
            && error.kind() != io::ErrorKind::NotFound
        {
            // The canvas is live and reused by the next restore; the stash only lingers until
            // the grace period prunes it.
            tracing::warn!(scope = SCOPE, id = old_id, kind = ?error.kind(), "could not drop the stash of a restored whiteboard");
        }
        Ok(RestoredCanvas {
            summary,
            announce: should_announce.then_some(restore.written),
        })
    }
}

fn deleted_canvas_row(
    conn: &Connection,
    canvas_id: &str,
) -> Result<Option<DeletedRow>, StorageError> {
    conn.query_row(
        "SELECT c.title, c.folder, c.icon, ic.icon_color
         FROM canvases c
         LEFT JOIN item_icon_colors ic ON ic.item_type = 'canvas' AND ic.item_id = c.id
         WHERE c.id = ?1 AND c.deleted_at IS NOT NULL",
        [canvas_id],
        |row| {
            Ok(DeletedRow {
                title: row.get(0)?,
                folder: row.get(1)?,
                icon: row.get(2)?,
                icon_color: row.get(3)?,
            })
        },
    )
    .optional()
    .map_err(failed)
}

/// The document of canvas `id`, read by its sidecar. A restore writes the document before the
/// row, so a crash or a failed insert in between leaves one behind for the next restore with the
/// same deterministic id (#6703).
fn find_canvas_file_by_id(vault: &Path, id: &str) -> Option<(String, String)> {
    for path in list_canvas_files(vault) {
        let document = match read_canvas_file(vault, &path) {
            Ok(Some(document)) => document,
            Ok(None) => continue,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    %error,
                    "could not read a canvas document while looking for a restore cut short"
                );
                continue;
            }
        };
        if read_file_meta(&document.text, 0).is_some_and(|meta| meta.id == id) {
            return Some((path, document.sha256));
        }
    }
    None
}

fn copy_canvas_assets(conn: &Connection, from_id: &str, to_id: &str) -> Result<(), StorageError> {
    conn.execute(
        "INSERT OR IGNORE INTO canvas_assets (
             vault_id, canvas_id, content_hash, attachment_id, file_id, filename, mime_type,
             size_bytes, chunk_hashes, created_at
         )
         SELECT vault_id, ?2, content_hash, attachment_id, file_id, filename, mime_type,
                size_bytes, chunk_hashes, created_at
         FROM canvas_assets WHERE canvas_id = ?1",
        params![from_id, to_id],
    )
    .map_err(failed)?;
    Ok(())
}
