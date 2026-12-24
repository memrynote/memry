//! The record of what a Google calendar's sync token has proven
//! (`google_incremental`, desktop `incremental-sync-state.ts`) on the synced
//! source row, against real SQLite with the clock given: a token refused before
//! it ever worked suspends incremental requests for a week and the row goes
//! through `pending`; listings during the week keep no token; the first full
//! listing after it stores one again; a token that worked and then expires
//! suspends nothing; a calendar turned off meanwhile is not written.

use std::collections::HashMap;

use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::providers::google;
use memry_core::domain::calendar_items::providers::google_incremental::{self, Listing, RETRY_MS};
use memry_core::domain::calendar_items::selection::set_source_selection;
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::storage::Db;
use memry_core::storage::repositories::instants::to_iso8601;
use rusqlite::Connection;
use serde_json::{Value, json};

use crate::support::{ScratchDb, scratch_data_db};

const NOW: i64 = 1_773_000_000_000;
const EMAIL: &str = "me@example.com";
const PRIMARY: &str = "google-calendar:me@example.com";

fn connected() -> ScratchDb {
    let db = scratch_data_db("cal-google-incremental");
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
    db
}

fn listed(db: &Db, listing: Listing, next: Option<&'static str>, at: i64) {
    let events = [json!({"id": "ev1", "summary": "Standup",
        "start": {"dateTime": "2026-03-10T09:00:00Z"}, "end": {"dateTime": "2026-03-10T09:30:00Z"}})];
    db.call_blocking(move |conn| {
        google_incremental::apply_listing(
            conn,
            PRIMARY,
            true,
            EMAIL,
            &events,
            next,
            listing,
            &FixedZone(0),
            "UTC",
            &HashMap::new(),
            "phone",
            at,
        )
    })
    .expect("listing");
}

fn refused(db: &Db, at: i64) -> Option<bool> {
    db.call_blocking(move |conn| {
        google_incremental::cursor_refused(conn, PRIMARY, true, "phone", at)
    })
    .expect("refused")
}

/// The row's cursor, status and record (`metadata`), as the next pass reads them.
fn row(db: &Db) -> (Option<String>, String, Value) {
    let (cursor, status, metadata): (Option<String>, String, Option<String>) = db
        .call_blocking(|conn: &mut Connection| {
            conn.query_row(
                "SELECT sync_cursor, sync_status, metadata FROM calendar_sources WHERE id = ?1",
                [PRIMARY],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("row");
    let metadata = metadata.map_or(Value::Null, |m| serde_json::from_str(&m).expect("json"));
    (cursor, status, metadata)
}

#[test]
fn a_token_refused_before_it_ever_worked_suspends_incremental_requests_for_a_week() {
    let db = connected();
    listed(&db, Listing::Full, Some("t1"), NOW + 10);
    assert_eq!(
        row(&db),
        (
            Some("t1".into()),
            "ok".into(),
            json!({"cursorUnproven": true})
        )
    );

    assert_eq!(refused(&db, NOW + 20), Some(true));
    let until = to_iso8601(NOW + 20 + RETRY_MS).expect("instant");
    let record = json!({"incrementalUnsupportedUntil": until});
    assert_eq!(row(&db), (None, "pending".into(), record.clone()));
    assert!(google_incremental::suspended(
        &record,
        NOW + 20 + RETRY_MS - 1
    ));

    listed(&db, Listing::Suspended, Some("t2"), NOW + 30);
    assert_eq!(
        row(&db),
        (None, "ok".into(), record.clone()),
        "a listing while suspended keeps no token and leaves the record"
    );

    assert!(!google_incremental::suspended(&record, NOW + 20 + RETRY_MS));
    listed(&db, Listing::Full, Some("t3"), NOW + 20 + RETRY_MS);
    assert_eq!(
        row(&db),
        (
            Some("t3".into()),
            "ok".into(),
            json!({"cursorUnproven": true})
        ),
        "after the week the token is stored and tried again"
    );
}

#[test]
fn a_token_that_worked_and_then_expires_suspends_nothing() {
    let db = connected();
    listed(&db, Listing::Full, Some("t1"), NOW + 10);
    listed(&db, Listing::Incremental, Some("t2"), NOW + 20);
    assert_eq!(row(&db), (Some("t2".into()), "ok".into(), Value::Null));

    assert_eq!(refused(&db, NOW + 30), Some(false));
    assert_eq!(row(&db), (None, "pending".into(), Value::Null));
}

#[test]
fn a_refusal_on_a_calendar_turned_off_meanwhile_writes_nothing() {
    let db = connected();
    listed(&db, Listing::Full, Some("t1"), NOW + 10);
    db.call_blocking(|conn| set_source_selection(conn, PRIMARY, false, "phone", NOW + 15))
        .expect("selection")
        .expect("a calendar");
    let before = row(&db);

    assert_eq!(refused(&db, NOW + 20), None);
    assert_eq!(row(&db), before);
}

/// `rereadSyncableSource` drops a pull only for a calendar turned off during it: one that was
/// already off (a Retry on it) lands, which clears its error.
#[test]
fn a_listing_of_a_calendar_already_off_lands_and_one_turned_off_meanwhile_does_not() {
    let db = connected();
    db.call_blocking(|conn| set_source_selection(conn, PRIMARY, false, "phone", NOW + 5))
        .expect("selection")
        .expect("a calendar");
    let before = row(&db);
    listed(&db, Listing::Full, Some("t1"), NOW + 10);
    assert_eq!(row(&db), before, "on before the pull, off now: dropped");

    db.call_blocking(move |conn| {
        google_incremental::apply_listing(
            conn,
            PRIMARY,
            false,
            EMAIL,
            &[],
            Some("t2"),
            Listing::Full,
            &FixedZone(0),
            "UTC",
            &HashMap::new(),
            "phone",
            NOW + 20,
        )
    })
    .expect("listing");
    assert_eq!(
        row(&db),
        (
            Some("t2".into()),
            "ok".into(),
            json!({"cursorUnproven": true})
        ),
        "off before the pull: it lands"
    );
}
