//! Applying a remote `tag_definition` record: desktop's
//! `TagDefinitionHandler.applyUpsert`
//! (`apps/desktop/src/main/sync/item-handlers/tag-definition-handler.ts`),
//! rule for rule.
//!
//! 1. **Document-level gate** on `clock` (chapter 06 §6.3.1): a local clock
//!    that dominates skips the remote; concurrent clocks apply under the union
//!    clock and re-queue the merged row (§6.5.2 P3).
//! 2. **Colour preservation over a live local row**: an explicitly unauthored
//!    colour (`colorAuthored: false`, minted from the local palette) may create
//!    a tag but never repaints an existing one — local `color` and
//!    `colorAuthored` stay. A legacy payload that omits `colorAuthored` (or
//!    sends `null`) honours the remote colour without claiming authorship.
//! 3. **Key-by-key overlay**: absent keys keep the local value; explicit `null`
//!    clears `icon`, `categoryId` and `views`, while `sortOrder`, `name` and
//!    `createdAt` keep their local value when absent or `null`.
//!
//! The versioned `schema` key is joined right after by
//! [`crate::sync::versioned_apply::TAG_SCHEMA`].

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::task_merge::{self, Gate};
use crate::domain::tasks::Inbound;
use crate::storage::repositories::StoredPayload;
use crate::storage::repositories::sync_items::{self, InboundRecord};
use crate::sync::clock::VectorClock;
use crate::sync::hardening::requeue;

/// Applies one inbound `tag_definition` record (before `TAG_SCHEMA` joins
/// `schema`).
pub(crate) fn apply_remote(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<Inbound, StorageError> {
    match task_merge::document_gate(conn, record)? {
        Gate::Skip => Ok(Inbound::Skipped),
        Gate::Wholesale => {
            let Some(local) = live_local(conn, record)? else {
                return task_merge::wholesale(conn, record, now_ms);
            };
            let Ok(remote) = StoredPayload::parse(&record.payload_json) else {
                // Not this path's to diagnose: the wholesale store records it.
                return task_merge::wholesale(conn, record, now_ms);
            };
            let merged = InboundRecord {
                payload_json: overlay(&local, &remote, None)?,
                ..record.clone()
            };
            task_merge::wholesale(conn, &merged, now_ms)
        }
        Gate::Merge {
            local,
            remote,
            merged_clock,
        } => {
            let merged = InboundRecord {
                payload_json: overlay(&local, &remote, Some(&merged_clock))?,
                ..record.clone()
            };
            requeue::store_merged(conn, &merged, now_ms)
        }
    }
}

/// The local `tag_definition` payload with remote keys laid over it according
/// to desktop's `TagDefinitionHandler.applyUpsert`.
///
/// `clock` overrides the remote's own clock on the concurrent branch, where the
/// stored clock must be the union (§6.3.1, `mergedClock`).
pub(crate) fn overlay(
    local: &StoredPayload,
    remote: &StoredPayload,
    clock: Option<&VectorClock>,
) -> Result<String, StorageError> {
    let mut merged = local.object().clone();
    let remote_obj = remote.object();

    let remote_authored = remote_obj.get("colorAuthored").and_then(Value::as_bool);
    let take_remote_color =
        remote_authored != Some(false) && remote_obj.get("color").is_some_and(Value::is_string);

    for (key, value) in remote_obj {
        match key.as_str() {
            "color" | "colorAuthored" => {}
            "name" | "sortOrder" if value.is_null() => {}
            "createdAt"
                if value.is_null()
                    || merged
                        .get("createdAt")
                        .is_some_and(|local| !local.is_null()) => {}
            _ => {
                merged.insert(key.clone(), value.clone());
            }
        }
    }

    if take_remote_color {
        if let Some(color) = remote_obj.get("color") {
            merged.insert("color".to_owned(), color.clone());
        }
        if remote_authored == Some(true) {
            merged.insert("colorAuthored".to_owned(), Value::Bool(true));
        } else {
            // Legacy sender (absent or null `colorAuthored`): honour the colour
            // without claiming an authorship we never observed.
            merged.remove("colorAuthored");
        }
    }

    if let Some(clock) = clock {
        let clock = serde_json::to_value(clock).map_err(|error| StorageError::Failed {
            what: format!("clock will not serialise: {error}"),
        })?;
        merged.insert("clock".to_owned(), clock);
    }

    serde_json::to_string(&Value::Object(merged)).map_err(|error| StorageError::Failed {
        what: format!("merged tag_definition payload will not serialise: {error}"),
    })
}

/// The stored payload of a live local row, if any. A tombstone or metadata-only
/// row has nothing to overlay onto.
fn live_local(
    conn: &Connection,
    record: &InboundRecord,
) -> Result<Option<StoredPayload>, StorageError> {
    if record.deleted_at.is_some() {
        return Ok(None);
    }
    let Some(row) = sync_items::load(conn, &record.item_type, &record.item_id)? else {
        return Ok(None);
    };
    if row.deleted_at.is_some() {
        return Ok(None);
    }
    Ok(row.payload.and_then(|raw| StoredPayload::parse(&raw).ok()))
}
