//! Repeating memrynote events against real SQLite (#7731): the range projection expands a
//! series, and each occurrence edit and delete scope ([`series_write`]) leaves the rows the
//! next projection reads back.

use std::collections::HashMap;

use memry_core::api::calendar_records::{CalendarZone, CalendarZoneTransition};
use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::event_series::ZoneBook;
use memry_core::domain::calendar_items::projection::{self, RangeInput};
use memry_core::domain::calendar_items::series_delete;
use memry_core::domain::calendar_items::series_push;
use memry_core::domain::calendar_items::series_write::{self, SeriesScope};
use memry_core::domain::calendar_items::write::{self, EventPatch, NewEvent};
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{Db, open_data};
use memry_core::sync::apply::apply_inbound;
use rusqlite::Connection;
use serde_json::{Value, json};

const DEVICE: &str = "device-a";
const NOW: i64 = 1_772_000_000_000;
const HOUR: i64 = 3_600_000;
const NY: &str = "America/New_York";

/// New York over 2026: EST, EDT from 8 March 07:00Z, EST from 1 November 06:00Z.
fn new_york() -> CalendarZone {
    CalendarZone {
        identifier: NY.into(),
        base_offset_ms: -5 * HOUR,
        transitions: vec![
            CalendarZoneTransition {
                at_ms: 1_772_953_200_000,
                offset_ms: -4 * HOUR,
            },
            CalendarZoneTransition {
                at_ms: 1_793_512_800_000,
                offset_ms: -5 * HOUR,
            },
        ],
    }
}

fn zones() -> HashMap<String, CalendarZone> {
    HashMap::from([(NY.to_owned(), new_york())])
}

fn db() -> Db {
    let dir = tempfile::Builder::new()
        .prefix("memry-cal-series-")
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn with<T: Send + 'static>(
    db: &Db,
    f: impl FnOnce(&Connection, &ZoneBook<'_>) -> Result<T, StorageError> + Send + 'static,
) -> T {
    db.call_blocking(move |conn| {
        let named = zones();
        let device = new_york();
        let book = ZoneBook {
            named: &named,
            device: &device,
            device_name: NY,
        };
        f(conn, &book)
    })
    .expect("the write")
}

/// Tuesday 2026-03-03 09:00 EST, an hour, on Tuesdays and Thursdays.
fn weekly(db: &Db, rrule: &str) -> String {
    let rrule = rrule.to_owned();
    with(db, move |conn, _| {
        write::create_event(
            conn,
            &NewEvent {
                title: "Standup".into(),
                start_at: "2026-03-03T14:00:00.000Z".into(),
                end_at: Some("2026-03-03T15:00:00.000Z".into()),
                timezone: NY.into(),
                recurrence_rule: Some(json!({ "rrule": rrule })),
                ..NewEvent::default()
            },
            DEVICE,
            NOW,
        )
    })
}

/// `(title, start)` of every event item in March's first two weeks.
fn march(db: &Db) -> Vec<(String, String)> {
    db.call_blocking(|conn| {
        let input = RangeInput {
            start_at: "2026-03-01T05:00:00.000Z".into(),
            end_at: "2026-03-15T04:00:00.000Z".into(),
            include_unselected_sources: false,
            include_completed_tasks: false,
            include_external: true,
            external_providers: None,
            enabled_property_names: vec![],
            show_notes_by_created: false,
            local_timezone: NY.into(),
            include_task_occurrences: false,
            now_ms: NOW,
            event_zones: Some(zones()),
        };
        projection::range(conn, &new_york(), &input)
    })
    .expect("the range")
    .into_iter()
    .filter(|item| item.source_type == "event")
    .map(|item| (item.title, item.start_at))
    .collect()
}

fn starts(db: &Db) -> Vec<String> {
    march(db).into_iter().map(|(_, start)| start).collect()
}

fn row(db: &Db, id: &str) -> Option<serde_json::Map<String, Value>> {
    let id = id.to_owned();
    db.call_blocking(move |conn| write::live_payload(conn, "calendar_event", &id))
        .expect("the row")
}

fn children(db: &Db, series: &str) -> Vec<String> {
    let series = series.to_owned();
    db.call_blocking(move |conn| {
        let mut stmt = conn
            .prepare(
                "SELECT id FROM calendar_events WHERE parent_event_id = ?1 AND deleted_at IS NULL",
            )
            .expect("prepare");
        Ok(stmt
            .query_map([series], |row| row.get(0))
            .expect("query")
            .map(|r| r.expect("row"))
            .collect())
    })
    .expect("children")
}

fn moved(start: &str, end: &str) -> EventPatch {
    EventPatch {
        start_at: Some(start.into()),
        end_at: Some(Some(end.into())),
        ..EventPatch::default()
    }
}

fn edit(db: &Db, series: &str, original: &str, scope: SeriesScope, patch: EventPatch) -> String {
    let (series, original) = (series.to_owned(), original.to_owned());
    with(db, move |conn, book| {
        series_write::edit_occurrence(conn, book, &series, &original, scope, &patch, DEVICE, NOW)
    })
}

fn delete(db: &Db, series: &str, original: &str, scope: SeriesScope) {
    let (series, original) = (series.to_owned(), original.to_owned());
    with(db, move |conn, book| {
        series_delete::delete_occurrence(conn, book, &series, &original, scope, DEVICE, NOW)
    });
}

const WEEK_ONE: [&str; 4] = [
    "2026-03-03T14:00:00.000Z",
    "2026-03-05T14:00:00.000Z",
    "2026-03-10T13:00:00.000Z",
    "2026-03-12T13:00:00.000Z",
];

#[test]
fn a_series_projects_each_occurrence_on_its_wall_clock() {
    let db = db();
    weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    assert_eq!(starts(&db), WEEK_ONE);
}

#[test]
fn this_event_edit_makes_an_override_and_its_delete_keeps_the_occurrence_out() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    let patch = EventPatch {
        title: Some("Moved".into()),
        occurrence_tags: Some(vec!["team".into()]),
        ..moved("2026-03-05T15:00:00.000Z", "2026-03-05T16:00:00.000Z")
    };
    let id = edit(&db, &series, WEEK_ONE[1], SeriesScope::This, patch);
    let override_row = row(&db, &id).expect("the override");
    assert_eq!(override_row["parentEventId"], json!(series));
    assert_eq!(override_row["tags"], json!(["team"]));
    assert!(!row(&db, &series).expect("series").contains_key("tags"));
    assert_eq!(override_row["originalStartTime"], json!(WEEK_ONE[1]));
    assert!(override_row["recurrenceRule"].is_null());
    assert_eq!(
        march(&db)[1],
        ("Moved".to_owned(), "2026-03-05T15:00:00.000Z".to_owned())
    );
    assert_eq!(march(&db).len(), 4);

    // Editing the same occurrence again updates the override, not a second one.
    let again = edit(
        &db,
        &series,
        WEEK_ONE[1],
        SeriesScope::This,
        EventPatch::default(),
    );
    assert_eq!(again, id);

    // Deleting the override row keeps the original occurrence out.
    with(&db, {
        let id = id.clone();
        move |conn, book| series_delete::delete_event(conn, book, &id, DEVICE, NOW)
    });
    assert_eq!(starts(&db), [WEEK_ONE[0], WEEK_ONE[2], WEEK_ONE[3]]);
    assert_eq!(
        row(&db, &series).expect("series")["recurrenceExceptions"],
        json!([WEEK_ONE[1]])
    );
}

#[test]
fn this_event_delete_adds_an_exception() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    delete(&db, &series, WEEK_ONE[2], SeriesScope::This);
    assert_eq!(starts(&db), [WEEK_ONE[0], WEEK_ONE[1], WEEK_ONE[3]]);
    assert_eq!(
        row(&db, &series).expect("series")["recurrenceExceptions"],
        json!([WEEK_ONE[2]])
    );
}

#[test]
fn this_and_following_move_splits_the_series() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    let early = edit(
        &db,
        &series,
        WEEK_ONE[0],
        SeriesScope::This,
        EventPatch {
            title: Some("Early".into()),
            ..EventPatch::default()
        },
    );
    let late = edit(
        &db,
        &series,
        WEEK_ONE[3],
        SeriesScope::This,
        EventPatch {
            title: Some("Late".into()),
            ..EventPatch::default()
        },
    );
    delete(&db, &series, "2026-03-17T13:00:00.000Z", SeriesScope::This);
    // The Tuesday 10 March occurrence moves to Wednesday 11 March, 11:00 EDT.
    let following = edit(
        &db,
        &series,
        WEEK_ONE[2],
        SeriesScope::Following,
        moved("2026-03-11T15:00:00.000Z", "2026-03-11T16:00:00.000Z"),
    );
    assert_ne!(following, series);
    let old = row(&db, &series).expect("series");
    assert_eq!(
        old["recurrenceRule"],
        json!({ "rrule": "FREQ=WEEKLY;BYDAY=TU,TH;UNTIL=20260310T125959Z" })
    );
    assert_eq!(old["recurrenceExceptions"], json!([]));
    let new = row(&db, &following).expect("new series");
    assert_eq!(new["startAt"], json!("2026-03-11T15:00:00.000Z"));
    assert_eq!(new["endAt"], json!("2026-03-11T16:00:00.000Z"));
    assert_eq!(
        new["recurrenceRule"],
        json!({ "rrule": "FREQ=WEEKLY;BYDAY=WE,FR" })
    );
    // The exception after the split moved with the series, onto the new weekday.
    assert_eq!(
        new["recurrenceExceptions"],
        json!(["2026-03-18T15:00:00.000Z"])
    );
    // The override before the split stays; the one after it is gone.
    assert!(row(&db, &early).is_some());
    assert!(row(&db, &late).is_none());
    assert_eq!(
        starts(&db),
        [
            WEEK_ONE[0],
            WEEK_ONE[1],
            "2026-03-11T15:00:00.000Z",
            "2026-03-13T15:00:00.000Z",
        ]
    );
}

#[test]
fn this_and_following_divides_count() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=4");
    let following = edit(
        &db,
        &series,
        WEEK_ONE[2],
        SeriesScope::Following,
        EventPatch {
            title: Some("Renamed".into()),
            ..EventPatch::default()
        },
    );
    assert_eq!(
        row(&db, &series).expect("series")["recurrenceRule"],
        json!({ "rrule": "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=2" })
    );
    assert_eq!(
        row(&db, &following).expect("new")["recurrenceRule"],
        json!({ "rrule": "FREQ=WEEKLY;BYDAY=TU,TH;COUNT=2" })
    );
    let titles: Vec<String> = march(&db).into_iter().map(|(t, _)| t).collect();
    assert_eq!(titles, ["Standup", "Standup", "Renamed", "Renamed"]);
}

#[test]
fn all_events_move_shifts_the_series_its_weekdays_and_exceptions() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    delete(&db, &series, WEEK_ONE[3], SeriesScope::This);
    let pinned = edit(
        &db,
        &series,
        WEEK_ONE[1],
        SeriesScope::This,
        EventPatch {
            title: Some("Pinned".into()),
            ..EventPatch::default()
        },
    );
    // Thursday 5 March 09:00 dragged to Friday 6 March 10:00: every occurrence a day later,
    // an hour later.
    let id = edit(
        &db,
        &series,
        WEEK_ONE[1],
        SeriesScope::All,
        moved("2026-03-06T15:00:00.000Z", "2026-03-06T16:00:00.000Z"),
    );
    assert_eq!(id, series);
    let stored = row(&db, &series).expect("series");
    assert_eq!(stored["startAt"], json!("2026-03-04T15:00:00.000Z"));
    assert_eq!(stored["endAt"], json!("2026-03-04T16:00:00.000Z"));
    assert_eq!(
        stored["recurrenceRule"],
        json!({ "rrule": "FREQ=WEEKLY;BYDAY=WE,FR" })
    );
    assert_eq!(
        stored["recurrenceExceptions"],
        json!(["2026-03-13T14:00:00.000Z"])
    );
    assert_eq!(
        row(&db, &pinned).expect("override")["originalStartTime"],
        json!("2026-03-06T15:00:00.000Z")
    );
    assert_eq!(
        march(&db),
        [
            ("Standup".to_owned(), "2026-03-04T15:00:00.000Z".to_owned()),
            ("Pinned".to_owned(), "2026-03-05T14:00:00.000Z".to_owned()),
            ("Standup".to_owned(), "2026-03-11T14:00:00.000Z".to_owned()),
        ]
    );
}

#[test]
fn delete_following_ends_the_series_and_delete_all_removes_it() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    let late = edit(
        &db,
        &series,
        WEEK_ONE[3],
        SeriesScope::This,
        EventPatch::default(),
    );
    delete(&db, &series, WEEK_ONE[2], SeriesScope::Following);
    assert_eq!(starts(&db), [WEEK_ONE[0], WEEK_ONE[1]]);
    assert!(row(&db, &late).is_none());

    let early = edit(
        &db,
        &series,
        WEEK_ONE[1],
        SeriesScope::This,
        EventPatch::default(),
    );
    delete(&db, &series, WEEK_ONE[1], SeriesScope::All);
    assert!(row(&db, &series).is_none());
    assert!(row(&db, &early).is_none());
    assert!(children(&db, &series).is_empty());
    assert!(starts(&db).is_empty());
}

#[test]
fn following_at_the_first_occurrence_edits_all() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    let id = edit(
        &db,
        &series,
        WEEK_ONE[0],
        SeriesScope::Following,
        EventPatch {
            title: Some("All of them".into()),
            ..EventPatch::default()
        },
    );
    assert_eq!(id, series);
    assert!(march(&db).iter().all(|(title, _)| title == "All of them"));
}

#[test]
fn an_all_day_series_repeats_by_date() {
    let db = db();
    with(&db, |conn, _| {
        write::create_event(
            conn,
            &NewEvent {
                title: "Bins".into(),
                start_at: "2026-03-02T05:00:00.000Z".into(),
                end_at: Some("2026-03-02T05:00:00.000Z".into()),
                timezone: NY.into(),
                is_all_day: true,
                recurrence_rule: Some(json!({ "rrule": "FREQ=WEEKLY" })),
                ..NewEvent::default()
            },
            DEVICE,
            NOW,
        )
    });
    assert_eq!(
        starts(&db),
        ["2026-03-02T05:00:00.000Z", "2026-03-09T04:00:00.000Z"]
    );
}

#[test]
fn only_an_override_stays_out_of_provider_calendars() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    let id = series.clone();
    let override_id = with(&db, move |conn, book| {
        let patch = EventPatch {
            title: Some("Moved".into()),
            ..EventPatch::default()
        };
        series_write::edit_occurrence(
            conn,
            book,
            &id,
            "2026-03-05T14:00:00.000Z",
            SeriesScope::This,
            &patch,
            DEVICE,
            NOW,
        )
    });
    let (series_local, override_local) = db
        .call_blocking(move |conn| {
            Ok((
                series_push::stays_local(conn, &series)?,
                series_push::stays_local(conn, &override_id)?,
            ))
        })
        .expect("the checks");
    assert!(!series_local, "a series pushes as one event with its rule");
    assert!(override_local, "no writer sends an override");
}

#[test]
fn an_unreadable_rule_is_refused() {
    let db = db();
    let refused = db.call_blocking(|conn| {
        write::create_event(
            conn,
            &NewEvent {
                title: "Broken".into(),
                start_at: "2026-03-03T14:00:00.000Z".into(),
                timezone: NY.into(),
                recurrence_rule: Some(json!({ "rrule": "RRULE:FREQ=WEEKLY" })),
                ..NewEvent::default()
            },
            DEVICE,
            NOW,
        )
    });
    assert!(matches!(refused, Err(StorageError::Invalid { .. })));
}

#[test]
fn ending_a_repeat_writes_values_a_peer_applies() {
    let device_a = db();
    let peer = db();
    let peer_concurrent = db();
    let series = weekly(&device_a, "FREQ=WEEKLY;BYDAY=TU,TH");
    delete(&device_a, &series, WEEK_ONE[1], SeriesScope::This);
    let sync_to = |src: &Db, dst: &Db, id: &str, cursor: i64| {
        let id_read = id.to_owned();
        let payload_json = src
            .call_blocking(move |conn| sync_items::push_payload(conn, "calendar_event", &id_read))
            .expect("read push payload")
            .expect("payload exists");
        let record = InboundRecord {
            item_type: "calendar_event".into(),
            item_id: id.to_owned(),
            payload_json,
            server_cursor: Some(cursor),
            signer_device_id: Some(DEVICE.into()),
            updated_at: NOW + cursor,
            deleted_at: None,
        };
        dst.call_blocking(move |conn| apply_inbound(conn, &record, NOW + cursor))
            .expect("apply inbound");
    };
    sync_to(&device_a, &peer, &series, 1);
    sync_to(&device_a, &peer_concurrent, &series, 1);
    assert_eq!(starts(&peer), [WEEK_ONE[0], WEEK_ONE[2], WEEK_ONE[3]]);

    // Concurrent edit on a second peer exercises per-field merge_event as well as wholesale apply.
    let concurrent_id = series.clone();
    with(&peer_concurrent, move |conn, _| {
        write::update_event(
            conn,
            &concurrent_id,
            &EventPatch {
                title: Some("Renamed on peer".into()),
                ..EventPatch::default()
            },
            "device-b",
            NOW + 2,
        )
    });

    let id = series.clone();
    with(&device_a, move |conn, _| {
        let patch = EventPatch {
            recurrence_rule: Some(json!({})),
            ..EventPatch::default()
        };
        write::update_event(conn, &id, &patch, DEVICE, NOW + 3)
    });
    // A synced `null` keeps the peer's value (§13.7.17): both fields go out as values.
    sync_to(&device_a, &peer, &series, 4);
    sync_to(&device_a, &peer_concurrent, &series, 4);
    for target in [&device_a, &peer, &peer_concurrent] {
        let ended = row(target, &series).expect("series");
        assert_eq!(ended["recurrenceRule"], json!({}));
        assert_eq!(ended["recurrenceExceptions"], json!([]));
        assert_eq!(starts(target), [WEEK_ONE[0]]);
    }
    assert_eq!(
        row(&peer_concurrent, &series).expect("series")["title"],
        json!("Renamed on peer")
    );
}

#[test]
fn a_rule_without_a_string_rrule_does_not_repeat() {
    for rule in [json!({}), json!({ "rrule": null }), json!({ "rrule": 7 })] {
        let db = db();
        let id = with(&db, move |conn, _| {
            write::create_event(
                conn,
                &NewEvent {
                    title: "Once".into(),
                    start_at: "2026-03-03T14:00:00.000Z".into(),
                    end_at: Some("2026-03-03T15:00:00.000Z".into()),
                    timezone: NY.into(),
                    recurrence_rule: Some(rule),
                    ..NewEvent::default()
                },
                DEVICE,
                NOW,
            )
        });
        assert_eq!(starts(&db), [WEEK_ONE[0]], "shown once");
        let series = db
            .call_blocking(move |conn| series_push::is_series(conn, &id))
            .expect("the check");
        assert!(!series);
    }
}

#[test]
fn all_events_with_the_repeat_off_keeps_the_edited_times() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    edit(
        &db,
        &series,
        WEEK_ONE[1],
        SeriesScope::This,
        EventPatch {
            title: Some("Moved".into()),
            ..EventPatch::default()
        },
    );
    // Thursday 12 March's occurrence, "Does not repeat", now 11:00-12:30 that day.
    let patch = EventPatch {
        recurrence_rule: Some(json!({})),
        ..moved("2026-03-12T15:00:00.000Z", "2026-03-12T16:30:00.000Z")
    };
    let id = edit(&db, &series, WEEK_ONE[3], SeriesScope::All, patch);
    assert_eq!(id, series);
    let single = row(&db, &series).expect("the event");
    assert_eq!(single["startAt"], json!("2026-03-12T15:00:00.000Z"));
    assert_eq!(single["endAt"], json!("2026-03-12T16:30:00.000Z"));
    assert_eq!(single["recurrenceRule"], json!({}));
    assert_eq!(single["recurrenceExceptions"], json!([]));
    assert!(children(&db, &series).is_empty(), "no override is left");
    assert_eq!(starts(&db), ["2026-03-12T15:00:00.000Z"]);
}

#[test]
fn does_not_repeat_as_all_events_lands_on_the_edited_occurrence_without_a_time_change() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    let patch = EventPatch {
        recurrence_rule: Some(json!({})),
        ..EventPatch::default()
    };
    edit(&db, &series, WEEK_ONE[3], SeriesScope::All, patch);
    let single = row(&db, &series).expect("the event");
    assert_eq!(single["startAt"], json!(WEEK_ONE[3]));
    assert_eq!(single["endAt"], json!("2026-03-12T14:00:00.000Z"));
    assert_eq!(starts(&db), [WEEK_ONE[3]]);
}

#[test]
fn does_not_repeat_as_this_and_following_drops_the_exceptions() {
    let db = db();
    let series = weekly(&db, "FREQ=WEEKLY;BYDAY=TU,TH");
    delete(&db, &series, WEEK_ONE[3], SeriesScope::This);
    let patch = EventPatch {
        recurrence_rule: Some(json!({})),
        ..EventPatch::default()
    };
    let single = edit(&db, &series, WEEK_ONE[2], SeriesScope::Following, patch);
    assert_ne!(single, series);
    let row = row(&db, &single).expect("the single event");
    assert_eq!(row["startAt"], json!(WEEK_ONE[2]));
    assert_eq!(row["recurrenceRule"], json!({}));
    assert_eq!(
        row["recurrenceExceptions"],
        json!([]),
        "a later exception does not ride along"
    );
    assert_eq!(starts(&db), [WEEK_ONE[0], WEEK_ONE[1], WEEK_ONE[2]]);
}
