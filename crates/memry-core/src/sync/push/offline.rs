//! Chapter 06 §6.6: a clock naming `_offline` never reaches the server, and the stored clock and
//! the pushed clock agree. The core never ticks `_offline`; an Electron vault imported with no
//! sync device does (`electron_import` `replay/sweep.rs`), for edits made before sign-in or after
//! a sign-out. Before the push reads such a live row it moves the ticks of the record clock and
//! of every field clock onto this device, in the row itself, as Electron's first push under a
//! registered device does (`rebindQueuedOfflineEdits`, `offline-queue-rebind.ts:82-89`, through
//! `recoverPendingChange`). Rebinding only the wire copy would leave `_offline` in the row, and the
//! pulled echo of the push would merge as a concurrent edit and be queued again on every pass.

use rusqlite::Connection;
use serde_json::Value as Json;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::{Change, StoredPayload, sync_items};
use crate::sync::clock::{self, OFFLINE_CLOCK_DEVICE_ID, VectorClock};

/// Notes and journals tick the real device or nothing (`offline-queue-rebind.ts:73-75`).
const NEVER_OFFLINE: [&str; 2] = ["note", "journal"];

/// Rebinds the live row's `_offline` ticks onto `device_id` through the local-edit writer, which
/// keeps the payload, its `clock` and `field_clocks` columns and the projection in step. A row
/// with no `_offline` key, a deleted row (its delete body is pushed as frozen, and `wire_clock`
/// rebinds the clock it carries) and a payload that is no JSON object are left alone.
pub(super) fn rebind(
    conn: &Connection,
    item_type: &str,
    item_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if NEVER_OFFLINE.contains(&item_type) {
        return Ok(());
    }
    let Some(row) = sync_items::load(conn, item_type, item_id)? else {
        return Ok(());
    };
    let (None, Some(raw)) = (row.deleted_at, row.payload) else {
        return Ok(());
    };
    let Ok(stored) = StoredPayload::parse(&raw) else {
        return Ok(());
    };
    let changes = rebound(stored.object(), device_id);
    if changes.is_empty() {
        return Ok(());
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    sync_items::apply_local_edit_in(&tx, item_type, item_id, &changes, now_ms)?;
    tx.commit().map_err(failed)
}

/// The payload's `clock` and `fieldClocks`, rebound where they name `_offline`
/// (`rebindOfflinePayloadClocks`). A value that is no clock is not rebound, as Electron's
/// `isClock` leaves it.
fn rebound(payload: &Object, device_id: &str) -> Vec<(&'static str, Change)> {
    let mut changes = Vec::new();
    if let Some(clock) = payload
        .get("clock")
        .and_then(|clock| rebind_one(clock, device_id))
    {
        changes.push(("clock", Change::Set(clock)));
    }
    if let Some(Json::Object(fields)) = payload.get("fieldClocks") {
        let mut fields = fields.clone();
        let mut moved = false;
        for clock in fields.values_mut() {
            if let Some(rebound) = rebind_one(clock, device_id) {
                *clock = rebound;
                moved = true;
            }
        }
        if moved {
            changes.push(("fieldClocks", Change::Set(Json::Object(fields))));
        }
    }
    changes
}

/// `clock` with its `_offline` ticks added to `device_id`'s and the key removed, tick counts
/// kept, or `None` when it names no `_offline`. A `{_offline: 0}` key, which a rebind leaves
/// (§6.6), is removed too: it moves no tick.
fn rebind_one(clock: &Json, device_id: &str) -> Option<Json> {
    clock.get(OFFLINE_CLOCK_DEVICE_ID)?;
    let parsed: VectorClock = serde_json::from_value(clock.clone()).ok()?;
    let mut rebound = clock::rebind_clock_device(&parsed, device_id);
    rebound.remove(OFFLINE_CLOCK_DEVICE_ID);
    serde_json::to_value(rebound).ok()
}
