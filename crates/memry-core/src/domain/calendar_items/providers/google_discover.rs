//! The calendar list a Google pass reads (desktop `google/sync-service.ts`
//! `discoverGoogleCalendarSources` :148-191, run every pass by
//! `syncGoogleCalendarNow` :671-683): each listed calendar's synced row is
//! brought up to date. A calendar Google no longer lists keeps its row, its
//! mirrors and its bindings (:163 walks only the listed ones).

use rusqlite::Connection;
use serde_json::{Map, Value, json};

use super::GOOGLE;
use super::google::{GoogleCalendar, upsert};
use crate::api::errors::StorageError;
use crate::domain::calendar_items::SOURCE_TYPE;
use crate::domain::calendar_items::write::live_payload;
use crate::domain::notes::failed;
use crate::storage::nested_tx;

/// The rows written, in list order. Nothing is written for an account the
/// user disconnected meanwhile (:155-157, `isGoogleAccountDisconnected`): its
/// rows stay tombstoned.
///
/// Departures from :163-190, which rewrites and pushes every listed row on
/// every pass: a row whose fields already match is left alone (no write, no
/// push, not named), and a calendar Google lists with no zone keeps the zone
/// its row has, so two devices in different zones do not take turns
/// rewriting it.
pub fn discover(
    conn: &Connection,
    email: &str,
    calendars: &[GoogleCalendar],
    device_zone_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Vec<String>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if disconnected(&tx, email)? {
        return Ok(Vec::new());
    }
    let mut written = Vec::new();
    for calendar in calendars {
        let id = format!("google-calendar:{}", calendar.id);
        let existing = live_payload(&tx, SOURCE_TYPE, &id)?;
        let stored = |key: &str| existing.as_ref().and_then(|s| s.get(key)).cloned();
        let archived = stored("archivedAt").is_some_and(|at| !at.is_null());
        let timezone = calendar
            .timezone
            .clone()
            .map(Value::from)
            .or_else(|| stored("timezone").filter(|zone| !zone.is_null()))
            .unwrap_or_else(|| json!(device_zone_id));
        let mut fields = json!({
            "provider": GOOGLE, "kind": "calendar", "accountId": email, "remoteId": calendar.id,
            "title": calendar.title, "timezone": timezone, "color": calendar.color,
            "isPrimary": calendar.is_primary,
            "isSelected": stored("isSelected").unwrap_or(json!(calendar.is_primary)),
            "isMemryManaged": stored("isMemryManaged").unwrap_or(json!(false)),
            "archivedAt": null,
        });
        // :175-179: a revived row's events were purged, so it pulls in full.
        if archived {
            fields["syncCursor"] = Value::Null;
        }
        record_access_role(&mut fields, existing.as_ref(), calendar);
        let unchanged = existing.as_ref().is_some_and(|stored| {
            fields
                .as_object()
                .into_iter()
                .flatten()
                .all(|(key, value)| stored.get(key).unwrap_or(&Value::Null) == value)
        });
        if unchanged {
            continue;
        }
        // A new row's status is the column default (`calendar-sources.ts:23`).
        let status = existing.is_none().then_some("idle");
        upsert(&tx, &id, fields, status, device_id, now_ms)?;
        written.push(id);
    }
    tx.commit().map_err(failed)?;
    Ok(written)
}

/// The account row exists and is tombstoned.
pub(super) fn disconnected(conn: &Connection, email: &str) -> Result<bool, StorageError> {
    let archived: Option<bool> = conn
        .query_row(
            "SELECT MIN(archived_at IS NOT NULL OR deleted_at IS NOT NULL) FROM calendar_sources
              WHERE provider = 'google' AND kind = 'account' AND account_id = ?1",
            [email],
            |row| row.get(0),
        )
        .map_err(failed)?;
    Ok(archived.unwrap_or(false))
}

/// The calendar's `accessRole` in its row's `metadata` (`discoverGoogleCalendarSources`), which
/// decides whether its events can be edited (`source_supports_write`). The sync-token record and
/// every other key ride along; a list that names no role leaves the record as it is.
pub(super) fn record_access_role(
    fields: &mut Value,
    existing: Option<&Map<String, Value>>,
    calendar: &GoogleCalendar,
) {
    let Some(role) = &calendar.access_role else {
        return;
    };
    let mut metadata = existing
        .and_then(|row| row.get("metadata"))
        .and_then(Value::as_object)
        .cloned()
        .unwrap_or_default();
    metadata.insert("accessRole".into(), json!(role));
    fields["metadata"] = Value::Object(metadata);
}
