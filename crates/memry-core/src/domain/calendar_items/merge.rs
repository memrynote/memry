//! Applying a remote calendar record: desktop's four handlers, rule for rule
//! (spec 007 §5 F1).
//!
//! All four run §6.3.1's document gate first (a local clock that dominates
//! skips; concurrent clocks apply under the union clock). Then:
//!
//! - **source, binding, external event** (`packages/sync-client/src/item-handlers/
//!   calendar-*-handler.ts`): the remote is laid key by key over the local
//!   payload. Desktop reads almost every key as `data.x ?? existing.x`, so a
//!   remote **`null` keeps** the local value; only the external event's rich
//!   fields (`attendees`, `reminders`, `visibility`, `colorId`,
//!   `conferenceData`) are read by presence, where `null` clears.
//! - **event** (`apps/desktop/src/main/sync/item-handlers/calendar-event-handler.ts`):
//!   the wholesale branch is the same overlay with the event's own presence
//!   set; the concurrent branch field-merges the fourteen
//!   `CALENDAR_EVENT_SYNCABLE_FIELDS`, fills a remote field it omitted with the
//!   local value first (desktop's `remoteForMerge`), and merges the routing
//!   keys (`targetCalendarId`, `parentEventId`, `originalStartTime`) by
//!   presence and `archivedAt` by `??`. A side with no `fieldClocks` seeds them
//!   from its document clock.
//!
//! A source's `syncCursor` is this device's pull position, not shared state
//! (#4069). It stays in the pushed payload (format unchanged) but a remote one
//! is never adopted: an update keeps the local value, whatever it is, and a
//! source first seen from a remote starts with `null`, so this device pulls it
//! in full. Adopting another device's token makes the next pull incremental
//! from a point this device never reached.
//!
//! Keys this build does not model ride along (§13.2 rule 3): every overlay
//! starts from the local object. The concurrent branch re-queues the merged
//! row (§6.5.2 P3, [`crate::sync::hardening::requeue`]).

use std::collections::BTreeMap;

use rusqlite::Connection;
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::task_merge::{self, Gate};
use crate::domain::tasks::Inbound;
use crate::storage::repositories::StoredPayload;
use crate::storage::repositories::instants::to_epoch_ms;
use crate::storage::repositories::sync_items::InboundRecord;
use crate::sync::clock::{self, ClockOrder, VectorClock};
use crate::sync::field_merge::{FieldConflict, init_all_field_clocks, merge_fields};
use crate::sync::hardening::requeue;

use super::{BINDING_TYPE, EVENT_TYPE, EXTERNAL_TYPE, SOURCE_TYPE};

/// `CALENDAR_EVENT_SYNCABLE_FIELDS` (`field-merge-calendar.ts:4`).
pub const EVENT_SYNCABLE_FIELDS: [&str; 14] = [
    "title",
    "description",
    "location",
    "startAt",
    "endAt",
    "timezone",
    "isAllDay",
    "recurrenceRule",
    "recurrenceExceptions",
    "attendees",
    "reminders",
    "visibility",
    "colorId",
    "conferenceData",
];

/// The source key that is per-device pull state (see the module docs).
const SOURCE_SYNC_CURSOR: &str = "syncCursor";

/// Schema keys a remote `null` does **not** clear (desktop's `??`).
const SOURCE_NULL_KEEPS: &[&str] = &[
    "provider",
    "kind",
    "accountId",
    "remoteId",
    "title",
    "timezone",
    "color",
    "isPrimary",
    "isSelected",
    "isMemryManaged",
    "syncStatus",
    "lastSyncedAt",
    "metadata",
    "archivedAt",
    "modifiedAt",
];

const BINDING_NULL_KEEPS: &[&str] = &[
    "sourceType",
    "sourceId",
    "provider",
    "remoteCalendarId",
    "remoteEventId",
    "ownershipMode",
    "writebackMode",
    "remoteVersion",
    "lastLocalSnapshot",
    "archivedAt",
    "modifiedAt",
];

const EXTERNAL_NULL_KEEPS: &[&str] = &[
    "sourceId",
    "remoteEventId",
    "remoteEtag",
    "remoteUpdatedAt",
    "title",
    "description",
    "location",
    "startAt",
    "endAt",
    "timezone",
    "isAllDay",
    "status",
    "recurrenceRule",
    "rawPayload",
    "archivedAt",
    "modifiedAt",
];

/// The event's wholesale overlay: `??` for these, presence for `attendees`,
/// `reminders`, `visibility`, `colorId`, `targetCalendarId`,
/// `parentEventId`, `originalStartTime`, `conferenceData`.
const EVENT_NULL_KEEPS: &[&str] = &[
    "title",
    "description",
    "location",
    "startAt",
    "endAt",
    "timezone",
    "isAllDay",
    "recurrenceRule",
    "recurrenceExceptions",
    "archivedAt",
    "modifiedAt",
];

/// The routing and recurrence-identity keys the concurrent branch merges by
/// presence (desktop's `hasMergeKey`).
const EVENT_PRESENCE_KEYS: [&str; 3] = ["targetCalendarId", "parentEventId", "originalStartTime"];

/// §6.8's calendar rows.
pub(crate) fn apply_remote(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<Inbound, StorageError> {
    let null_keeps = match record.item_type.as_str() {
        SOURCE_TYPE => SOURCE_NULL_KEEPS,
        BINDING_TYPE => BINDING_NULL_KEEPS,
        EXTERNAL_TYPE => EXTERNAL_NULL_KEEPS,
        EVENT_TYPE => EVENT_NULL_KEEPS,
        other => {
            return Err(StorageError::Failed {
                what: format!("`{other}` is not a calendar type"),
            });
        }
    };
    let is_event = record.item_type == EVENT_TYPE;
    let is_source = record.item_type == SOURCE_TYPE;
    match task_merge::document_gate(conn, record)? {
        Gate::Skip => Ok(Inbound::Skipped),
        Gate::Wholesale => {
            let local = task_merge::live_payload(conn, record)?;
            if record.item_type == EXTERNAL_TYPE
                && record.deleted_at.is_none()
                && let Some((previous, false)) = &local
                && previous.object().contains_key("tags")
                && let Ok(remote) = StoredPayload::parse(&record.payload_json)
            {
                // A reselected source recreates the mirror, not its private annotations.
                let mut fresh = remote.object().clone();
                merge_tags(previous.object(), remote.object(), &mut fresh)?;
                return store(conn, record, fresh, now_ms);
            }
            let Some((local, true)) = local else {
                // Desktop's insert: `insertedFC = remoteFieldClocks ??
                // initAllFieldClocks(remoteClock)`.
                if is_source
                    && record.deleted_at.is_none()
                    && let Ok(remote) = StoredPayload::parse(&record.payload_json)
                {
                    let mut fresh = remote.object().clone();
                    fresh.insert(SOURCE_SYNC_CURSOR.to_owned(), Value::Null);
                    return store(conn, record, fresh, now_ms);
                }
                if is_event
                    && record.deleted_at.is_none()
                    && let Ok(remote) = StoredPayload::parse(&record.payload_json)
                    && remote
                        .object()
                        .get("fieldClocks")
                        .is_none_or(Value::is_null)
                {
                    let mut seeded = remote.object().clone();
                    let clocks = field_clocks_or_seed(remote.object(), "remote")?;
                    seeded.insert("fieldClocks".to_owned(), to_json(&clocks)?);
                    return store(conn, record, seeded, now_ms);
                }
                return task_merge::wholesale(conn, record, now_ms);
            };
            let Ok(remote) = StoredPayload::parse(&record.payload_json) else {
                return task_merge::wholesale(conn, record, now_ms);
            };
            let mut merged = overlay(
                local.object(),
                &remote_keys(is_source, remote.object()),
                null_keeps,
            );
            if is_event {
                // `appliedFC = remoteFieldClocks ?? initAllFieldClocks(remoteClock)`.
                let clocks = field_clocks_or_seed(remote.object(), "remote")?;
                merged.insert("fieldClocks".to_owned(), to_json(&clocks)?);
            }
            if is_event || record.item_type == EXTERNAL_TYPE {
                merge_tags(local.object(), remote.object(), &mut merged)?;
            }
            store(conn, record, merged, now_ms)
        }
        Gate::Merge {
            local,
            remote,
            merged_clock,
        } => {
            let (mut merged, conflicts) = if is_event {
                merge_event(local.object(), remote.object())?
            } else {
                let mut merged = if record.item_type == EXTERNAL_TYPE
                    && (local.object().contains_key("tags") || remote.object().contains_key("tags"))
                    && newer_mirror(local.object(), remote.object())?
                {
                    local.object().clone()
                } else {
                    overlay(
                        local.object(),
                        &remote_keys(is_source, remote.object()),
                        null_keeps,
                    )
                };
                if record.item_type == EXTERNAL_TYPE {
                    merge_tags(local.object(), remote.object(), &mut merged)?;
                }
                let conflicts = overlaid(local.object(), &merged, &merged_clock);
                (merged, conflicts)
            };
            merged.insert("clock".to_owned(), to_json(&merged_clock)?);
            // A merged row the store refused reports as the store said.
            let merged = with_payload(record, merged)?;
            Ok(match requeue::store_merged(conn, &merged, now_ms)? {
                Inbound::Merged { .. } => Inbound::Merged {
                    conflicted_fields: conflicts.iter().map(|c| c.field.clone()).collect(),
                    conflicts,
                },
                other => other,
            })
        }
    }
}

/// The remote keys an update may overlay: a source's own cursor is not one.
fn remote_keys(is_source: bool, remote: &Map<String, Value>) -> Map<String, Value> {
    let mut keys = remote.clone();
    if is_source {
        keys.remove(SOURCE_SYNC_CURSOR);
    }
    keys
}

/// The local payload with every remote key laid over it. A remote `null` in a
/// `null_keeps` key keeps the local value (desktop's `data.x ?? existing.x`).
pub fn overlay(
    local: &Map<String, Value>,
    remote: &Map<String, Value>,
    null_keeps: &[&str],
) -> Map<String, Value> {
    let mut merged = local.clone();
    for (key, value) in remote {
        if value.is_null() && null_keeps.contains(&key.as_str()) && merged.contains_key(key) {
            continue;
        }
        merged.insert(key.clone(), value.clone());
    }
    merged
}

/// The keys a concurrent overlay changed, each a conflict the remote won.
/// Desktop's source, binding and external handlers report every concurrent
/// apply as a conflict (`calendar-source-handler.ts:73`); one that changed
/// nothing has nothing to report.
fn overlaid(
    local: &Map<String, Value>,
    merged: &Map<String, Value>,
    merged_clock: &VectorClock,
) -> Vec<FieldConflict> {
    merged
        .iter()
        .filter(|(key, value)| {
            !matches!(
                key.as_str(),
                "clock" | "fieldClocks" | "createdAt" | "modifiedAt"
            ) && local.get(*key) != Some(*value)
        })
        .map(|(key, value)| FieldConflict {
            field: key.clone(),
            local_value: local.get(key).cloned(),
            remote_value: Some(value.clone()),
            merged_value: Some(value.clone()),
            merged_clock: merged_clock.clone(),
        })
        .collect()
}

/// The concurrent branch of `calendar-event-handler.ts`, and the fields
/// §6.3 step 6 called a conflict.
pub fn merge_event(
    local: &Map<String, Value>,
    remote: &Map<String, Value>,
) -> Result<(Map<String, Value>, Vec<FieldConflict>), StorageError> {
    let local_fc = field_clocks_or_seed(local, "local")?;
    let remote_fc = field_clocks_or_seed(remote, "remote")?;

    // `remoteForMerge`: an omitted remote field reads as the local value.
    let mut remote_for_merge = Map::new();
    for field in EVENT_SYNCABLE_FIELDS {
        let value = remote.get(field).or_else(|| local.get(field));
        if let Some(value) = value {
            remote_for_merge.insert(field.to_owned(), value.clone());
        }
    }
    let result = merge_fields(
        local,
        &remote_for_merge,
        &local_fc,
        &remote_fc,
        &EVENT_SYNCABLE_FIELDS,
    );

    // Unknown remote keys ride along; schema keys are decided below.
    let mut merged = local.clone();
    for (key, value) in remote {
        if !is_event_schema_key(key) {
            merged.insert(key.clone(), value.clone());
        }
    }
    for (field, value) in result.merged {
        merged.insert(field, value);
    }
    for key in EVENT_PRESENCE_KEYS {
        if let Some(value) = remote.get(key) {
            merged.insert(key.to_owned(), value.clone());
        }
    }
    if let Some(archived) = remote.get("archivedAt").filter(|v| !v.is_null()) {
        merged.insert("archivedAt".to_owned(), archived.clone());
    }
    if let Some(modified) = remote.get("modifiedAt").filter(|v| !v.is_null()) {
        merged.insert("modifiedAt".to_owned(), modified.clone());
    }
    merged.insert(
        "fieldClocks".to_owned(),
        to_json(&result.merged_field_clocks)?,
    );
    merge_tags(local, remote, &mut merged)?;
    Ok((merged, result.conflicts))
}

fn newer_mirror(
    local: &Map<String, Value>,
    remote: &Map<String, Value>,
) -> Result<bool, StorageError> {
    let time = |row: &Map<String, Value>, key: &str| {
        row.get(key).and_then(Value::as_str).and_then(to_epoch_ms)
    };
    // Independent pulls of the same provider event have unrelated document clocks.
    if let (Some(a), Some(b)) = (
        time(local, "remoteUpdatedAt"),
        time(remote, "remoteUpdatedAt"),
    ) && a != b
    {
        return Ok(a > b);
    }
    Ok(
        match clock::compare(&provider_clock(local)?, &provider_clock(remote)?) {
            ClockOrder::After => true,
            ClockOrder::Before => false,
            ClockOrder::Concurrent | ClockOrder::Equal => {
                time(local, "modifiedAt") > time(remote, "modifiedAt")
            }
        },
    )
}

// Each private edit advances the document and tag counters together. Compare
// only provider writes so an offline annotation cannot undo a newer pull.
fn provider_clock(payload: &Map<String, Value>) -> Result<VectorClock, StorageError> {
    let mut doc = crate::domain::notes::clock_in(payload)?;
    if let Some(tags) = field_clocks_or_seed(payload, "mirror")?.get("tags") {
        for (device, count) in tags {
            if let Some(ticks) = doc.get_mut(device) {
                *ticks = ticks.saturating_sub(*count);
            }
        }
    }
    Ok(doc)
}

// Older clients and provider refreshes omit annotations. Only an explicit
// empty array clears them. Do not seed a tag clock from unrelated event edits.
fn merge_tags(
    local: &Map<String, Value>,
    remote: &Map<String, Value>,
    merged: &mut Map<String, Value>,
) -> Result<(), StorageError> {
    if !local.contains_key("tags") && !remote.contains_key("tags") {
        return Ok(());
    }
    let local_fc = field_clocks_or_seed(local, "local")?;
    let remote_fc = field_clocks_or_seed(remote, "remote")?;
    let resolved = merge_fields(local, remote, &local_fc, &remote_fc, &["tags"]);
    if let Some(value) = resolved.merged.get("tags").or_else(|| local.get("tags")) {
        merged.insert("tags".into(), value.clone());
    }
    let mut clocks = field_clocks_or_seed(merged, "merged")?;
    clocks.extend(resolved.merged_field_clocks);
    merged.insert("fieldClocks".into(), to_json(&clocks)?);
    Ok(())
}

fn is_event_schema_key(key: &str) -> bool {
    EVENT_SYNCABLE_FIELDS.contains(&key)
        || EVENT_PRESENCE_KEYS.contains(&key)
        || matches!(
            key,
            "archivedAt" | "clock" | "fieldClocks" | "createdAt" | "modifiedAt"
        )
}

/// A payload's `fieldClocks`, or all fourteen seeded from its `clock`
/// (`initAllFieldClocks`).
pub fn field_clocks_or_seed(
    payload: &Map<String, Value>,
    whose: &str,
) -> Result<BTreeMap<String, VectorClock>, StorageError> {
    match payload.get("fieldClocks") {
        Some(value) if !value.is_null() => {
            serde_json::from_value(value.clone()).map_err(|error| StorageError::Failed {
                what: format!("{whose} fieldClocks is not a map of vector clocks: {error}"),
            })
        }
        _ => {
            let clock: VectorClock = match payload.get("clock") {
                Some(value) if !value.is_null() => task_merge::as_clock(value)?,
                _ => VectorClock::new(),
            };
            Ok(init_all_field_clocks(&clock, &EVENT_SYNCABLE_FIELDS))
        }
    }
}

fn store(
    conn: &Connection,
    record: &InboundRecord,
    merged: Map<String, Value>,
    now_ms: i64,
) -> Result<Inbound, StorageError> {
    task_merge::wholesale(conn, &with_payload(record, merged)?, now_ms)
}

fn with_payload(
    record: &InboundRecord,
    merged: Map<String, Value>,
) -> Result<InboundRecord, StorageError> {
    let payload_json =
        serde_json::to_string(&Value::Object(merged)).map_err(|error| StorageError::Failed {
            what: format!("merged calendar payload will not serialise: {error}"),
        })?;
    Ok(InboundRecord {
        payload_json,
        ..record.clone()
    })
}

fn to_json<T: serde::Serialize>(value: &T) -> Result<Value, StorageError> {
    serde_json::to_value(value).map_err(|error| StorageError::Failed {
        what: format!("clock will not serialise: {error}"),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn obj(value: Value) -> Map<String, Value> {
        match value {
            Value::Object(map) => map,
            _ => Map::new(),
        }
    }

    #[test]
    fn a_null_keeps_the_local_value_on_sources() {
        let out = overlay(
            &obj(json!({"title": "Work", "color": "#fff", "archivedAt": "x", "extra": 1})),
            &obj(json!({"title": null, "color": "#000", "archivedAt": null})),
            SOURCE_NULL_KEEPS,
        );
        assert_eq!(out["title"], "Work");
        assert_eq!(out["color"], "#000");
        assert_eq!(out["archivedAt"], "x");
        assert_eq!(out["extra"], 1);
    }

    #[test]
    fn external_rich_fields_clear_on_null() {
        let out = overlay(
            &obj(json!({"attendees": [{"email": "a"}], "location": "Here"})),
            &obj(json!({"attendees": null, "location": null})),
            EXTERNAL_NULL_KEEPS,
        );
        assert_eq!(out["attendees"], Value::Null);
        assert_eq!(out["location"], "Here");
    }

    #[test]
    fn the_concurrent_event_merge_keeps_each_sides_newer_field() {
        let local = obj(json!({
            "title": "Local title", "location": "Old", "targetCalendarId": "cal-a",
            "clock": {"a": 2, "b": 1},
            "fieldClocks": {"title": {"a": 2}, "location": {"a": 1}}
        }));
        let remote = obj(json!({
            "title": "Remote title", "location": "New",
            "clock": {"a": 1, "b": 2},
            "fieldClocks": {"title": {"a": 1}, "location": {"a": 1, "b": 1}}
        }));
        let (out, _) = merge_event(&local, &remote).expect("merge");
        assert_eq!(out["title"], "Local title");
        assert_eq!(out["location"], "New");
        // Absent in the remote: the local routing key stands.
        assert_eq!(out["targetCalendarId"], "cal-a");
        assert_eq!(out["fieldClocks"]["location"], json!({"a": 1, "b": 1}));
    }

    #[test]
    fn a_side_without_field_clocks_seeds_them_from_its_clock() {
        let clocks = field_clocks_or_seed(&obj(json!({"clock": {"d": 3}})), "t").expect("seed");
        assert_eq!(clocks.len(), 14);
        assert_eq!(clocks["title"].get("d"), Some(&3));
    }
}
