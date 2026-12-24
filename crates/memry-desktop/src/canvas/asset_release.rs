//! Desktop's [`CanvasAssets`] source for [`memry_core::sync::attachments::release::release_due`]:
//! ports the canvas half of Electron's `stillReferenced` and `releaseCanvas`
//! (`apps/desktop/src/main/sync/deleted-asset-release.ts`).

use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::{fs, io};

use memry_core::api::errors::StorageError;
use memry_core::domain::canvas::file_format::strip_file_meta;
use memry_core::storage::nested_tx;
use memry_core::sync::attachments::release::{CanvasAsset, CanvasAssets, CanvasKept};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::assets::{shown_hashes, store_file};
use super::scene_file::read_canvas_file;

const SCOPE: &str = "CanvasAssetRelease";

/// One full `canvas_assets` row, so a kept row can be moved to a live canvas
/// restored from the OS trash under a new id.
struct FullAssetRow {
    vault_id: String,
    content_hash: String,
    attachment_id: String,
    file_id: String,
    filename: String,
    mime_type: String,
    size_bytes: i64,
    chunk_hashes: String,
    created_at: i64,
}

/// Reads and settles desktop `canvas_assets` rows and `attachments/canvas-assets/`
/// files for one vault's deleted-asset release passes.
pub struct DesktopCanvasAssets {
    vault: PathBuf,
    /// First live canvas whose scene shows each content hash, populated by
    /// [`Self::kept`] and read by [`Self::settle`].
    live_scene_owners: Mutex<BTreeMap<String, String>>,
}

impl DesktopCanvasAssets {
    pub fn new(vault: PathBuf) -> Self {
        Self {
            vault,
            live_scene_owners: Mutex::new(BTreeMap::new()),
        }
    }

    fn scene_text(&self, file_path: Option<&str>, payload: Option<&str>) -> Option<String> {
        if let Some(rel) = file_path
            && let Ok(Some(doc)) = read_canvas_file(&self.vault, rel)
        {
            return Some(strip_file_meta(&doc.text));
        }
        payload
            .and_then(|raw| serde_json::from_str::<Value>(raw).ok())
            .and_then(|val| val.get("scene").and_then(Value::as_str).map(str::to_owned))
    }
}

impl CanvasAssets for DesktopCanvasAssets {
    fn is_live(&self, conn: &Connection, canvas_id: &str) -> Result<bool, StorageError> {
        conn.query_row(
            "SELECT 1 FROM canvases WHERE id = ?1 AND deleted_at IS NULL",
            params![canvas_id],
            |_| Ok(()),
        )
        .optional()
        .map(|row| row.is_some())
        .map_err(failed)
    }

    fn assets(&self, conn: &Connection, canvas_id: &str) -> Result<Vec<CanvasAsset>, StorageError> {
        let mut stmt = conn
            .prepare(
                "SELECT content_hash, attachment_id, chunk_hashes
                 FROM canvas_assets
                 WHERE canvas_id = ?1
                 ORDER BY rowid",
            )
            .map_err(failed)?;
        stmt.query_map(params![canvas_id], |row| {
            let chunk_hashes: String = row.get(2)?;
            Ok(CanvasAsset {
                content_hash: row.get(0)?,
                attachment_id: row.get(1)?,
                chunk_hashes: serde_json::from_str(&chunk_hashes).unwrap_or_default(),
            })
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
    }

    fn kept(&self, conn: &Connection, grace_start_ms: i64) -> Result<CanvasKept, StorageError> {
        let mut kept = CanvasKept::default();
        let mut owners: BTreeMap<String, String> = BTreeMap::new();

        // Live canvases' scenes (disk document first, synced payload fallback).
        let mut live_stmt = conn
            .prepare(
                "SELECT c.id, f.file_path, s.payload
                 FROM canvases c
                 LEFT JOIN canvas_files f ON f.canvas_id = c.id
                 LEFT JOIN sync_items s ON s.item_type = 'canvas' AND s.item_id = c.id
                 WHERE c.deleted_at IS NULL
                 ORDER BY c.id",
            )
            .map_err(failed)?;
        let live_rows = live_stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            })
            .map_err(failed)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failed)?;
        for (canvas_id, file_path, payload) in live_rows {
            let Some(scene) = self.scene_text(file_path.as_deref(), payload.as_deref()) else {
                continue;
            };
            let Ok(Value::Object(parsed)) = serde_json::from_str::<Value>(&scene) else {
                continue;
            };
            for hash in shown_hashes(&parsed) {
                kept.content_hashes.insert(hash.clone());
                owners.entry(hash).or_insert_with(|| canvas_id.clone());
            }
        }

        // Recorded asset rows of live canvases and canvases still inside the grace period.
        let mut rows_stmt = conn
            .prepare(
                "SELECT a.content_hash
                 FROM canvas_assets a
                 JOIN canvases c ON c.id = a.canvas_id
                 WHERE c.deleted_at IS NULL OR c.deleted_at > ?1",
            )
            .map_err(failed)?;
        let hashes = rows_stmt
            .query_map(params![grace_start_ms], |row| row.get::<_, String>(0))
            .map_err(failed)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failed)?;
        kept.content_hashes.extend(hashes);

        // Every attachment id recorded under a kept content hash stays kept too.
        let mut att_stmt = conn
            .prepare("SELECT attachment_id FROM canvas_assets WHERE content_hash = ?1")
            .map_err(failed)?;
        for hash in &kept.content_hashes {
            let ids = att_stmt
                .query_map(params![hash], |row| row.get::<_, String>(0))
                .map_err(failed)?
                .collect::<Result<Vec<_>, _>>()
                .map_err(failed)?;
            kept.attachment_ids.extend(ids);
        }

        *self
            .live_scene_owners
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = owners;
        Ok(kept)
    }

    fn settle(
        &self,
        conn: &Connection,
        canvas_id: &str,
        freed: &[CanvasAsset],
    ) -> Result<(), StorageError> {
        let mut stmt = conn
            .prepare(
                "SELECT vault_id, content_hash, attachment_id, file_id, filename,
                        mime_type, size_bytes, chunk_hashes, created_at
                 FROM canvas_assets
                 WHERE canvas_id = ?1
                 ORDER BY rowid",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![canvas_id], |row| {
                Ok(FullAssetRow {
                    vault_id: row.get(0)?,
                    content_hash: row.get(1)?,
                    attachment_id: row.get(2)?,
                    file_id: row.get(3)?,
                    filename: row.get(4)?,
                    mime_type: row.get(5)?,
                    size_bytes: row.get(6)?,
                    chunk_hashes: row.get(7)?,
                    created_at: row.get(8)?,
                })
            })
            .map_err(failed)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failed)?;

        let freed_hashes: HashSet<&str> = freed.iter().map(|a| a.content_hash.as_str()).collect();
        let owners = self
            .live_scene_owners
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();

        let tx = nested_tx::begin(conn).map_err(failed)?;
        let mut freed_candidates: Vec<(String, String)> = Vec::new();
        for row in rows {
            let is_freed = freed_hashes.contains(row.content_hash.as_str());
            if !is_freed {
                let elsewhere: bool = tx
                    .query_row(
                        "SELECT EXISTS (
                             SELECT 1 FROM canvas_assets
                             WHERE content_hash = ?1 AND canvas_id != ?2
                         )",
                        params![row.content_hash, canvas_id],
                        |r| r.get(0),
                    )
                    .map_err(failed)?;
                if !elsewhere {
                    let Some(owner) = owners.get(&row.content_hash) else {
                        // Kept only by a note reference: leave the row on the deleted canvas.
                        continue;
                    };
                    tx.execute(
                        "INSERT OR IGNORE INTO canvas_assets (
                             vault_id, canvas_id, content_hash, attachment_id, file_id,
                             filename, mime_type, size_bytes, chunk_hashes, created_at
                         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
                        params![
                            row.vault_id,
                            owner,
                            row.content_hash,
                            row.attachment_id,
                            row.file_id,
                            row.filename,
                            row.mime_type,
                            row.size_bytes,
                            row.chunk_hashes,
                            row.created_at,
                        ],
                    )
                    .map_err(failed)?;
                }
            }
            tx.execute(
                "DELETE FROM canvas_assets WHERE canvas_id = ?1 AND content_hash = ?2",
                params![canvas_id, row.content_hash],
            )
            .map_err(failed)?;
            if is_freed {
                freed_candidates.push((row.content_hash, row.filename));
            }
        }

        let mut unshared_files = Vec::new();
        for (content_hash, filename) in freed_candidates {
            let shared: bool = tx
                .query_row(
                    "SELECT EXISTS (SELECT 1 FROM canvas_assets WHERE content_hash = ?1)",
                    params![content_hash],
                    |r| r.get(0),
                )
                .map_err(failed)?;
            if !shared {
                unshared_files.push(filename);
            }
        }
        tx.commit().map_err(failed)?;

        for filename in unshared_files {
            let Ok(path) = store_file(&self.vault, &filename) else {
                tracing::warn!(
                    scope = SCOPE,
                    canvas_id,
                    "skipping removal of canvas asset path outside the store"
                );
                continue;
            };
            if let Err(error) = fs::remove_file(&path)
                && error.kind() != io::ErrorKind::NotFound
            {
                tracing::warn!(
                    scope = SCOPE,
                    canvas_id,
                    %error,
                    "could not remove a freed canvas asset file"
                );
            }
        }
        Ok(())
    }
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: format!("canvas_assets: {error}"),
    }
}
