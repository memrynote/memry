//! Google instances never change a pushed series; CalDAV master edits do (#7731).

use std::collections::HashMap;

use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_provider_sync::CalendarCaldavObject;
use memry_core::api::calendar_records::{CalendarRangeRequest, CalendarZone};
use memry_core::domain::calendar_items::providers::google::Pulled;
use memry_core::domain::calendar_items::providers::google_incremental::Listing;
use memry_core::domain::calendar_items::providers::{self, caldav};
use memry_core::domain::calendar_items::series_write::SeriesScope;
use memry_core::domain::calendar_items::write::EventPatch;
use serde_json::{Value, json};

use crate::calendar_series_provider_push::{
    EMAIL, IST, Provider, WORK, connected, feed_zones, istanbul, plan, push, recurrence,
    series_zones, start, timed_series, utc, vevent,
};

const EXDATE_17: &str = "EXDATE;TZID=Europe/Istanbul:20260317T100000";

fn google_pull(calendar: &VaultCalendar, instances: &Value) -> Pulled {
    calendar
        .google_pull_listed(
            format!("google-calendar:{EMAIL}"),
            EMAIL.into(),
            instances.to_string(),
            None,
            Listing::Incremental,
            true,
            feed_zones(),
        )
        .expect("pull")
}

/// Google's minimal cancelled instance of `g-series`, originally on `day` (March) at 10:00
/// Istanbul, as the desktop client hands it on: Google sends only `id`, `recurringEventId` and
/// `originalStartTime`.
fn cancelled_on(day: u32) -> Value {
    json!({
        "id": format!("g-series_202603{day:02}T070000Z"), "recurringEventId": "g-series",
        "status": "cancelled",
        "originalStartTime": {
            "dateTime": format!("2026-03-{day:02}T10:00:00+03:00"), "timeZone": IST
        },
    })
}

fn instance(status: &str, start: &str, summary: &str) -> Value {
    json!({
        "id": "g-series_20260310T070000Z", "recurringEventId": "g-series",
        "status": status, "summary": summary, "etag": "\"2\"",
        "start": { "dateTime": start, "timeZone": IST },
        "end": { "dateTime": "2026-03-10T13:00:00+03:00", "timeZone": IST },
        "originalStartTime": { "dateTime": "2026-03-10T10:00:00+03:00", "timeZone": IST },
    })
}

fn queued(calendar: &VaultCalendar, id: &str) -> bool {
    calendar
        .push_queue()
        .expect("queue")
        .iter()
        .any(|item| item.source_id == id)
}

/// Every external event in March as the calendar page reads it.
fn external_items(calendar: &VaultCalendar) -> usize {
    let request = CalendarRangeRequest {
        start_at: "2026-03-01T00:00:00.000Z".into(),
        end_at: "2026-04-01T00:00:00.000Z".into(),
        include_unselected_sources: true,
        enabled_property_names: vec![],
        show_notes_by_created: false,
    };
    let zone = CalendarZone {
        identifier: "UTC".into(),
        base_offset_ms: 0,
        transitions: vec![],
    };
    calendar
        .range(request, zone)
        .expect("range")
        .iter()
        .filter(|item| item.source_type == "external_event")
        .count()
}

#[test]
fn a_google_cancelled_instance_leaves_the_series_unchanged() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    push(&calendar, Provider::Google, &id, "g-series");
    let before = calendar.event(id.clone()).expect("read");
    // A deleted occurrence and a rule edited in Google (every Tuesday cancelled) look the same.
    let tuesdays = json!([3, 10, 17, 24, 31].map(cancelled_on));
    let pulled = google_pull(&calendar, &tuesdays);
    assert_eq!(pulled.notes.len(), 5, "{:?}", pulled.notes);
    for note in &pulled.notes {
        assert!(
            note.contains(&id) && note.contains("2026-03-") && note.contains("cancelled"),
            "series, original start and status: {note}"
        );
    }
    assert!(pulled.events.is_empty());
    assert_eq!(calendar.event(id.clone()).expect("read"), before);
    assert!(!queued(&calendar, &id));
    assert!(calendar.external_event_rows().expect("mirrors").is_empty());
    retitle(&calendar, &id);
    assert_eq!(
        recurrence(Provider::Google, &plan(&calendar, Provider::Google, &id)),
        ["RRULE:FREQ=WEEKLY;BYDAY=TU"],
        "no exception goes out: the series is not emptied on either side"
    );
}

#[test]
fn a_series_pushed_all_day_keeps_its_occurrences_when_google_cancels_the_timed_ones() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    push(&calendar, Provider::Google, &id, "g-series");
    let all_day = EventPatch {
        is_all_day: Some(true),
        start_at: Some("2026-03-03T00:00:00.000Z".into()),
        end_at: Some(Some("2026-03-04T00:00:00.000Z".into())),
        ..EventPatch::default()
    };
    calendar
        .update_event_patch(id.clone(), all_day)
        .expect("all day");
    push(&calendar, Provider::Google, &id, "g-series");
    let before = calendar.event(id.clone()).expect("read");
    let pulled = google_pull(&calendar, &json!([3, 10, 17].map(cancelled_on)));
    assert_eq!(pulled.notes.len(), 3, "{:?}", pulled.notes);
    assert_eq!(calendar.event(id.clone()).expect("read"), before);
    assert!(!queued(&calendar, &id));
    retitle(&calendar, &id);
    assert_eq!(
        recurrence(Provider::Google, &plan(&calendar, Provider::Google, &id)),
        ["RRULE:FREQ=WEEKLY;BYDAY=TU"]
    );
}

#[test]
fn old_all_day_cancellations_do_not_change_a_timed_series() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    push(&calendar, Provider::Google, &id, "g-series");
    let before = calendar.event(id.clone()).expect("read");
    let pulled = google_pull(
        &calendar,
        &json!([{
            "id": "g-series_20260310", "recurringEventId": "g-series",
            "status": "cancelled", "originalStartTime": {"date": "2026-03-10"}
        }]),
    );
    assert_eq!(pulled.notes.len(), 1);
    assert!(pulled.notes[0].contains("2026-03-10"));
    assert_eq!(calendar.event(id).expect("read"), before);
}

#[test]
fn a_google_instance_changed_in_google_is_reported_not_applied() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    push(&calendar, Provider::Google, &id, "g-series");
    let before = calendar.event(id.clone()).expect("read");
    let moved = instance("confirmed", "2026-03-10T12:00:00+03:00", "Standup");
    let resized = instance("confirmed", "2026-03-10T10:00:00+03:00", "Standup");
    let pulled = google_pull(&calendar, &json!([moved, resized]));
    assert_eq!(pulled.notes.len(), 2);
    assert!(
        pulled.notes[0].contains("g-series_20260310T070000Z") && pulled.notes[0].contains(&id),
        "{:?}",
        pulled.notes
    );
    assert!(pulled.events.is_empty());
    assert_eq!(calendar.event(id).expect("read"), before);
    assert!(calendar.external_event_rows().expect("mirrors").is_empty());
}

#[test]
fn an_earlier_mirror_of_a_series_instance_is_hidden_then_archived() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    let mut normal = instance("confirmed", "2026-03-10T10:00:00+03:00", "Standup");
    normal["end"]["dateTime"] = json!("2026-03-10T11:00:00+03:00");
    let unchanged = json!([normal]);
    // Before the series is bound, the instance is any Google event: an earlier build's mirror.
    google_pull(&calendar, &unchanged);
    assert_eq!(external_items(&calendar), 1);

    push(&calendar, Provider::Google, &id, "g-series");
    assert_eq!(external_items(&calendar), 0, "the series shows it already");

    assert!(google_pull(&calendar, &unchanged).notes.is_empty());
    let mirrors = calendar.external_event_rows().expect("mirrors");
    assert_eq!(mirrors.len(), 1);
    assert!(mirrors[0].archived_at.is_some(), "the pull archives it");
}

/// The object as the server answers it after another client's edit.
fn caldav_pull(calendar: &VaultCalendar, href: &str, data: String) {
    calendar
        .caldav_apply_pull(
            caldav::calendar_source_id(WORK),
            WORK.into(),
            vec![CalendarCaldavObject {
                href: href.into(),
                etag: Some("\"2\"".into()),
                data,
            }],
            vec![],
            true,
            None,
            feed_zones(),
        )
        .expect("pull");
}

/// `body` with `line` added to its master after the RRULE.
fn with_master_line(body: &str, line: &str) -> String {
    body.replace(
        "RRULE:FREQ=WEEKLY;BYDAY=TU\r\n",
        &format!("RRULE:FREQ=WEEKLY;BYDAY=TU\r\n{line}\r\n"),
    )
}

fn retitle(calendar: &VaultCalendar, id: &str) {
    let patch = EventPatch {
        title: Some("Sync".into()),
        ..EventPatch::default()
    };
    calendar
        .update_event_patch(id.into(), patch)
        .expect("a local edit");
}

#[test]
fn an_occurrence_deleted_in_another_caldav_client_stays_deleted() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Caldav);
    let pushed = push(&calendar, Provider::Caldav, &id, "");
    let body = pushed.body.clone().expect("body");
    assert!(body.contains("RRULE:FREQ=WEEKLY;BYDAY=TU\r\n"));
    caldav_pull(
        &calendar,
        &pushed.href.clone().expect("href"),
        with_master_line(&body, "EXDATE;TZID=Office:20260317T090000").replace(
            "BEGIN:VEVENT",
            "BEGIN:VTIMEZONE\r\nTZID:Office\r\nBEGIN:STANDARD\r\nDTSTART:19700101T000000\r\n\
             TZOFFSETFROM:+0200\r\nTZOFFSETTO:+0200\r\nEND:STANDARD\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT",
        ),
    );
    let series = calendar.event(id.clone()).expect("read").expect("series");
    assert_eq!(series.start_at, "2026-03-03T07:00:00.000Z");

    retitle(&calendar, &id);
    let planned = plan(&calendar, Provider::Caldav, &id);
    assert_eq!(
        recurrence(Provider::Caldav, &planned),
        ["RRULE:FREQ=WEEKLY;BYDAY=TU", EXDATE_17],
        "the next push keeps it out"
    );
}

#[test]
fn a_repeat_changed_or_ended_in_another_caldav_client_comes_back() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Caldav);
    let pushed = push(&calendar, Provider::Caldav, &id, "");
    let href = pushed.href.clone().expect("href");
    let body = pushed.body.clone().expect("body");
    caldav_pull(
        &calendar,
        &href,
        body.replace("BYDAY=TU\r\n", "BYDAY=TU;COUNT=4\r\n"),
    );
    let rule = calendar
        .event(id.clone())
        .expect("read")
        .expect("series")
        .recurrence_rule_json;
    let rule: Value = serde_json::from_str(&rule.expect("a rule")).expect("JSON");
    assert_eq!(rule, json!({ "rrule": "FREQ=WEEKLY;BYDAY=TU;COUNT=4" }));

    let ended: String = body
        .split_inclusive("\r\n")
        .filter(|line| !line.starts_with("RRULE"))
        .collect();
    calendar
        .caldav_apply_pull(
            caldav::calendar_source_id(WORK),
            WORK.into(),
            vec![CalendarCaldavObject {
                href,
                etag: Some("\"3\"".into()),
                data: ended,
            }],
            vec![],
            true,
            None,
            feed_zones(),
        )
        .expect("pull");
    let rule = calendar
        .event(id)
        .expect("read")
        .expect("event")
        .recurrence_rule_json;
    assert_eq!(rule.as_deref(), Some("{}"), "no repeat, as a value");
}

#[test]
fn a_412_merge_keeps_both_sides_exceptions() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Caldav);
    let pushed = push(&calendar, Provider::Caldav, &id, "");
    let href = pushed.href.clone().expect("href");
    calendar
        .delete_occurrence(
            id.clone(),
            "2026-03-10T07:00:00.000Z".into(),
            SeriesScope::This,
            series_zones(),
        )
        .expect("a local delete");
    let server = CalendarCaldavObject {
        href,
        etag: Some("\"2\"".into()),
        data: with_master_line(&pushed.body.clone().expect("body"), EXDATE_17),
    };
    calendar
        .caldav_merge_conflict("event".into(), id.clone(), server.clone(), feed_zones())
        .expect("merge");
    let retry = calendar
        .push_plan(
            "event".into(),
            id,
            vec!["caldav".into()],
            feed_zones(),
            Some(server),
        )
        .expect("the retry");
    assert_eq!(
        recurrence(Provider::Caldav, &retry),
        [
            "RRULE:FREQ=WEEKLY;BYDAY=TU",
            "EXDATE;TZID=Europe/Istanbul:20260310T100000",
            EXDATE_17,
        ]
    );
}

/// The series pushed to CalDAV, then pulled back with the server's override of 10 March.
fn with_remote_override(calendar: &VaultCalendar) -> String {
    let id = timed_series(calendar, Provider::Caldav);
    let pushed = push(calendar, Provider::Caldav, &id, "");
    let body = pushed.body.clone().expect("body");
    let uid = vevent(&body)
        .find_map(|line| line.strip_prefix("UID:"))
        .expect("a UID")
        .to_owned();
    let overridden = body.replace(
        "END:VCALENDAR",
        &format!(
            "BEGIN:VEVENT\r\nUID:{uid}\r\nRECURRENCE-ID;TZID=Europe/Istanbul:20260310T100000\r\n\
             DTSTART;TZID=Europe/Istanbul:20260310T120000\r\n\
             DTEND;TZID=Europe/Istanbul:20260310T130000\r\nSUMMARY:Later\r\nEND:VEVENT\r\nEND:VCALENDAR"
        ),
    );
    caldav_pull(calendar, &pushed.href.clone().expect("href"), overridden);
    id
}

fn caldav_plan(calendar: &VaultCalendar, id: &str) -> (String, usize) {
    let (planned, dropped) = calendar
        .caldav_push_plan(
            "event".into(),
            id.into(),
            vec!["caldav".into()],
            feed_zones(),
            None,
        )
        .expect("the plan");
    (planned.body.expect("a body"), dropped)
}

#[test]
fn an_all_events_move_drops_the_overrides_the_series_no_longer_has() {
    let calendar = connected();
    let id = with_remote_override(&calendar);
    // The 10 March occurrence dragged to Wednesday 11 March: every Tuesday is gone.
    let patch = EventPatch {
        start_at: Some("2026-03-11T08:00:00.000Z".into()),
        end_at: Some(Some("2026-03-11T09:00:00.000Z".into())),
        ..EventPatch::default()
    };
    calendar
        .edit_occurrence(
            id.clone(),
            "2026-03-10T07:00:00.000Z".into(),
            SeriesScope::All,
            patch,
            series_zones(),
        )
        .expect("move all");
    let (body, dropped) = caldav_plan(&calendar, &id);
    assert_eq!(dropped, 1);
    assert!(!body.contains("RECURRENCE-ID"), "{body}");
    assert!(body.contains("RRULE:FREQ=WEEKLY;BYDAY=WE"));
}

#[test]
fn an_override_the_series_still_has_is_kept() {
    let calendar = connected();
    let id = with_remote_override(&calendar);
    retitle(&calendar, &id);
    let (body, dropped) = caldav_plan(&calendar, &id);
    assert_eq!(dropped, 0);
    assert!(body.contains("RECURRENCE-ID;TZID=Europe/Istanbul:20260310T100000"));
}

#[test]
fn no_exdate_goes_out_without_an_rrule() {
    let (device, named) = (utc(), HashMap::from([(IST.to_owned(), istanbul())]));
    let exceptions = json!(["2026-03-10T07:00:00.000Z"]);
    for rule in [
        json!({}),
        json!({ "rrule": null }),
        json!({ "rrule": 7 }),
        json!({ "rrule": " " }),
    ] {
        let lines =
            providers::recurrence_lines(&rule, &exceptions, IST, false, (&device, "UTC"), &named);
        assert_eq!(lines, json!([]), "{rule}: the remote stops repeating");
    }
    let none = providers::recurrence_lines(
        &Value::Null,
        &exceptions,
        IST,
        false,
        (&device, "UTC"),
        &named,
    );
    assert_eq!(
        none,
        Value::Null,
        "never repeated: the remote is left alone"
    );
}

/// The series moved locally from Tuesdays to Wednesdays (the 10 March occurrence to 11 March).
fn move_to_wednesdays(calendar: &VaultCalendar, id: &str) {
    let patch = EventPatch {
        start_at: Some("2026-03-11T07:00:00.000Z".into()),
        end_at: Some(Some("2026-03-11T08:00:00.000Z".into())),
        ..EventPatch::default()
    };
    calendar
        .edit_occurrence(
            id.into(),
            "2026-03-10T07:00:00.000Z".into(),
            SeriesScope::All,
            patch,
            series_zones(),
        )
        .expect("move all");
}

#[test]
fn a_caldav_412_after_a_local_move_does_not_bring_back_old_time_exceptions() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Caldav);
    let pushed = push(&calendar, Provider::Caldav, &id, "");
    move_to_wednesdays(&calendar, &id);
    let server = CalendarCaldavObject {
        href: pushed.href.clone().expect("href"),
        etag: Some("\"2\"".into()),
        data: with_master_line(&pushed.body.clone().expect("body"), EXDATE_17),
    };
    calendar
        .caldav_merge_conflict("event".into(), id.clone(), server.clone(), feed_zones())
        .expect("merge");
    let retry = calendar
        .push_plan(
            "event".into(),
            id,
            vec!["caldav".into()],
            feed_zones(),
            Some(server),
        )
        .expect("the retry");
    assert_eq!(
        recurrence(Provider::Caldav, &retry),
        ["RRULE:FREQ=WEEKLY;BYDAY=WE"]
    );
}

#[test]
fn a_google_412_after_a_local_move_sends_the_moved_series() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    let pushed = push(&calendar, Provider::Google, &id, "g-series");
    move_to_wednesdays(&calendar, &id);
    let mut google: Value = serde_json::from_str(&pushed.body.expect("body")).expect("JSON");
    google["start"]["dateTime"] = json!("2026-03-03T09:00:00.000Z");
    google["end"]["dateTime"] = json!("2026-03-03T10:00:00.000Z");
    google["recurrence"] = json!(["RRULE:FREQ=WEEKLY;BYDAY=TU", EXDATE_17]);
    let merged = calendar
        .google_merge_conflict(
            "event".into(),
            id.clone(),
            google.to_string(),
            None,
            feed_zones(),
        )
        .expect("merge");
    assert!(!merged.keep_remote.contains_key("recurrence"));
    assert_eq!(
        start(Provider::Google, &plan(&calendar, Provider::Google, &id)),
        "2026-03-04T07:00:00.000Z Europe/Istanbul"
    );
    assert_eq!(
        recurrence(Provider::Google, &plan(&calendar, Provider::Google, &id)),
        ["RRULE:FREQ=WEEKLY;BYDAY=WE"]
    );
}

#[test]
fn a_google_412_cannot_restart_a_repeat_ended_locally() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    let pushed = push(&calendar, Provider::Google, &id, "g-series");
    calendar
        .edit_occurrence(
            id.clone(),
            "2026-03-10T07:00:00.000Z".into(),
            SeriesScope::All,
            EventPatch {
                recurrence_rule: Some(json!({})),
                ..EventPatch::default()
            },
            series_zones(),
        )
        .expect("stop repeating");
    let mut google: Value = serde_json::from_str(&pushed.body.expect("body")).expect("JSON");
    google["start"]["dateTime"] = json!("2026-03-03T06:00:00.000Z");
    google["recurrence"] = json!(["RRULE:FREQ=DAILY", EXDATE_17]);
    let merged = calendar
        .google_merge_conflict(
            "event".into(),
            id.clone(),
            google.to_string(),
            None,
            feed_zones(),
        )
        .expect("merge");
    assert!(!merged.keep_remote.contains_key("recurrence"));
    let retry = plan(&calendar, Provider::Google, &id);
    assert_eq!(
        start(Provider::Google, &retry),
        "2026-03-10T07:00:00.000Z Europe/Istanbul"
    );
    let body: Value = serde_json::from_str(&retry.body.expect("body")).expect("JSON");
    assert_eq!(body["recurrence"], json!([]));
}

#[test]
fn a_google_412_takes_a_new_exception_on_an_occurrence_the_series_has() {
    let calendar = connected();
    let id = timed_series(&calendar, Provider::Google);
    let pushed = push(&calendar, Provider::Google, &id, "g-series");
    retitle(&calendar, &id);
    let mut google: Value = serde_json::from_str(&pushed.body.expect("body")).expect("JSON");
    google["recurrence"] = json!(["RRULE:FREQ=WEEKLY;BYDAY=TU", EXDATE_17]);
    calendar
        .google_merge_conflict(
            "event".into(),
            id.clone(),
            google.to_string(),
            None,
            feed_zones(),
        )
        .expect("merge");
    assert_eq!(
        recurrence(Provider::Google, &plan(&calendar, Provider::Google, &id)),
        ["RRULE:FREQ=WEEKLY;BYDAY=TU", EXDATE_17]
    );
}
