//! Google's instances of a memrynote event it holds as a series (#7731). The pull lists with
//! `singleEvents=true`, so a series memrynote pushed comes back as one event per occurrence, each
//! naming the series in `recurringEventId`. The memrynote row holds every occurrence already, so
//! no instance is mirrored as a `calendar_external_event`, and a mirror an earlier build made is
//! archived (the projection hides one that has not been pulled again yet).
//!
//! An instance cancelled or changed in Google changes nothing in memrynote; it is reported for the
//! shell's log. Google also lists every old occurrence as cancelled when the series itself changes
//! (its rule edited in Google, or memrynote pushing it timed to all-day), so a cancellation cannot
//! be told apart from a deleted occurrence, and taking it as an exception emptied the series on
//! both sides. memrynote keeps no override of a series that writes to a provider either (see
//! [`crate::domain::calendar_items::series_push`]).

use rusqlite::Connection;
use serde_json::{Value, json};

use super::{GOOGLE, bindings};
use crate::api::errors::StorageError;
use crate::domain::calendar_items::EVENT_TYPE;
use crate::domain::calendar_items::write::live_payload;
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::storage::repositories::instants;

/// `event` (a [`super::google::remote_event`]) when it is an instance of a memrynote event bound
/// in `calendar_id`: `Some(note)` with why it was not applied, for the shell's log (ids, times and
/// status only), or `Some(None)` for an instance as the series has it. `None` for any other
/// event, which the pull handles as before.
pub fn instance(
    conn: &Connection,
    source_id: &str,
    calendar_id: &str,
    event: &Value,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<Option<String>>, StorageError> {
    let Some(series_remote) = event["recurringEventId"].as_str() else {
        return Ok(None);
    };
    let Some(target) = bindings::by_remote(conn, GOOGLE, calendar_id, series_remote)?
        .filter(|t| t.source_type == "event")
    else {
        return Ok(None);
    };
    let Some(series) = live_payload(conn, EVENT_TYPE, &target.source_id)? else {
        return Ok(None);
    };
    let mut gone = event.clone();
    gone["status"] = json!("cancelled");
    let tx = nested_tx::begin(conn).map_err(failed)?;
    super::google::upsert_mirror(&tx, source_id, &gone, device_id, now_ms)?;
    tx.commit().map_err(failed)?;

    let status = event["status"].as_str().unwrap_or("confirmed");
    let original = event["originalStartTime"].as_str().unwrap_or("");
    let duration = |start: &Value, end: &Value| {
        let start = instants::to_epoch_ms(start.as_str()?)?;
        instants::to_epoch_ms(end.as_str()?)?.checked_sub(start)
    };
    let changed = status != "confirmed"
        || instants::to_epoch_ms(event["startAt"].as_str().unwrap_or(""))
            != instants::to_epoch_ms(original)
        || duration(&event["startAt"], &event["endAt"])
            != duration(
                series.get("startAt").unwrap_or(&Value::Null),
                series.get("endAt").unwrap_or(&Value::Null),
            )
        || ["title", "description", "location", "isAllDay"]
            .iter()
            .any(|key| series.get(*key).unwrap_or(&Value::Null) != &event[*key]);
    Ok(Some(changed.then(|| {
        format!(
            "Google instance {} (original start {original}, status {status}) of memrynote series \
             {}: not applied, memrynote keeps the series' occurrence",
            event["id"].as_str().unwrap_or(""),
            target.source_id
        )
    })))
}
