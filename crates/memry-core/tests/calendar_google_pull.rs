//! The Google pull's apply (`google::apply_pull`, `syncGoogleCalendarSourceInner`): a source
//! disconnected or turned off while the list call ran takes nothing (`rereadSyncableSource`),
//! and a cancelled event whose mirror is already archived keeps its archive time and is not
//! sent again (`sync-service.ts:601-605`). A reply changed in Google reaches the projection
//! on the next pull (#7282).

use std::collections::HashMap;

use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::projection::{self, RangeInput};
use memry_core::domain::calendar_items::providers::{google, google_incremental};
use memry_core::domain::calendar_items::selection::set_source_selection;
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::storage::Db;
use rusqlite::Connection;
use serde_json::json;

use crate::support::{ScratchDb, scratch_data_db};

const NOW: i64 = 1_773_000_000_000;
const EMAIL: &str = "me@example.com";
const PRIMARY: &str = "google-calendar:me@example.com";

fn open() -> ScratchDb {
    scratch_data_db("cal-google-pull")
}

fn connect(db: &Db) {
    let primary = google::GoogleCalendar {
        id: EMAIL.into(),
        title: "Me".into(),
        timezone: Some("UTC".into()),
        color: None,
        is_primary: true,
        access_role: None,
    };
    db.call_blocking(move |conn| {
        google::connect(conn, EMAIL, None, &primary, &[], "UTC", "phone", NOW)
    })
    .expect("connect");
}

fn pull(db: &Db, status: &'static str, at: i64) -> usize {
    let events = [json!({
        "id": "ev1", "status": status, "summary": "Standup",
        "start": {"dateTime": "2026-03-10T09:00:00Z"}, "end": {"dateTime": "2026-03-10T09:30:00Z"},
    })];
    db.call_blocking(move |conn| {
        google_incremental::apply_pull(
            conn,
            PRIMARY,
            EMAIL,
            &events,
            Some("sync-token"),
            &FixedZone(0),
            "UTC",
            &HashMap::new(),
            "phone",
            at,
        )
    })
    .expect("pull")
    .listed
}

fn query<T: rusqlite::types::FromSql + Send + 'static>(db: &Db, sql: &'static str) -> T {
    db.call_blocking(move |conn: &mut Connection| {
        conn.query_row(sql, [], |row| row.get(0))
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
    })
    .expect("query")
}

fn mirror_archived_at(db: &Db) -> Option<String> {
    query(
        db,
        "SELECT archived_at FROM calendar_external_events WHERE id = 'calendar_external_event:google-calendar:me@example.com:ev1'",
    )
}

fn live_mirrors(db: &Db) -> i64 {
    query(
        db,
        "SELECT count(*) FROM calendar_external_events WHERE deleted_at IS NULL",
    )
}

fn source_cursor(db: &Db) -> Option<String> {
    query(
        db,
        "SELECT sync_cursor FROM calendar_sources WHERE id = 'google-calendar:me@example.com'",
    )
}

#[test]
fn a_google_pull_on_a_source_disconnected_meanwhile_takes_nothing() {
    let db = open();
    connect(&db);
    db.call_blocking(|conn| google::disconnect(conn, EMAIL, "phone", NOW + 5))
        .expect("disconnect");

    assert_eq!(pull(&db, "confirmed", NOW + 10), 0);
    assert_eq!(live_mirrors(&db), 0, "no mirror over the purge");
    assert_eq!(source_cursor(&db), None, "no cursor on the archived source");
}

#[test]
fn a_google_pull_on_a_source_turned_off_meanwhile_takes_nothing() {
    let db = open();
    connect(&db);
    db.call_blocking(|conn| set_source_selection(conn, PRIMARY, false, "phone", NOW + 5))
        .expect("selection")
        .expect("a calendar");

    assert_eq!(pull(&db, "confirmed", NOW + 10), 0);
    assert_eq!(live_mirrors(&db), 0);
    assert_eq!(source_cursor(&db), None);
}

#[test]
fn a_reselected_google_calendar_keeps_private_tags_on_the_same_event() {
    let db = open();
    connect(&db);
    pull(&db, "confirmed", NOW + 1);
    db.call_blocking(|conn| {
        memry_core::domain::calendar_items::facets::set_tags(
            conn,
            &format!("calendar_external_event:{PRIMARY}:ev1"),
            true,
            vec!["team".into()],
            "phone",
            NOW + 2,
        )?;
        for selected in [false, true] {
            set_source_selection(conn, PRIMARY, selected, "phone", NOW + 3)?
                .expect("toggle source");
        }
        Ok(())
    })
    .expect("annotate and reselect");
    pull(&db, "confirmed", NOW + 4);
    assert_eq!(live_mirrors(&db), 1);
    let tag: Option<String> = query(
        &db,
        "SELECT json_extract(payload, '$.tags[0]') FROM sync_items WHERE item_type='calendar_external_event'",
    );
    assert_eq!(tag.as_deref(), Some("team"));
}

#[test]
fn a_google_cancelled_event_already_archived_keeps_its_archive_time_and_is_not_resent() {
    let db = open();
    connect(&db);
    pull(&db, "confirmed", NOW + 10);
    pull(&db, "cancelled", NOW + 20);
    let archived = mirror_archived_at(&db).expect("archived");
    db.call_blocking(|conn| {
        conn.execute("DELETE FROM outbox", [])
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
    })
    .expect("drain");

    pull(&db, "cancelled", NOW + 30);
    assert_eq!(mirror_archived_at(&db), Some(archived));
    let resent: i64 = query(
        &db,
        "SELECT count(*) FROM outbox WHERE item_id = 'calendar_external_event:google-calendar:me@example.com:ev1'",
    );
    assert_eq!(resent, 0, "an unchanged tombstone is not sent again");
}

fn pull_invite(db: &Db, reply: &'static str, etag: &'static str, at: i64) {
    let events = [json!({
        "id": "inv1", "status": "confirmed", "summary": "Invite", "etag": etag,
        "start": {"dateTime": "2026-03-10T11:00:00Z"}, "end": {"dateTime": "2026-03-10T12:00:00Z"},
        "attendees": [
            {"email": "kaan@example.com", "organizer": true, "responseStatus": "accepted"},
            {"email": EMAIL, "self": true, "responseStatus": reply},
        ],
    })];
    db.call_blocking(move |conn| {
        google_incremental::apply_pull(
            conn,
            PRIMARY,
            EMAIL,
            &events,
            None,
            &FixedZone(0),
            "UTC",
            &HashMap::new(),
            "phone",
            at,
        )
    })
    .expect("pull");
}

fn invite_reply(db: &Db) -> Option<String> {
    let input = RangeInput {
        start_at: "2026-03-10T00:00:00.000Z".into(),
        end_at: "2026-03-11T00:00:00.000Z".into(),
        include_unselected_sources: false,
        include_completed_tasks: false,
        include_external: true,
        external_providers: None,
        enabled_property_names: vec![],
        show_notes_by_created: false,
        local_timezone: "UTC".into(),
        include_task_occurrences: false,
        now_ms: NOW,
        event_zones: None,
    };
    let items = db
        .read_blocking(move |conn| projection::range(conn, &FixedZone(0), &input))
        .expect("range");
    let invite = items.into_iter().find(|item| item.title == "Invite");
    invite.expect("the invite").response_status
}

#[test]
fn a_reply_changed_in_google_reaches_the_projection_on_the_next_pull() {
    let db = open();
    connect(&db);

    pull_invite(&db, "needsAction", "\"1\"", NOW + 10);
    assert_eq!(invite_reply(&db).as_deref(), Some("needsAction"));

    pull_invite(&db, "declined", "\"2\"", NOW + 20);
    assert_eq!(invite_reply(&db).as_deref(), Some("declined"));
}
