//! Desktop's [`CanvasAssets`] source for [`memry_core::sync::attachments::release::release_due`]:
//! ports the canvas half of Electron's `stillReferenced` and `releaseCanvas`
//! (`apps/desktop/src/main/sync/deleted-asset-release.ts`).

use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::fmt::Write as _;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};
use std::{fs, io};

use memry_core::api::errors::StorageError;
use memry_core::storage::nested_tx;
use memry_core::sync::attachments::release::{CanvasAsset, CanvasAssets, CanvasKept};
use rusqlite::{Connection, OptionalExtension, params, params_from_iter};
use serde::Deserialize;
use serde_json::Value;

use super::assets::{STORE_DIR, shown_hashes_from_json, store_file};
use super::scene_file::read_canvas_text;

const SCOPE: &str = "CanvasAssetRelease";
const HASH_CHUNK_SIZE: usize = 500;

#[derive(Deserialize)]
struct PayloadScene {
    #[serde(default)]
    scene: Option<Value>,
}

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
            && let Ok(Some(text)) = read_canvas_text(&self.vault, rel)
        {
            return text.contains(STORE_DIR).then_some(text);
        }
        let raw = payload?;
        if !raw.contains(STORE_DIR) {
            return None;
        }
        serde_json::from_str::<PayloadScene>(raw)
            .ok()
            .and_then(|val| val.scene.and_then(|s| s.as_str().map(str::to_owned)))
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
            for hash in shown_hashes_from_json(&scene) {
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
        kept.attachment_ids
            .extend(attachment_ids_for_hashes(conn, &kept.content_hashes)?);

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

        if rows.is_empty() {
            return Ok(());
        }

        let freed_hashes: HashSet<&str> = freed.iter().map(|a| a.content_hash.as_str()).collect();
        let owners = self
            .live_scene_owners
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();

        let tx = nested_tx::begin(conn).map_err(failed)?;
        let row_hashes: Vec<&str> = rows.iter().map(|r| r.content_hash.as_str()).collect();
        let elsewhere_hashes = hashes_elsewhere(&tx, canvas_id, &row_hashes)?;
        let mut unshared_files = Vec::new();
        for row in rows {
            let is_freed = freed_hashes.contains(row.content_hash.as_str());
            let elsewhere = elsewhere_hashes.contains(&row.content_hash);
            if !is_freed && !elsewhere {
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
            tx.execute(
                "DELETE FROM canvas_assets WHERE canvas_id = ?1 AND content_hash = ?2",
                params![canvas_id, row.content_hash],
            )
            .map_err(failed)?;
            if is_freed && !elsewhere {
                unshared_files.push(row.filename);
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

fn distinct_vault_ids(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn
        .prepare("SELECT DISTINCT vault_id FROM canvas_assets")
        .map_err(failed)?;
    stmt.query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)
}

fn numbered_placeholders(start_index: usize, count: usize) -> String {
    let mut sql = String::with_capacity(count * 5);
    for offset in 0..count {
        if offset > 0 {
            sql.push(',');
        }
        let _ = write!(sql, "?{}", start_index + offset);
    }
    sql
}

fn attachment_ids_for_hashes(
    conn: &Connection,
    hashes: &BTreeSet<String>,
) -> Result<Vec<String>, StorageError> {
    if hashes.is_empty() {
        return Ok(Vec::new());
    }
    let vault_ids = distinct_vault_ids(conn)?;
    if vault_ids.is_empty() {
        return Ok(Vec::new());
    }
    let hash_list: Vec<&str> = hashes.iter().map(String::as_str).collect();
    let mut ids = Vec::new();
    for chunk in hash_list.chunks(HASH_CHUNK_SIZE) {
        let placeholders = numbered_placeholders(2, chunk.len());
        let sql = format!(
            "SELECT attachment_id FROM canvas_assets
             WHERE vault_id = ?1 AND content_hash IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        for vault_id in &vault_ids {
            let params = std::iter::once(vault_id.as_str()).chain(chunk.iter().copied());
            let mut rows = stmt.query(params_from_iter(params)).map_err(failed)?;
            while let Some(row) = rows.next().map_err(failed)? {
                ids.push(row.get::<_, String>(0).map_err(failed)?);
            }
        }
    }
    Ok(ids)
}

fn hashes_elsewhere(
    conn: &Connection,
    canvas_id: &str,
    hashes: &[&str],
) -> Result<HashSet<String>, StorageError> {
    if hashes.is_empty() {
        return Ok(HashSet::new());
    }
    let vault_ids = distinct_vault_ids(conn)?;
    if vault_ids.is_empty() {
        return Ok(HashSet::new());
    }
    let mut found = HashSet::new();
    for chunk in hashes.chunks(HASH_CHUNK_SIZE) {
        let placeholders = numbered_placeholders(3, chunk.len());
        let sql = format!(
            "SELECT DISTINCT content_hash FROM canvas_assets
             WHERE vault_id = ?1 AND content_hash IN ({placeholders}) AND canvas_id != ?2"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        for vault_id in &vault_ids {
            let params = [vault_id.as_str(), canvas_id]
                .into_iter()
                .chain(chunk.iter().copied());
            let mut rows = stmt.query(params_from_iter(params)).map_err(failed)?;
            while let Some(row) = rows.next().map_err(failed)? {
                found.insert(row.get::<_, String>(0).map_err(failed)?);
            }
        }
    }
    Ok(found)
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: format!("canvas_assets: {error}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use memry_core::storage::open_data;
    use serde_json::json;

    fn eqp(conn: &Connection, sql: &str, param_count: usize) -> Vec<String> {
        let mut stmt = conn.prepare(&format!("EXPLAIN QUERY PLAN {sql}")).unwrap();
        stmt.query_map(
            params_from_iter(std::iter::repeat_n("x", param_count)),
            |row| row.get::<_, String>(3),
        )
        .unwrap()
        .map(Result::unwrap)
        .collect()
    }

    fn seed_canvas(conn: &Connection, vault_id: &str, id: &str, deleted_at: Option<i64>) {
        conn.execute(
            "INSERT INTO canvases (id, vault_id, title, deleted_at) VALUES (?1, ?2, ?3, ?4)",
            params![id, vault_id, id, deleted_at],
        )
        .unwrap();
    }

    fn seed_asset_row(
        conn: &Connection,
        vault_id: &str,
        canvas_id: &str,
        hash: &str,
        att_id: &str,
    ) {
        conn.execute(
            "INSERT INTO canvas_assets (
                 vault_id, canvas_id, content_hash, attachment_id, file_id,
                 filename, mime_type, size_bytes, chunk_hashes, created_at
             ) VALUES (?1, ?2, ?3, ?4, 'f1', ?5, 'image/png', 10, '[\"c1\"]', 1000)",
            params![vault_id, canvas_id, hash, att_id, format!("{hash}.png")],
        )
        .unwrap();
    }

    #[test]
    fn canvas_assets_queries_use_dedup_index_pre_and_post_analyze() {
        let dir = tempfile::tempdir().unwrap();
        let db = open_data(&dir.path().join("data.db")).unwrap();
        db.call_blocking(|conn| {
            seed_canvas(conn, "v1", "c-live", None);
            seed_canvas(conn, "v1", "c-del", Some(100));
            for i in 0..1_200 {
                let h = format!("{i:064x}");
                let cid = if i < 600 { "c-live" } else { "c-del" };
                seed_asset_row(conn, "v1", cid, &h, &format!("att-{i}"));
            }

            let placeholders_att = numbered_placeholders(2, 10);
            let sql_att = format!(
                "SELECT attachment_id FROM canvas_assets \
                 WHERE vault_id = ?1 AND content_hash IN ({placeholders_att})"
            );
            let placeholders_else = numbered_placeholders(3, 10);
            let sql_else = format!(
                "SELECT DISTINCT content_hash FROM canvas_assets \
                 WHERE vault_id = ?1 AND content_hash IN ({placeholders_else}) AND canvas_id != ?2"
            );
            let placeholders_500 = numbered_placeholders(2, HASH_CHUNK_SIZE);
            let sql_att_500 = format!(
                "SELECT attachment_id FROM canvas_assets \
                 WHERE vault_id = ?1 AND content_hash IN ({placeholders_500})"
            );

            for phase in ["pre-ANALYZE", "post-ANALYZE"] {
                if phase == "post-ANALYZE" {
                    conn.execute_batch("ANALYZE").unwrap();
                }
                for (name, sql, param_count) in [
                    ("att_10", &sql_att, 11usize),
                    ("else_10", &sql_else, 12usize),
                    ("att_500", &sql_att_500, 1 + HASH_CHUNK_SIZE),
                ] {
                    let plan = eqp(conn, sql, param_count);
                    let joined = plan.join(" | ");
                    assert!(
                        joined.contains("idx_canvas_assets_dedup"),
                        "{phase} {name} must use idx_canvas_assets_dedup, got: {joined}"
                    );
                    assert!(
                        !joined.contains("SCAN canvas_assets"),
                        "{phase} {name} must not SCAN canvas_assets, got: {joined}"
                    );
                }
            }
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn kept_handles_escaped_json_over_500_hashes_no_asset_canvases_and_deleted_grace() {
        let dir = tempfile::tempdir().unwrap();
        let db = open_data(&dir.path().join("data.db")).unwrap();
        let escaped_hash = "a".repeat(64);
        let unescaped_hash = "b".repeat(64);
        let escaped_scene = format!(
            r#"{{"elements":[],"files":{{"f1":{{"dataURL":"memry-file:\/\/local\/vault\/attachments\/canvas-assets\/{escaped_hash}.png"}}}}}}"#
        );
        let plain_scene = json!({
            "elements": [],
            "files": {
                "f1": { "dataURL": format!("memry-file://local/vault/attachments/canvas-assets/{unescaped_hash}.png") }
            }
        })
        .to_string();
        let no_asset_scene = json!({
            "elements": [{"id": "e1", "type": "rectangle"}],
            "files": {}
        })
        .to_string();

        db.call_blocking(|conn| {
            seed_canvas(conn, "v1", "c-escaped", None);
            seed_canvas(conn, "v1", "c-plain", None);
            seed_canvas(conn, "v1", "c-empty", None);
            seed_canvas(conn, "v1", "c-grace", Some(2_000));
            seed_canvas(conn, "v1", "c-expired", Some(500));

            for (cid, scene) in [
                ("c-escaped", &escaped_scene),
                ("c-plain", &plain_scene),
                ("c-empty", &no_asset_scene),
            ] {
                let payload = json!({ "id": cid, "scene": scene }).to_string();
                conn.execute(
                    "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                     VALUES ('canvas', ?1, ?2, 'full', 1000)",
                    params![cid, payload],
                )
                .unwrap();
            }

            // Attachment rows for scene hashes across two vault_ids, plus >500 grace hashes.
            seed_asset_row(conn, "", "c-expired", &escaped_hash, "att-escaped");
            seed_asset_row(conn, "v1", "c-expired", &unescaped_hash, "att-plain");
            seed_asset_row(conn, "v1", "c-expired", &"f".repeat(64), "att-expired-only");
            for i in 0..620 {
                let h = format!("{i:064x}");
                seed_asset_row(conn, "v1", "c-grace", &h, &format!("att-grace-{i}"));
            }

            let source = DesktopCanvasAssets::new(dir.path().to_path_buf());
            let kept = source.kept(conn, 1_000).unwrap();

            assert!(kept.content_hashes.contains(&escaped_hash));
            assert!(kept.content_hashes.contains(&unescaped_hash));
            assert!(kept.attachment_ids.contains("att-escaped"));
            assert!(kept.attachment_ids.contains("att-plain"));
            assert!(!kept.content_hashes.contains(&"f".repeat(64)));
            assert!(!kept.attachment_ids.contains("att-expired-only"));
            for i in 0..620 {
                let h = format!("{i:064x}");
                assert!(kept.content_hashes.contains(&h));
                assert!(kept.attachment_ids.contains(&format!("att-grace-{i}")));
            }
            assert_eq!(kept.content_hashes.len(), 622);
            assert_eq!(kept.attachment_ids.len(), 622);
            Ok(())
        })
        .unwrap();
    }

    #[test]
    fn settle_preserves_shared_files_across_vaults_and_removes_unshared_freed_files() {
        let dir = tempfile::tempdir().unwrap();
        let db = open_data(&dir.path().join("data.db")).unwrap();
        let store = dir.path().join("attachments").join("canvas-assets");
        fs::create_dir_all(&store).unwrap();
        let h_unshared = "1".repeat(64);
        let h_shared = "2".repeat(64);
        let h_note_kept = "3".repeat(64);
        for h in [&h_unshared, &h_shared, &h_note_kept] {
            fs::write(store.join(format!("{h}.png")), b"png").unwrap();
        }
        db.call_blocking(|conn| {
            seed_canvas(conn, "v1", "c-del", Some(100));
            seed_canvas(conn, "v2", "c-other", None);
            seed_asset_row(conn, "v1", "c-del", &h_unshared, "att-1");
            seed_asset_row(conn, "v1", "c-del", &h_shared, "att-2");
            seed_asset_row(conn, "v2", "c-other", &h_shared, "att-2");
            seed_asset_row(conn, "v1", "c-del", &h_note_kept, "att-3");

            let source = DesktopCanvasAssets::new(dir.path().to_path_buf());
            let freed = vec![
                CanvasAsset {
                    content_hash: h_unshared.clone(),
                    attachment_id: "att-1".to_owned(),
                    chunk_hashes: vec![],
                },
                CanvasAsset {
                    content_hash: h_shared.clone(),
                    attachment_id: "att-2".to_owned(),
                    chunk_hashes: vec![],
                },
            ];
            source.settle(conn, "c-del", &freed).unwrap();

            assert!(!store.join(format!("{h_unshared}.png")).exists());
            assert!(store.join(format!("{h_shared}.png")).exists());
            assert!(store.join(format!("{h_note_kept}.png")).exists());
            let remaining: Vec<String> = conn
                .prepare("SELECT content_hash FROM canvas_assets WHERE canvas_id = 'c-del'")
                .unwrap()
                .query_map([], |r| r.get(0))
                .unwrap()
                .map(Result::unwrap)
                .collect();
            assert_eq!(remaining, vec![h_note_kept.clone()]);
            Ok(())
        })
        .unwrap();
    }
}
