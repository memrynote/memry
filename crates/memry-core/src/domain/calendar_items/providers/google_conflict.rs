//! A queued Google update that met a 412 (`push-conflict-retry.ts` `pushEventWithConflictRetry`):
//! the shell fetched the event Google holds now, and the core merges it into the item before the
//! retry. Each field Google changed since the last push (the binding's snapshot) takes Google's
//! value, so the retry overwrites nothing changed in Google meanwhile; a field Google left alone
//! keeps the local edit (`threeWayMerge`). Title, text, place and time merge into the item; the
//! other fields the push sends (recurrence, attendees, reminders, visibility, colour) carry
//! Google's own value on the retry when Google changed them, so Google keeps it. With no snapshot to
//! compare against (none recorded, or `{}` after an edit made during a push) every field counts
//! as changed: Google wins, as Electron's merge without a base. A create whose answer was lost
//! and that was edited since merges the same way against the body it `POST`ed, so a change made
//! in Google before it was found survives the update that follows. Only events merge; a task,
//! reminder or snooze retries as it is. An event Google shows cancelled takes the delete, as a
//! pull would.
//!
//! A push Google refuses for good ([`take_remote`]) ends the local change: Google's copy is
//! written over the item, as Electron's next pull would. One whose event Google answers 404 for
//! ([`unbind`]) keeps the item and retires its binding: Electron deletes only on a pull listing
//! the event cancelled.

use std::collections::HashMap;

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value};

use super::{GOOGLE, Target, bindings, google};
use crate::api::calendar_records::CalendarZone;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::write::{EventPatch, update_event};
use crate::domain::calendar_items::zone::LocalZone;
use crate::domain::notes::failed;
use crate::storage::repositories::instants::to_epoch_ms;

/// What a conflict merge did.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Merged {
    /// The item's queue stamp afterwards (the merge itself queued the item again), or `None`
    /// when the item left the queue: the event was deleted in Google.
    pub queued_at: Option<i64>,
    /// The push body fields ([`google::extras`]) Google changed, with Google's value (`null`
    /// when Google has none): the retry sends these instead of the item's.
    pub keep_remote: Map<String, Value>,
}

/// Merges `raw`, Google's copy of the item's bound event, into the item. The base is `posted`,
/// the body a recovered create sent, when given, and the binding's snapshot otherwise.
pub fn merge_remote(
    conn: &Connection,
    target: &Target,
    raw: &Value,
    posted: Option<&Value>,
    device_id: &str,
    now_ms: i64,
) -> Result<Merged, StorageError> {
    let mut keep_remote = Map::new();
    if let Some(binding) = bindings::find(conn, GOOGLE, target)? {
        let remote = google::remote_event(&binding.remote_calendar_id, raw);
        if remote["status"].as_str() == Some("cancelled") {
            super::apply_remote_delete(conn, target, &binding.id, device_id, now_ms)?;
        } else if target.source_type == "event" {
            // Read as Google's copy is, so the two compare field by field.
            let sent = posted.map(|body| {
                let mut sent = google::remote_event(&binding.remote_calendar_id, body);
                sent["recurrence"] = body["recurrence"].clone();
                sent
            });
            let base = match &sent {
                Some(sent) => sent.as_object(),
                None => base(binding.snapshot.as_ref()),
            };
            let changed = |key: &str| changed(base, &remote, key);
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
            keep_remote = kept_in_google(base, &remote, raw);
        }
    }
    let queued_at = conn
        .query_row(
            "SELECT queued_at FROM calendar_push_queue WHERE source_type = ?1 AND source_id = ?2",
            params![target.source_type, target.source_id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(Merged {
        queued_at,
        keep_remote,
    })
}

/// A push Google refused for good: Google's copy of the bound event (`raw`) is written over the
/// item and the item leaves the queue; a cancelled one deletes it.
#[allow(clippy::too_many_arguments)]
pub fn take_remote(
    conn: &Connection,
    target: &Target,
    raw: &Value,
    zone: &dyn LocalZone,
    zone_id: &str,
    named: &HashMap<String, CalendarZone>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let Some(binding) = bindings::find(conn, GOOGLE, target)? else {
        return super::dequeue(conn, target);
    };
    let remote = google::remote_event(&binding.remote_calendar_id, raw);
    if remote["status"].as_str() == Some("cancelled") {
        return super::apply_remote_delete(conn, target, &binding.id, device_id, now_ms)
            .map(|_| ());
    }
    google::write_back(
        conn, target, &remote, zone, zone_id, named, device_id, now_ms,
    )
}

/// A refused push whose event Google answers 404 for: deleted, or in a calendar this account no
/// longer reaches. The item stays as it is; its binding retires and it leaves the queue.
pub fn unbind(
    conn: &Connection,
    target: &Target,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if let Some(binding) = bindings::find(conn, GOOGLE, target)? {
        bindings::record_delete(conn, &binding.id, device_id, now_ms)?;
    }
    super::dequeue(conn, target)
}

/// The last pushed snapshot. A missing one, or `{}`, holds no field: each counts as changed.
fn base(snapshot: Option<&Value>) -> Option<&Map<String, Value>> {
    snapshot.and_then(Value::as_object)
}

/// Google changed `key` since the snapshot. A time compares as an instant: a local push stores
/// `...000Z` where Google answers with an offset.
fn changed(base: Option<&Map<String, Value>>, remote: &Value, key: &str) -> bool {
    let Some(was) = base.and_then(|base| base.get(key)) else {
        return true;
    };
    let now = &remote[key];
    if matches!(key, "startAt" | "endAt")
        && let (Some(was), Some(now)) = (
            was.as_str().and_then(to_epoch_ms),
            now.as_str().and_then(to_epoch_ms),
        )
    {
        return was != now;
    }
    was != now
}

/// The [`google::extras`] fields whose value Google changed since the snapshot, compared as the
/// push sends them, with Google's value.
fn kept_in_google(
    base: Option<&Map<String, Value>>,
    remote: &Value,
    raw: &Value,
) -> Map<String, Value> {
    let mut now = remote.clone();
    now["recurrence"] = raw["recurrence"].clone();
    let now = google::extras(&now);
    let was = base.map(|b| google::extras(&Value::Object(b.clone())));
    [
        "recurrence",
        "attendees",
        "reminders",
        "visibility",
        "colorId",
    ]
    .into_iter()
    .filter(|key| {
        was.as_ref()
            .is_none_or(|was| was.get(*key) != now.get(*key))
    })
    .map(|key| (key.to_owned(), now.get(key).cloned().unwrap_or(Value::Null)))
    .collect()
}

#[cfg(test)]
#[path = "google_conflict_tests.rs"]
mod tests;
