//! A Google calendar the account can only read (#7367): the role Google lists it with is kept in
//! the source's synced `metadata` (`accessRole`, `discoverGoogleCalendarSources`), and its events
//! can be neither edited nor promoted, since Google refuses every write to them. A row with no
//! role, written by an older build or the phone, stays writable.

use std::collections::HashMap;

use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::projection::{self, Editability, RangeInput};
use memry_core::domain::calendar_items::providers::google::{self, GoogleCalendar};
use memry_core::domain::calendar_items::providers::google_discover::discover;
use memry_core::domain::calendar_items::providers::google_incremental::{Listing, apply_listing};
use memry_core::domain::calendar_items::reads;
use memry_core::domain::calendar_items::write::{PromoteRefusal, promote};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::storage::Db;
use rusqlite::Connection;
use serde_json::{Value, json};

use crate::support::{ScratchDb, scratch_data_db};

const NOW: i64 = 1_773_000_000_000;
const EMAIL: &str = "me@example.com";
const HOLIDAYS: &str = "tr.turkish#holiday@group.v.calendar.google.com";

fn calendar(id: &str, role: Option<&str>) -> GoogleCalendar {
    GoogleCalendar {
        id: id.into(),
        title: id.into(),
        timezone: Some("UTC".into()),
        color: None,
        is_primary: id == EMAIL,
        access_role: role.map(str::to_owned),
    }
}

/// The account connected with its own calendar and `others`, each holding one listed event.
fn connected(others: Vec<GoogleCalendar>) -> ScratchDb {
    let db = scratch_data_db("cal-google-access-role");
    let primary = calendar(EMAIL, Some("owner"));
    let ids: Vec<String> = std::iter::once(EMAIL.to_owned())
        .chain(others.iter().map(|c| c.id.clone()))
        .collect();
    db.call_blocking(move |conn| {
        google::connect(conn, EMAIL, None, &primary, &others, "UTC", "desk", NOW)
    })
    .expect("connect");
    for id in ids {
        list(&db, &id);
    }
    db
}

fn list(db: &Db, calendar_id: &str) {
    let calendar_id = calendar_id.to_owned();
    db.call_blocking(move |conn| {
        let event = json!({
            "id": "ev1", "status": "confirmed", "summary": "Holiday",
            "start": {"date": "2026-03-10"}, "end": {"date": "2026-03-11"},
        });
        apply_listing(
            conn,
            &format!("google-calendar:{calendar_id}"),
            false,
            &calendar_id,
            &[event],
            Some("sync-token"),
            Listing::Full,
            &FixedZone(0),
            "UTC",
            &HashMap::new(),
            "desk",
            NOW + 1,
        )
    })
    .expect("listing");
}

fn mirror(calendar_id: &str) -> String {
    format!("calendar_external_event:google-calendar:{calendar_id}:ev1")
}

fn editability(db: &Db, calendar_id: &str) -> Editability {
    let id = mirror(calendar_id);
    let input = RangeInput {
        start_at: "2026-03-09T00:00:00.000Z".into(),
        end_at: "2026-03-12T00:00:00.000Z".into(),
        include_unselected_sources: true,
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
    db.call_blocking(move |conn| projection::range(conn, &FixedZone(0), &input))
        .expect("range")
        .into_iter()
        .find(|item| item.source_id == id)
        .expect("the listed event")
        .editability
}

fn promotable(db: &Db, calendar_id: &str) -> bool {
    let id = mirror(calendar_id);
    db.call_blocking(move |conn| reads::external_event(conn, &id))
        .expect("card")
        .expect("the listed event")
        .is_promotable
}

fn query<T: rusqlite::types::FromSql + Send + 'static>(
    db: &Db,
    sql: &'static str,
    arg: String,
) -> T {
    db.call_blocking(move |conn: &mut Connection| {
        conn.query_row(sql, [arg], |row| row.get(0))
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
    })
    .expect("query")
}

fn metadata(db: &Db, calendar_id: &str) -> Value {
    let text: Option<String> = query(
        db,
        "SELECT metadata FROM calendar_sources WHERE id = ?1",
        format!("google-calendar:{calendar_id}"),
    );
    text.map_or(Value::Null, |t| serde_json::from_str(&t).unwrap())
}

#[test]
fn an_event_of_a_calendar_the_account_only_reads_cannot_be_edited_or_promoted() {
    let busy = "busy@group.calendar.google.com";
    let legacy = "legacy@group.calendar.google.com";
    let db = connected(vec![
        calendar(HOLIDAYS, Some("reader")),
        calendar(busy, Some("freeBusyReader")),
        calendar(legacy, None),
    ]);

    for (calendar_id, writable) in [
        (EMAIL, true),
        (HOLIDAYS, false),
        (busy, false),
        (legacy, true),
    ] {
        let can = editability(&db, calendar_id);
        assert_eq!(can.can_edit_text, writable, "{calendar_id}");
        assert_eq!(can.can_delete, writable, "{calendar_id}");
        assert_eq!(promotable(&db, calendar_id), writable, "{calendar_id}");
    }

    let refused = db
        .call_blocking(|conn| promote(conn, &mirror(HOLIDAYS), "desk", NOW + 2))
        .expect("promote");
    assert_eq!(refused, Err(PromoteRefusal::ReadOnly));
    let events: i64 = query(
        &db,
        "SELECT count(*) FROM calendar_events WHERE ?1 = ?1",
        String::new(),
    );
    assert_eq!(events, 0, "nothing is copied");
}

#[test]
fn the_role_is_recorded_beside_the_sync_token_record_and_follows_google() {
    let db = connected(vec![calendar(HOLIDAYS, Some("reader"))]);
    assert_eq!(
        metadata(&db, HOLIDAYS),
        json!({"accessRole": "reader", "cursorUnproven": true})
    );

    // Shared with write access later: the next calendar list makes its events editable.
    let calendars = vec![calendar(HOLIDAYS, Some("writer"))];
    db.call_blocking(move |conn| discover(conn, EMAIL, &calendars, "UTC", "desk", NOW + 3))
        .expect("discover");
    assert_eq!(
        metadata(&db, HOLIDAYS),
        json!({"accessRole": "writer", "cursorUnproven": true})
    );
    assert!(editability(&db, HOLIDAYS).can_edit_text);

    // A list that names no role leaves the record as it is.
    let calendars = vec![calendar(HOLIDAYS, None)];
    let written = db
        .call_blocking(move |conn| discover(conn, EMAIL, &calendars, "UTC", "desk", NOW + 4))
        .expect("discover");
    assert!(written.is_empty(), "nothing changed: {written:?}");
    assert_eq!(metadata(&db, HOLIDAYS)["accessRole"], json!("writer"));
}
