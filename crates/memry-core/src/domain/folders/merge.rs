//! A remote `folder_config` record: §6.3.1's document gate, keeping the local
//! `iconColor` when the incoming payload omits the key (§13.4: an older build
//! predating `iconColor` must not clear it; an explicit `null` clears it).

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::task_merge::{self, Gate};
use crate::domain::tasks::Inbound;
use crate::storage::repositories::schema::Object;
use crate::storage::repositories::sync_items::{self, InboundRecord};
use crate::storage::repositories::{Change, StoredPayload};
use crate::sync::hardening::requeue;

const ICON: &str = "icon";
const ICON_COLOR: &str = "iconColor";

pub(crate) fn apply_remote(
    conn: &Connection,
    record: &InboundRecord,
    now_ms: i64,
) -> Result<Inbound, StorageError> {
    match task_merge::document_gate(conn, record)? {
        Gate::Skip => Ok(Inbound::Skipped),
        Gate::Wholesale => {
            let (Some(local), Ok(remote)) = (
                live_local(conn, record)?,
                StoredPayload::parse(&record.payload_json),
            ) else {
                return task_merge::wholesale(conn, record, now_ms);
            };
            let Some(color) = kept_icon_color(record, local.object(), remote.object()) else {
                return task_merge::wholesale(conn, record, now_ms);
            };
            let merged = InboundRecord {
                payload_json: remote.merge(&[(ICON_COLOR, Change::Set(color))]),
                ..record.clone()
            };
            task_merge::wholesale(conn, &merged, now_ms)
        }
        Gate::Merge {
            local,
            remote,
            merged_clock,
        } => {
            let clock =
                serde_json::to_value(&merged_clock).map_err(|error| StorageError::Failed {
                    what: error.to_string(),
                })?;
            let mut changes = vec![("clock", Change::Set(clock))];
            if let Some(color) = kept_icon_color(record, local.object(), remote.object()) {
                changes.push((ICON_COLOR, Change::Set(color)));
            }
            let merged = InboundRecord {
                payload_json: remote.merge(&changes),
                ..record.clone()
            };
            requeue::store_merged(conn, &merged, now_ms)
        }
    }
}

fn live_local(
    conn: &Connection,
    record: &InboundRecord,
) -> Result<Option<StoredPayload>, StorageError> {
    let Some(row) = sync_items::load(conn, &record.item_type, &record.item_id)? else {
        return Ok(None);
    };
    if row.deleted_at.is_some() {
        return Ok(None);
    }
    Ok(row.payload.and_then(|raw| StoredPayload::parse(&raw).ok()))
}

fn kept_icon_color(record: &InboundRecord, local: &Object, remote: &Object) -> Option<Value> {
    if record.deleted_at.is_some() || remote.contains_key(ICON_COLOR) {
        return None;
    }
    let remote_has_icon = remote
        .get(ICON)
        .and_then(Value::as_str)
        .is_some_and(|icon| !icon.is_empty());
    if !remote_has_icon {
        return None;
    }
    local
        .get(ICON_COLOR)
        .filter(|value| !value.is_null())
        .cloned()
}
