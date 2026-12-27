//! [`claim`]: which queued rows a wave may send now, and in what order.

use rusqlite::{Connection, params};

use super::{MAX_CRDT_UPDATES_PER_BATCH, OP_CRDT_UPDATE, OP_DELETE, OutboxRow, failed};
use crate::api::errors::StorageError;
use crate::protocol::crdt_envelope::{MAX_REQUEST_PAYLOAD_CHARS, max_payload_chars};
use crate::sync::fresh_body::FRESH_BODY_PREFIX;

/// How many of one document's rows a CRDT batch claims. The default is one
/// request's worth of unmerged rows; a merging flush claims more
/// (`sync/push/flush.rs`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CrdtCaps {
    pub rows: usize,
    /// Raw update bytes per batch, always at least one row; `None` is no cap.
    pub raw_bytes: Option<usize>,
}

impl Default for CrdtCaps {
    fn default() -> Self {
        Self {
            rows: MAX_CRDT_UPDATES_PER_BATCH,
            raw_bytes: None,
        }
    }
}

/// Reads the claimable rows in send order: **CRDT rows first, grouped by
/// document, then record rows** (§A.2).
///
/// The order is what stops a body edit landing after its own note's delete.
/// It is expressed in SQL rather than sorted afterwards so that `limit`
/// truncates the tail of the wave and never its head.
///
/// **A document's rows go in order or not at all.** While one CRDT row waits
/// (deferred or parked), the document's later rows are not claimed: a peer given
/// them without it holds pending structs that may never heal.
///
/// **A parent's delete waits while any record row of a cascaded child type is
/// queued** ([`crate::sync::hardening::orphans::CASCADED`]), deferred or not: a
/// project delete that overtook its tasks' Inbox moves would let a peer's orphan
/// repair tombstone them. Any row of the child type holds it, since a moved child
/// no longer names the parent, and a row queued after the delete counts too: an
/// edit re-queues a moved task under a new id. No cascaded type is also a parent,
/// so the hold has no cycle. It ends only when the child-type rows leave the queue
/// (accepted, retired, or answered replay or delete-wins), so it has **no bound**:
/// a task the server keeps rejecting holds every project delete until the task is
/// edited or deleted. While a delete is held, orphan repair leaves the children of
/// that parent alone ([`crate::sync::hardening::orphans::tombstone_orphans`]). The
/// held parent types are one uncorrelated subquery, read once per claim.
///
/// `skip_docs` are documents this wave already deferred: their rows stay out of
/// the rest of the wave, whatever the clock says. `skip_rows` are record rows a
/// pre-push hook deferred in this wave (`sync/push/pre_push_hook.rs`), kept out
/// the same way.
pub fn claim(
    conn: &Connection,
    now_ms: i64,
    limit: usize,
    skip_docs: &[String],
    skip_rows: &[i64],
) -> Result<Vec<OutboxRow>, StorageError> {
    let encode = |what: &str, error: serde_json::Error| StorageError::Failed {
        what: format!("could not encode the skipped {what}: {error}"),
    };
    let skipped = serde_json::to_string(skip_docs).map_err(|e| encode("documents", e))?;
    let rows = serde_json::to_string(skip_rows).map_err(|e| encode("rows", e))?;
    let mut statement = conn
        .prepare(&format!(
            "SELECT id, item_type, item_id, op, payload, enqueued_at,
                    attempt_count, last_error, next_attempt_at
               FROM outbox
              WHERE {}
              ORDER BY (op <> ?2),
                       CASE WHEN op = ?2 THEN item_id ELSE '' END,
                       id
              LIMIT ?3",
            claimable()
        ))
        .map_err(failed)?;
    let rows = statement
        .query_map(
            params![
                now_ms,
                OP_CRDT_UPDATE,
                limit as i64,
                skipped,
                OP_DELETE,
                rows
            ],
            |row| {
                Ok(OutboxRow {
                    id: row.get(0)?,
                    item_type: row.get(1)?,
                    item_id: row.get(2)?,
                    op: row.get(3)?,
                    payload: row.get(4)?,
                    enqueued_at: row.get(5)?,
                    attempt_count: row.get(6)?,
                    last_error: row.get(7)?,
                    next_attempt_at: row.get(8)?,
                })
            },
        )
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(rows)
}

/// Claims up to `max_docs` fresh (never-synced-to-server) `note` documents with
/// claimable CRDT rows, returning each document's claimable rows in `id` order.
///
/// Only documents provably absent from the server are eligible:
/// - `item_type = 'note'` (excludes deterministic `journal` day IDs)
/// - carries the durable `sync.fresh_body:<id>` marker written on fresh local
///   note creation and permanently cleared on the first outbox ack, CRDT push,
///   settlement, `local_only` toggle, delete, or remote landing (notes created
///   on older builds lack the marker and are never misclassified as fresh)
/// - no `note_body_sync` push has ever been sent, confirmed, or snapshotted
/// - no `crdt:<id>` cursor, no `Namespace::Server` rows in `yjs_updates` / `yjs_snapshots`
/// - no `sync_items` row with `server_cursor IS NOT NULL` or `deleted_at IS NOT NULL`
/// - no `body_debt` owed, epoch == 0 (never purged/revived), not `local_only`
/// - no deferred or NULL-payload `crdt-update` row for that document
pub fn claim_fresh_crdt_docs(
    conn: &Connection,
    now_ms: i64,
    max_docs: usize,
    skip_docs: &[String],
) -> Result<Vec<(String, Vec<OutboxRow>)>, StorageError> {
    if max_docs == 0 {
        return Ok(Vec::new());
    }
    let skipped = serde_json::to_string(skip_docs).map_err(|error| StorageError::Failed {
        what: format!("could not encode the skipped documents: {error}"),
    })?;
    let mut id_stmt = conn
        .prepare_cached(
            "SELECT DISTINCT o.item_id
               FROM outbox o
              WHERE o.op = ?2
                AND o.item_type = 'note'
                AND o.payload IS NOT NULL
                AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?1)
                AND o.item_id NOT IN (SELECT value FROM json_each(?3))
                AND EXISTS (
                    SELECT 1 FROM meta fm WHERE fm.key = ?5 || o.item_id
                )
                AND NOT EXISTS (
                    SELECT 1 FROM note_body_sync nbs
                     WHERE nbs.note_id = o.item_id
                       AND (nbs.last_sent_at IS NOT NULL
                            OR nbs.last_confirmed_at IS NOT NULL
                            OR nbs.last_snapshot_at IS NOT NULL)
                )
                AND NOT EXISTS (
                    SELECT 1 FROM outbox bad
                     WHERE bad.item_type = 'note'
                       AND bad.op = ?2
                       AND bad.item_id = o.item_id
                       AND (bad.payload IS NULL
                            OR (bad.next_attempt_at IS NOT NULL AND bad.next_attempt_at > ?1))
                )
                AND NOT EXISTS (
                    SELECT 1 FROM sync_cursors c WHERE c.scope = 'crdt:' || o.item_id
                )
                AND NOT EXISTS (
                    SELECT 1 FROM yjs_updates u WHERE u.doc_id = o.item_id
                )
                AND NOT EXISTS (
                    SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = o.item_id
                )
                AND NOT EXISTS (
                    SELECT 1 FROM sync_items si
                     WHERE si.item_type = 'note' AND si.item_id = o.item_id
                       AND (si.server_cursor IS NOT NULL OR si.deleted_at IS NOT NULL)
                )
                AND NOT EXISTS (
                    SELECT 1 FROM meta m WHERE m.key = 'sync.body_owed:' || o.item_id
                )
                AND NOT EXISTS (
                    SELECT 1 FROM yjs_doc_epochs e WHERE e.doc_id = o.item_id AND e.epoch > 0
                )
                AND NOT EXISTS (
                    SELECT 1 FROM note_files nf WHERE nf.note_id = o.item_id AND nf.local_only <> 0
                )
              ORDER BY o.item_id
              LIMIT ?4",
        )
        .map_err(failed)?;
    let doc_ids: Vec<String> = id_stmt
        .query_map(
            params![
                now_ms,
                OP_CRDT_UPDATE,
                skipped,
                max_docs as i64,
                FRESH_BODY_PREFIX
            ],
            |row| row.get(0),
        )
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    if doc_ids.is_empty() {
        return Ok(Vec::new());
    }

    let ids_json = serde_json::to_string(&doc_ids).map_err(|error| StorageError::Failed {
        what: format!("could not encode claimed documents: {error}"),
    })?;
    let mut row_stmt = conn
        .prepare_cached(
            "SELECT id, item_type, item_id, op, payload, enqueued_at,
                    attempt_count, last_error, next_attempt_at
               FROM outbox
              WHERE item_type = 'note'
                AND op = ?1
                AND item_id IN (SELECT value FROM json_each(?2))
              ORDER BY item_id, id",
        )
        .map_err(failed)?;
    let all_rows: Vec<OutboxRow> = row_stmt
        .query_map(params![OP_CRDT_UPDATE, ids_json], |row| {
            Ok(OutboxRow {
                id: row.get(0)?,
                item_type: row.get(1)?,
                item_id: row.get(2)?,
                op: row.get(3)?,
                payload: row.get(4)?,
                enqueued_at: row.get(5)?,
                attempt_count: row.get(6)?,
                last_error: row.get(7)?,
                next_attempt_at: row.get(8)?,
            })
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;

    let mut grouped: Vec<(String, Vec<OutboxRow>)> = Vec::with_capacity(doc_ids.len());
    for row in all_rows {
        match grouped.last_mut() {
            Some((last_id, rows)) if *last_id == row.item_id => rows.push(row),
            _ => {
                let id = row.item_id.clone();
                grouped.push((id, vec![row]));
            }
        }
    }
    Ok(grouped)
}

/// Caps one document's claimed CRDT rows by row count, raw byte cap, and the
/// single-request base64 payload ceiling (always keeping at least the first row).
pub(super) fn cap_crdt_rows(rows: Vec<OutboxRow>, caps: CrdtCaps) -> Vec<OutboxRow> {
    rows.into_iter()
        .take(caps.rows)
        .scan((0usize, 0usize), |(chars, bytes), row| {
            let raw = row.payload.as_deref().map_or(0, <[u8]>::len);
            let cost = row.payload.as_deref().map_or(0, |_| max_payload_chars(raw));
            let past_raw = caps.raw_bytes.is_some_and(|cap| *bytes + raw > cap);
            if *chars > 0 && (*chars + cost > MAX_REQUEST_PAYLOAD_CHARS || past_raw) {
                return None;
            }
            *chars += cost;
            *bytes += raw;
            Some(row)
        })
        .collect()
}

/// Claims up to `max_docs` documents (`note`, `journal`, or any CRDT-bearing
/// item type) with claimable CRDT update rows, returning `(item_type, doc_id,
/// rows)` in `doc_id` order with each document's rows ordered by `id` and
/// bounded by `caps`.
///
/// Respects the same per-document ordering invariant as [`claim`]: if an
/// earlier `crdt-update` row for a document is deferred or parked, none of that
/// document's later rows are claimed (`idx_outbox_crdt_held`).
pub fn claim_crdt_update_docs(
    conn: &Connection,
    now_ms: i64,
    max_docs: usize,
    caps: CrdtCaps,
    skip_docs: &[String],
) -> Result<Vec<(String, String, Vec<OutboxRow>)>, StorageError> {
    if max_docs == 0 {
        return Ok(Vec::new());
    }
    let skipped = serde_json::to_string(skip_docs).map_err(|error| StorageError::Failed {
        what: format!("could not encode the skipped documents: {error}"),
    })?;
    let mut id_stmt = conn
        .prepare_cached(&format!(
            "SELECT o.item_id, MIN(o.item_type)
               FROM outbox o
              WHERE o.op = '{OP_CRDT_UPDATE}'
                AND (o.next_attempt_at IS NULL OR o.next_attempt_at <= ?1)
                AND o.item_id NOT IN (SELECT value FROM json_each(?2))
                AND NOT EXISTS (
                    SELECT 1 FROM outbox held
                     WHERE held.op = '{OP_CRDT_UPDATE}'
                       AND held.item_id = o.item_id
                       AND held.id < o.id
                       AND held.next_attempt_at IS NOT NULL
                       AND held.next_attempt_at > ?1
                )
              GROUP BY o.item_id
              ORDER BY o.item_id
              LIMIT ?3"
        ))
        .map_err(failed)?;
    let claimed_pairs: Vec<(String, String)> = id_stmt
        .query_map(params![now_ms, skipped, max_docs as i64], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    if claimed_pairs.is_empty() {
        return Ok(Vec::new());
    }

    let doc_ids: Vec<&str> = claimed_pairs.iter().map(|(id, _)| id.as_str()).collect();
    let mut item_types: Vec<&str> = vec!["note", "journal"];
    for (_, ty) in &claimed_pairs {
        if !item_types.contains(&ty.as_str()) {
            item_types.push(ty.as_str());
        }
    }
    let types_json = serde_json::to_string(&item_types).map_err(|error| StorageError::Failed {
        what: format!("could not encode claimed item types: {error}"),
    })?;
    let ids_json = serde_json::to_string(&doc_ids).map_err(|error| StorageError::Failed {
        what: format!("could not encode claimed documents: {error}"),
    })?;
    let mut row_stmt = conn
        .prepare_cached(&format!(
            "SELECT id, item_type, item_id, op, payload, enqueued_at,
                    attempt_count, last_error, next_attempt_at
               FROM outbox
              WHERE item_type IN (SELECT value FROM json_each(?1))
                AND item_id IN (SELECT value FROM json_each(?2))
                AND op = '{OP_CRDT_UPDATE}'
                AND (next_attempt_at IS NULL OR next_attempt_at <= ?3)
                AND NOT EXISTS (
                    SELECT 1 FROM outbox held
                     WHERE held.op = '{OP_CRDT_UPDATE}'
                       AND held.item_id = outbox.item_id
                       AND held.id < outbox.id
                       AND held.next_attempt_at IS NOT NULL
                       AND held.next_attempt_at > ?3
                )
              ORDER BY item_id, id"
        ))
        .map_err(failed)?;
    let all_rows: Vec<OutboxRow> = row_stmt
        .query_map(params![types_json, ids_json, now_ms], |row| {
            Ok(OutboxRow {
                id: row.get(0)?,
                item_type: row.get(1)?,
                item_id: row.get(2)?,
                op: row.get(3)?,
                payload: row.get(4)?,
                enqueued_at: row.get(5)?,
                attempt_count: row.get(6)?,
                last_error: row.get(7)?,
                next_attempt_at: row.get(8)?,
            })
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;

    let mut grouped: Vec<(String, String, Vec<OutboxRow>)> =
        Vec::with_capacity(claimed_pairs.len());
    for row in all_rows {
        match grouped.last_mut() {
            Some((_, last_id, rows)) if *last_id == row.item_id => rows.push(row),
            _ => {
                let item_type = row.item_type.clone();
                let id = row.item_id.clone();
                grouped.push((item_type, id, vec![row]));
            }
        }
    }
    for (_, _, rows) in &mut grouped {
        let taken = std::mem::take(rows);
        *rows = cap_crdt_rows(taken, caps);
    }
    Ok(grouped)
}

/// Every document with a CRDT row queued, for a wave that skips them all.
pub fn crdt_docs(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare("SELECT DISTINCT item_id FROM outbox WHERE op = ?1")
        .map_err(failed)?;
    let docs = statement
        .query_map([OP_CRDT_UPDATE], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(docs)
}

/// Every document with a CRDT row queued and no delete row queued: those a
/// flush may hold back without its delete overtaking its body (§A.2).
///
/// Matches both `note` and `journal` delete spellings so dual-carrier journal
/// days (#5730) cannot push a `journal` delete ahead of a `note`-typed body
/// update (or vice versa), while ignoring unrelated non-document types that
/// share an `item_id`.
pub fn crdt_docs_without_delete(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT DISTINCT body.item_id FROM outbox body
              WHERE body.op = ?1 AND NOT EXISTS (
                    SELECT 1 FROM outbox gone
                     WHERE gone.item_type IN ('note', 'journal')
                       AND gone.item_id = body.item_id
                       AND gone.op = ?2)",
        )
        .map_err(failed)?;
    let docs = statement
        .query_map(params![OP_CRDT_UPDATE, OP_DELETE], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(docs)
}

/// How many rows [`claim`] would hand out now, with no document skipped. Never
/// removes one.
pub fn claimable_count(conn: &Connection, now_ms: i64) -> Result<usize, StorageError> {
    conn.query_row(
        &format!("SELECT count(*) FROM outbox WHERE {}", claimable()),
        params![now_ms, OP_CRDT_UPDATE, 0, "[]", OP_DELETE, "[]"],
        |row| row.get::<_, i64>(0),
    )
    .map_err(failed)
    .map(|count| count as usize)
}

/// The rows claimable now, over `?1` now, `?2` the CRDT op, `?4` the skipped
/// documents, `?5` the delete op and `?6` the skipped row ids.
fn claimable() -> String {
    let cascades = crate::sync::hardening::orphans::CASCADED
        .map(|(child, _, parent)| format!("('{parent}', '{child}')"))
        .join(", ");
    format!(
        "(next_attempt_at IS NULL OR next_attempt_at <= ?1)
         AND NOT (op = ?2 AND EXISTS (
               SELECT 1 FROM outbox held
                WHERE held.op = '{OP_CRDT_UPDATE}' AND held.item_id = outbox.item_id
                  AND held.id < outbox.id AND held.next_attempt_at IS NOT NULL
                  AND held.next_attempt_at > ?1))
         AND NOT (op = ?2 AND item_id IN (SELECT value FROM json_each(?4)))
         AND id NOT IN (SELECT value FROM json_each(?6))
         AND NOT (op = ?5 AND item_type IN (
               SELECT cascade.column1 FROM (VALUES {cascades}) AS cascade
                WHERE EXISTS (SELECT 1 FROM outbox child
                               WHERE child.item_type = cascade.column2 AND child.op <> ?2)))"
    )
}
