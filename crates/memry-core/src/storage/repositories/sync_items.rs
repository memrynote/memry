//! The `sync_items` repository: the one table FR-033 is about
//! (chapter 13 §13.2, data-model §A.1, §A.2).
//!
//! Every write path here obeys the same five rules, and they are quoted rather
//! than paraphrased because desktop breaks four of them today (#2183):
//!
//! 1. persist the decrypted payload bytes **exactly as received**;
//! 2. treat every payload schema as a **reader over a copy**, never as the
//!    storage shape;
//! 3. on a local edit, parse a copy, merge the changed keys into it, serialise
//!    that merged object **with unknown keys intact**, and push the result;
//! 4. **never re-serialise a projection row as the payload**;
//! 5. record a payload that fails its schema as **corrupt or unapplied**,
//!    rather than skipping it and advancing the cursor.
//!
//! Rule 5 is why [`apply_remote`] writes the row even when the read fails: the
//! bytes are kept, the reason is recorded against the row, and a later build
//! that models the offending field rebuilds the projection from them. Skipping
//! the item instead — which is what desktop does at
//! `apply-item.ts:96-109` — loses the edit on every device in the vault, with
//! the cursor already past it.
//!
//! [`push_payload`] is chapter 06 §6.5.2's P2: **a queued push is rebuilt from
//! the live row at send time.** An outbox that froze the payload at enqueue
//! reintroduces the §6.5.1 case-3c divergence *deterministically*, not as a
//! race, so the outbox stores the `(type, id)` key and this function supplies
//! the bytes.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::journal;
use crate::storage::nested_tx;
use crate::sync::journal_day_merge;
use crate::sync::journal_merge;

use super::payload::{Change, StoredPayload};
use super::projectors::{self, ItemContext, failed};
use super::schema::{Object, ProjectionError};

mod projections;
mod restore;
pub use projections::{heal_projections, rebuild_projections};
pub(crate) use restore::restore_projections;

/// Metadata arrived, the body has not. The windowed first sync fills these in
/// newest first.
pub const PAYLOAD_STATE_METADATA_ONLY: &str = "metadata-only";
/// The payload is stored.
pub const PAYLOAD_STATE_FULL: &str = "full";

/// A row of `sync_items`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SyncItemRow {
    pub item_type: String,
    pub item_id: String,
    /// The decrypted payload **exactly as received**, or `None` while the row
    /// is metadata only.
    pub payload: Option<String>,
    pub payload_state: String,
    pub clock: Option<String>,
    pub field_clocks: Option<String>,
    pub server_cursor: Option<i64>,
    pub signer_device_id: Option<String>,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
    pub corrupt_reason: Option<String>,
    pub corrupt_at: Option<i64>,
}

/// A record that arrived on the pull feed, already decrypted and verified.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct InboundRecord {
    pub item_type: String,
    pub item_id: String,
    /// The decrypted plaintext as UTF-8. Not a parsed value: what the caller
    /// hands over is the string that gets stored.
    pub payload_json: String,
    pub server_cursor: Option<i64>,
    pub signer_device_id: Option<String>,
    pub updated_at: i64,
    pub deleted_at: Option<i64>,
}

/// What [`apply_remote`] did with an item.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ApplyOutcome {
    /// Stored and projected.
    Applied,
    /// Chapter 06 §6.3.1: the local clock **dominates** the remote's, so the
    /// remote is not applied at all and nothing is written.
    ///
    /// Work, not a failure, and not the same thing as desktop's `'skipped'`
    /// (§13.2.1): the item was read, its fate was decided, and the caller
    /// advances its cursor past it with the local copy intact.
    /// [`apply_remote`] never returns it — the wholesale path has no document
    /// gate — but the vocabulary is shared with the field-merged path at
    /// [`crate::sync::apply::apply_inbound`], so the pull counts one set of
    /// outcomes rather than two.
    Skipped,
    /// Stored, not projected, and flagged. §13.2 rule 5: never a silent skip.
    Corrupt { reason: String },
    /// The type's schema refused the remote and nothing was written; the pull
    /// records it in [`crate::sync::refused_items`] (§13.2 rule 5). Only the
    /// type dispatch at [`crate::sync::apply::apply_inbound`] returns it.
    Refused,
    /// A `task_activity` row past the 90-day horizon (§13.12). **Not corrupt**:
    /// the row is expired, nothing is written, and the caller still advances
    /// its cursor past it.
    Expired,
}

/// Records that an item exists without its body yet (§A.2).
pub fn upsert_metadata_only(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    updated_at: i64,
    server_cursor: Option<i64>,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT INTO sync_items (
             item_type, item_id, payload, payload_state, server_cursor, updated_at
         ) VALUES (?1, ?2, NULL, ?3, ?4, ?5)
         ON CONFLICT(item_type, item_id) DO UPDATE SET
             server_cursor = excluded.server_cursor,
             updated_at = excluded.updated_at",
        params![
            item_type,
            item_id,
            PAYLOAD_STATE_METADATA_ONLY,
            server_cursor,
            updated_at
        ],
    )
    .map_err(failed)?;
    Ok(())
}

/// Stores an inbound record verbatim and refreshes its projection.
pub fn apply_remote(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<ApplyOutcome, StorageError> {
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    let outcome = apply_remote_in(&transaction, record, now_ms)?;
    transaction.commit().map_err(failed)?;
    Ok(outcome)
}

/// [`apply_remote`] inside a transaction the caller holds, so an apply that
/// writes a second row (a canvas conflict copy) commits both as one unit.
pub fn apply_remote_in(
    transaction: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<ApplyOutcome, StorageError> {
    if record.item_type == crate::domain::notes::ITEM_TYPE {
        crate::sync::fresh_body::clear(transaction, &record.item_id)?;
    }
    let prepared = StoredPayload::parse(&record.payload_json).and_then(|payload| {
        let view = projectors::read_for_projection(&record.item_type, payload.object())?;
        Ok((payload, view))
    });

    let outcome = match prepared {
        Err(error) => {
            let reason = error.to_string();
            write_payload(transaction, record, None, Some(&reason), now_ms)?;
            ApplyOutcome::Corrupt { reason }
        }
        Ok((_, view)) => {
            if record.item_type == "task_activity"
                && projectors::tasks::is_beyond_retention(
                    view.get("createdAt").and_then(Value::as_str),
                    now_ms,
                )
            {
                return Ok(ApplyOutcome::Expired);
            }
            write_payload(transaction, record, Some(&view), None, now_ms)?;
            projectors::project(
                transaction,
                &record.item_type,
                ItemContext {
                    item_id: &record.item_id,
                    synced_at: now_ms,
                    deleted_at: record.deleted_at,
                },
                &view,
            )?;
            ApplyOutcome::Applied
        }
    };
    Ok(outcome)
}

/// §13.2 rule 3: a local edit merges into the parsed copy and stores **that**.
///
/// Returns the payload string the push will carry, which is also the string now
/// in the column: there is one set of bytes, and the projection is downstream
/// of it rather than upstream.
///
/// Opens its own transaction, so it cannot be composed with anything else. A
/// caller that must commit the edit **and** its outbox row together — which is
/// every domain write, because FR-030 and data-model §A.2 require exactly that
/// — calls [`apply_local_edit_in`] inside a transaction it owns.
pub fn apply_local_edit(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    changes: &[(&str, Change)],
    now_ms: i64,
) -> Result<String, StorageError> {
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    let merged = apply_local_edit_in(&transaction, item_type, item_id, changes, now_ms)?;
    transaction.commit().map_err(failed)?;
    Ok(merged)
}

/// [`apply_local_edit`] without the transaction, so a caller can commit the
/// merged payload and its outbox row as one unit.
///
/// The edit keeps whether the item is shown. For a journal row that is its
/// entry's current `deleted_at`, not the row's (see [`shown_deleted_at`]).
///
/// Refuses autocommit for the same reason [`crate::sync::outbox::enqueue`]
/// does: a merged payload written without the outbox row that publishes it is
/// a local edit no peer will ever see, and the failure is silent. SQLite has
/// no nested `BEGIN`, so this cannot open one defensively — the caller's
/// transaction is the only one there is.
pub fn apply_local_edit_in(
    tx: &Connection,
    item_type: &str,
    item_id: &str,
    changes: &[(&str, Change)],
    now_ms: i64,
) -> Result<String, StorageError> {
    merge_local_edit_in(tx, item_type, item_id, changes, now_ms, None)
}

/// [`apply_local_edit_in`] when the caller already parsed the live row's
/// [`StoredPayload`], avoiding a second SQLite read and JSON parse.
pub(crate) fn apply_local_edit_with_stored_in(
    tx: &Connection,
    item_type: &str,
    item_id: &str,
    stored: StoredPayload,
    row_deleted_at: Option<i64>,
    changes: &[(&str, Change)],
    now_ms: i64,
) -> Result<String, StorageError> {
    if tx.is_autocommit() {
        return Err(StorageError::Failed {
            what: "a local edit must be merged in the same transaction as its outbox row \
                   (FR-030, data-model §A.2, chapter 13 §13.2)"
                .to_owned(),
        });
    }
    journal_day_merge::note_local_edit(tx, item_type, item_id, stored.raw())?;
    let deleted_at = shown_deleted_at(tx, item_type, item_id, row_deleted_at)?;
    apply_merged_local_edit_in(tx, item_type, item_id, stored, changes, now_ms, deleted_at)
}

/// The local edit that decides whether the item is shown: a delete
/// (`Some(deleted_at)`, already written to the row) or a re-create (`None`,
/// the row's tombstone already cleared). Every other edit is
/// [`apply_local_edit_in`].
pub(crate) fn apply_local_edit_setting_deleted_in(
    tx: &Connection,
    item_type: &str,
    item_id: &str,
    changes: &[(&str, Change)],
    now_ms: i64,
    deleted_at: Option<i64>,
) -> Result<String, StorageError> {
    merge_local_edit_in(tx, item_type, item_id, changes, now_ms, Some(deleted_at))
}

/// `deleted_at`: `Some` for a delete or a re-create, `None` to keep it.
fn merge_local_edit_in(
    tx: &Connection,
    item_type: &str,
    item_id: &str,
    changes: &[(&str, Change)],
    now_ms: i64,
    deleted_at: Option<Option<i64>>,
) -> Result<String, StorageError> {
    if tx.is_autocommit() {
        return Err(StorageError::Failed {
            what: "a local edit must be merged in the same transaction as its outbox row \
                   (FR-030, data-model §A.2, chapter 13 §13.2)"
                .to_owned(),
        });
    }
    let conn = tx;
    let Some(row) = load(conn, item_type, item_id)? else {
        return Err(StorageError::Failed {
            what: format!("no sync item {item_type}/{item_id} to edit"),
        });
    };
    let Some(stored) = row.payload else {
        return Err(StorageError::Failed {
            what: format!("sync item {item_type}/{item_id} has no payload to merge into"),
        });
    };
    journal_day_merge::note_local_edit(conn, item_type, item_id, &stored)?;
    let deleted_at = match deleted_at {
        Some(deleted_at) => deleted_at,
        None => shown_deleted_at(conn, item_type, item_id, row.deleted_at)?,
    };

    let stored = StoredPayload::parse(&stored).map_err(refuse(item_type, item_id))?;
    apply_merged_local_edit_in(
        conn, item_type, item_id, stored, changes, now_ms, deleted_at,
    )
}

fn apply_merged_local_edit_in(
    transaction: &Connection,
    item_type: &str,
    item_id: &str,
    stored: StoredPayload,
    changes: &[(&str, Change)],
    now_ms: i64,
    deleted_at: Option<i64>,
) -> Result<String, StorageError> {
    let (merged, merged_object) = if item_type == "journal" {
        // Chapter 06 §6.12.2: every journal edit restamps its unit clocks.
        let merged = stored.merge(changes);
        let edited = StoredPayload::parse(&merged).map_err(refuse(item_type, item_id))?;
        let stamp = journal_merge::local_edit_changes(stored.object(), edited.object())?;
        edited.into_merged(&stamp)
    } else {
        stored.into_merged(changes)
    };
    let view = projectors::read_for_projection(item_type, &merged_object)
        .map_err(refuse(item_type, item_id))?;
    write_merged_local_edit_in(
        transaction,
        item_type,
        item_id,
        &merged,
        &view,
        now_ms,
        deleted_at,
    )?;
    Ok(merged)
}

fn write_merged_local_edit_in(
    transaction: &Connection,
    item_type: &str,
    item_id: &str,
    merged: &str,
    view: &Object,
    now_ms: i64,
    deleted_at: Option<i64>,
) -> Result<(), StorageError> {
    transaction
        .prepare_cached(
            "UPDATE sync_items SET
                 payload = ?3,
                 payload_state = ?4,
                 clock = ?5,
                 field_clocks = ?6,
                 updated_at = ?7,
                 corrupt_reason = NULL,
                 corrupt_at = NULL
             WHERE item_type = ?1 AND item_id = ?2",
        )
        .and_then(|mut statement| {
            statement.execute(params![
                item_type,
                item_id,
                merged,
                PAYLOAD_STATE_FULL,
                projectors::clock_text(view),
                projectors::field_clocks_text(view),
                now_ms,
            ])
        })
        .map_err(failed)?;
    projectors::project(
        transaction,
        item_type,
        ItemContext {
            item_id,
            synced_at: now_ms,
            deleted_at,
        },
        view,
    )
}

/// The `deleted_at` an edit that keeps whether the item is shown projects.
///
/// Invariant (#5763, §1.9.1): for a journal row it is the entry's current
/// `deleted_at`, never the row's. A journal row can be tombstoned while its
/// entry stays live: a foreign `F` whose tombstone the merge holds keeps the
/// day, with its unpushed text, until the drain folds it, and a drop leaves
/// it so. No edit of it may change whether its day is shown. Projected
/// deleted, the day would vanish, and the next edit would reopen it through
/// `journal::open_day_in`, whose revive purges the unpushed body and clears
/// the row's tombstone so an `F` upsert goes out over it. Only a delete and a
/// re-create set it ([`apply_local_edit_setting_deleted_in`]). A row with no
/// entry keeps its own.
fn shown_deleted_at(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    row_deleted_at: Option<i64>,
) -> Result<Option<i64>, StorageError> {
    if item_type != journal::ITEM_TYPE {
        return Ok(row_deleted_at);
    }
    let entry: Option<Option<i64>> = conn
        .query_row(
            "SELECT deleted_at FROM journal_entries WHERE id = ?1",
            params![item_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(entry.unwrap_or(row_deleted_at))
}

/// Chapter 06 §6.5.2 P2: the payload a push sends, read from the live row at
/// send time.
pub fn push_payload(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
) -> Result<Option<String>, StorageError> {
    conn.query_row(
        "SELECT payload FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
        params![item_type, item_id],
        |row| row.get::<_, Option<String>>(0),
    )
    .optional()
    .map_err(failed)
    .map(Option::flatten)
}

/// Flags a row without touching its payload (§13.2 rule 5).
pub fn mark_corrupt(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    reason: &str,
    at_ms: i64,
) -> Result<(), StorageError> {
    conn.execute(
        "UPDATE sync_items SET corrupt_reason = ?3, corrupt_at = ?4
         WHERE item_type = ?1 AND item_id = ?2",
        params![item_type, item_id, reason, at_ms],
    )
    .map_err(failed)?;
    Ok(())
}

pub(crate) const UNKNOWN_SIGNER_ROWS_SQL: &str = "SELECT item_type, item_id FROM sync_items
 WHERE corrupt_at IS NOT NULL
   AND substr(corrupt_reason, -length(?1)) = ?1";

/// The `(item_type, item_id)` of the rows held corrupt because their signer
/// was not in the device directory (chapter 01 §1.4.0), by the reason's fixed
/// ending ([`crate::protocol::account::UNKNOWN_SIGNER`]).
pub fn unknown_signer_rows(conn: &Connection) -> Result<Vec<(String, String)>, StorageError> {
    let mut statement = conn
        .prepare_cached(UNKNOWN_SIGNER_ROWS_SQL)
        .map_err(failed)?;
    let mut rows = statement
        .query_map([crate::protocol::account::UNKNOWN_SIGNER], |row| {
            Ok((row.get(0)?, row.get(1)?))
        })
        .map_err(failed)?
        .collect::<Result<Vec<(String, String)>, _>>()
        .map_err(failed)?;
    rows.sort();
    Ok(rows)
}

/// Clears the row's unknown-signer flag once a verified record of it arrived:
/// its signer is known now. A flag for any other reason stays.
pub fn clear_unknown_signer(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
) -> Result<(), StorageError> {
    conn.execute(
        "UPDATE sync_items SET corrupt_reason = NULL, corrupt_at = NULL
         WHERE item_type = ?1 AND item_id = ?2
           AND substr(corrupt_reason, -length(?3)) = ?3",
        params![item_type, item_id, crate::protocol::account::UNKNOWN_SIGNER],
    )
    .map_err(failed)?;
    Ok(())
}

/// Reads one row.
pub fn load(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
) -> Result<Option<SyncItemRow>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT item_type, item_id, payload, payload_state, clock, field_clocks,
                    server_cursor, signer_device_id, updated_at, deleted_at,
                    corrupt_reason, corrupt_at
             FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
        )
        .map_err(failed)?;
    statement
        .query_row(params![item_type, item_id], |row| {
            Ok(SyncItemRow {
                item_type: row.get(0)?,
                item_id: row.get(1)?,
                payload: row.get(2)?,
                payload_state: row.get(3)?,
                clock: row.get(4)?,
                field_clocks: row.get(5)?,
                server_cursor: row.get(6)?,
                signer_device_id: row.get(7)?,
                updated_at: row.get(8)?,
                deleted_at: row.get(9)?,
                corrupt_reason: row.get(10)?,
                corrupt_at: row.get(11)?,
            })
        })
        .optional()
        .map_err(failed)
}

/// Writes the payload column and the bookkeeping around it.
fn write_payload(
    conn: &Connection,
    record: &InboundRecord,
    view: Option<&Object>,
    corrupt_reason: Option<&str>,
    now_ms: i64,
) -> Result<(), StorageError> {
    conn.prepare_cached(
        "INSERT INTO sync_items (
             item_type, item_id, payload, payload_state, clock, field_clocks,
             server_cursor, signer_device_id, updated_at, deleted_at,
             corrupt_reason, corrupt_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
         ON CONFLICT(item_type, item_id) DO UPDATE SET
             payload = excluded.payload,
             payload_state = excluded.payload_state,
             clock = excluded.clock,
             field_clocks = excluded.field_clocks,
             server_cursor = excluded.server_cursor,
             signer_device_id = excluded.signer_device_id,
             updated_at = excluded.updated_at,
             deleted_at = excluded.deleted_at,
             corrupt_reason = excluded.corrupt_reason,
             corrupt_at = excluded.corrupt_at",
    )
    .and_then(|mut statement| {
        statement.execute(params![
            record.item_type,
            record.item_id,
            // Rule 1. The string the caller handed over, not a re-encoding of
            // anything parsed from it.
            record.payload_json,
            PAYLOAD_STATE_FULL,
            view.and_then(projectors::clock_text),
            view.and_then(projectors::field_clocks_text),
            record.server_cursor,
            record.signer_device_id,
            record.updated_at,
            record.deleted_at,
            corrupt_reason,
            corrupt_reason.map(|_| now_ms),
        ])
    })
    .map_err(failed)?;
    Ok(())
}

/// A local edit that cannot be read back is a bug in this build, not a remote's
/// problem, so it fails loudly instead of writing an unreadable payload.
fn refuse(item_type: &str, item_id: &str) -> impl FnOnce(ProjectionError) -> StorageError {
    let item_type = item_type.to_owned();
    let item_id = item_id.to_owned();
    move |error| StorageError::Failed {
        what: format!("local edit to {item_type}/{item_id} would not read back: {error}"),
    }
}
