//! Calendar event alert engine tests against real SQLite.

use std::collections::HashMap;

use memry_core::domain::calendar_items::alerts::{
    self, AlertEvalOptions, CalendarEventAlert, dismiss_alert, process_due_alerts, snooze_alert,
};
use memry_core::domain::calendar_items::write::{
    EventPatch, NewEvent, create_event, delete_event, update_event,
};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::storage::repositories::instants;
use memry_core::storage::{Db, open_data};
use rusqlite::{Connection, params};
use serde_json::json;

const DEVICE: &str = "device-a";

fn ms(iso: &str) -> i64 {
    instants::to_epoch_ms(iso).expect("ISO instant")
}

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-cal-alerts-{label}-"))
        .tempdir()
        .expect("scratch dir")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn eval(
    conn: &Connection,
    now_ms: i64,
    default_minutes: Option<i32>,
    notify_external: bool,
    repeat_interval_ms: Option<i64>,
) -> Vec<CalendarEventAlert> {
    let zone = FixedZone(0);
    let named = HashMap::new();
    process_due_alerts(
        conn,
        &AlertEvalOptions {
            now_ms,
            default_event_reminder_minutes: default_minutes,
            notify_external_events: notify_external,
            repeat_interval_ms,
            zone: &zone,
            local_timezone: "UTC",
            named_zones: &named,
        },
    )
    .expect("process_due_alerts")
}

fn inbox_count(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT count(*) FROM sync_items WHERE item_type = 'inbox'",
        [],
        |row| row.get(0),
    )
    .expect("inbox count")
}

#[test]
fn native_event_fires_popup_overrides_use_default_fallback_and_never_creates_inbox_item() {
    let db = open("native");
    db.call_blocking(|conn| {
        let created_at = ms("2026-03-20T08:00:00Z");
        let id = create_event(
            conn,
            &NewEvent {
                title: "Design review".to_owned(),
                location: Some("Room 4".to_owned()),
                start_at: "2026-03-20T10:00:00.000Z".to_owned(),
                end_at: Some("2026-03-20T11:00:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [
                        { "method": "popup", "minutes": 15 },
                        { "method": "email", "minutes": 30 }
                    ]
                })),
                ..NewEvent::default()
            },
            DEVICE,
            created_at,
        )?;

        // Email override at 09:30 does not trigger a desktop popup.
        assert!(eval(conn, ms("2026-03-20T09:30:00Z"), None, false, None).is_empty());
        // One millisecond before 09:45: not due yet.
        assert!(eval(conn, ms("2026-03-20T09:45:00Z") - 1, None, false, None).is_empty());

        // At 09:45: popup fires once.
        let due = eval(conn, ms("2026-03-20T09:45:00Z"), None, false, None);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].event_id, id);
        assert_eq!(due[0].source_type, "event");
        assert_eq!(due[0].minutes_before, 15);
        assert_eq!(due[0].location.as_deref(), Some("Room 4"));
        assert!(!due[0].is_repeat);
        assert_eq!(
            inbox_count(conn),
            0,
            "calendar alerts never create inbox items"
        );

        // Second tick without repeat enabled does not refire.
        assert!(eval(conn, ms("2026-03-20T09:50:00Z"), None, false, None).is_empty());

        // Event with useDefault=true uses default_event_reminder_minutes.
        let def_id = create_event(
            conn,
            &NewEvent {
                title: "Standup".to_owned(),
                start_at: "2026-03-20T12:00:00.000Z".to_owned(),
                end_at: Some("2026-03-20T12:30:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({ "useDefault": true, "overrides": [] })),
                ..NewEvent::default()
            },
            DEVICE,
            created_at,
        )?;

        assert!(eval(conn, ms("2026-03-20T11:50:00Z"), None, false, None).is_empty());
        let due_def = eval(conn, ms("2026-03-20T11:50:00Z"), Some(10), false, None);
        assert_eq!(due_def.len(), 1);
        assert_eq!(due_def[0].event_id, def_id);
        assert_eq!(due_def[0].minutes_before, 10);
        assert_eq!(inbox_count(conn), 0);
        Ok(())
    })
    .expect("native event alerts");
}

#[test]
fn repeat_snooze_and_dismiss_lifecycle_on_calendar_alerts() {
    let db = open("lifecycle");
    db.call_blocking(|conn| {
        let created_at = ms("2026-03-20T08:00:00Z");
        create_event(
            conn,
            &NewEvent {
                title: "1:1".to_owned(),
                start_at: "2026-03-20T10:00:00.000Z".to_owned(),
                end_at: Some("2026-03-20T11:00:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [{ "method": "popup", "minutes": 30 }]
                })),
                ..NewEvent::default()
            },
            DEVICE,
            created_at,
        )?;

        let ten_min = 10 * 60_000;
        let first = eval(conn, ms("2026-03-20T09:30:00Z"), None, false, Some(ten_min));
        assert_eq!(first.len(), 1);
        assert!(!first[0].is_repeat);
        let key = first[0].alert_key.clone();

        // Repeats after 10 minutes.
        let rep = eval(conn, ms("2026-03-20T09:40:00Z"), None, false, Some(ten_min));
        assert_eq!(rep.len(), 1);
        assert!(rep[0].is_repeat);

        // Snooze until 09:55: silent at 09:50, resurfaces at 09:55.
        snooze_alert(conn, &key, ms("2026-03-20T09:55:00Z"))?;
        assert!(eval(conn, ms("2026-03-20T09:50:00Z"), None, false, Some(ten_min)).is_empty());
        let resurfaced = eval(conn, ms("2026-03-20T09:55:00Z"), None, false, Some(ten_min));
        assert_eq!(resurfaced.len(), 1);
        assert!(!resurfaced[0].is_repeat);

        // Dismiss stops all further repeats.
        dismiss_alert(conn, &key, ms("2026-03-20T09:56:00Z"))?;
        assert!(eval(conn, ms("2026-03-20T10:15:00Z"), None, false, Some(ten_min)).is_empty());
        Ok(())
    })
    .expect("lifecycle");
}

#[test]
fn recurring_series_fires_each_occurrence_and_skips_exceptions() {
    let db = open("recurring");
    db.call_blocking(|conn| {
        let created_at = ms("2026-03-19T08:00:00Z");
        let id = create_event(
            conn,
            &NewEvent {
                title: "Daily sync".to_owned(),
                start_at: "2026-03-20T10:00:00.000Z".to_owned(),
                end_at: Some("2026-03-20T10:30:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                recurrence_rule: Some(json!({ "rrule": "FREQ=DAILY;COUNT=3" })),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [{ "method": "popup", "minutes": 5 }]
                })),
                ..NewEvent::default()
            },
            DEVICE,
            created_at,
        )?;
        // Skip the March 21 occurrence.
        update_event(
            conn,
            &id,
            &EventPatch {
                recurrence_exceptions: Some(json!(["2026-03-21T10:00:00.000Z"])),
                ..EventPatch::default()
            },
            DEVICE,
            created_at + 1_000,
        )?;

        let day1 = eval(conn, ms("2026-03-20T09:55:00Z"), None, false, None);
        assert_eq!(day1.len(), 1);
        assert_eq!(day1[0].start_at, "2026-03-20T10:00:00.000Z");

        assert!(eval(conn, ms("2026-03-21T09:55:00Z"), None, false, None).is_empty());

        let day3 = eval(conn, ms("2026-03-22T09:55:00Z"), None, false, None);
        assert_eq!(day3.len(), 1);
        assert_eq!(day3[0].start_at, "2026-03-22T10:00:00.000Z");
        Ok(())
    })
    .expect("recurring");
}

#[test]
fn external_events_fire_only_when_opted_in_and_source_is_selected_and_not_cancelled() {
    let db = open("external");
    db.call_blocking(|conn| {
        conn.execute(
            "INSERT INTO calendar_sources
                (id, provider, kind, remote_id, title, is_selected, created_at, modified_at)
             VALUES (?1, 'google', 'calendar', 'primary', 'Work', 1, 1, 1)",
            params!["src_sel"],
        )
        .expect("insert selected source");
        conn.execute(
            "INSERT INTO calendar_sources
                (id, provider, kind, remote_id, title, is_selected, created_at, modified_at)
             VALUES (?1, 'google', 'calendar', 'hidden', 'Hidden', 0, 1, 1)",
            params!["src_off"],
        )
        .expect("insert unselected source");

        let reminders_json =
            r#"{"useDefault":false,"overrides":[{"method":"popup","minutes":10}]}"#;
        for (id, src, status) in [
            ("ext_ok", "src_sel", "confirmed"),
            ("ext_cancelled", "src_sel", "cancelled"),
            ("ext_hidden", "src_off", "confirmed"),
        ] {
            conn.execute(
                "INSERT INTO calendar_external_events
                    (id, source_id, remote_event_id, title, start_at, end_at, timezone,
                     is_all_day, status, reminders, created_at, modified_at)
                 VALUES (?1, ?2, ?1, ?1, '2026-03-20T10:00:00.000Z', '2026-03-20T11:00:00.000Z',
                         'UTC', 0, ?3, ?4, 1, 1)",
                params![id, src, status, reminders_json],
            )
            .expect("insert external event");
        }

        // Disabled by default.
        assert!(eval(conn, ms("2026-03-20T09:50:00Z"), None, false, None).is_empty());

        // Enabled: only selected + non-cancelled fires.
        let due = eval(conn, ms("2026-03-20T09:50:00Z"), None, true, None);
        assert_eq!(due.len(), 1);
        assert_eq!(due[0].event_id, "ext_ok");
        assert_eq!(due[0].source_type, "external_event");
        assert_eq!(inbox_count(conn), 0);
        Ok(())
    })
    .expect("external");
}

#[test]
fn updating_timing_or_deleting_event_clears_stale_alert_rows() {
    let db = open("clear-on-edit");
    db.call_blocking(|conn| {
        let created_at = ms("2026-03-20T08:00:00Z");
        let id = create_event(
            conn,
            &NewEvent {
                title: "Demo".to_owned(),
                start_at: "2026-03-20T10:00:00.000Z".to_owned(),
                end_at: Some("2026-03-20T11:00:00.000Z".to_owned()),
                timezone: "UTC".to_owned(),
                reminders: Some(json!({
                    "useDefault": false,
                    "overrides": [{ "method": "popup", "minutes": 15 }]
                })),
                ..NewEvent::default()
            },
            DEVICE,
            created_at,
        )?;

        assert_eq!(
            eval(conn, ms("2026-03-20T09:45:00Z"), None, false, None).len(),
            1
        );
        let count_rows = |c: &Connection| -> i64 {
            c.query_row(
                "SELECT count(*) FROM calendar_event_alerts WHERE event_id = ?1",
                [&id],
                |r| r.get(0),
            )
            .expect("count")
        };
        assert_eq!(count_rows(conn), 1);

        // Moving start_at clears old alert row and lets the new time fire.
        update_event(
            conn,
            &id,
            &EventPatch {
                start_at: Some("2026-03-20T12:00:00.000Z".to_owned()),
                end_at: Some(Some("2026-03-20T13:00:00.000Z".to_owned())),
                ..EventPatch::default()
            },
            DEVICE,
            created_at + 1_000,
        )?;
        assert_eq!(count_rows(conn), 0);
        assert_eq!(
            eval(conn, ms("2026-03-20T11:45:00Z"), None, false, None).len(),
            1
        );

        // Deleting clears alert rows as well.
        delete_event(conn, &id, DEVICE, created_at + 2_000)?;
        assert_eq!(count_rows(conn), 0);
        let _ = alerts::MAX_REMINDER_MINUTES;
        Ok(())
    })
    .expect("clear on edit/delete");
}
