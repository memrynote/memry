//! Stage 36d2: reminders and saved filters. Each expected payload is the string Electron's handler
//! (`buildPushPayload`, through `toOutboundReminderPayload` for a reminder) returns for the row;
//! what the payload leaves out stays on this device, so a reminder Electron showed is not shown
//! again (#3553 A12).

use memry_core::domain::reminders::{self, fire};
use memry_core::domain::saved_filters;
use memry_core::storage::import::DATA_FILE;
use memry_core::storage::repositories::instants::to_epoch_ms;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::inbox_calendar::{int, seed};
use super::queue::text;
use super::{NOW_MS, Vault, import};

const C: &str = "2026-01-02T03:04:05.000Z";
const M: &str = "2026-01-03T03:04:05.000Z";
const S: &str = "2026-01-04T03:04:05.000Z";
const FIRED: &str = "2026-05-01T09:00:01.000Z";
/// After [`NOW_MS`] (2027-01-15T08:00:00Z).
const LATER: &str = "2027-03-01T09:00:00.000Z";
/// After [`NOW_MS`], before [`LATER`].
const SNOOZED: &str = "2027-02-01T09:00:00.000Z";

fn reminder(conn: &Connection, id: &str, extra: &[(&str, Value)]) {
    let mut values = vec![
        ("id", text(id)),
        ("target_type", text("note")),
        ("target_id", text("n-1")),
        ("remind_at", text("2026-05-01T09:00:00.000Z")),
        ("status", text("pending")),
        ("created_at", text(C)),
        ("modified_at", text(M)),
        ("clock", text(r#"{"dev-A":2}"#)),
        ("synced_at", text(S)),
    ];
    for (column, value) in extra {
        values.retain(|(c, _)| c != column);
        values.push((column, value.clone()));
    }
    seed(conn, "reminders", &values);
}

fn filter(conn: &Connection, id: &str, extra: &[(&str, Value)]) {
    let mut values = vec![
        ("id", text(id)),
        ("name", text("Due soon")),
        (
            "config",
            text(r#"{"filters":{"priority":[1]},"starred":true}"#),
        ),
        ("expression", text(r#"{"match":"all","rules":[]}"#)),
        ("position", int(2)),
        ("created_at", text(C)),
        ("clock", text(r#"{"dev-A":4}"#)),
        ("synced_at", text(S)),
    ];
    for (column, value) in extra {
        values.retain(|(c, _)| c != column);
        values.push((column, value.clone()));
    }
    seed(conn, "saved_filters", &values);
}

fn core(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

fn column(core: &Connection, column: &str, item_type: &str, id: &str) -> Option<String> {
    core.query_row(
        &format!("SELECT {column} FROM sync_items WHERE item_type = ?1 AND item_id = ?2"),
        [item_type, id],
        |row| row.get(0),
    )
    .unwrap()
}

fn outbox(core: &Connection) -> Vec<String> {
    let mut stmt = core
        .prepare("SELECT item_type || ':' || item_id || ':' || op FROM outbox ORDER BY 1")
        .unwrap();
    stmt.query_map([], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

fn ms(iso: &str) -> i64 {
    to_epoch_ms(iso).unwrap()
}

#[test]
fn reminders_and_filters_import_as_electron_pushes_them_and_nothing_fires_twice() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    reminder(&conn, "r-later", &[("remind_at", text(LATER))]);
    // Fired here after its last push: the fire moved `modified_at`.
    reminder(
        &conn,
        "r-fired",
        &[
            ("status", text("triggered")),
            ("triggered_at", text(FIRED)),
            ("modified_at", text(FIRED)),
            ("clock", text(r#"{"dev-A":3}"#)),
        ],
    );
    // Snoozed, then fired for the snooze: the fire keeps `snoozed_until`.
    reminder(
        &conn,
        "r-snoozed",
        &[
            ("status", text("triggered")),
            ("snoozed_until", text("2026-05-02T09:00:00.000Z")),
        ],
    );
    reminder(
        &conn,
        "r-pill",
        &[
            ("target_type", text("note_date")),
            ("anchor_id", text("a-1")),
            ("remind_at", text("2026-06-01T09:00:00.000Z")),
            ("status", text("triggered")),
            ("triggered_at", text(FIRED)),
        ],
    );
    // Derived on each device and never seeded: imported unclocked, its time kept.
    reminder(
        &conn,
        "r-pill-later",
        &[
            ("target_type", text("note_date")),
            ("anchor_id", text("a-2")),
            ("remind_at", text(LATER)),
            ("clock", Value::Null),
            ("synced_at", Value::Null),
        ],
    );
    reminder(
        &conn,
        "r-dismissed",
        &[
            ("target_type", text("note_date")),
            ("status", text("dismissed")),
            ("dismissed_at", text(M)),
        ],
    );
    // Fired, then dismissed or snoozed: Electron keeps `triggered_at` through both.
    reminder(
        &conn,
        "r-fired-dismissed",
        &[
            ("status", text("dismissed")),
            ("dismissed_at", text(M)),
            ("triggered_at", text(FIRED)),
        ],
    );
    reminder(
        &conn,
        "r-fired-snoozed",
        &[
            ("status", text("snoozed")),
            ("snoozed_until", text(SNOOZED)),
            ("triggered_at", text(FIRED)),
        ],
    );
    // Past due and never shown here: each rings once at first launch.
    reminder(&conn, "r-due", &[]);
    reminder(
        &conn,
        "r-snooze-due",
        &[
            ("status", text("snoozed")),
            ("snoozed_until", text("2026-07-01T09:00:00.000Z")),
        ],
    );
    filter(&conn, "f-1", &[]);
    drop(conn);

    let report = import(&vault);
    let r = &report.tables["data.db/reminders"];
    assert_eq!((r.source_count, r.target_count, r.dropped), (10, 10, 0));
    let f = &report.tables["data.db/saved_filters"];
    assert_eq!((f.source_count, f.target_count, f.dropped), (1, 1, 0));
    assert!(report.dropped.is_empty(), "{:?}", report.dropped);
    let core = core(&vault);

    assert_eq!(
        column(&core, "payload", "reminder", "r-fired").unwrap(),
        format!(
            r#"{{"id":"r-fired","targetType":"note","targetId":"n-1","remindAt":"2026-05-01T09:00:00.000Z","highlightText":null,"highlightStart":null,"highlightEnd":null,"anchorId":null,"title":null,"note":null,"status":"pending","dismissedAt":null,"snoozedUntil":null,"createdAt":"{C}","modifiedAt":"{FIRED}","clock":{{"dev-A":3}},"syncedAt":"{S}"}}"#
        )
    );
    assert_eq!(
        column(&core, "payload", "reminder", "r-pill").unwrap(),
        format!(
            r#"{{"id":"r-pill","targetType":"note_date","targetId":"n-1","highlightText":null,"highlightStart":null,"highlightEnd":null,"anchorId":"a-1","title":null,"note":null,"status":"pending","dismissedAt":null,"snoozedUntil":null,"createdAt":"{C}","modifiedAt":"{M}","clock":{{"dev-A":2}},"syncedAt":"{S}"}}"#
        )
    );
    let dismissed = reminders::get(&core, "r-dismissed").unwrap().unwrap();
    assert_eq!(
        (dismissed.status.as_str(), dismissed.remind_at.as_str()),
        ("dismissed", "2026-05-01T09:00:00.000Z")
    );
    assert_eq!(column(&core, "clock", "reminder", "r-pill-later"), None);

    // `recoverDirtyReminders` re-pushes the fired reminder once, at its stored clock.
    assert_eq!(outbox(&core), ["reminder:r-fired:upsert"]);
    assert_eq!(
        column(&core, "clock", "reminder", "r-fired").as_deref(),
        Some(r#"{"dev-A":3}"#)
    );

    let fires: Vec<(String, i64, i64)> = core
        .prepare("SELECT reminder_id, fired_for_ms, fired_at_ms FROM reminder_fires ORDER BY 1, 2")
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    let remind_at = ms("2026-05-01T09:00:00.000Z");
    assert_eq!(
        fires,
        [
            ("r-fired".into(), remind_at, ms(FIRED)),
            ("r-fired-dismissed".into(), remind_at, ms(FIRED)),
            ("r-fired-snoozed".into(), remind_at, ms(FIRED)),
            ("r-pill".into(), ms("2026-06-01T09:00:00.000Z"), ms(FIRED)),
            ("r-snoozed".into(), remind_at, NOW_MS),
            ("r-snoozed".into(), ms("2026-05-02T09:00:00.000Z"), NOW_MS),
        ]
    );
    // Every reminder Electron showed keeps its fired state (`triggeredAt`, the red pill); the
    // core reads a `triggered` one as `pending`.
    let get = |id: &str| reminders::get(&core, id).unwrap().unwrap();
    for (id, status) in [
        ("r-fired", "pending"),
        ("r-fired-dismissed", "dismissed"),
        ("r-fired-snoozed", "snoozed"),
        ("r-pill", "pending"),
    ] {
        let reminder = get(id);
        assert_eq!(
            (reminder.status.as_str(), reminder.triggered_at_ms),
            (status, Some(ms(FIRED))),
            "{id}"
        );
    }
    assert_eq!(get("r-due").triggered_at_ms, None);

    // Only the past-due reminders Electron never showed ring, each once.
    let due = |at: i64| -> Vec<String> {
        fire::due(&core, at)
            .unwrap()
            .into_iter()
            .map(|due| due.reminder.id)
            .collect()
    };
    assert_eq!(due(NOW_MS), ["r-due", "r-snooze-due"]);
    for reminder in fire::due(&core, NOW_MS).unwrap() {
        assert!(fire::fire(&core, &reminder, NOW_MS).unwrap().is_some());
    }
    assert_eq!(due(NOW_MS), Vec::<String>::new());
    // The anchored reminders keep the fire time Electron derived here, and the reminder snoozed
    // after its fire still rings at its snooze.
    assert_eq!(get("r-pill").remind_at, "2026-06-01T09:00:00.000Z");
    assert_eq!(
        due(ms(LATER)),
        ["r-fired-snoozed", "r-later", "r-pill-later"]
    );

    assert_eq!(
        column(&core, "payload", "filter", "f-1").unwrap(),
        format!(
            r#"{{"id":"f-1","name":"Due soon","config":{{"filters":{{"priority":[1]}},"starred":true}},"expression":{{"match":"all","rules":[]}},"position":2,"createdAt":"{C}","clock":{{"dev-A":4}},"syncedAt":"{S}"}}"#
        )
    );
    let saved = saved_filters::get(&core, "f-1").unwrap().unwrap();
    assert_eq!(saved.name, "Due soon");
    assert_eq!(
        saved.expression,
        Some(serde_json::json!({"match": "all", "rules": []}))
    );
}

/// `recoverDirtyFilters`: a clocked filter never pushed goes out as a create, its clock ticked
/// under the Electron device.
#[test]
fn a_clocked_filter_never_pushed_is_queued_as_a_create() {
    let vault = Vault::new();
    filter(
        &vault.data_conn(),
        "f-new",
        &[
            ("clock", text(r#"{"dev-A":1}"#)),
            ("synced_at", Value::Null),
        ],
    );
    import(&vault);
    let core = core(&vault);
    assert_eq!(outbox(&core), ["filter:f-new:create"]);
    assert_eq!(
        column(&core, "clock", "filter", "f-new").as_deref(),
        Some(r#"{"dev-A":1,"device-electron":1}"#)
    );
}

/// #3554: `seedUnclocked` runs after the pull, so a signed-in vault's unclocked reminders and
/// filters import with no clock and no outbox row, and the core's pass seed queues their creates.
/// An anchored pending date-pill reminder stays unclocked, as Electron's seed skips it.
#[test]
fn unclocked_reminders_and_filters_of_a_signed_in_vault_are_left_to_the_seed() {
    let unclocked = [("clock", Value::Null), ("synced_at", Value::Null)];
    let vault = Vault::new();
    let conn = vault.data_conn();
    reminder(&conn, "r", &unclocked);
    reminder(
        &conn,
        "r-pill",
        &[
            unclocked[0].clone(),
            unclocked[1].clone(),
            ("target_type", text("note_date")),
            ("anchor_id", text("a-1")),
        ],
    );
    filter(&conn, "f", &unclocked);
    drop(conn);
    import(&vault);
    let core = core(&vault);
    assert_eq!(outbox(&core), Vec::<String>::new());

    memry_core::domain::unclocked_seed::seed(&core, "device-core", NOW_MS).unwrap();
    assert_eq!(outbox(&core), ["filter:f:create", "reminder:r:create"]);
    assert_eq!(
        column(&core, "clock", "reminder", "r").as_deref(),
        Some(r#"{"device-core":1}"#)
    );
    assert_eq!(column(&core, "clock", "reminder", "r-pill"), None);
}

/// #7249: without a device, the rows `seedUnclocked` would push are queued as creates under
/// `_offline`; an anchored pending reminder is not, as the seed skips it.
#[test]
fn unclocked_reminders_and_filters_of_a_never_signed_in_vault_are_queued() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let unclocked = [("clock", Value::Null), ("synced_at", Value::Null)];
    let conn = vault.data_conn();
    reminder(&conn, "r", &unclocked);
    reminder(
        &conn,
        "r-pill",
        &[
            unclocked[0].clone(),
            unclocked[1].clone(),
            ("target_type", text("note_date")),
            ("anchor_id", text("a-1")),
        ],
    );
    filter(&conn, "f", &unclocked);
    drop(conn);

    let report = import(&vault);
    let core = core(&vault);
    assert_eq!(outbox(&core), ["filter:f:create", "reminder:r:create"]);
    assert_eq!(
        column(&core, "clock", "reminder", "r").as_deref(),
        Some(r#"{"_offline":1}"#)
    );
    assert_eq!(
        column(&core, "clock", "filter", "f").as_deref(),
        Some(r#"{"_offline":1}"#)
    );
    assert_eq!(column(&core, "clock", "reminder", "r-pill"), None);
    assert_eq!(report.queued.get("neverSyncedRecordsQueued"), Some(&2));
}

/// Fire state is device-local and never syncs: a time that does not read loses only that state,
/// counted, and the record goes out byte for byte as Electron pushes it.
#[test]
fn a_reminder_time_that_does_not_read_keeps_its_record_and_is_counted() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    reminder(
        &conn,
        "r-fired",
        &[
            ("status", text("triggered")),
            ("remind_at", text("soon")),
            ("triggered_at", int(42)),
        ],
    );
    reminder(
        &conn,
        "r-pill",
        &[
            ("target_type", text("note_date")),
            ("anchor_id", text("a-1")),
            ("remind_at", text("never")),
        ],
    );
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.notices.get("reminderFireTimesUnreadable"), Some(&1));
    assert_eq!(report.notices.get("reminderLocalTimesUnreadable"), Some(&1));
    let core = core(&vault);
    let payload = column(&core, "payload", "reminder", "r-fired").unwrap();
    assert!(payload.contains(r#""remindAt":"soon""#), "{payload}");
    let fires: i64 = core
        .query_row("SELECT count(*) FROM reminder_fires", [], |row| row.get(0))
        .unwrap();
    assert_eq!(fires, 0);
    assert_eq!(
        reminders::get(&core, "r-pill").unwrap().unwrap().remind_at,
        ""
    );
}
