//! SHA-256 boundary fingerprints for rows sitting at a watermark instant.
//!
//! Only the exact primary-key rows in `ids` are read (O(K), zero table scans),
//! so computing or verifying a tie fingerprint on a 15k vault costs < 0.05 ms.

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension as _, params};
use sha2::{Digest as _, Sha256};

use crate::api::errors::StorageError;
use crate::crdt::update_log::LOCAL_NAMESPACE_PREFIX;

use super::failed;

/// SHA-256 fingerprint of the exact state of every note/journal/body row at `stamp`,
/// reading only the PK rows of `ids` (O(K), zero table scans).
pub(super) fn notes_boundary_hash(
    data: &Connection,
    stamp: i64,
    ids: &BTreeSet<String>,
) -> Result<String, StorageError> {
    let mut hasher = Sha256::new();
    hasher.update(stamp.to_le_bytes());
    let mut sync_stmt = data
        .prepare_cached(
            "SELECT item_type, COALESCE(payload, ''), COALESCE(deleted_at, -1),
                    COALESCE(corrupt_reason, '')
             FROM sync_items
             WHERE item_id = ?1 AND item_type IN ('note', 'journal')
             ORDER BY item_type",
        )
        .map_err(failed)?;
    let mut note_stmt = data
        .prepare_cached(
            "SELECT COALESCE(synced_at, -1), COALESCE(deleted_at, -1) FROM notes WHERE id = ?1",
        )
        .map_err(failed)?;
    let mut journal_stmt = data
        .prepare_cached(
            "SELECT COALESCE(synced_at, -1), COALESCE(deleted_at, -1)
             FROM journal_entries WHERE id = ?1",
        )
        .map_err(failed)?;
    let mut body_stmt = data
        .prepare_cached(
            "SELECT (SELECT COALESCE(MAX(seq), 0) || ':' || COUNT(*)
                     FROM yjs_updates WHERE doc_id = ?1)
                 || ':' || COALESCE((SELECT last_seq || ':' || compacted_at || ':'
                                            || length(snapshot)
                                     FROM yjs_snapshots WHERE doc_id = ?1), '-')",
        )
        .map_err(failed)?;

    for id in ids {
        hash_str(&mut hasher, id);
        if let Some((synced, del)) = note_stmt
            .query_row(params![id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()
            .map_err(failed)?
        {
            hasher.update(b"N");
            hasher.update(synced.to_le_bytes());
            hasher.update(del.to_le_bytes());
        }
        if let Some((synced, del)) = journal_stmt
            .query_row(params![id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()
            .map_err(failed)?
        {
            hasher.update(b"J");
            hasher.update(synced.to_le_bytes());
            hasher.update(del.to_le_bytes());
        }
        let srows = sync_stmt
            .query_map(params![id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, i64>(2)?,
                    r.get::<_, String>(3)?,
                ))
            })
            .map_err(failed)?;
        for srow in srows {
            let (ty, payload, del, corrupt) = srow.map_err(failed)?;
            hasher.update(b"S");
            hash_str(&mut hasher, &ty);
            hash_str(&mut hasher, &payload);
            hasher.update(del.to_le_bytes());
            hash_str(&mut hasher, &corrupt);
        }
        let local = format!("{LOCAL_NAMESPACE_PREFIX}{id}");
        for doc_id in [id.as_str(), local.as_str()] {
            let part: String = body_stmt
                .query_row(params![doc_id], |r| r.get(0))
                .map_err(failed)?;
            hasher.update(b"B");
            hash_str(&mut hasher, &part);
        }
    }
    Ok(hex::encode(&hasher.finalize()[..16]))
}

pub(super) fn tasks_boundary_hash(
    data: &Connection,
    stamp: i64,
    ids: &BTreeSet<String>,
) -> Result<String, StorageError> {
    item_boundary_hash(data, stamp, ids, "task", "tasks")
}

pub(super) fn inbox_boundary_hash(
    data: &Connection,
    stamp: i64,
    ids: &BTreeSet<String>,
) -> Result<String, StorageError> {
    item_boundary_hash(data, stamp, ids, "inbox", "inbox_items")
}

pub(super) fn pdf_highlights_boundary_hash(
    data: &Connection,
    stamp: i64,
    ids: &BTreeSet<String>,
) -> Result<String, StorageError> {
    item_boundary_hash(data, stamp, ids, "pdf_highlight", "pdf_highlights")
}

pub(super) fn canvases_boundary_hash(
    data: &Connection,
    stamp: i64,
    ids: &BTreeSet<String>,
) -> Result<String, StorageError> {
    item_boundary_hash(data, stamp, ids, "canvas", "canvases")
}

fn item_boundary_hash(
    data: &Connection,
    stamp: i64,
    ids: &BTreeSet<String>,
    item_type: &str,
    table: &str,
) -> Result<String, StorageError> {
    let mut hasher = Sha256::new();
    hasher.update(stamp.to_le_bytes());
    let mut proj_stmt = data
        .prepare_cached(&format!(
            "SELECT COALESCE(synced_at, -1), COALESCE(deleted_at, -1) FROM {table} WHERE id = ?1"
        ))
        .map_err(failed)?;
    let mut sync_stmt = data
        .prepare_cached(
            "SELECT COALESCE(payload, ''), COALESCE(deleted_at, -1),
                    COALESCE(corrupt_reason, '')
             FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
        )
        .map_err(failed)?;
    for id in ids {
        hash_str(&mut hasher, id);
        if let Some((synced, del)) = proj_stmt
            .query_row(params![id], |r| {
                Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?))
            })
            .optional()
            .map_err(failed)?
        {
            hasher.update(b"P");
            hasher.update(synced.to_le_bytes());
            hasher.update(del.to_le_bytes());
        }
        if let Some((payload, del, corrupt)) = sync_stmt
            .query_row(params![item_type, id], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, i64>(1)?,
                    r.get::<_, String>(2)?,
                ))
            })
            .optional()
            .map_err(failed)?
        {
            hasher.update(b"S");
            hash_str(&mut hasher, &payload);
            hasher.update(del.to_le_bytes());
            hash_str(&mut hasher, &corrupt);
        }
    }
    Ok(hex::encode(&hasher.finalize()[..16]))
}

fn hash_str(hasher: &mut Sha256, value: &str) {
    hasher.update((value.len() as u64).to_le_bytes());
    hasher.update(value.as_bytes());
}
