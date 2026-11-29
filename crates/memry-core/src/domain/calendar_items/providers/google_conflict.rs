//! A queued Google update that met a 412 (`push-conflict-retry.ts` `pushEventWithConflictRetry`):
//! the shell fetched the event Google holds now, and the core merges it into the item before the
//! retry. Each field Google changed since the last push (the binding's snapshot) takes Google's
//! value, so the retry overwrites nothing changed in Google meanwhile; a field Google left alone
//! keeps the local edit (`threeWayMerge`). Only events merge; a task, reminder or snooze retries
//! as it is. An event deleted in Google meanwhile takes the delete, as a pull would.

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::Value;

use super::{GOOGLE, Target, bindings, google};
use crate::api::errors::StorageError;
use crate::domain::calendar_items::write::{EventPatch, update_event};
use crate::domain::notes::failed;

/// Merges `raw`, Google's copy of the item's bound event, into the item. Answers the item's
/// queue stamp afterwards (the merge itself queued the item again), or `None` when the item
/// left the queue: the event was deleted in Google.
pub fn merge_remote(
    conn: &Connection,
    target: &Target,
    raw: &Value,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<i64>, StorageError> {
    if let Some(binding) = bindings::find(conn, GOOGLE, target)? {
        let remote = google::remote_event(&binding.remote_calendar_id, raw);
        if remote["status"].as_str() == Some("cancelled") {
            super::apply_remote_delete(conn, target, &binding.id, device_id, now_ms)?;
        } else if target.source_type == "event" {
            let base = binding.snapshot.unwrap_or(Value::Null);
            let changed = |key: &str| base.get(key) != Some(&remote[key]);
            let text = |key: &str| remote[key].as_str().map(str::to_owned);
            let patch = EventPatch {
                title: text("title").filter(|_| changed("title")),
                description: changed("description").then(|| text("description")),
                location: changed("location").then(|| text("location")),
                start_at: text("startAt").filter(|_| changed("startAt")),
                end_at: changed("endAt").then(|| text("endAt")),
                timezone: text("timezone").filter(|_| changed("timezone")),
                is_all_day: remote["isAllDay"].as_bool().filter(|_| changed("isAllDay")),
                ..EventPatch::default()
            };
            update_event(conn, &target.source_id, &patch, device_id, now_ms)?;
        }
    }
    conn.query_row(
        "SELECT queued_at FROM calendar_push_queue WHERE source_type = ?1 AND source_id = ?2",
        params![target.source_type, target.source_id],
        |row| row.get(0),
    )
    .optional()
    .map_err(failed)
}
