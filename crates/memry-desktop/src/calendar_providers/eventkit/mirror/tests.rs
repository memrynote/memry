//! `toEventKitInstance` and `eventkit-details.ts` (`eventkit-provider.test.ts:381-480`): the row
//! key, the all-day span and the detail shapes the card reads. A wrong key churns every row on
//! each pass; a wrong all-day end shifts the event by a day.

use chrono::{DateTime, Utc};
use serde_json::{Value, json};

use super::super::{Event, Participant, details};
use super::{device_event, window};

fn event() -> Event {
    Event {
        calendar_id: "cal".to_owned(),
        event_id: Some("ev-1".to_owned()),
        external_id: Some("ext-1".to_owned()),
        title: "  Standup  ".to_owned(),
        location: None,
        notes: None,
        url: None,
        is_all_day: false,
        start: Some("2026-03-02T09:00:00+01:00".to_owned()),
        end: Some("2026-03-02T09:30:00+01:00".to_owned()),
        time_zone: Some("Europe/Berlin".to_owned()),
        start_date: None,
        last_date: None,
        status: "confirmed".to_owned(),
        availability: "busy".to_owned(),
        is_recurring: false,
        last_modified: None,
        occurrence_start: None,
        attendees: Vec::new(),
        organizer: None,
        alarm_minutes: Vec::new(),
        recurrence_rule: None,
    }
}

fn person(name: &str, email: Option<&str>, role: &str) -> Participant {
    Participant {
        name: Some(name.to_owned()),
        email: email.map(str::to_owned),
        status: "accepted".to_owned(),
        role: role.to_owned(),
        r#type: "person".to_owned(),
        is_current_user: false,
    }
}

fn json_of(text: Option<String>) -> Value {
    serde_json::from_str(&text.expect("a value")).unwrap()
}

#[test]
fn a_timed_occurrence_is_keyed_by_identity_and_occurrence_start_in_utc() {
    let mut recurring = event();
    recurring.occurrence_start = Some("2026-03-09T08:00:00Z".to_owned());
    recurring.last_modified = Some("2026-03-01T10:00:00Z".to_owned());
    recurring.url = Some("https://example.com/x".to_owned());
    let row = device_event(&recurring).unwrap();
    assert_eq!(row.remote_event_id, "ext-1::2026-03-09T08:00:00.000Z");
    assert_eq!(row.title, "Standup");
    assert_eq!(
        (row.start_at.as_str(), row.end_at.as_deref()),
        ("2026-03-02T08:00:00.000Z", Some("2026-03-02T08:30:00.000Z"))
    );
    assert_eq!(row.timezone.as_deref(), Some("Europe/Berlin"));
    assert_eq!(
        json_of(row.raw_payload_json),
        json!({
            "idKind": "external", "availability": "busy", "isRecurring": false,
            "url": "https://example.com/x", "remoteUpdatedAt": "2026-03-01T10:00:00.000Z"
        })
    );

    // Without an external id the event id keys it, and the start stands for the occurrence.
    let mut local = event();
    local.external_id = None;
    let row = device_event(&local).unwrap();
    assert_eq!(row.remote_event_id, "ev-1::2026-03-02T08:00:00.000Z");
    assert_eq!(json_of(row.raw_payload_json)["idKind"], "event");
}

#[test]
fn an_all_day_event_runs_from_utc_midnight_to_the_midnight_after_its_last_day() {
    let mut day = event();
    day.is_all_day = true;
    day.start_date = Some("2026-03-02".to_owned());
    day.last_date = Some("2026-03-03".to_owned());
    day.occurrence_start = Some("2026-03-01T23:00:00Z".to_owned());
    let row = device_event(&day).unwrap();
    assert_eq!(row.start_at, "2026-03-02T00:00:00.000Z");
    assert_eq!(row.end_at.as_deref(), Some("2026-03-04T00:00:00.000Z"));
    assert_eq!(row.remote_event_id, "ext-1::2026-03-02T00:00:00.000Z");
    assert_eq!(row.timezone, None);
    assert!(row.is_all_day);
}

#[test]
fn cancelled_unkeyed_and_unstarted_events_are_dropped_and_odd_fields_settle() {
    let mut cancelled = event();
    cancelled.status = "canceled".to_owned();
    assert!(device_event(&cancelled).is_none());
    let mut unkeyed = event();
    (unkeyed.external_id, unkeyed.event_id) = (None, None);
    assert!(device_event(&unkeyed).is_none());
    let mut unstarted = event();
    unstarted.start = Some("not a time".to_owned());
    assert!(device_event(&unstarted).is_none());

    let mut odd = event();
    odd.status = "tentative".to_owned();
    odd.title = "   ".to_owned();
    odd.end = odd.start.clone();
    let row = device_event(&odd).unwrap();
    assert_eq!(row.status, "tentative");
    assert_eq!(row.title, "Untitled event");
    assert_eq!(row.end_at, None, "an end not after the start is dropped");
    odd.status = "none".to_owned();
    assert_eq!(device_event(&odd).unwrap().status, "confirmed");
}

#[test]
fn the_window_spans_90_days_back_and_a_year_ahead_under_eventkits_four_years() {
    let now: DateTime<Utc> = "2026-03-02T12:00:00Z".parse().unwrap();
    let (start, end) = window(now);
    assert_eq!(start, "2025-12-02T12:00:00.000Z");
    assert_eq!(end, "2027-03-02T12:00:00.000Z");
    let span = end.parse::<DateTime<Utc>>().unwrap() - start.parse::<DateTime<Utc>>().unwrap();
    assert!(span < chrono::Duration::days(4 * 365));
}

#[test]
fn attendees_put_the_organizer_first_and_add_one_missing_from_the_list() {
    let mut meeting = event();
    meeting.attendees = vec![
        person("Ann", Some("ann@example.com"), "required"),
        person("Bo", Some("BO@example.com"), "optional"),
    ];
    meeting.organizer = Some(person("Bo", Some("bo@example.com"), "unknown"));
    let attendees = details::attendees(&meeting).unwrap();
    assert_eq!(
        attendees[0]["email"], "BO@example.com",
        "matched case-insensitively"
    );
    assert_eq!(
        (&attendees[0]["organizer"], &attendees[0]["optional"]),
        (&json!(true), &json!(true))
    );
    assert_eq!(attendees[1]["responseStatus"], "accepted");
    assert_eq!(attendees.as_array().unwrap().len(), 2);

    meeting.organizer = Some(person("Cy", Some("cy@example.com"), "unknown"));
    let attendees = details::attendees(&meeting).unwrap();
    assert_eq!(attendees.as_array().unwrap().len(), 3);
    assert_eq!(
        (&attendees[0]["email"], &attendees[0]["organizer"]),
        (&json!("cy@example.com"), &json!(true))
    );

    let mut alone = event();
    alone.organizer = Some(person("Cy", None, "unknown"));
    assert_eq!(details::attendees(&alone), None, "nobody listed");
}

#[test]
fn reminders_are_distinct_alerts_before_the_start_soonest_last() {
    let mut alarms = event();
    alarms.alarm_minutes = vec![10.0, -5.0, 60.0, 10.0, 0.0];
    assert_eq!(
        details::reminders(&alarms),
        Some(json!({ "useDefault": false, "overrides": [
            { "method": "popup", "minutes": 60 },
            { "method": "popup", "minutes": 10 },
            { "method": "popup", "minutes": 0 },
        ]}))
    );
    alarms.alarm_minutes = vec![-1.0];
    assert_eq!(details::reminders(&alarms), None);
}

#[test]
fn the_rule_and_the_join_link_take_the_shapes_memry_stores() {
    let mut call = event();
    call.recurrence_rule = Some("FREQ=WEEKLY".to_owned());
    assert_eq!(
        details::recurrence(&call),
        Some(json!({ "rrule": "FREQ=WEEKLY" }))
    );
    assert_eq!(details::conference(&call), None);

    call.location = Some("Room 1".to_owned());
    call.notes =
        Some("Join https://acme.zoom.us/j/123?pwd=x or dial tel:+15551234,,99# today".to_owned());
    assert_eq!(
        details::conference(&call),
        Some(json!({
            "conferenceSolution": { "key": { "type": "zoom" }, "name": "Zoom" },
            "entryPoints": [
                { "entryPointType": "video", "uri": "https://acme.zoom.us/j/123?pwd=x",
                  "label": "acme.zoom.us/j/123?pwd=x" },
                { "entryPointType": "phone", "uri": "tel:+15551234,,99#" },
            ]
        }))
    );

    // Services are tried in order, so Meet in the notes wins over Zoom in the URL.
    call.url = Some("https://acme.zoom.us/j/9".to_owned());
    call.notes = Some("https://meet.google.com/abc-defg-hij".to_owned());
    let found = details::conference(&call).unwrap();
    assert_eq!(found["conferenceSolution"]["name"], "Google Meet");
    let row = device_event(&call).unwrap();
    assert_eq!(json_of(row.conference_data_json), found);
    assert_eq!(
        json_of(row.recurrence_rule_json),
        json!({ "rrule": "FREQ=WEEKLY" })
    );
}
