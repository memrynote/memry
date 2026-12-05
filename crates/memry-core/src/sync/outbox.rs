//! The durable write queue, data-model §A.2 and §C.4 (T116, FR-030).
//!
//! `outbox` is the one table whose loss loses a user's work, and three rules
//! shape every function below.
//!
//! **Durable before acknowledged.** The outbox row and its source row commit
//! **together or not at all**, and the acknowledgement is minted only after
//! the commit returns. [`enqueue`] refuses to run in autocommit mode, so an
//! outbox row written outside its source row's transaction is a runtime
//! error rather than a divergence discovered a week later; [`commit`] is the
//! ergonomic form that opens the transaction, writes the source first and the
//! outbox row second, and hands back a [`Durable`] that cannot be built any
//! other way.
//!
//! **A record row carries no payload — chapter 06 §6.5.2's P2.** The wire
//! payload is rebuilt from the live `sync_items` row at send time by
//! [`crate::storage::repositories::sync_items::push_payload`]. An outbox that
//! froze the payload at enqueue reintroduces §6.5.1's case-3c divergence
//! *deterministically, not as a race*, so [`Change::Record`] has no payload
//! field to freeze one into and [`enqueue`] binds `payload` to `NULL` for
//! every record row. A CRDT row is the other case and the opposite rule: the
//! Yjs update bytes **are** the change, there is no live row to rebuild them
//! from, and losing them loses the edit.
//!
//! **Collapse is for records only.** A record enqueue supersedes every earlier
//! non-CRDT row for the same `(item_type, item_id)`, because the payload is
//! the whole item and a row sitting in backoff would otherwise re-push a stale
//! one. A CRDT enqueue never coalesces: a merged update cannot be re-sent
//! individually if the batch is rejected, and the server acks CRDT rows
//! against the sequence it assigned to each specific update.

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::settings::SETTINGS_ITEM_TYPE;
use crate::protocol::crdt_envelope::{MAX_REQUEST_PAYLOAD_CHARS, max_payload_chars};
use crate::storage::nested_tx;

mod claim;
mod collapse;
mod probe;
pub use claim::{CrdtCaps, claim, crdt_docs, crdt_docs_without_delete};
pub use collapse::{Collapsed, collapse_records};
pub use probe::{RecordStats, queued_for, record_stats};

/// The three `op` spellings data-model §A.2 defines, and `create`.
pub const OP_UPSERT: &str = "upsert";
pub const OP_DELETE: &str = "delete";
pub const OP_CRDT_UPDATE: &str = "crdt-update";
/// A record a user created, pushed as `create` (#4025): over a purged tombstone the server
/// re-creates only a `create` (chapter 05 §5.12.3). A build before #4025 has no such op and
/// retires the row unsent (`unknown outbox op`), so on a downgrade a queued create is not pushed
/// until its record is edited again.
pub const OP_CREATE: &str = "create";

/// §A.2 calls `last_error` truncated without naming a length. This is the
/// core's ceiling: long enough to carry a server reason, short enough that a
/// pathological error body cannot grow the one table whose loss loses work.
pub const MAX_LAST_ERROR_CHARS: usize = 500;

/// `next_attempt_at` of a batch parked until its document changes: never due,
/// released by the next [`enqueue`] of a CRDT update for the same document.
pub const PARKED_UNTIL_EDIT: i64 = i64::MAX;

/// §7.3: at most 100 updates ride one `POST /sync/crdt/updates`.
pub const MAX_CRDT_UPDATES_PER_BATCH: usize = 100;

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// The two record operations. **`crdt-update` is deliberately not one of
/// them**: it is a different variant of [`Change`] with different rules, and
/// widening this enum is how the two sets of rules get confused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecordOp {
    Create,
    Upsert,
    Delete,
}

impl RecordOp {
    pub fn as_str(self) -> &'static str {
        match self {
            RecordOp::Create => OP_CREATE,
            RecordOp::Upsert => OP_UPSERT,
            RecordOp::Delete => OP_DELETE,
        }
    }
}

/// One change to make durable.
///
/// **There is no payload field on `Record`.** That is the structural half of
/// chapter 06 §6.5.2's P2: a caller cannot freeze a push payload at enqueue
/// because there is nowhere to put one.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Change {
    /// A record change, identified by `(item_type, item_id)` and nothing else.
    Record {
        item_type: String,
        item_id: String,
        op: RecordOp,
    },
    /// One Yjs update for one document. The bytes are the change.
    CrdtUpdate {
        item_type: String,
        doc_id: String,
        update: Vec<u8>,
    },
}

impl Change {
    pub fn create(item_type: &str, item_id: &str) -> Self {
        Change::Record {
            item_type: item_type.to_owned(),
            item_id: item_id.to_owned(),
            op: RecordOp::Create,
        }
    }

    pub fn upsert(item_type: &str, item_id: &str) -> Self {
        Change::Record {
            item_type: item_type.to_owned(),
            item_id: item_id.to_owned(),
            op: RecordOp::Upsert,
        }
    }

    pub fn delete(item_type: &str, item_id: &str) -> Self {
        Change::Record {
            item_type: item_type.to_owned(),
            item_id: item_id.to_owned(),
            op: RecordOp::Delete,
        }
    }

    pub fn crdt_update(item_type: &str, doc_id: &str, update: Vec<u8>) -> Self {
        Change::CrdtUpdate {
            item_type: item_type.to_owned(),
            doc_id: doc_id.to_owned(),
            update,
        }
    }

    pub fn item_type(&self) -> &str {
        match self {
            Change::Record { item_type, .. } | Change::CrdtUpdate { item_type, .. } => item_type,
        }
    }

    pub fn item_id(&self) -> &str {
        match self {
            Change::Record { item_id, .. } => item_id,
            Change::CrdtUpdate { doc_id, .. } => doc_id,
        }
    }

    pub fn op(&self) -> &'static str {
        match self {
            Change::Record { op, .. } => op.as_str(),
            Change::CrdtUpdate { .. } => OP_CRDT_UPDATE,
        }
    }
}

/// A row of `outbox`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OutboxRow {
    pub id: i64,
    pub item_type: String,
    pub item_id: String,
    pub op: String,
    /// The Yjs update bytes for a CRDT row; **always `None` for a record
    /// row** (§6.5.2 P2).
    pub payload: Option<Vec<u8>>,
    pub enqueued_at: i64,
    pub attempt_count: i64,
    pub last_error: Option<String>,
    pub next_attempt_at: Option<i64>,
}

impl OutboxRow {
    pub fn is_crdt(&self) -> bool {
        self.op == OP_CRDT_UPDATE
    }
}

/// Proof that a change is on disk.
///
/// The only constructor is [`commit`], and it runs after `COMMIT` returned.
/// A caller that holds one of these may acknowledge the change to the shell,
/// the editor surface or the user; a caller that does not, may not. §C.4's
/// "durable before acknowledged" is this type.
#[derive(Debug)]
pub struct Durable<T> {
    value: T,
    outbox_id: Option<i64>,
}

impl<T> Durable<T> {
    /// The `outbox.id` the change was queued under; `None` for a change of a
    /// local-only note, which is never queued.
    pub fn outbox_id(&self) -> Option<i64> {
        self.outbox_id
    }

    /// Takes the source write's own result. Consuming is the point: the
    /// acknowledgement happens once, here, after the commit.
    pub fn acknowledge(self) -> T {
        self.value
    }
}

/// Writes the source row and the outbox row in **one** transaction and
/// acknowledges only after it commits (FR-030, §C.4). A change [`enqueue`]
/// withholds (a local-only note's) still commits its source row and carries no
/// outbox id.
///
/// `source` runs **first** and receives the open transaction; the outbox
/// insert follows it. The order is load-bearing in one direction only — a
/// failing source write must leave no outbox row — but it is also what lets a
/// caller's source write read back what it just wrote.
pub fn commit<T, F>(
    conn: &Connection,
    change: &Change,
    now_ms: i64,
    source: F,
) -> Result<Durable<T>, StorageError>
where
    F: FnOnce(&Connection) -> Result<T, StorageError>,
{
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    let value = source(&transaction)?;
    let outbox_id = enqueue(&transaction, change, now_ms)?;
    transaction.commit().map_err(failed)?;
    Ok(Durable { value, outbox_id })
}

/// Inserts one outbox row **inside a transaction the caller already holds**.
/// Returns `None` when the change belongs to a local-only note and nothing was
/// queued.
///
/// Refusing autocommit is the structural guarantee: an outbox row written on
/// its own is a change acknowledged before its source row is durable, which
/// is the edge FR-030 exists to close. Use [`commit`] when there is no
/// transaction yet.
///
/// **This is the one place a local-only note is kept off the server**, for its
/// record rows and its body updates alike (both are `item_type` `note`, and a
/// body's `doc_id` is the note id). Every writer reaches the outbox through
/// here, so a writer cannot forget the rule, and the note's own `sync_items`
/// row is still written: local state is complete, only the push is withheld.
/// The flag is [`crate::domain::note_files`]'s; clearing it queues the whole
/// note ([`crate::domain::notes::local_only`]).
pub fn enqueue(tx: &Connection, change: &Change, now_ms: i64) -> Result<Option<i64>, StorageError> {
    insert(tx, change, now_ms, true)
}

/// [`enqueue`] of a merged row's upsert (§6.5.2 P3,
/// [`super::hardening::requeue`]). A merge is not a local edit, so it queues
/// no calendar provider push.
pub(crate) fn enqueue_merged(
    tx: &Connection,
    item_type: &str,
    item_id: &str,
    now_ms: i64,
) -> Result<Option<i64>, StorageError> {
    insert(tx, &Change::upsert(item_type, item_id), now_ms, false)
}

fn insert(
    tx: &Connection,
    change: &Change,
    now_ms: i64,
    local_edit: bool,
) -> Result<Option<i64>, StorageError> {
    if tx.is_autocommit() {
        return Err(StorageError::Failed {
            what: "an outbox row must be written in the same transaction as its source row \
                   (FR-030, data-model §A.2, §C.4)"
                .to_owned(),
        });
    }

    if change.item_type() == crate::domain::notes::ITEM_TYPE
        && crate::domain::note_files::is_local_only(tx, change.item_id())?
    {
        return Ok(None);
    }

    // A record enqueue supersedes: the payload is the whole item, so an older
    // row says nothing new, and a row sitting in backoff is invisible to a
    // per-id collapse and later re-pushes a stale payload. Scoped to
    // `op != 'crdt-update'` — collapsing CRDT rows drops updates a peer has
    // not seen. An upsert over a queued `create` stays a create, which the server re-creates over
    // a purged tombstone (§5.12.3) and an update does not.
    let mut op = change.op();
    if let Change::Record {
        item_type,
        item_id,
        op: record_op,
    } = change
    {
        let created: bool = tx
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM outbox
                  WHERE item_type = ?1 AND item_id = ?2 AND op = ?3)",
                params![item_type, item_id, OP_CREATE],
                |row| row.get(0),
            )
            .map_err(failed)?;
        if created && *record_op == RecordOp::Upsert {
            op = OP_CREATE;
        }
        if change.op() == RecordOp::Delete.as_str() {
            super::delete_wins::forget(tx, item_type, item_id)?;
        }
        tx.execute(
            "DELETE FROM outbox
              WHERE item_type = ?1 AND item_id = ?2 AND op <> ?3",
            params![item_type, item_id, OP_CRDT_UPDATE],
        )
        .map_err(failed)?;
    }

    // `payload` is `NULL` for every record row and there is no code path that
    // can make it anything else: §6.5.2 P2.
    let payload: Option<&[u8]> = match change {
        Change::Record { .. } => None,
        Change::CrdtUpdate { update, .. } => Some(update),
    };

    if local_edit {
        super::calendar_push::queue(tx, change, now_ms)?;
    }

    // An edit releases a parked batch.
    if let Change::CrdtUpdate { doc_id, .. } = change {
        tx.execute(
            "UPDATE outbox SET next_attempt_at = NULL
              WHERE item_id = ?1 AND op = ?2 AND next_attempt_at = ?3",
            params![doc_id, OP_CRDT_UPDATE, PARKED_UNTIL_EDIT],
        )
        .map_err(failed)?;
    }

    tx.execute(
        "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
         VALUES (?1, ?2, ?3, ?4, ?5)",
        params![change.item_type(), change.item_id(), op, payload, now_ms],
    )
    .map_err(failed)?;
    crate::storage::outbox_writes::noted();
    Ok(Some(tx.last_insert_rowid()))
}

/// How many rows are claimable now. Never removes one.
///
/// Rows parked in backoff are excluded: `next_attempt_at` NULL means
/// claimable now (§A.2), and a pass that entered `Pushing` for a row it
/// cannot yet send would report a push that never happened. So are the rows
/// [`claim`] holds back (a document's rows behind a deferred one, a parent's
/// held delete), for the same reason.
pub fn pending(conn: &Connection, now_ms: i64) -> Result<usize, StorageError> {
    claim::claimable_count(conn, now_ms)
}

/// Every row, claimable or not. The queue depth a UI would show.
pub fn depth(conn: &Connection) -> Result<usize, StorageError> {
    conn.query_row("SELECT count(*) FROM outbox", [], |row| {
        row.get::<_, i64>(0)
    })
    .map_err(failed)
    .map(|count| count as usize)
}

/// The next wave of work, already ordered and grouped.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Batch {
    /// One document's updates, oldest first. **Never coalesced**: each row is
    /// acked against the sequence the server assigned to that update, which
    /// is what lets many rows for one document ride one wave.
    Crdt {
        item_type: String,
        doc_id: String,
        rows: Vec<OutboxRow>,
    },
    /// Record rows, collapsed to one push item per `(item_type, item_id)`.
    Records { items: Vec<Collapsed> },
}

impl Batch {
    /// Every outbox id in the batch, including superseded rows.
    pub fn ids(&self) -> Vec<i64> {
        match self {
            Batch::Crdt { rows, .. } => rows.iter().map(|row| row.id).collect(),
            Batch::Records { items } => items.iter().flat_map(Collapsed::ids).collect(),
        }
    }

    pub fn len(&self) -> usize {
        match self {
            Batch::Crdt { rows, .. } => rows.len(),
            Batch::Records { items } => items.len(),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// The next batch to send, or `None` when nothing is claimable.
///
/// One batch is either one document's CRDT updates or a run of record rows,
/// never both: they go to different routes, and §A.2's ordering puts every
/// CRDT row ahead of every record row within a pass. `skip_docs` and
/// `skip_rows` are [`claim`]'s.
pub fn next_batch(
    conn: &Connection,
    now_ms: i64,
    limit: usize,
    skip_docs: &[String],
    skip_rows: &[i64],
) -> Result<Option<Batch>, StorageError> {
    next_batch_capped(
        conn,
        now_ms,
        limit,
        CrdtCaps::default(),
        skip_docs,
        skip_rows,
    )
}

/// [`next_batch`], with a CRDT batch of at most `caps`; a record batch is
/// still at most `limit` rows.
pub fn next_batch_capped(
    conn: &Connection,
    now_ms: i64,
    limit: usize,
    caps: CrdtCaps,
    skip_docs: &[String],
    skip_rows: &[i64],
) -> Result<Option<Batch>, StorageError> {
    let limit = limit.max(1);
    // The default claims within the wave's ceiling, a halved one included; a
    // flush claims its own row cap.
    let wanted = if caps == CrdtCaps::default() {
        limit
    } else {
        limit.max(caps.rows)
    };
    let rows = claim(conn, now_ms, wanted, skip_docs, skip_rows)?;
    let Some(head) = rows.first() else {
        return Ok(None);
    };

    if head.is_crdt() {
        let item_type = head.item_type.clone();
        let doc_id = head.item_id.clone();
        // A request carries at most `MAX_REQUEST_PAYLOAD_CHARS` of base64, or
        // the server answers 413 before any route runs. The cost is an upper
        // bound taken without compressing. The first row always rides, so a
        // batch is never empty.
        let rows: Vec<OutboxRow> = rows
            .into_iter()
            .take_while(|row| row.is_crdt() && row.item_id == doc_id)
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
            .collect();
        return Ok(Some(Batch::Crdt {
            item_type,
            doc_id,
            rows,
        }));
    }

    Ok(Some(Batch::Records {
        items: collapse_records(rows.into_iter().take(limit).collect()),
    }))
}

/// Ack is delete, per id, and **only for ids the server accepted** (§A.2).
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
            super::journal_day_merge::note_acked(conn, &item_type, &item_id, &op)?;
        }
    }
    Ok(removed)
}

/// Drops a purged document's queued body updates (chapter 07 §7.15.1, #5379).
pub(crate) fn drop_body_updates(tx: &Connection, kind: &str, id: &str) -> Result<(), StorageError> {
    let sql = "DELETE FROM outbox WHERE item_type = ?1 AND item_id = ?2 AND op = ?3";
    tx.execute(sql, params![kind, id, OP_CRDT_UPDATE])
        .map_err(failed)?;
    Ok(())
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

fn truncate(reason: &str) -> String {
    reason.chars().take(MAX_LAST_ERROR_CHARS).collect()
}

#[cfg(test)]
mod tests;
