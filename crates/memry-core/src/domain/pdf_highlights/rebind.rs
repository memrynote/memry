//! Rebinds sidecar-restored standalone PDF (`file_note`) highlights after a raw
//! vault copy with no SQLite database (#1726).
//!
//! Markdown notes carry their canonical id in frontmatter, while standalone PDF
//! files do not: when a vault is copied to a new machine without `.memry/*.db`,
//! the fresh scanner mints a new `note_id` for the `.pdf` file on disk. Because
//! each highlight records the PDF's immutable SHA-256 `source_hash`, orphaned
//! `file_note` highlights (whose previous `source_id` exists in neither
//! `note_files` nor live `notes`) can be rebound unambiguously to the newly
//! indexed `note_id` without mutating the PDF bytes or stealing highlights from
//! any live or synced note.

use std::fs;
use std::path::Path;

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::storage::repositories::{Change, StoredPayload, sync_items};

use super::sidecar::{source_key, write_source_sidecar};
use super::types::{ITEM_TYPE, SourceKind};

/// Rebinds any orphaned `file_note` highlights matching `source_hash` to
/// `new_file_id`, updates their `sync_items` payloads and `pdf_highlights`
/// projections atomically, and refreshes the vault sidecar files on disk.
///
/// Returns the number of highlights rebound. Returns `0` immediately (no write
/// transaction, no disk I/O) when no orphaned `file_note` highlights match.
pub fn rebind_orphaned_file_note_by_hash(
    conn: &Connection,
    sidecar_dir: Option<&Path>,
    source_hash: &str,
    new_file_id: &str,
    now_ms: i64,
) -> Result<u32, StorageError> {
    if source_hash.trim().is_empty() || new_file_id.trim().is_empty() {
        return Ok(0);
    }

    let old_source_ids: Vec<String> = {
        let mut stmt = conn
            .prepare(
                "SELECT DISTINCT h.source_id
                 FROM pdf_highlights h
                 WHERE h.source_kind = 'file_note'
                   AND h.source_id != ?1
                   AND h.source_hash = ?2
                   AND h.deleted_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM note_files nf WHERE nf.note_id = h.source_id)
                   AND NOT EXISTS (SELECT 1 FROM notes n WHERE n.id = h.source_id AND n.deleted_at IS NULL)
                 ORDER BY h.source_id ASC",
            )
            .map_err(failed)?;
        let rows = stmt
            .query_map(params![new_file_id, source_hash], |row| {
                row.get::<_, String>(0)
            })
            .map_err(failed)?;
        let mut ids = Vec::new();
        for row in rows {
            ids.push(row.map_err(failed)?);
        }
        ids
    };

    if old_source_ids.is_empty() {
        return Ok(0);
    }

    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut rebound = 0u32;

    for old_id in &old_source_ids {
        let highlight_ids: Vec<String> = {
            let mut stmt = tx
                .prepare(
                    "SELECT id FROM pdf_highlights
                     WHERE source_kind = 'file_note'
                       AND source_id = ?1
                       AND deleted_at IS NULL
                     ORDER BY id ASC",
                )
                .map_err(failed)?;
            let rows = stmt
                .query_map(params![old_id], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            let mut ids = Vec::new();
            for row in rows {
                ids.push(row.map_err(failed)?);
            }
            ids
        };

        for highlight_id in highlight_ids {
            let Some(stored_row) = sync_items::load(&tx, ITEM_TYPE, &highlight_id)? else {
                continue;
            };
            let Some(payload_text) = stored_row.payload else {
                continue;
            };
            let stored =
                StoredPayload::parse(&payload_text).map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })?;
            let changes = [(
                "sourceId",
                Change::Set(Value::String(new_file_id.to_owned())),
            )];
            sync_items::apply_local_edit_with_stored_in(
                &tx,
                ITEM_TYPE,
                &highlight_id,
                stored,
                stored_row.deleted_at,
                &changes,
                now_ms,
            )?;
            rebound += 1;
        }
    }

    tx.commit().map_err(failed)?;

    if rebound > 0
        && let Some(dir) = sidecar_dir
    {
        write_source_sidecar(conn, dir, SourceKind::FileNote, new_file_id)?;
        for old_id in &old_source_ids {
            let stale_path = dir.join(format!("{}.json", source_key(SourceKind::FileNote, old_id)));
            if let Err(error) = fs::remove_file(&stale_path)
                && error.kind() != std::io::ErrorKind::NotFound
            {
                tracing::warn!(
                    path = %stale_path.display(),
                    %error,
                    "failed to remove superseded pdf annotation sidecar after rebind"
                );
            }
        }
    }

    Ok(rebound)
}
