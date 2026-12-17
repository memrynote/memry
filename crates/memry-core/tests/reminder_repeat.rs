//! Repeat notifications for already-fired reminders against real SQLite.

use memry_core::domain::inbox;
use memry_core::domain::reminders::{self, fire, repeat};
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use serde_json::{Value, json};

const DEVICE: &str = "device-a";
const FIFTEEN_MIN_MS: i64 = 15 * 60_000;

fn ms(iso: &str) -> i64 {
    instants::to_epoch_ms(iso).expect("an ISO instant")
}

fn open(label: &str) -> Db {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-repeat-{label}-"))
        .tempdir()
        .expect("scratch dir")
        .keep();
    open_data(&dir.join("data.db")).expect("open data.db")
}

fn seed(conn: &Connection, id: &str, remind_at: &str) {
    let payload = json!({
        "targetType": "journal",
        "targetId": "2026-03-29",
        "remindAt": remind_at,
        "title": "Follow up",
        "status": "pending",
        "clock": {"device-b": 1},
    });
    sync_items::apply_remote(
        conn,
        &InboundRecord {
            item_type: "reminder".to_owned(),
            item_id: id.to_owned(),
            payload_json: payload.to_string(),
            server_cursor: Some(1),
            signer_device_id: Some("device-b".to_owned()),
            updated_at: ms("2026-01-01T00:00:00Z"),
            deleted_at: None,
        },
        ms("2026-01-01T00:00:00Z"),
    )
    .expect("seed reminder");
}

fn fire_all(conn: &Connection, now_ms: i64) -> Vec<fire::Fired> {
    fire::due(conn, now_ms)
        .expect("due")
        .iter()
        .filter_map(|d| fire::fire(conn, d, now_ms).expect("fire"))
        .collect()
}

fn inbox_count(conn: &Connection) -> i64 {
    conn.query_row(
        "SELECT count(*) FROM sync_items WHERE item_type = 'inbox'",
        [],
        |row| row.get(0),
    )
    .expect("inbox count")
}

fn repeat_ids(conn: &Connection, now_ms: i64, interval_ms: i64) -> Vec<String> {
    repeat::due_repeats(conn, now_ms, interval_ms)
        .expect("due repeats")
        .into_iter()
        .map(|d| d.reminder.id)
        .collect()
}

#[test]
fn fired_reminder_repeats_at_interval_without_duplicate_inbox_items_and_stops_at_24h_cap() {
    let db = open("interval-and-cap");
    db.call_blocking(|conn| {
        seed(conn, "rem_rep", "2026-03-20T09:00:00.000Z");
        let fired_at = ms("2026-03-20T09:00:00Z");
        let fired = fire_all(conn, fired_at);
        assert_eq!(fired.len(), 1);
        assert_eq!(inbox_count(conn), 1);

        // Before the repeat interval elapses, nothing repeats.
        assert!(repeat_ids(conn, fired_at + FIFTEEN_MIN_MS - 1, FIFTEEN_MIN_MS).is_empty());

        // At 15 minutes, it is due for a repeat.
        let first_rep_at = fired_at + FIFTEEN_MIN_MS;
        let repeats = repeat::due_repeats(conn, first_rep_at, FIFTEEN_MIN_MS)?;
        assert_eq!(repeats.len(), 1);
        assert_eq!(repeats[0].reminder.id, "rem_rep");
        repeat::mark_repeat_notified(conn, "rem_rep", fired_at, first_rep_at)?;
        assert_eq!(
            inbox_count(conn),
            1,
            "repeat never creates a second inbox item"
        );

        // Immediately after marking notified, not due again until another 15 minutes.
        assert!(repeat_ids(conn, first_rep_at + FIFTEEN_MIN_MS - 1, FIFTEEN_MIN_MS).is_empty());
        assert_eq!(
            repeat_ids(conn, first_rep_at + FIFTEEN_MIN_MS, FIFTEEN_MIN_MS),
            vec!["rem_rep"]
        );

        // Past the 24-hour cap, it stops repeating even though never dismissed.
        assert!(
            repeat_ids(conn, fired_at + repeat::REPEAT_MAX_AGE_MS, FIFTEEN_MIN_MS).is_empty(),
            "24h cap stops repeats"
        );
        Ok(())
    })
    .expect("repeat interval and cap");
}

#[test]
fn repeats_stop_when_reminder_is_dismissed_snoozed_or_deleted() {
    let db = open("reminder-actions");
    db.call_blocking(|conn| {
        let at = ms("2026-03-20T09:00:00Z");
        seed(conn, "rem_dismiss", "2026-03-20T09:00:00.000Z");
        seed(conn, "rem_snooze", "2026-03-20T09:00:00.000Z");
        seed(conn, "rem_delete", "2026-03-20T09:00:00.000Z");
        assert_eq!(fire_all(conn, at).len(), 3);

        reminders::dismiss(conn, "rem_dismiss", DEVICE, at + 1_000)?.acknowledge();
        reminders::snooze(
            conn,
            "rem_snooze",
            "2026-03-20T11:00:00.000Z",
            DEVICE,
            at + 1_000,
        )?
        .acknowledge();
        reminders::delete(conn, "rem_delete", DEVICE, at + 1_000)?.acknowledge();

        assert!(repeat_ids(conn, at + FIFTEEN_MIN_MS, FIFTEEN_MIN_MS).is_empty());
        Ok(())
    })
    .expect("reminder actions stop repeats");
}

#[test]
fn repeats_stop_when_linked_inbox_item_is_archived_filed_snoozed_or_deleted() {
    let db = open("inbox-actions");
    db.call_blocking(|conn| {
        let at = ms("2026-03-20T09:00:00Z");
        for id in ["rem_arch", "rem_file", "rem_snz", "rem_del", "rem_active"] {
            seed(conn, id, "2026-03-20T09:00:00.000Z");
        }
        assert_eq!(fire_all(conn, at).len(), 5);

        let id_arch = fire::inbox_id("rem_arch", at);
        let id_file = fire::inbox_id("rem_file", at);
        let id_snz = fire::inbox_id("rem_snz", at);
        let id_del = fire::inbox_id("rem_del", at);

        inbox::states::archive(conn, &id_arch, DEVICE, at + 1_000)?.acknowledge();
        inbox::states::mark_filed(conn, &id_file, "note_1", "note", DEVICE, at + 1_000)?
            .acknowledge();
        inbox::states::snooze(conn, &id_snz, at + 3_600_000, None, DEVICE, at + 1_000)?
            .acknowledge();
        inbox::states::delete_permanent(conn, &id_del, DEVICE, at + 1_000)?.acknowledge();

        assert_eq!(
            repeat_ids(conn, at + FIFTEEN_MIN_MS, FIFTEEN_MIN_MS),
            vec!["rem_active"]
        );
        Ok(())
    })
    .expect("inbox actions stop repeats");
}

#[test]
fn pre_migration_fires_without_repeat_row_fall_back_to_fired_at_ms() {
    let db = open("fallback");
    db.call_blocking(|conn| {
        let at = ms("2026-03-20T09:00:00Z");
        seed(conn, "rem_legacy", "2026-03-20T09:00:00.000Z");
        assert_eq!(fire_all(conn, at).len(), 1);
        // Simulate a reminder fired before migration 0055 (no companion row).
        conn.execute("DELETE FROM reminder_fire_repeats", [])
            .expect("clear repeats");

        let mut list = repeat_ids(conn, at + FIFTEEN_MIN_MS, FIFTEEN_MIN_MS);
        list.sort();
        assert_eq!(list, vec!["rem_legacy"]);

        // Non-positive repeat interval returns nothing.
        assert!(repeat_ids(conn, at + FIFTEEN_MIN_MS, 0).is_empty());
        let _unused: Value = json!({});
        Ok(())
    })
    .expect("fallback");
}
