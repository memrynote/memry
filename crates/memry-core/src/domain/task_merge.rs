//! The inbound half of a record apply: §6.3.1's document gate, §6.3's
//! per-field winner rule, and the clock bookkeeping a local edit needs
//! (T129, FR-002, FR-059).
//!
//! Split out of [`crate::domain::tasks`] only to stay under the 600-line
//! ceiling, and named for the field-merged pair it started as. `task` and
//! `project` share every line of the per-field half — the two differ by
//! nothing but their field list (§6.7) — so it is written once rather than
//! twice, and the list is a parameter.
//!
//! **[`document_gate`] is not theirs alone.** §6.3.1 runs before `mergeFields`
//! for those two *and* is the whole of the algorithm for §6.8's "every other
//! subscribed type", so the gate lives here once and
//! [`crate::sync::apply`] hands both rows of that table to it. A second copy
//! of the comparison is a second thing to get wrong, and the failure mode of
//! getting it wrong is a stale remote overwriting a newer local row.
//!
//! **The merge rule itself is [`crate::sync::field_merge`] and is not restated
//! here**: it is pinned byte for byte by the `field-merge` vector class, and a
//! second copy of the rule is a second thing to get wrong. What this module
//! adds is the storage around it, and the keys each type carries beside its
//! field list ([`carried`], §6.7.1 and §6.7.2).
//!
//! Three obligations, and the first is the load-bearing one.
//!
//! - **A concurrent merge re-queues the merged row, once.** §6.5.2's P3: the
//!   merging device stores the union clock and queues the row in the same
//!   transaction ([`crate::sync::hardening::requeue`]), so the union is pushed as stored and dominates
//!   the server's row. A merge that stores the union without queueing it
//!   strands the merged value on this device. The queue row is the requeue's
//!   alone: a local tick here would ping-pong two devices that merged the
//!   same pair.
//! - **A stored clock that will not parse is a hard error, never an empty
//!   clock.** An empty one lowers `clockTotal` and changes the winner (§6.10),
//!   so reading one as `{}` silently hands the next concurrent peer the win on
//!   every field. FR-032 states the rule for a zero-row first page; it applies
//!   to every reader.
//! - **`_offline` never reaches a payload written here.**
//!   `next_field_clocks` refuses the reserved device id outright, which is
//!   §6.6 made structural rather than remembered.

mod carried;

use std::collections::BTreeMap;

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::{self, failed};
use crate::domain::tasks::{self, Inbound};
use crate::storage::nested_tx;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::sync_items::InboundRecord;
use crate::storage::repositories::{Change, StoredPayload, sync_items};
use crate::sync::clock::{self, OFFLINE_CLOCK_DEVICE_ID, VectorClock};
use crate::sync::field_merge::{
    DocumentResolution, init_all_field_clocks, merge_fields, payloads_identical,
    resolve_clock_conflict,
};
use crate::sync::hardening::requeue;
use crate::sync::outbox;

pub(crate) use carried::Carry;

/// What §6.3.1's document-level gate decided about one inbound record.
///
/// The gate is **both** rows of §6.8's table: the field-merged pair runs it
/// before `mergeFields`, and every other subscribed type has nothing under it
/// and stops here. One enum and one evaluation, so the two cannot drift — the
/// prologue below is as load-bearing as the comparison itself.
pub(crate) enum Gate {
    /// §6.3.1 rows 1 and 4, plus the cases with nothing to compare: apply the
    /// remote wholesale, its field clocks stored verbatim.
    Wholesale,
    /// §6.3.1 row 2 (`after`): the local clock dominates, or §6.5.2 P4's
    /// equal clock over an identical payload. The remote is not applied at
    /// all and nothing is written.
    Skip,
    /// §6.3.1 row 3 (`concurrent`): `merged_clock` is `merge(local, remote)`.
    Merge {
        // Boxed: two inline payloads make every `Gate` ~216 bytes for the
        // two variants that carry nothing (clippy::large_enum_variant).
        local: Box<StoredPayload>,
        remote: Box<StoredPayload>,
        merged_clock: VectorClock,
    },
}

/// Runs §6.3.1's gate for one inbound record.
///
/// Three short-circuits come before the comparison, and each is a rule rather
/// than an optimisation:
///
/// - **A tombstone bypasses the gate entirely** (§6.9.2, §13.7.2). A deleted
///   row has no fields and carries no clock, and gating one on a clock it does
///   not have would record a delete as corrupt.
/// - **Nothing local to compare against is §6.3.1's first row**: the local
///   clock is absent, so the remote applies wholesale.
/// - **A remote that will not parse is not this gate's to diagnose**: the
///   wholesale path stores the bytes and records the reason against the row
///   (§13.2 rule 5).
///
/// A stored **local** clock that will not parse is an `Err`, never an empty
/// clock: an empty local clock reads as "local is absent", which hands a stale
/// remote the win on every field (§6.10). The caller records it corrupt.
pub(crate) fn document_gate(
    conn: &Connection,
    record: &InboundRecord,
) -> Result<Gate, StorageError> {
    document_gate_with(conn, record, |local| local)
}

/// [`document_gate`] for a type whose stored payload differs from its wire
/// payload: `wire` turns the stored local payload into what a push would send
/// before §6.5.2 P4's equal-clock comparison (an agent record opens its sealed
/// keys).
pub(crate) fn document_gate_with(
    conn: &Connection,
    record: &InboundRecord,
    wire: impl FnOnce(Object) -> Object,
) -> Result<Gate, StorageError> {
    if record.deleted_at.is_some() {
        return Ok(Gate::Wholesale);
    }
    let Some((local, pushable)) = live_payload(conn, record)? else {
        return Ok(Gate::Wholesale);
    };
    let Ok(remote) = StoredPayload::parse(&record.payload_json) else {
        return Ok(Gate::Wholesale);
    };

    let local_clock = stored_clock(local.object())?;
    let remote_clock = stored_clock(remote.object())?.unwrap_or_default();
    // §6.5.2 P4 (#2294): an equal clock is a skip only when the row this
    // device would push is the row being pulled. The stored payload is the
    // push payload (P2), so it is the comparison; a deleted or corrupt local
    // row cannot answer, so it applies.
    let identical =
        || pushable && payloads_identical(&wire(local.object().clone()), remote.object());
    Ok(
        match resolve_clock_conflict(local_clock.as_ref(), &remote_clock, identical) {
            DocumentResolution::Apply => Gate::Wholesale,
            DocumentResolution::Skip => Gate::Skip,
            DocumentResolution::Merge { merged_clock } => Gate::Merge {
                local: Box::new(local),
                remote: Box::new(remote),
                merged_clock,
            },
        },
    )
}

/// The remote's payload with §6.3.1's union clock written into it.
///
/// §6.8's document-level resolver has no per-field decision to make, so its
/// `concurrent` branch is exactly "the remote's payload, under the merged
/// clock". It goes through [`StoredPayload::merge`] so a key this build does
/// not model rides along (§13.2 rule 3), and the `clock` **column** follows
/// the payload rather than being set beside it — a column that disagreed with
/// the bytes would be overwritten by the next local edit and the union lost.
pub(crate) fn with_clock(
    payload: &StoredPayload,
    clock: &VectorClock,
) -> Result<String, StorageError> {
    Ok(payload.merge(&[("clock", Change::Set(as_json(clock)?))]))
}

/// [`apply_remote`] for either field-merged type (§6.8): `fields` by §6.3,
/// and `carried`, the keys outside the field list, by `carry` on both of
/// §6.3.1's branches (a task's lists §6.7.1, a project's arrays §6.7.2).
/// `clock_device` is this device's clock id, which [`keep_queued_delete`]
/// ticks.
pub(crate) fn apply_remote_merged(
    conn: &Connection,
    record: &InboundRecord,
    fields: &[&str],
    carried: &[&str],
    carry: Carry,
    now_ms: i64,
    clock_device: Option<&str>,
) -> Result<Inbound, StorageError> {
    if let Some(inbound) = keep_queued_delete(conn, record, clock_device, now_ms)? {
        return Ok(inbound);
    }
    let (local, remote, merged_clock) = match document_gate(conn, record)? {
        Gate::Wholesale => {
            let kept = carried::keep_local(conn, record, carried, carry)?;
            return wholesale(conn, kept.as_ref().unwrap_or(record), now_ms);
        }
        Gate::Skip => return Ok(Inbound::Skipped),
        Gate::Merge {
            local,
            remote,
            merged_clock,
        } => (local, remote, merged_clock),
    };

    let result = merge_fields(
        local.object(),
        remote.object(),
        &stored_field_clocks(local.object(), "local")?,
        &stored_field_clocks(remote.object(), "remote")?,
        fields,
    );

    // §6.3 step 8: a winner of `undefined` leaves the column untouched, which
    // a missing key in `merged` expresses. A field outside `fields` and
    // `carried` is not merged at all (§6.7), so the local value survives.
    let mut changes: Vec<(&str, Change)> = fields
        .iter()
        .filter_map(|field| {
            result
                .merged
                .get(*field)
                .map(|value| (*field, Change::Set(value.clone())))
        })
        .collect();
    changes.extend(carried::concurrent_changes(
        conn,
        record,
        carried,
        carry,
        local.object(),
        remote.object(),
    )?);
    changes.push(("clock", Change::Set(as_json(&merged_clock)?)));
    changes.push((
        "fieldClocks",
        Change::Set(as_json(&result.merged_field_clocks)?),
    ));

    write_merged(conn, record, &changes, now_ms)?;
    Ok(Inbound::Merged {
        conflicted_fields: result.conflicted_fields,
        conflicts: result.conflicts,
    })
}

/// Writes a concurrent branch's merged `changes` over the stored payload, and
/// the bookkeeping the wholesale path would have written, in one transaction.
///
/// §6.5.2 P3: the merged row is re-queued in the same transaction, at the
/// union clock ([`crate::sync::hardening::requeue`]). `deleted_at` is untouched: this branch cannot be
/// a tombstone.
pub(crate) fn write_merged(
    conn: &Connection,
    record: &InboundRecord,
    changes: &[(&str, Change)],
    now_ms: i64,
) -> Result<(), StorageError> {
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    write_merged_in(&transaction, record, changes, now_ms)?;
    transaction.commit().map_err(failed)
}

/// [`write_merged`] inside a transaction the caller holds.
pub(crate) fn write_merged_in(
    transaction: &Connection,
    record: &InboundRecord,
    changes: &[(&str, Change)],
    now_ms: i64,
) -> Result<(), StorageError> {
    sync_items::apply_local_edit_in(
        transaction,
        &record.item_type,
        &record.item_id,
        changes,
        now_ms,
    )?;
    transaction
        .execute(
            "UPDATE sync_items SET server_cursor = ?3, signer_device_id = ?4, updated_at = ?5
             WHERE item_type = ?1 AND item_id = ?2",
            params![
                record.item_type,
                record.item_id,
                record.server_cursor,
                record.signer_device_id,
                record.updated_at,
            ],
        )
        .map_err(failed)?;
    requeue::requeue(transaction, &record.item_type, &record.item_id, now_ms)
}

/// A live remote of a row this device lost while its delete was still queued
/// (VERIFY-6586.3), stored and deleted over in one transaction.
///
/// A repair of a damaged `data.db` keeps the outbox and can lose the
/// `sync_items` row. With no local row, §6.3.1's first row applies the remote
/// wholesale and the item the user deleted comes back. The queued delete is
/// the one record of that intent left, so the remote is stored and then
/// deleted as [`tasks::delete`] deletes, ticked for `clock_device`. The queued
/// row then pushes a tombstone whose clock is `after` the server's (the push
/// half is `sync/push/tombstone_intent.rs`). With no clock device there is no
/// tick to win with, and the remote applies as before.
///
/// A row that is not tombstoned is the same case as no row: a local delete
/// tombstones its row before it queues, so only an earlier pull over the lost
/// row leaves one (a copy stored corrupt or metadata-only, or applied by a
/// pull with no clock device).
///
/// Only a `task` is kept. A `project` delete kept this way would reach a
/// server that still holds a task moved out of the project before the repair
/// lost the move, and orphan repair (`hardening/orphans.rs` `CASCADED`) would
/// then delete that task on every device (REVIEW-6655).
fn keep_queued_delete(
    conn: &Connection,
    record: &InboundRecord,
    clock_device: Option<&str>,
    now_ms: i64,
) -> Result<Option<Inbound>, StorageError> {
    let Some(device) = clock_device else {
        return Ok(None);
    };
    if record.item_type != tasks::ITEM_TYPE
        || record.deleted_at.is_some()
        || sync_items::load(conn, &record.item_type, &record.item_id)?
            .is_some_and(|row| row.deleted_at.is_some())
        || !delete_queued(conn, record)?
    {
        return Ok(None);
    }
    let transaction = nested_tx::begin(conn).map_err(failed)?;
    let outcome = sync_items::apply_remote_in(&transaction, record, now_ms)?;
    if outcome == sync_items::ApplyOutcome::Applied {
        let (item_type, item_id) = (&record.item_type, &record.item_id);
        notes::tombstone_local(&transaction, item_type, item_id, device, now_ms)?;
    }
    transaction.commit().map_err(failed)?;
    Ok(Some(inbound(outcome)))
}

fn delete_queued(conn: &Connection, record: &InboundRecord) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM outbox WHERE item_type = ?1 AND item_id = ?2 AND op = ?3)",
        params![record.item_type, record.item_id, outbox::OP_DELETE],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// The stored payload of a row that has one, or `None` when there is nothing
/// local to merge against, and whether that payload is what a push would send
/// (the row is neither deleted nor flagged corrupt).
pub(crate) fn live_payload(
    conn: &Connection,
    record: &InboundRecord,
) -> Result<Option<(StoredPayload, bool)>, StorageError> {
    let Some(row) = sync_items::load(conn, &record.item_type, &record.item_id)? else {
        return Ok(None);
    };
    let pushable = row.deleted_at.is_none() && row.corrupt_reason.is_none();
    let Some(raw) = row.payload else {
        return Ok(None);
    };
    // A local row that will not parse is already flagged corrupt; the remote
    // is the better copy, so it applies wholesale rather than failing the pull.
    Ok(StoredPayload::parse(&raw)
        .ok()
        .map(|payload| (payload, pushable)))
}

/// §6.3.1's apply branch: the remote's bytes and its field clocks, verbatim.
pub(crate) fn wholesale(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<Inbound, StorageError> {
    Ok(inbound(sync_items::apply_remote(conn, record, now_ms)?))
}

/// What a wholesale store of a record did, as the pull counts it.
pub(crate) fn inbound(outcome: sync_items::ApplyOutcome) -> Inbound {
    match outcome {
        sync_items::ApplyOutcome::Applied => Inbound::Applied,
        sync_items::ApplyOutcome::Corrupt { reason } => Inbound::Corrupt { reason },
        // The wholesale path runs no document gate, so it has no skip of its
        // own to report; the §6.3.1 skip is decided above, before this call.
        sync_items::ApplyOutcome::Skipped => Inbound::Skipped,
        sync_items::ApplyOutcome::Refused => Inbound::Refused,
        // `task_activity` is the only expiring type (§13.12) and it is neither
        // of the two field-merged ones, so this arm is unreachable here.
        sync_items::ApplyOutcome::Expired => Inbound::Skipped,
    }
}

/// `fieldClocks` with each changed **listed** field ticked for this device.
///
/// A stored `fieldClocks` that will not parse is a **hard error**: reading it
/// as an empty map would restart every field's tick and hand the next
/// concurrent peer all sixteen wins. FR-032 states that rule for a zero-row
/// first page and it applies to every reader.
pub(crate) fn next_field_clocks(
    stored: &Object,
    fields: &[&str],
    touched: &[&str],
    device_id: &str,
) -> Result<Value, StorageError> {
    if device_id.is_empty() || device_id == OFFLINE_CLOCK_DEVICE_ID {
        return Err(StorageError::Failed {
            what: format!("`{device_id}` is not a usable device id (chapter 06 §6.6)"),
        });
    }
    let mut clocks = match stored.get("fieldClocks") {
        // §6.7: a row with a document clock and no field clocks seeds every
        // listed field from the document clock.
        None | Some(Value::Null) => {
            init_all_field_clocks(&stored_clock(stored)?.unwrap_or_default(), fields)
        }
        Some(value) => parse_field_clocks(value, "stored")?,
    };
    for field in touched {
        if !fields.contains(field) {
            continue;
        }
        let current = clocks.get(*field).cloned().unwrap_or_default();
        clocks.insert((*field).to_owned(), clock::increment(&current, device_id));
    }
    as_json(&clocks)
}

/// A payload's `clock`, or `None` when the key is absent or `null`.
///
/// An unparseable clock is an error and never an empty clock: an empty one
/// lowers `clockTotal` and changes the winner (§6.10).
pub(crate) fn stored_clock(stored: &Object) -> Result<Option<VectorClock>, StorageError> {
    match stored.get("clock") {
        None | Some(Value::Null) => Ok(None),
        Some(value) => serde_json::from_value(value.clone())
            .map(Some)
            .map_err(|error| StorageError::Failed {
                what: format!("stored clock is not a vector clock: {error}"),
            }),
    }
}

pub(crate) fn stored_field_clocks(
    stored: &Object,
    whose: &str,
) -> Result<BTreeMap<String, VectorClock>, StorageError> {
    match stored.get("fieldClocks") {
        None | Some(Value::Null) => Ok(BTreeMap::new()),
        Some(value) => parse_field_clocks(value, whose),
    }
}

fn parse_field_clocks(
    value: &Value,
    whose: &str,
) -> Result<BTreeMap<String, VectorClock>, StorageError> {
    serde_json::from_value(value.clone()).map_err(|error| StorageError::Failed {
        what: format!("{whose} fieldClocks is not a map of vector clocks: {error}"),
    })
}

pub(crate) fn as_clock(value: &Value) -> Result<VectorClock, StorageError> {
    serde_json::from_value(value.clone()).map_err(|error| StorageError::Failed {
        what: format!("clock will not parse back: {error}"),
    })
}

fn as_json<T: serde::Serialize>(value: &T) -> Result<Value, StorageError> {
    serde_json::to_value(value).map_err(|error| StorageError::Failed {
        what: format!("clock will not serialise: {error}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sync::field_merge::TASK_SYNCABLE_FIELDS;
    use serde_json::json;

    fn stored(value: Value) -> Object {
        crate::domain::notes::object(value)
    }

    #[test]
    fn a_row_with_no_field_clocks_seeds_every_listed_field_from_the_document_clock() {
        let clocks = next_field_clocks(
            &stored(json!({"clock": {"device-a": 3}})),
            &TASK_SYNCABLE_FIELDS,
            &["title"],
            "device-a",
        )
        .expect("field clocks");

        let parsed = clocks.as_object().expect("an object");
        assert_eq!(parsed.len(), TASK_SYNCABLE_FIELDS.len());
        // Seeded from the document clock, then ticked for the one change.
        assert_eq!(parsed["title"], json!({"device-a": 4}));
        assert_eq!(parsed["dueDate"], json!({"device-a": 3}));
    }

    #[test]
    fn only_the_changed_listed_fields_tick() {
        let clocks = next_field_clocks(
            &stored(json!({"fieldClocks": {"title": {"device-a": 1}}})),
            &TASK_SYNCABLE_FIELDS,
            &["title", "modifiedAt", "tags"],
            "device-b",
        )
        .expect("field clocks");

        let parsed = clocks.as_object().expect("an object");
        assert_eq!(parsed["title"], json!({"device-a": 1, "device-b": 1}));
        // `modifiedAt` and `tags` are outside `TASK_SYNCABLE_FIELDS` (§6.7),
        // so neither gets a clock.
        assert!(!parsed.contains_key("modifiedAt"));
        assert!(!parsed.contains_key("tags"));
    }

    #[test]
    fn modified_at_ticks_on_the_type_that_merges_it() {
        use crate::sync::field_merge::PROJECT_SYNCABLE_FIELDS;

        let clocks = next_field_clocks(
            &stored(json!({"fieldClocks": {}})),
            &PROJECT_SYNCABLE_FIELDS,
            &["name", "modifiedAt"],
            "device-a",
        )
        .expect("field clocks");

        let parsed = clocks.as_object().expect("an object");
        assert_eq!(parsed["modifiedAt"], json!({"device-a": 1}));
    }

    #[test]
    fn an_unreadable_field_clock_map_is_an_error_and_never_an_empty_one() {
        assert!(
            next_field_clocks(
                &stored(json!({"fieldClocks": {"title": {"device-a": "two"}}})),
                &TASK_SYNCABLE_FIELDS,
                &["title"],
                "device-a",
            )
            .is_err()
        );
        assert!(stored_clock(&stored(json!({"clock": 7}))).is_err());
    }

    #[test]
    fn the_reserved_offline_id_cannot_reach_a_field_clock() {
        assert!(
            next_field_clocks(
                &stored(json!({})),
                &TASK_SYNCABLE_FIELDS,
                &["title"],
                OFFLINE_CLOCK_DEVICE_ID,
            )
            .is_err()
        );
    }
}
