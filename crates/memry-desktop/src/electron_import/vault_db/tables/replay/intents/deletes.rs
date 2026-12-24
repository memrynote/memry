//! The delete intents that queue a push: one with a snapshot and no pending delete, and a tag
//! category's built from its row.

use memry_core::storage::import::{ImportDeleted, ImportQueued};
use memry_core::storage::repositories::instants;
use memry_core::sync::clock::{self, OFFLINE_CLOCK_DEVICE_ID};
use memry_core::sync::outbox::RecordOp;
use rusqlite::Connection;
use serde_json::{Map, Value, json};

use super::super::super::queue::{delete_body, vector_clock};
use super::super::super::records::{malformed, parse_clock, text};
use super::super::super::row_dumps::column;
use super::super::super::{SourceDb, js_json};
use super::super::{RuntimeStart, with_incremented_clock};
use super::{Intent, TABLE};
use crate::electron_import::vault_db::ImportError;
use crate::electron_import::vault_db::source::source_error;

/// A delete intent's push. With its `sync_pending_deletes` row that row's replay queues it;
/// without one the drain records it again, at the drain's time, and queues it
/// (`enqueueDeleteOrDefer`, `local-mutations.ts:132-151`), the snapshot's clock ticked once
/// under the device, or under `_offline` without one (`record-sync.ts:55-60`).
pub(super) fn queue_delete(
    runtime: &mut RuntimeStart,
    source: &Connection,
    intent: &Intent,
    snapshot: &str,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<(), ImportError> {
    let item_type = intent.owner.item_type;
    let pending: bool = source
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM sync_pending_deletes WHERE type = ?1 AND item_id = ?2)",
            [item_type, intent.item_id.as_str()],
            |row| row.get(0),
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    if pending {
        return Ok(());
    }
    let device_id = device_id.unwrap_or(OFFLINE_CLOCK_DEVICE_ID);
    let (body, _) = with_incremented_clock(snapshot, device_id, TABLE, intent.rowid)?;
    push_delete(
        runtime,
        intent,
        &body,
        TABLE,
        intent.rowid,
        device_id,
        now_ms,
    )
}

/// A delete intent with no snapshot. A task or project one is the adapter's no-op
/// (`if (!snapshotPayload) return`). A tag category's controller builds the tombstone from the
/// row (`deleteFromLocalRow`, `tag-category-sync.ts:63-80`, `delete-fallback.ts:17-30`):
/// `{name, sortOrder, deletedAt: now, clock}`, the row's clock ticked once, nothing without a
/// clocked row. A tag or property definition's would push a delete of a live row; no shipped
/// writer records one, so a live row refuses and a gone one is the no-op. Returns whether a
/// delete was queued.
pub(super) fn delete_from_row(
    runtime: &mut RuntimeStart,
    source: &Connection,
    intent: &Intent,
    exists: bool,
    device_id: Option<&str>,
    now_ms: i64,
) -> Result<bool, ImportError> {
    const CATEGORIES: &str = "tag_categories";
    match intent.owner.item_type {
        "tag_category" => {}
        "tag_definition" | "property_definition" if exists => {
            return Err(malformed(
                TABLE,
                intent.rowid,
                "a definition delete with no snapshot names a live row",
            ));
        }
        _ => return Ok(false),
    }
    let mut stmt = source
        .prepare("SELECT rowid, name, sort_order, clock FROM tag_categories WHERE id = ?1")
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([intent.item_id.as_str()])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? else {
        return Ok(false);
    };
    let rowid: i64 = row
        .get("rowid")
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let Some(clock) = parse_clock(text(row, "clock")?.as_deref(), CATEGORIES, rowid)?
        .map(|clock| vector_clock(clock, CATEGORIES, rowid))
        .transpose()?
        .filter(|clock| !clock.is_empty())
    else {
        return Ok(false);
    };
    let device_id = device_id.unwrap_or(OFFLINE_CLOCK_DEVICE_ID);
    let or = |value: Value, fallback: Value| match value {
        Value::Null => fallback,
        value => value,
    };
    let deleted_at = instants::to_iso8601(now_ms)
        .ok_or_else(|| malformed(CATEGORIES, rowid, "the import time is no instant"))?;
    let mut body = Map::new();
    body.insert(
        "name".into(),
        or(
            column(row, "name", CATEGORIES, rowid)?,
            json!(intent.item_id),
        ),
    );
    body.insert(
        "sortOrder".into(),
        or(column(row, "sort_order", CATEGORIES, rowid)?, json!(0)),
    );
    body.insert("deletedAt".into(), json!(deleted_at));
    body.insert("clock".into(), json!(clock::increment(&clock, device_id)));
    let body = js_json::stringify(&Value::Object(body));
    push_delete(runtime, intent, &body, CATEGORIES, rowid, device_id, now_ms)?;
    Ok(true)
}

fn push_delete(
    runtime: &mut RuntimeStart,
    intent: &Intent,
    body: &str,
    table: &'static str,
    rowid: i64,
    device_id: &str,
    now_ms: i64,
) -> Result<(), ImportError> {
    let (payload, clock) = delete_body(&intent.item_id, body, table, rowid, Some(device_id))?;
    runtime.queued.push(ImportQueued {
        item_type: intent.owner.item_type.to_owned(),
        item_id: intent.item_id.clone(),
        op: RecordOp::Delete,
        tombstone: Some(ImportDeleted {
            payload,
            clock,
            deleted_at: now_ms,
        }),
        minted: None,
        enqueued_at: now_ms,
        provider_push: true,
    });
    Ok(())
}
