//! Outbox settlement and maintenance: ack, defer, retire, park release, and
//! purge cleanup (split from [`super`] at the 600-line ceiling).

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::settings::SETTINGS_ITEM_TYPE;
use crate::domain::{journal, notes};
use crate::storage::nested_tx;

use super::{
    MAX_LAST_ERROR_CHARS, OP_CRDT_UPDATE, OP_DELETE, OP_UPSERT, PARKED_UNTIL_EDIT, failed,
};

/// Ack is delete, per id, and **only for ids the server accepted** (§A.2).
///
/// When an acked row deletes a document (`note` or `journal`), any CRDT body
/// updates queued **before** that delete (`id < delete_id`) are dropped too,
/// so deferred or parked body rows never outlive their own server-acked delete
/// while a concurrent revive's newer edits (`id > delete_id`) stay intact.
pub fn ack(conn: &Connection, ids: &[i64]) -> Result<usize, StorageError> {
    let mut removed = 0;
    for id in ids {
        let acked: Option<(String, String, String)> = conn
            .query_row(
                "DELETE FROM outbox WHERE id = ?1 RETURNING item_type, item_id, op",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional()
            .map_err(failed)?;
        if let Some((item_type, item_id, op)) = acked {
            removed += 1;
            super::super::journal_day_merge::note_acked(conn, &item_type, &item_id, &op)?;
            if op == OP_DELETE && is_document_type(&item_type) {
                drop_body_updates_before(conn, &item_type, &item_id, *id)?;
            }
        }
    }
    Ok(removed)
}

/// Releases any CRDT rows of `doc_id` that are currently parked at
/// [`PARKED_UNTIL_EDIT`], setting their `next_attempt_at` to `at` (`None` makes
/// them claimable now; `Some(ts)` throttles until `ts`).
pub(crate) fn release_parked(
    tx: &Connection,
    doc_id: &str,
    at: Option<i64>,
) -> Result<(), StorageError> {
    tx.execute(
        "UPDATE outbox SET next_attempt_at = ?4
          WHERE item_id = ?1 AND op = ?2 AND next_attempt_at = ?3",
        params![doc_id, OP_CRDT_UPDATE, PARKED_UNTIL_EDIT, at],
    )
    .map_err(failed)?;
    Ok(())
}

/// Drops a purged document's queued body updates (chapter 07 §7.15.1, #5379).
pub(crate) fn drop_body_updates(tx: &Connection, kind: &str, id: &str) -> Result<(), StorageError> {
    let sql = "DELETE FROM outbox WHERE item_type = ?1 AND item_id = ?2 AND op = ?3";
    tx.execute(sql, params![kind, id, OP_CRDT_UPDATE])
        .map_err(failed)?;
    Ok(())
}

/// Drops only `PARKED_UNTIL_EDIT` body updates for `(kind, id)` when a local
/// delete is enqueued, leaving claimable updates queued ahead of the delete.
pub(super) fn drop_parked_body_updates(
    tx: &Connection,
    kind: &str,
    id: &str,
) -> Result<(), StorageError> {
    tx.execute(
        "DELETE FROM outbox
          WHERE item_type = ?1 AND item_id = ?2 AND op = ?3 AND next_attempt_at = ?4",
        params![kind, id, OP_CRDT_UPDATE, PARKED_UNTIL_EDIT],
    )
    .map_err(failed)?;
    Ok(())
}

/// Drops pre-existing orphaned CRDT body rows whose `sync_items` row is already
/// deleted and has no `delete` record queued (e.g., leftovers from older builds).
pub(crate) fn drop_orphaned_body_updates(conn: &Connection) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM outbox
          WHERE op = ?1
            AND EXISTS (
                SELECT 1 FROM sync_items
                 WHERE sync_items.item_type = outbox.item_type
                   AND sync_items.item_id = outbox.item_id
                   AND sync_items.deleted_at IS NOT NULL
            )
            AND NOT EXISTS (
                SELECT 1 FROM outbox del
                 WHERE del.item_type = outbox.item_type
                   AND del.item_id = outbox.item_id
                   AND del.op = ?2
            )",
        params![OP_CRDT_UPDATE, OP_DELETE],
    )
    .map_err(failed)?;
    Ok(())
}

/// Atomically drops queued CRDT body updates for `(kind, id)` if its
/// `sync_items` row is already deleted and no `delete` record is queued.
pub(crate) fn drop_body_updates_if_purged(
    conn: &Connection,
    kind: &str,
    id: &str,
) -> Result<bool, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let gone: bool = tx
        .query_row(
            "SELECT EXISTS(
                 SELECT 1 FROM sync_items
                  WHERE item_type = ?1 AND item_id = ?2 AND deleted_at IS NOT NULL
             ) AND NOT EXISTS(
                 SELECT 1 FROM outbox
                  WHERE item_type = ?1 AND item_id = ?2 AND op = ?3
             )",
            params![kind, id, OP_DELETE],
            |row| row.get(0),
        )
        .map_err(failed)?;
    if gone {
        drop_body_updates(&tx, kind, id)?;
    }
    tx.commit().map_err(failed)?;
    Ok(gone)
}

fn drop_body_updates_before(
    tx: &Connection,
    kind: &str,
    id: &str,
    before_id: i64,
) -> Result<(), StorageError> {
    tx.execute(
        "DELETE FROM outbox
          WHERE item_type = ?1 AND item_id = ?2 AND op = ?3 AND id < ?4",
        params![kind, id, OP_CRDT_UPDATE, before_id],
    )
    .map_err(failed)?;
    Ok(())
}

fn is_document_type(item_type: &str) -> bool {
    matches!(item_type, notes::ITEM_TYPE | journal::ITEM_TYPE)
}

/// Drops the queued record edits of a held foreign journal day that a delete
/// or a merge forgets (#5763). Sent, the upsert would re-create the day over
/// its tombstone.
pub(crate) fn drop_upserts(tx: &Connection, kind: &str, id: &str) -> Result<(), StorageError> {
    // A settings edit is never retired by a delete (#5433, `sync::apply`).
    let sql = "DELETE FROM outbox WHERE item_type = ?1 AND item_id = ?2
               AND op = ?3 AND item_type <> ?4";
    tx.execute(sql, params![kind, id, OP_UPSERT, SETTINGS_ITEM_TYPE])
        .map_err(failed)?;
    Ok(())
}

/// Records a rejection against rows that stay queued: one attempt, the
/// truncated reason, and the earliest time to try again.
///
/// **Never called on the parked path.** A `403 PLATFORM_WRITES_DISABLED` or a
/// `426 CLIENT_UPGRADE_REQUIRED` stops the pass without touching
/// `attempt_count`, so no backoff accrues against a condition the user cannot
/// fix (§11.9, §A.2) and a parked queue drains at full speed the moment the
/// policy clears.
pub fn defer(
    conn: &Connection,
    ids: &[i64],
    reason: &str,
    next_attempt_at: Option<i64>,
) -> Result<(), StorageError> {
    let reason = truncate(reason);
    for id in ids {
        conn.execute(
            "UPDATE outbox
                SET attempt_count = attempt_count + 1,
                    last_error = ?2,
                    next_attempt_at = ?3
              WHERE id = ?1",
            params![id, reason, next_attempt_at],
        )
        .map_err(failed)?;
    }
    Ok(())
}

/// Retires rows that will never succeed: an unparseable payload, and a row
/// rejected as too large (§A.2). Acked locally, with the reason recorded on
/// the row first so a crash inside the window leaves the reason behind rather
/// than a silent disappearance.
pub fn retire(conn: &Connection, ids: &[i64], reason: &str) -> Result<(), StorageError> {
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    retire_in(&transaction, ids, reason)?;
    transaction.commit().map_err(failed)?;
    Ok(())
}

/// [`retire`] inside the caller's open transaction, for a caller that records
/// something else about the retired rows in the same commit.
pub fn retire_in(tx: &Connection, ids: &[i64], reason: &str) -> Result<(), StorageError> {
    let truncated = truncate(reason);
    for id in ids {
        tx.execute(
            "UPDATE outbox SET last_error = ?2 WHERE id = ?1",
            params![id, truncated],
        )
        .map_err(failed)?;
        tx.execute("DELETE FROM outbox WHERE id = ?1", params![id])
            .map_err(failed)?;
    }
    Ok(())
}

pub(super) fn truncate(reason: &str) -> String {
    reason.chars().take(MAX_LAST_ERROR_CHARS).collect()
}
