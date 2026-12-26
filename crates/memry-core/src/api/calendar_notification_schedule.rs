//! Read-only calendar alert scheduling through UniFFI.

use std::collections::HashSet;

use rusqlite::Connection;
use serde_json::Value;

use crate::api::calendar_series::SeriesZoneTables;
use crate::api::errors::StorageError;
use crate::api::settings::notifications::{
    CalendarNotificationSettings, ReminderNotificationSettings,
};
use crate::domain::calendar_items::alerts::{
    AlertEvalOptions, MAX_REMINDER_MINUTES, alert_occurrences,
};

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct UpcomingCalendarAlert {
    pub alert_id: String,
    pub source_type: String,
    pub event_id: String,
    pub title: String,
    pub start_at: String,
    pub start_at_ms: i64,
    pub end_at_ms: i64,
    pub fire_at_ms: i64,
    pub is_all_day: bool,
    pub minutes_before: u32,
}

#[derive(Debug, Clone, Default, uniffi::Record)]
pub struct CalendarAlertWindow {
    pub alerts: Vec<UpcomingCalendarAlert>,
    pub notify_external_events: bool,
}

pub(crate) fn schedule(
    conn: &Connection,
    now_ms: i64,
    horizon_ms: i64,
    zones: &SeriesZoneTables,
    include_elapsed: bool,
) -> Result<CalendarAlertWindow, StorageError> {
    const MAX_HORIZON_MS: i64 = 28 * 86_400_000;
    if horizon_ms <= 0 || !ReminderNotificationSettings::read(conn)?.notifications_enabled {
        return Ok(CalendarAlertWindow::default());
    }
    let settings = CalendarNotificationSettings::read(conn)?;
    let through_ms = now_ms.saturating_add(horizon_ms.min(MAX_HORIZON_MS));
    let options = AlertEvalOptions {
        now_ms,
        default_event_reminder_minutes: settings.default_event_reminder_minutes.map(|m| m as i32),
        notify_external_events: settings.notify_external_events,
        repeat_interval_ms: None,
        zone: &zones.device,
        local_timezone: &zones.device.identifier,
        named_zones: &zones.named,
    };
    let mut seen = HashSet::new();
    let mut alerts: Vec<_> = alert_occurrences(conn, &options, through_ms)?
        .into_iter()
        .filter(|alert| {
            (include_elapsed || alert.fire_at_ms > now_ms)
                && seen.insert(alert.event.alert_key.clone())
        })
        .map(|alert| UpcomingCalendarAlert {
            alert_id: alert.event.alert_key,
            source_type: alert.event.source_type,
            event_id: alert.event.event_id,
            title: alert.event.title,
            start_at: alert.event.start_at,
            start_at_ms: alert.start_at_ms,
            end_at_ms: alert.end_at_ms,
            fire_at_ms: alert.fire_at_ms,
            is_all_day: alert.event.is_all_day,
            minutes_before: alert.event.minutes_before as u32,
        })
        .collect();
    alerts.sort_by(|a, b| (a.fire_at_ms, &a.alert_id).cmp(&(b.fire_at_ms, &b.alert_id)));
    Ok(CalendarAlertWindow {
        alerts,
        notify_external_events: settings.notify_external_events,
    })
}

const MAX_REMINDER_OVERRIDES: usize = 5;

fn invalid(what: String) -> StorageError {
    StorageError::Invalid { what }
}

/// Validates and parses a calendar event `reminders` JSON string matching
/// desktop's `CalendarEventRemindersSchema`:
/// `{ "useDefault": bool, "overrides": [{ "method": "email" | "popup", "minutes": 0..=40320 }] }`
/// with at most 5 overrides.
pub(crate) fn parse_reminders(raw: Option<String>) -> Result<Value, StorageError> {
    let Some(raw) = raw else {
        return Ok(Value::Null);
    };
    let value: Value = serde_json::from_str(&raw)
        .map_err(|error| invalid(format!("invalid event reminders JSON: {error}")))?;
    let obj = value
        .as_object()
        .ok_or_else(|| invalid("event reminders must be a JSON object".to_owned()))?;
    let use_default = obj
        .get("useDefault")
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid("event reminders requires boolean `useDefault`".to_owned()))?;
    let overrides = obj
        .get("overrides")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("event reminders requires array `overrides`".to_owned()))?;
    if overrides.len() > MAX_REMINDER_OVERRIDES {
        return Err(invalid(format!(
            "event reminders may have at most {MAX_REMINDER_OVERRIDES} overrides"
        )));
    }
    let mut normalized = Vec::with_capacity(overrides.len());
    for entry in overrides {
        let map = entry
            .as_object()
            .ok_or_else(|| invalid("event reminder override must be an object".to_owned()))?;
        let method = match map.get("method") {
            None => "popup",
            Some(v) => v
                .as_str()
                .filter(|m| matches!(*m, "email" | "popup"))
                .ok_or_else(|| {
                    invalid("event reminder override method must be `email` or `popup`".to_owned())
                })?,
        };
        let minutes = map
            .get("minutes")
            .and_then(Value::as_u64)
            .and_then(|v| i32::try_from(v).ok())
            .filter(|m| *m <= MAX_REMINDER_MINUTES)
            .ok_or_else(|| {
                invalid(format!(
                    "event reminder minutes must be an integer between 0 and {MAX_REMINDER_MINUTES}"
                ))
            })?;
        normalized.push(serde_json::json!({
            "method": method,
            "minutes": minutes,
        }));
    }
    Ok(serde_json::json!({
        "useDefault": use_default,
        "overrides": normalized,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::calendar_records::CalendarZone;
    use crate::domain::calendar_items::alerts::popup_minutes;
    use crate::domain::calendar_items::write::{EventPatch, NewEvent, create_event, update_event};
    use crate::domain::calendar_items::{EVENT_TYPE, EXTERNAL_TYPE, SOURCE_TYPE, reads};
    use crate::domain::settings;
    use crate::storage::repositories::{InboundRecord, sync_items};
    use crate::storage::{Db, open_data};
    use serde_json::json;

    fn open_db(label: &str) -> (tempfile::TempDir, Db) {
        let dir = tempfile::Builder::new()
            .prefix(label)
            .tempdir()
            .expect("scratch");
        let db = open_data(&dir.path().join("data.db")).expect("open");
        (dir, db)
    }

    fn parse_reminders_json(raw: &str) -> Result<Value, StorageError> {
        parse_reminders(Some(raw.to_owned()))
    }

    const BASE_MS: i64 = 1_790_000_000_000; // 2026-09-21T14:13:20.000Z
    const HOUR_MS: i64 = 3_600_000;
    const DAY_MS: i64 = 86_400_000;

    fn utc_zone() -> CalendarZone {
        CalendarZone {
            identifier: "UTC".to_owned(),
            base_offset_ms: 0,
            transitions: Vec::new(),
        }
    }

    fn iso(ms: i64) -> String {
        crate::storage::repositories::instants::to_iso8601(ms).expect("iso")
    }

    #[test]
    fn parse_reminders_json_validates_schema_and_limits() {
        let valid = parse_reminders_json(
        r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":15},{"method":"email","minutes":60}]}"#,
    )
    .expect("valid");
        assert_eq!(valid["useDefault"], json!(false));
        assert_eq!(valid["overrides"].as_array().expect("arr").len(), 2);

        // Defaults method to popup when omitted
        let defaulted =
            parse_reminders_json(r#"{"useDefault":false,"overrides":[{"minutes":10}]}"#)
                .expect("ok");
        assert_eq!(defaulted["overrides"][0]["method"], json!("popup"));

        // Rejects > 5 overrides
        let too_many = serde_json::json!({
            "useDefault": false,
            "overrides": (0..6).map(|m| json!({"method":"popup","minutes":m})).collect::<Vec<_>>()
        })
        .to_string();
        assert!(parse_reminders_json(&too_many).is_err());

        // Rejects invalid minutes and invalid method
        assert!(
            parse_reminders_json(
                r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":40321}]}"#
            )
            .is_err()
        );
        assert!(
            parse_reminders_json(
                r#"{"useDefault":false,"overrides":[{"method":"sms","minutes":10}]}"#
            )
            .is_err()
        );
        assert!(parse_reminders_json("not json").is_err());
        assert!(parse_reminders_json(r#"{"overrides":[]}"#).is_err());
    }

    #[test]
    fn resolve_popup_minutes_handles_use_default_dedup_and_email_exclusion() {
        assert_eq!(
            popup_minutes(r#"{"useDefault":true,"overrides":[]}"#, Some(15)),
            vec![15]
        );
        assert_eq!(
            popup_minutes(r#"{"useDefault":true,"overrides":[]}"#, None),
            Vec::<i32>::new()
        );
        assert_eq!(
            popup_minutes(
                r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":30},{"method":"popup","minutes":10},{"method":"popup","minutes":30},{"method":"email","minutes":5}]}"#,
                Some(15)
            ),
            vec![10, 30]
        );
    }

    #[test]
    fn create_and_update_event_persist_clear_reminders_and_tick_field_clock() {
        let (_dir, db) = open_db("cal-reminders-write");

        let event_id = db
            .call_blocking(|conn| {
                let id = create_event(
                    conn,
                    &NewEvent {
                        title: "Standup".to_owned(),
                        start_at: iso(BASE_MS + HOUR_MS),
                        end_at: Some(iso(BASE_MS + 2 * HOUR_MS)),
                        timezone: "UTC".to_owned(),
                        reminders: Some(parse_reminders_json(
                            r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":15}]}"#,
                        )?),
                        ..NewEvent::default()
                    },
                    "dev-a",
                    BASE_MS,
                )?;
                let record = reads::event(conn, &id)?.expect("created");
                let parsed: Value =
                    serde_json::from_str(record.reminders_json.as_deref().expect("reminders"))
                        .expect("json");
                assert_eq!(parsed["useDefault"], json!(false));
                assert_eq!(parsed["overrides"][0]["minutes"], json!(15));
                Ok(id)
            })
            .expect("create");

        // Update reminders -> ticks `reminders` field clock
        db.call_blocking(move |conn| {
        let changed = update_event(
            conn,
            &event_id,
            &EventPatch {
                reminders: Some(parse_reminders_json(r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":5},{"method":"popup","minutes":30}]}"#)?),
                ..EventPatch::default()
            },
            "dev-a",
            BASE_MS + 1_000,
        )?;
        assert_eq!(changed, vec!["reminders"]);
        let raw = sync_items::push_payload(conn, EVENT_TYPE, &event_id)?.expect("payload");
        let payload: Value = serde_json::from_str(&raw).expect("json");
        assert_eq!(payload["fieldClocks"]["reminders"]["dev-a"], json!(2));
        assert_eq!(payload["reminders"]["overrides"].as_array().expect("a").len(), 2);

        // Clear reminders -> Value::Null and ticks clock again
        let cleared = update_event(
            conn,
            &event_id,
            &EventPatch {
                reminders: Some(Value::Null),
                ..EventPatch::default()
            },
            "dev-a",
            BASE_MS + 2_000,
        )?;
        assert_eq!(cleared, vec!["reminders"]);
        let record = reads::event(conn, &event_id)?.expect("record");
        assert_eq!(record.reminders_json, None);

        assert!(parse_reminders_json(r#"{"useDefault":false,"overrides":[{"method":"bad","minutes":5}]}"#).is_err());
        Ok(())
    })
    .expect("update");
    }

    #[test]
    fn upcoming_alerts_covers_native_defaults_external_toggle_and_recurrence() {
        let (_dir, db) = open_db("cal-upcoming-alerts");

        db.call_blocking(|conn| {
        // Set default event reminder = 10 min, notifyExternalEvents = false initially
        settings::set(
            conn,
            "calendar.defaultEventReminderMinutes",
            json!(10),
            "dev-a",
            BASE_MS,
        )?;
        settings::set(
            conn,
            "calendar.notifyExternalEvents",
            json!(false),
            "dev-a",
            BASE_MS,
        )?;

        // 1. Native event with explicit overrides (popup 30 + popup 5 + email 60 + dup popup 5)
        let ev1 = create_event(
            conn,
            &NewEvent {
                title: "Design review".to_owned(),
                start_at: iso(BASE_MS + 2 * HOUR_MS),
                end_at: Some(iso(BASE_MS + 3 * HOUR_MS)),
                timezone: "UTC".to_owned(),
                reminders: Some(parse_reminders_json(r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":30},{"method":"popup","minutes":5},{"method":"popup","minutes":5},{"method":"email","minutes":60}]}"#)?),
                ..NewEvent::default()
            },
            "dev-a",
            BASE_MS,
        )?;

        // 2. Native event with useDefault: true (uses 10m default)
        let ev2 = create_event(
            conn,
            &NewEvent {
                title: "1:1".to_owned(),
                start_at: iso(BASE_MS + HOUR_MS),
                end_at: Some(iso(BASE_MS + HOUR_MS + 1_800_000)),
                timezone: "UTC".to_owned(),
                reminders: Some(parse_reminders_json(r#"{"useDefault":true,"overrides":[]}"#)?),
                ..NewEvent::default()
            },
            "dev-a",
            BASE_MS,
        )?;

        // 3. Native recurring daily event starting 3 hours from now, 3 occurrences, middle day excluded
        let day0 = BASE_MS + 3 * HOUR_MS;
        let day1 = day0 + DAY_MS;
        let rec_payload = json!({
            "id": "ev-rec",
            "title": "Daily sync",
            "startAt": iso(day0),
            "endAt": iso(day0 + 1_800_000),
            "timezone": "UTC",
            "isAllDay": false,
            "recurrenceRule": { "rrule": "FREQ=DAILY;COUNT=3" },
            "recurrenceExceptions": [iso(day1)],
            "reminders": { "useDefault": false, "overrides": [{ "method": "popup", "minutes": 15 }] },
            "clock": { "desk": 1 },
            "createdAt": iso(BASE_MS),
            "modifiedAt": iso(BASE_MS)
        });
        sync_items::apply_remote(
            conn,
            &InboundRecord {
                item_type: EVENT_TYPE.to_owned(),
                item_id: "ev-rec".to_owned(),
                payload_json: rec_payload.to_string(),
                server_cursor: Some(1),
                signer_device_id: Some("desk".to_owned()),
                updated_at: BASE_MS,
                deleted_at: None,
            },
            BASE_MS,
        )?;

        // 4. Selected external source + external event + cancelled external event
        let src_payload = json!({
            "id": "src-google",
            "provider": "google",
            "kind": "calendar",
            "remoteId": "primary",
            "title": "Work",
            "isSelected": true,
            "clock": { "desk": 1 },
            "createdAt": iso(BASE_MS),
            "modifiedAt": iso(BASE_MS)
        });
        sync_items::apply_remote(
            conn,
            &InboundRecord {
                item_type: SOURCE_TYPE.to_owned(),
                item_id: "src-google".to_owned(),
                payload_json: src_payload.to_string(),
                server_cursor: Some(2),
                signer_device_id: Some("desk".to_owned()),
                updated_at: BASE_MS,
                deleted_at: None,
            },
            BASE_MS,
        )?;

        let ext_payload = json!({
            "id": "ext-1",
            "sourceId": "src-google",
            "remoteEventId": "g-1",
            "title": "External Standup",
            "startAt": iso(BASE_MS + 90 * 60_000),
            "endAt": iso(BASE_MS + 120 * 60_000),
            "timezone": "UTC",
            "isAllDay": false,
            "status": "confirmed",
            "reminders": { "useDefault": false, "overrides": [{ "method": "popup", "minutes": 10 }] },
            "clock": { "desk": 1 },
            "createdAt": iso(BASE_MS),
            "modifiedAt": iso(BASE_MS)
        });
        sync_items::apply_remote(
            conn,
            &InboundRecord {
                item_type: EXTERNAL_TYPE.to_owned(),
                item_id: "ext-1".to_owned(),
                payload_json: ext_payload.to_string(),
                server_cursor: Some(3),
                signer_device_id: Some("desk".to_owned()),
                updated_at: BASE_MS,
                deleted_at: None,
            },
            BASE_MS,
        )?;

        let cancelled_ext = json!({
            "id": "ext-cancelled",
            "sourceId": "src-google",
            "remoteEventId": "g-2",
            "title": "Cancelled",
            "startAt": iso(BASE_MS + 90 * 60_000),
            "endAt": iso(BASE_MS + 120 * 60_000),
            "timezone": "UTC",
            "isAllDay": false,
            "status": "cancelled",
            "reminders": { "useDefault": false, "overrides": [{ "method": "popup", "minutes": 10 }] },
            "clock": { "desk": 1 },
            "createdAt": iso(BASE_MS),
            "modifiedAt": iso(BASE_MS)
        });
        sync_items::apply_remote(
            conn,
            &InboundRecord {
                item_type: EXTERNAL_TYPE.to_owned(),
                item_id: "ext-cancelled".to_owned(),
                payload_json: cancelled_ext.to_string(),
                server_cursor: Some(4),
                signer_device_id: Some("desk".to_owned()),
                updated_at: BASE_MS,
                deleted_at: None,
            },
            BASE_MS,
        )?;

        // With notifyExternalEvents = false -> only native alerts (ev2@50m, ev1@90m, ev1@115m, ev-rec day0, ev-rec day2)
        let alerts_off: Vec<UpcomingCalendarAlert> =
            schedule(conn, BASE_MS, 7 * DAY_MS, &SeriesZoneTables {device: utc_zone(), named: Default::default()}, false)?.alerts;
        assert_eq!(alerts_off.len(), 5);
        assert!(alerts_off.iter().all(|a| a.source_type == "event"));
        assert_eq!(alerts_off[0].event_id, ev2);
        assert_eq!(alerts_off[0].minutes_before, 10);
        assert_eq!(alerts_off[1].event_id, ev1);
        assert_eq!(alerts_off[1].minutes_before, 30);
        assert_eq!(alerts_off[2].event_id, ev1);
        assert_eq!(alerts_off[2].minutes_before, 5);
        // Recurring series emitted day0 and day2, skipped day1 exception
        let rec_alerts: Vec<&UpcomingCalendarAlert> = alerts_off
            .iter()
            .filter(|a| a.event_id == "ev-rec")
            .collect();
        assert_eq!(rec_alerts.len(), 2);
        assert_eq!(rec_alerts[0].start_at_ms, day0);
        assert_eq!(rec_alerts[1].start_at_ms, day0 + 2 * DAY_MS);

        // Turn on notifyExternalEvents = true -> ext-1 appears, ext-cancelled stays excluded
        settings::set(
            conn,
            "calendar.notifyExternalEvents",
            json!(true),
            "dev-a",
            BASE_MS + 1_000,
        )?;
        let alerts_on = schedule(conn, BASE_MS, 7 * DAY_MS, &SeriesZoneTables {device: utc_zone(), named: Default::default()}, false)?.alerts;
        assert_eq!(alerts_on.len(), 6);
        let ext_alerts: Vec<&UpcomingCalendarAlert> = alerts_on
            .iter()
            .filter(|a| a.source_type == "external_event")
            .collect();
        assert_eq!(ext_alerts.len(), 1);
        assert_eq!(ext_alerts[0].event_id, "ext-1");
        assert_eq!(ext_alerts[0].minutes_before, 10);

        // Sorted ascending by fire_at_ms
        for pair in alerts_on.windows(2) {
            assert!(pair[0].fire_at_ms <= pair[1].fire_at_ms);
        }
        Ok(())
    })
    .expect("alerts");
    }
}
