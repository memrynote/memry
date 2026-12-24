//! The `note_date` reminders a note's date pills arm, against real SQLite. Desktop is the
//! reference: `syncNoteDateReminders` (`apps/desktop/src/main/notes/note-date-reminders.ts`) and
//! `computeRemindAt` (`packages/shared/src/date-mention.ts`), pinned by
//! `note-date-reminders.test.ts` and `date-mention.test.ts`.

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD_NO_PAD;
use memry_core::domain::reminders::note_dates::{self, LocalZone, Synced, note_date_reminder_id};
use memry_core::domain::reminders::{self, Reminder, ReminderUpdate};
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_core::storage::{Db, open_data};
use memry_core::sync::apply::apply_inbound;
use rusqlite::Connection;
use serde_json::json;

const DEVICE: &str = "device-a";
const NOTE: &str = "note_1";
const DAY_MS: i64 = 86_400_000;
const HOUR_MS: i64 = 3_600_000;

/// A zone a fixed number of hours east of UTC (Istanbul is 3).
struct East(i64);

impl LocalZone for East {
    fn nine_am(&self, instant_ms: i64, days_before: u32) -> Option<i64> {
        let offset = self.0 * HOUR_MS;
        let day = (instant_ms + offset).div_euclid(DAY_MS) - i64::from(days_before);
        Some(day * DAY_MS + 9 * HOUR_MS - offset)
    }
}

const ZONE: East = East(3);

fn ms(iso: &str) -> i64 {
    instants::to_epoch_ms(iso).expect("an ISO instant")
}

fn now() -> i64 {
    ms("2026-06-01T00:00:00Z")
}

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-note-dates-{label}-"))
        .tempdir()
        .expect("the scratch directory")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

/// `serializeDateMentionToken`: base64 over `,` and `;` in place of `+` and `/`, unpadded.
fn pill(anchor: &str, date_iso: &str, has_time: bool, remind: &str) -> String {
    let data = json!({
        "anchorId": anchor,
        "dateISO": date_iso,
        "hasTime": has_time,
        "dateFormat": "relative",
        "remind": remind,
        "timeFormat": "system",
    });
    let encoded = STANDARD_NO_PAD
        .encode(data.to_string())
        .replace('+', ",")
        .replace('/', ";");
    format!("((date:{encoded}))")
}

fn sync(db: &Db, note_id: &str, markdown: &str, now_ms: i64) -> Synced {
    let [synced] = sync_all(db, &[(note_id, markdown)], now_ms)
        .try_into()
        .expect("one note");
    synced
}

fn sync_all(db: &Db, notes: &[(&str, &str)], now_ms: i64) -> Vec<Synced> {
    db.call_blocking(|conn| note_dates::sync(conn, notes, &ZONE, DEVICE, now_ms))
        .expect("sync")
        .into_iter()
        .map(|synced| synced.expect("a note synced"))
        .collect()
}

fn rows(db: &Db, note_id: &str) -> Vec<Reminder> {
    db.read_blocking(|conn| reminders::for_target(conn, "note_date", note_id, false))
        .expect("rows")
}

/// The stored payload and the queued ops of reminder `id`.
fn stored(db: &Db, id: &str) -> (Option<String>, Vec<String>) {
    db.read_blocking(|conn: &Connection| {
        let payload = conn
            .query_row(
                "SELECT payload FROM sync_items WHERE item_type = 'reminder' AND item_id = ?1",
                [id],
                |row| row.get(0),
            )
            .ok();
        let mut statement = conn
            .prepare("SELECT op FROM outbox WHERE item_type = 'reminder' AND item_id = ?1")
            .expect("prepare");
        let ops = statement
            .query_map([id], |row| row.get(0))
            .expect("query")
            .collect::<Result<_, _>>()
            .expect("ops");
        Ok((payload, ops))
    })
    .expect("stored")
}

#[test]
fn a_reminding_pill_creates_its_reminder_once_under_the_deterministic_id() {
    let db = open("create");
    let body = format!(
        "due {}",
        pill("dm_1", "2026-06-20T09:00:00.000Z", true, "1h")
    );
    let id = note_date_reminder_id(NOTE, "dm_1");
    assert_eq!(id, "rem_nd_note_1_dm_1");

    assert_eq!(sync(&db, NOTE, &body, now()).created, vec![id.clone()]);
    let [row] = rows(&db, NOTE).try_into().expect("one row");
    assert_eq!(
        (
            row.id.as_str(),
            row.anchor_id.as_deref(),
            row.status.as_str()
        ),
        (id.as_str(), Some("dm_1"), "pending")
    );
    assert_eq!(row.remind_at, "2026-06-20T08:00:00.000Z");

    // A run over the same text, on any later write of the note, writes and queues nothing.
    let before = stored(&db, &id);
    assert_eq!(sync(&db, NOTE, &body, now() + 1), Synced::default());
    assert_eq!(stored(&db, &id), before);
}

#[test]
fn the_fire_time_is_desktops_compute_remind_at_in_the_local_zone() {
    let db = open("compute");
    // Midnight of 20 June in UTC+3, as the pill of a day with no time writes it.
    let day = "2026-06-19T21:00:00.000Z";
    let body = [
        pill("at", day, false, "at"),
        pill("half", day, false, "30m"),
        pill("day", day, false, "1d"),
        pill("week", day, false, "1w"),
        pill("timed", "2026-06-20T14:00:00.000Z", true, "2h"),
        pill("none", day, false, "none"),
    ]
    .join(" ");
    sync(&db, NOTE, &body, now());
    let mut fires: Vec<(String, String)> = rows(&db, NOTE)
        .into_iter()
        .map(|row| (row.anchor_id.unwrap_or_default(), row.remind_at))
        .collect();
    fires.sort();
    let expected = [
        ("at", "2026-06-20T06:00:00.000Z"),
        ("day", "2026-06-19T06:00:00.000Z"),
        ("half", "2026-06-20T05:30:00.000Z"),
        ("timed", "2026-06-20T12:00:00.000Z"),
        ("week", "2026-06-13T06:00:00.000Z"),
    ];
    let expected: Vec<(String, String)> = expected
        .iter()
        .map(|(a, b)| ((*a).to_owned(), (*b).to_owned()))
        .collect();
    assert_eq!(fires, expected);
}

#[test]
fn a_moved_pill_moves_its_reminder_and_an_unmoved_one_keeps_its_dismissal() {
    let db = open("move");
    let id = note_date_reminder_id(NOTE, "dm_1");
    sync(
        &db,
        NOTE,
        &pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at"),
        now(),
    );
    db.call_blocking(|conn| reminders::dismiss(conn, &id, DEVICE, now()).map(|_| ()))
        .expect("dismiss");

    // Text around the pill changed: the dismissed reminder stays dismissed.
    let same = format!(
        "edited {}",
        pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at")
    );
    assert_eq!(sync(&db, NOTE, &same, now()), Synced::default());
    assert_eq!(rows(&db, NOTE)[0].status, "dismissed");

    // The pill moved a day: the reminder fires at the new time, pending again.
    let moved = pill("dm_1", "2026-06-21T09:00:00.000Z", true, "at");
    assert_eq!(sync(&db, NOTE, &moved, now()).moved, vec![id.clone()]);
    let [row] = rows(&db, NOTE).try_into().expect("one row");
    assert_eq!(
        (row.remind_at.as_str(), row.status.as_str()),
        ("2026-06-21T09:00:00.000Z", "pending")
    );
}

#[test]
fn a_removed_pill_deletes_its_reminder_and_putting_it_back_rearms_the_same_id() {
    let db = open("delete");
    let id = note_date_reminder_id(NOTE, "dm_1");
    let body = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "5m");
    sync(&db, NOTE, &body, now());

    assert_eq!(
        sync(&db, NOTE, "no dates here", now()).deleted,
        vec![id.clone()]
    );
    assert!(rows(&db, NOTE).is_empty());
    assert!(stored(&db, &id).1.contains(&"delete".to_owned()));

    // An undo puts the pill back: the id is written over its own tombstone.
    assert_eq!(sync(&db, NOTE, &body, now() + 1).created, vec![id.clone()]);
    assert_eq!(rows(&db, NOTE)[0].remind_at, "2026-06-20T08:55:00.000Z");

    // `remind: none` on the same anchor wants no reminder either.
    let quiet = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "none");
    assert_eq!(sync(&db, NOTE, &quiet, now() + 2).deleted, vec![id]);
}

#[test]
fn a_past_fire_time_arms_nothing_and_an_unreadable_date_keeps_its_row() {
    let db = open("past");
    let past = pill("old", "2026-05-01T09:00:00.000Z", true, "at");
    assert_eq!(sync(&db, NOTE, &past, now()), Synced::default());
    assert!(rows(&db, NOTE).is_empty());

    // Armed while the time was ahead; once it passed, a later read neither moves nor deletes it.
    let body = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at");
    sync(&db, NOTE, &body, now());
    assert_eq!(
        sync(&db, NOTE, &body, ms("2026-06-21T00:00:00Z")),
        Synced::default()
    );
    assert_eq!(rows(&db, NOTE).len(), 1);

    // Its date no longer reads: the row stays as it was.
    let unreadable = pill("dm_1", "next tuesday", true, "at");
    assert_eq!(sync(&db, NOTE, &unreadable, now()), Synced::default());
    assert_eq!(rows(&db, NOTE)[0].remind_at, "2026-06-20T09:00:00.000Z");
}

/// Desktop's `updateReminder` moves a row with no future check
/// (`packages/app-core/src/reminders.ts:174-186`): a row left at its old time would fire for a
/// date the note no longer holds.
#[test]
fn a_pill_moved_into_the_past_moves_its_reminder_off_the_old_time() {
    let db = open("past-move");
    let id = note_date_reminder_id(NOTE, "dm_1");
    let ahead = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at");
    sync(&db, NOTE, &ahead, now());
    db.call_blocking(|conn| reminders::dismiss(conn, &id, DEVICE, now()).map(|_| ()))
        .expect("dismiss");

    let past = pill("dm_1", "2026-05-01T09:00:00.000Z", true, "at");
    assert_eq!(sync(&db, NOTE, &past, now()).moved, vec![id]);
    let [row] = rows(&db, NOTE).try_into().expect("one row");
    assert_eq!(
        (row.remind_at.as_str(), row.status.as_str()),
        ("2026-05-01T09:00:00.000Z", "pending")
    );
    assert_eq!(sync(&db, NOTE, &past, now() + 1), Synced::default());
}

/// A row whose old and new times have both passed has fired. A zone change, an edit or a reindex
/// that derives another past time must not arm it to ring again.
#[test]
fn a_fired_pill_whose_new_time_is_also_past_stays_as_it_is() {
    let db = open("past-to-past");
    let id = note_date_reminder_id(NOTE, "dm_1");
    let first = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at");
    sync(&db, NOTE, &first, now());
    let later = ms("2026-07-01T00:00:00Z");
    db.call_blocking(|conn| reminders::dismiss(conn, &id, DEVICE, later).map(|_| ()))
        .expect("dismiss");

    let elsewhere = pill("dm_1", "2026-06-15T09:00:00.000Z", true, "at");
    assert_eq!(sync(&db, NOTE, &elsewhere, later + 1), Synced::default());
    let [row] = rows(&db, NOTE).try_into().expect("one row");
    assert_eq!(
        (row.remind_at.as_str(), row.status.as_str()),
        ("2026-06-20T09:00:00.000Z", "dismissed")
    );
}

/// One call syncs a batch of notes from one read of the rows; each note is matched against its
/// own rows only.
#[test]
fn a_batch_syncs_each_note_against_its_own_rows() {
    let db = open("batch");
    let (one, two) = (
        note_date_reminder_id(NOTE, "dm_1"),
        note_date_reminder_id("note_2", "dm_1"),
    );
    let first = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at");
    let second = pill("dm_1", "2026-06-21T09:00:00.000Z", true, "at");
    let created: Vec<Vec<String>> = sync_all(
        &db,
        &[(NOTE, first.as_str()), ("note_2", second.as_str())],
        now(),
    )
    .into_iter()
    .map(|synced| synced.created)
    .collect();
    assert_eq!(created, vec![vec![one], vec![two.clone()]]);
    assert_eq!(
        sync_all(
            &db,
            &[(NOTE, first.as_str()), ("note_2", second.as_str())],
            now() + 1
        ),
        vec![Synced::default(); 2]
    );

    let moved = pill("dm_1", "2026-06-22T09:00:00.000Z", true, "at");
    let moved_only_two = Synced {
        moved: vec![two],
        ..Synced::default()
    };
    assert_eq!(
        sync_all(
            &db,
            &[(NOTE, first.as_str()), ("note_2", moved.as_str())],
            now() + 2
        ),
        vec![Synced::default(), moved_only_two]
    );
    assert_eq!(rows(&db, NOTE)[0].remind_at, "2026-06-20T09:00:00.000Z");
}

/// Desktop pushes an anchored `note_date` row without `remindAt`, which it keeps on the device
/// (`packages/sync-client/src/reminder-outbound.ts:63`). Re-arming that row as a moved pill would
/// undo the dismissal it carries on every device.
#[test]
fn a_desktop_peers_row_without_its_fire_time_is_filled_and_keeps_its_dismissal() {
    let db = open("peer");
    let id = note_date_reminder_id(NOTE, "dm_1");
    let payload = json!({
        "targetType": "note_date",
        "targetId": NOTE,
        "anchorId": "dm_1",
        "status": "dismissed",
        "dismissedAt": "2026-05-31T10:00:00.000Z",
        "clock": {"desktop": 2},
    });
    let record = InboundRecord {
        item_type: "reminder".to_owned(),
        item_id: id.clone(),
        payload_json: payload.to_string(),
        server_cursor: Some(1),
        signer_device_id: Some("desktop".to_owned()),
        updated_at: now(),
        deleted_at: None,
    };
    db.call_blocking(move |conn| apply_inbound(conn, &record, now()).map(|_| ()))
        .expect("the peer's row arrives");

    let body = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at");
    assert_eq!(sync(&db, NOTE, &body, now()).filled, vec![id]);
    let [row] = rows(&db, NOTE).try_into().expect("one row");
    assert_eq!(
        (row.remind_at.as_str(), row.status.as_str()),
        ("2026-06-20T09:00:00.000Z", "dismissed")
    );
    assert_eq!(sync(&db, NOTE, &body, now() + 1), Synced::default());
}

#[test]
fn a_journal_day_arms_no_reminder() {
    let db = open("journal");
    let body = pill("dm_1", "2026-06-20T09:00:00.000Z", true, "at");
    assert_eq!(sync(&db, "j2026-06-20", &body, now()), Synced::default());
    assert!(rows(&db, "j2026-06-20").is_empty());
}

/// A zone five hours west of UTC, so its 09:00 is another instant than [`ZONE`]'s.
const WEST: East = East(-5);

/// Midnight of 20 June in [`ZONE`]: a day pill whose `at` reminder fires at 09:00 local.
const DAY_PILL: &str = "2026-06-19T21:00:00.000Z";
const FIRE_EAST: &str = "2026-06-20T06:00:00.000Z";
const FIRE_WEST: &str = "2026-06-19T14:00:00.000Z";

fn sync_in(db: &Db, zone: &'static East, device: &'static str, body: &str, now_ms: i64) -> Synced {
    let notes = [(NOTE, body)];
    let [synced] = db
        .call_blocking(|conn| note_dates::sync(conn, &notes, zone, device, now_ms))
        .expect("sync")
        .try_into()
        .expect("one note");
    synced.expect("the note synced")
}

fn arrive(db: &Db, id: &str, payload: String, signer: &str) -> ApplyOutcome {
    let record = InboundRecord {
        item_type: "reminder".to_owned(),
        item_id: id.to_owned(),
        payload_json: payload,
        server_cursor: Some(1),
        signer_device_id: Some(signer.to_owned()),
        updated_at: now(),
        deleted_at: None,
    };
    db.call_blocking(move |conn| apply_inbound(conn, &record, now()))
        .expect("apply")
}

/// What a push of reminder `id` from `from` carries, applied on `to` through the pull's apply.
fn hand(from: &Db, to: &Db, id: &str, signer: &str) -> serde_json::Value {
    let payload = from
        .read_blocking(|conn| sync_items::push_payload(conn, "reminder", id))
        .expect("read")
        .expect("a stored payload");
    assert_eq!(
        arrive(to, id, payload.clone(), signer),
        ApplyOutcome::Applied
    );
    serde_json::from_str(&payload).expect("a JSON payload")
}

fn fire_and_status(db: &Db) -> (String, String) {
    let [row] = rows(db, NOTE).try_into().expect("one row");
    (row.remind_at, row.status)
}

/// Desktop keeps an anchored `note_date` row's `remindAt` on each device
/// (`packages/sync-client/src/reminder-outbound.ts:63`, `reminder-handler.ts:59-82`): two devices
/// in different zones each fire at their own 09:00, and an edit on one neither moves the other's
/// time nor undoes its dismissal.
#[test]
fn devices_in_two_zones_keep_their_own_fire_time_and_dismissal_across_an_edit() {
    let (east, west) = (open("zone-east"), open("zone-west"));
    let id = note_date_reminder_id(NOTE, "dm_1");
    let body = pill("dm_1", DAY_PILL, false, "at");

    assert_eq!(
        sync_in(&east, &ZONE, "device-a", &body, now()).created,
        vec![id.clone()]
    );
    let pushed = hand(&east, &west, &id, "device-a");
    assert!(pushed.get("remindAt").is_none(), "pushed {pushed}");
    assert_eq!(
        sync_in(&west, &WEST, "device-b", &body, now()).filled,
        vec![id.clone()]
    );

    west.call_blocking(|conn| reminders::dismiss(conn, &id, "device-b", now()).map(|_| ()))
        .expect("dismiss");
    assert!(
        hand(&west, &east, &id, "device-b")
            .get("remindAt")
            .is_none()
    );
    assert_eq!(
        fire_and_status(&east),
        (FIRE_EAST.to_owned(), "dismissed".to_owned())
    );

    let retitle = ReminderUpdate {
        title: Some(Some("Call Ada")),
        ..ReminderUpdate::default()
    };
    east.call_blocking(|conn| {
        reminders::update(conn, &id, &retitle, "device-a", now() + 1).map(|_| ())
    })
    .expect("retitle");
    assert!(
        hand(&east, &west, &id, "device-a")
            .get("remindAt")
            .is_none()
    );

    assert_eq!(
        fire_and_status(&west),
        (FIRE_WEST.to_owned(), "dismissed".to_owned())
    );
    assert_eq!(
        sync_in(&west, &WEST, "device-b", &body, now() + 2),
        Synced::default()
    );
    assert_eq!(
        sync_in(&east, &ZONE, "device-a", &body, now() + 2),
        Synced::default()
    );
    assert_eq!(
        fire_and_status(&east),
        (FIRE_EAST.to_owned(), "dismissed".to_owned())
    );
}

/// An older build, or a payload queued before the rule, still sends an anchored row's
/// `remindAt`. It applies, and the field is ignored: on a row this device holds and on one it
/// has not seen yet.
#[test]
fn an_older_payload_carrying_a_fire_time_applies_and_the_time_is_ignored() {
    let id = note_date_reminder_id(NOTE, "dm_1");
    let body = pill("dm_1", DAY_PILL, false, "at");
    let old = json!({
        "targetType": "note_date",
        "targetId": NOTE,
        "remindAt": FIRE_WEST,
        "anchorId": "dm_1",
        "status": "dismissed",
        "dismissedAt": "2026-05-31T10:00:00.000Z",
        "snoozedUntil": null,
        "clock": {"device-a": 9, "device-old": 3},
    })
    .to_string();

    let held = open("old-held");
    sync_in(&held, &ZONE, "device-a", &body, now());
    assert_eq!(
        arrive(&held, &id, old.clone(), "device-old"),
        ApplyOutcome::Applied
    );
    assert_eq!(
        fire_and_status(&held),
        (FIRE_EAST.to_owned(), "dismissed".to_owned())
    );
    assert_eq!(
        sync_in(&held, &ZONE, "device-a", &body, now() + 1),
        Synced::default()
    );

    let fresh = open("old-fresh");
    assert_eq!(
        arrive(&fresh, &id, old, "device-old"),
        ApplyOutcome::Applied
    );
    assert_eq!(
        sync_in(&fresh, &ZONE, "device-a", &body, now()).filled,
        vec![id]
    );
    assert_eq!(
        fire_and_status(&fresh),
        (FIRE_EAST.to_owned(), "dismissed".to_owned())
    );
}

/// The anchor is what makes the time local: an unanchored `note_date` row holds a time the user
/// set, nothing derives it, and it keeps syncing (`reminder-outbound.ts` doc, the `anchorId`
/// conjunct).
#[test]
fn an_unanchored_note_date_rows_time_still_syncs() {
    let db = open("unanchored");
    let id = "rem_user_set";
    let payload = |at: &str, clock: u64| {
        json!({
            "targetType": "note_date",
            "targetId": NOTE,
            "remindAt": at,
            "anchorId": null,
            "status": "pending",
            "clock": {"device-c": clock},
        })
        .to_string()
    };
    arrive(&db, id, payload("2026-06-20T09:00:00.000Z", 1), "device-c");
    arrive(&db, id, payload("2026-06-22T09:00:00.000Z", 2), "device-c");
    assert_eq!(fire_and_status(&db).0, "2026-06-22T09:00:00.000Z");
    let pushed = db
        .call_blocking(|conn| {
            reminders::dismiss(conn, id, DEVICE, now())?.acknowledge();
            sync_items::push_payload(conn, "reminder", id)
        })
        .expect("dismiss")
        .expect("a payload");
    assert!(
        pushed.contains("\"remindAt\":\"2026-06-22T09:00:00.000Z\""),
        "{pushed}"
    );
}
