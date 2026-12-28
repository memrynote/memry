//! One journal item per day, `j<YYYY-MM-DD>` (protocol §1.9.1, #2939).
//!
//! A journal id other than `j<D>` carrying date `D` is *foreign*. It is never
//! projected as a row: `journal_entries.date` is `UNIQUE`, and before this
//! module a foreign record for a day this device already held failed that
//! constraint and was recorded corrupt.
//!
//! Two halves, both keyed by one `meta` row per foreign id:
//!
//! - [`owed`] runs inside the page apply ([`plan_inbound`],
//!   [`hold_for_merge`], [`mark_deleted`]): it records each owed merge,
//!   removes a foreign local holder's projection when the canonical day
//!   arrives, and answers `Skipped` for a foreign record.
//! - [`drain`] runs after the pass's body step. Per owed merge it asks
//!   [`plan_journal_day_merge`] what to do: wait, forget, drop, or make sure
//!   `j<D>` exists, relink tasks, fold the foreign Yjs state into `j<D>` as a
//!   local edit, queue the foreign id's tombstone and purge its body. Only a
//!   merge tombstones the foreign id. Every step converges on a re-run.

mod owed;
mod pictures;

pub use owed::owed;
use owed::{drop_synced_tags, owe_holder, owed_now, read_owed};
pub(crate) use owed::{hold_for_merge, mark_deleted, note_acked, note_local_edit, plan_inbound};

use rusqlite::{Connection, params};
use serde_json::json;

use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::UpdateSink;
use crate::crdt::{DocumentRegistry, markdown_seed, update_log};
use crate::domain::journal::{self, ITEM_TYPE};
use crate::domain::journal_ops::metadata;
use crate::domain::journal_rules::{
    JournalDayMergeAction, JournalDayMergeState, canonical_journal_id, plan_journal_day_apply,
    plan_journal_day_merge,
};
use crate::domain::{body_write, tags, tasks};
use crate::storage::Db;
use crate::storage::nested_tx;
use crate::storage::repositories::projectors;
use crate::storage::repositories::sync_items;

use super::body_debt;
use super::body_pull::BodyPull;
use super::clock::{self, VectorClock};
use super::{outbox, store};

const OWED_PREFIX: &str = "journal.day_merge:";

/// One owed merge: the foreign id's body goes into `j<date>`, then the
/// foreign id is tombstoned under `clock` ticked by this device.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OwedMerge {
    pub foreign_id: String,
    pub date: String,
    pub clock: VectorClock,
    /// A tombstone for the foreign id already arrived: another device merged
    /// it. The body is still merged when there is one; no tombstone is queued.
    pub deleted: bool,
    /// The foreign record's `content`. A live foreign id whose doc holds no
    /// Yjs state gets its body built from it (§1.9.1).
    pub record_markdown: Option<String>,
    /// The newest foreign record's `tags`. Added to `j<date>` unless
    /// `deleted`: the deleting device added them already (§1.9.1 step 6).
    pub record_tags: Vec<String>,
    /// A foreign local holder's stored tags, unioned across sightings: added
    /// unless `deleted`, as record tags are.
    pub holder_tags: Vec<String>,
    /// The holder tags the deleting device may never have seen, weighed
    /// against its tombstone's clock: added even when `deleted`. Equal to
    /// `holder_tags` in a merge an older build recorded; every list is empty
    /// in one recorded before tags were kept.
    pub unpushed_holder_tags: Vec<String>,
}

/// What one [`drain`] did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct DrainReport {
    /// Foreign ids merged and tombstoned (or settled with no clock to tombstone).
    pub settled: Vec<String>,
    /// Foreign ids still owed: body not fully fetched, or a failure.
    pub owed: Vec<String>,
}

/// Settles every owed merge it can. Runs after the pass's body step.
///
/// A merge stays owed when the foreign body did not fully arrive or a step
/// failed. Only a local storage failure propagates.
pub async fn drain(
    db: &Db,
    bodies: &BodyPull,
    device_id: &str,
) -> Result<DrainReport, StorageError> {
    let mut report = DrainReport::default();
    for merge in db.call(|conn| owed(conn)).await? {
        let foreign_id = merge.foreign_id.clone();
        let settled = match drain_one(db, bodies, device_id, merge).await {
            Ok(settled) => settled,
            Err(DrainError::Storage(error)) => return Err(error),
            Err(DrainError::Step(what)) => {
                eprintln!("memry-core: journal day merge of {foreign_id} stays owed: {what}");
                false
            }
        };
        if settled {
            report.settled.push(foreign_id);
        } else {
            report.owed.push(foreign_id);
        }
    }
    Ok(report)
}

enum DrainError {
    Storage(StorageError),
    Step(String),
}

impl From<StorageError> for DrainError {
    fn from(error: StorageError) -> Self {
        DrainError::Storage(error)
    }
}

async fn drain_one(
    db: &Db,
    bodies: &BodyPull,
    device_id: &str,
    merge: OwedMerge,
) -> Result<bool, DrainError> {
    // Invariant (#5694): every step reads `F`'s tags as `F` holds them when
    // it runs, never as they were when the merge was owed. A held `F` stays
    // editable until `ensure_canonical` removes it, so the probe reads it
    // here, and `settle` takes the owed merge `ensure_canonical` reads back in
    // the transaction that removes `F`. A merge a user delete forgot since
    // the drain listed it is gone, and so is every step.
    let Some(merge) = db.call(move |conn| owed_now(conn, merge)).await? else {
        return Ok(true);
    };
    // A deleted id's server body is already in the day, merged by the device
    // that deleted it: only what this device holds is left to fold in.
    let body_pulled = merge.deleted
        || bodies
            .pull_document(&merge.foreign_id)
            .await
            .map_err(|error| DrainError::Step(error.to_string()))?
            .merged();
    let canonical = canonical_journal_id(&merge.date);
    let (day, date) = (canonical.clone(), merge.date.clone());
    let probe = merge.clone();
    let (has_body, day_deleted) = db
        .call(move |conn| {
            let has_body = holds_body(conn, &probe, &day)?;
            let day_deleted = journal::live_entry(conn, &date)?.as_deref() != Some(day.as_str())
                && sync_items::load(conn, ITEM_TYPE, &day)?
                    .is_some_and(|row| row.deleted_at.is_some());
            Ok((has_body, day_deleted))
        })
        .await?;
    let (action, tombstone) = plan_journal_day_merge(JournalDayMergeState {
        deleted: merge.deleted,
        body_pulled,
        has_body,
        day_deleted,
        clocked: !merge.clock.is_empty(),
    });
    match action {
        JournalDayMergeAction::Wait => return Ok(false),
        // Neither tombstones `F` (§1.9.1): a device that holds its text may
        // not have pushed it.
        // `F` is read again in the forget's transaction: the user may have
        // typed or tagged into it during the body fetch, and the next drain
        // merges that instead (desktop: `holdsTextNow`).
        JournalDayMergeAction::Forget => {
            let forgotten = db
                .call(move |conn| {
                    let tx = nested_tx::begin(conn).map_err(failed)?;
                    let Some(merge) = owed_now(&tx, merge)? else {
                        return Ok(true);
                    };
                    let day = canonical_journal_id(&merge.date);
                    let forgotten = !holds_body(&tx, &merge, &day)?;
                    if forgotten {
                        forget(&tx, &merge.foreign_id, now_ms())?;
                    }
                    tx.commit().map_err(failed)?;
                    Ok(forgotten)
                })
                .await?;
            return Ok(forgotten);
        }
        // A deleted day is not re-created (#2986). `F` stays live with its
        // row and body: only the owed merge goes.
        JournalDayMergeAction::Drop => {
            db.call(move |conn| drop_owed(conn, &merge.foreign_id))
                .await?;
            return Ok(true);
        }
        JournalDayMergeAction::Merge => {}
    }

    // The canonical day, created empty if missing. A foreign live holder is
    // swept in the same transaction, as an incoming canonical record would.
    let device = device_id.to_owned();
    let Some((opened, merge)) = db
        .call(move |conn| ensure_canonical(conn, merge, &device, now_ms()))
        .await
        .map_err(|error| DrainError::Step(error.to_string()))?
    else {
        return Ok(true);
    };
    if opened != canonical {
        return Err(DrainError::Step(format!(
            "day {} is held by {opened}, not {canonical}",
            merge.date
        )));
    }

    let foreign = merge.foreign_id.clone();
    let device = device_id.to_owned();
    db.call(move |conn| settle(conn, &merge, &canonical, &device, tombstone, now_ms()))
        .await
        .map_err(|error| match error {
            StorageError::Failed { what } => DrainError::Step(format!("{foreign}: {what}")),
            other => DrainError::Storage(other),
        })
}

/// Opens `j<date>` and returns it with `merge` read back in the same
/// transaction, after a holder `F` is owed again and removed. `None`, with
/// nothing written, when a user delete of the held day forgot the merge
/// during the body fetch: `j<D>` is never built from a deleted day.
fn ensure_canonical(
    conn: &Connection,
    merge: OwedMerge,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<(String, OwedMerge)>, StorageError> {
    let date = merge.date.as_str();
    let canonical = canonical_journal_id(date);
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if read_owed(&tx, &merge.foreign_id)?.is_none() {
        return Ok(None);
    }
    // Defense in depth (#5763): a local edit never soft-deletes a held `F`
    // (`sync_items::shown_deleted_at`), but one an older build soft-deleted
    // still holds the day (`owed_now`); left in place, `open_day_in` would
    // revive it.
    let holder = match journal::entry_for(&tx, date)? {
        Some((id, _)) if id == merge.foreign_id => Some(id),
        _ => journal::live_entry(&tx, date)?,
    };
    let plan = plan_journal_day_apply(&canonical, date, holder.as_deref());
    if let (true, Some(holder)) = (plan.remove_holder, holder.as_deref()) {
        owe_holder(&tx, holder, date)?;
        tx.execute("DELETE FROM journal_entries WHERE id = ?1", params![holder])
            .map_err(failed)?;
        tx.execute("DELETE FROM note_tags WHERE note_id = ?1", params![holder])
            .map_err(failed)?;
    }
    let opened = journal::open_day_in(&tx, date, device_id, now_ms)?;
    let merge = read_owed(&tx, &merge.foreign_id)?.unwrap_or(merge);
    tx.commit().map_err(failed)?;
    Ok(Some((opened.id, merge)))
}

/// Relink, fold and tombstone for a foreign body already local. `Ok(false)`
/// leaves it owed.
fn settle(
    conn: &Connection,
    merge: &OwedMerge,
    canonical: &str,
    device_id: &str,
    tombstone: bool,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let foreign = &merge.foreign_id;
    let plan = update_log::load_plan(conn, foreign).map_err(crdt_failed)?;
    let state = match (plan.is_empty(), build_text(merge)) {
        (false, _) => Some(folded_state(foreign, &plan.blobs()).map_err(crdt_failed)?),
        (true, Some(markdown)) => {
            Some(built_state(foreign, device_id, markdown).map_err(crdt_failed)?)
        }
        (true, None) if carries_tags(conn, merge, canonical) => None,
        (true, None) => return Ok(false),
    };

    // Tasks linked to the foreign day follow it, each through the task
    // edit path so the change syncs. Each edit commits on its own; a re-run
    // finds nothing left to relink.
    for (task_id, linked) in tasks_linking(conn, foreign)? {
        let mut relinked: Vec<String> = Vec::with_capacity(linked.len());
        for id in linked {
            let id = if id == *foreign {
                canonical.to_owned()
            } else {
                id
            };
            if !relinked.contains(&id) {
                relinked.push(id);
            }
        }
        tasks::fields::set_linked_note_ids(conn, &task_id, &relinked, device_id, now_ms)?;
    }

    // The foreign state as a local edit of the canonical day: what it
    // authors is exactly the part the day does not hold yet, so a repeat
    // authors nothing and queues nothing.
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let update = match state {
        Some(state) => body_write::author_with(&tx, canonical, device_id, |document| {
            document.apply_local_update(&state)
        })
        .map_err(crdt_failed)?,
        None => None,
    };
    if let Some(update) = update {
        body_write::append_in(&tx, ITEM_TYPE, canonical, &update, now_ms).map_err(crdt_failed)?;
    }
    // The day's payload owns its tags; the fold carried only the body. A
    // set union over the tags the day holds now, read in this transaction,
    // so a re-run or a tag the day holds writes nothing (§1.9.1 step 6).
    let added = added_tags(merge);
    if !added.is_empty() {
        let mut union = tags::list(&tx, ITEM_TYPE, canonical)?;
        union.extend(added.into_iter().cloned());
        metadata::set_tags(&tx, &merge.date, &union, device_id, now_ms)?;
    }
    // A day's pictures are fetchable wherever the day is: `F`'s references
    // go to `j<D>`'s note record in this transaction (§14.7, #5777).
    pictures::carry(&tx, foreign, canonical, device_id, now_ms)?;
    // The foreign id's tombstone when it is live and clocked, then its body
    // and its debts, in one transaction.
    if tombstone {
        tombstone_foreign(
            &tx,
            foreign,
            &clock::increment(&merge.clock, device_id),
            now_ms,
        )?;
    }
    forget(&tx, foreign, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(true)
}

fn drop_owed(conn: &Connection, foreign: &str) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM meta WHERE key = ?1",
        params![format!("{OWED_PREFIX}{foreign}")],
    )
    .map_err(failed)?;
    Ok(())
}

/// The foreign id's projection, local body, body debt, queued record edits
/// and owed-merge row. An edit of a held `F` queued an upsert; its content is
/// the day's now, and sent it would re-create `F` over its tombstone (#5763).
fn forget(tx: &Connection, foreign: &str, now_ms: i64) -> Result<(), StorageError> {
    projectors::delete(tx, ITEM_TYPE, foreign, now_ms)?;
    outbox::drop_upserts(tx, ITEM_TYPE, foreign)?;
    outbox::drop_body_updates(tx, ITEM_TYPE, foreign)?;
    update_log::purge_in(tx, foreign).map_err(crdt_failed)?;
    body_debt::settle(tx, foreign)?;
    drop_synced_tags(tx, foreign)?;
    drop_owed(tx, foreign)
}

/// A user delete of a journal day (`journal::delete_day`), in its
/// transaction. When the deleted id is a held `F`, its owed merge goes with
/// its body, debt and queued edits: the user deleted the day, and the drain
/// must not build `j<D>` from it and push the day back to every device
/// (§1.9.1). No-op for an id with no owed merge.
pub(crate) fn forget_deleted_day(
    tx: &Connection,
    id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if read_owed(tx, id)?.is_none() {
        return Ok(());
    }
    forget(tx, id, now_ms)
}

/// Whether `F` has anything to fold into `j<D>`: record text, a tag the day
/// lacks, or a local Yjs body.
fn holds_body(conn: &Connection, merge: &OwedMerge, canonical: &str) -> Result<bool, StorageError> {
    Ok(build_text(merge).is_some()
        || carries_tags(conn, merge, canonical)
        || !update_log::load_plan(conn, &merge.foreign_id)
            .map_err(crdt_failed)?
            .is_empty())
}

/// The tags `settle` adds to `j<D>` (§1.9.1 step 6). A deleted `F`'s tags its
/// deleter saw were added by that device.
fn added_tags(merge: &OwedMerge) -> Vec<&String> {
    if merge.deleted {
        merge.unpushed_holder_tags.iter().collect()
    } else {
        merge.holder_tags.iter().chain(&merge.record_tags).collect()
    }
}

/// Whether `F` brings `j<D>` a tag it lacks. Such a tag may exist nowhere
/// else, as one added offline to a blank holder, so `F` merges with no body
/// to fold rather than being forgotten (#5659, #5699). A day whose tags will
/// not read lacks them all: `settle` reads them again, fails, and leaves `F`
/// owed.
fn carries_tags(conn: &Connection, merge: &OwedMerge, canonical: &str) -> bool {
    let added = added_tags(merge);
    if added.is_empty() {
        return false;
    }
    let day = tags::list(conn, ITEM_TYPE, canonical).unwrap_or_default();
    added
        .into_iter()
        .any(|tag| !day.iter().any(|held| tags::same_tag(held, tag)))
}

/// The record text a live foreign id with no Yjs history is built from. A
/// deleted one was merged by the device that deleted it, which built any body
/// it lacked; building it here too would mint a second copy. The core keeps
/// no day file, so a holder's unpushed text is only ever its local Yjs
/// state, which `settle` folds whether or not `F` is deleted.
fn build_text(merge: &OwedMerge) -> Option<&str> {
    merge
        .record_markdown
        .as_deref()
        .filter(|markdown| !merge.deleted && !markdown.trim().is_empty())
}

/// The foreign doc built from its record text, as one v1 update. Its client
/// id is fixed per (foreign id, device): a retry mints the same Yjs items,
/// which the day already holds, so nothing folds twice. Two devices build
/// different items, so a concurrent build shows the text twice (§1.9.1).
fn built_state(foreign_id: &str, device_id: &str, markdown: &str) -> Result<Vec<u8>, CrdtError> {
    let sink: UpdateSink = std::sync::Arc::new(|_, _| {});
    let author = format!("{foreign_id}\0{device_id}");
    let document = DocumentRegistry::new(&author, sink).get_or_open(foreign_id)?;
    markdown_seed::seed_document(&document, markdown)?;
    document.encode_state()
}

/// Every update of the foreign doc, server then local, as one v1 update.
fn folded_state(doc_id: &str, blobs: &[&[u8]]) -> Result<Vec<u8>, CrdtError> {
    let sink: UpdateSink = std::sync::Arc::new(|_, _| {});
    let document = DocumentRegistry::new("journal-day-merge", sink).get_or_open(doc_id)?;
    document.apply_durable_updates(blobs.iter().copied())?;
    document.encode_state()
}

fn tasks_linking(
    conn: &Connection,
    foreign_id: &str,
) -> Result<Vec<(String, Vec<String>)>, StorageError> {
    if foreign_id.is_empty() {
        return Ok(Vec::new());
    }
    let mut statement = conn
        .prepare(
            "SELECT t.id, t.linked_note_ids
               FROM task_links l
               CROSS JOIN tasks t ON t.id = l.task_id
              WHERE l.target_type = 'note' AND l.target_id = ?1
                AND t.deleted_at IS NULL
                AND t.linked_note_ids IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![foreign_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, linked)| {
            let linked: Vec<String> = serde_json::from_str(&linked).ok()?;
            linked
                .iter()
                .any(|linked| linked == foreign_id)
                .then_some((id, linked))
        })
        .collect())
}

/// Writes the foreign id's tombstone row and queues its delete. The push
/// rebuilds the envelope from this row (§6.5.2 P2), so the row carries the
/// ticked clock and `deleted_at`. The payload is `{clock}` on every client,
/// which a delete never decodes (§5.12).
fn tombstone_foreign(
    tx: &Connection,
    foreign_id: &str,
    clock: &VectorClock,
    now_ms: i64,
) -> Result<(), StorageError> {
    let clock_value = serde_json::to_value(clock).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    let payload = json!({ "clock": clock_value }).to_string();
    tx.execute(
        "INSERT INTO sync_items (
             item_type, item_id, payload, payload_state, clock, updated_at, deleted_at
         ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)
         ON CONFLICT(item_type, item_id) DO UPDATE SET
             payload = excluded.payload,
             payload_state = excluded.payload_state,
             clock = excluded.clock,
             updated_at = excluded.updated_at,
             deleted_at = excluded.deleted_at,
             corrupt_reason = NULL,
             corrupt_at = NULL",
        params![
            ITEM_TYPE,
            foreign_id,
            payload,
            sync_items::PAYLOAD_STATE_FULL,
            clock_value.to_string(),
            now_ms,
        ],
    )
    .map_err(failed)?;
    store::record_tombstone_clock(tx, ITEM_TYPE, foreign_id, clock, now_ms)?;
    outbox::enqueue(tx, &outbox::Change::delete(ITEM_TYPE, foreign_id), now_ms)?;
    Ok(())
}

fn crdt_failed(error: CrdtError) -> StorageError {
    match error {
        CrdtError::Storage { source } => source,
        other => StorageError::Failed {
            what: other.to_string(),
        },
    }
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}
