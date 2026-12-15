//! The Google pull's apply (`google::apply_pull`, `syncGoogleCalendarSourceInner`): a source
//! disconnected or turned off while the list call ran takes nothing (`rereadSyncableSource`),
//! and a cancelled event whose mirror is already archived keeps its archive time and is not
//! sent again (`sync-service.ts:601-605`).

use std::collections::HashMap;

use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::providers::google;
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
        google::apply_pull(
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
