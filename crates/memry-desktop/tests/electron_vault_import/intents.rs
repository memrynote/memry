//! `sync_intents`: the changes Electron and its CLI committed with no push yet, replayed as its
//! runtime start drains them (`drainSyncIntents`, `sync-intents.ts:133-196`) before its
//! dirty sweep and pending delete replay (`recoverDirtyItems`, `dirty-recovery.ts:645-690`).

use memry_core::storage::import::DATA_FILE;
use memry_core::storage::repositories::instants;
use memry_desktop::electron_import::ImportError;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::queue::{rows, text};
use super::{NOW_MS, Vault, VaultStageReport, assert_refused, electron_db, import};

const C: &str = "2026-01-02T03:04:05.000Z";
const M: &str = "2026-01-03T03:04:05.000Z";
const S: &str = "2026-01-04T03:04:05.000Z";

fn seed_project(conn: &Connection, id: &str, clock: Option<&str>) {
    electron_db::seed(
        conn,
        "projects",
        &[
            ("id", text(id)),
            ("name", text("Work")),
            ("color", text("#ff0000")),
            ("position", Value::Integer(1)),
            ("is_inbox", Value::Integer(0)),
            ("created_at", text(C)),
            ("modified_at", text(M)),
            ("clock", clock.map_or(Value::Null, text)),
            ("synced_at", text(S)),
        ],
    );
}

/// A task of `p-1`; `synced_at` `None` never pushed, `Some(C)` edited since its push.
fn seed_task(
    conn: &Connection,
    id: &str,
    clock: Option<&str>,
    field_clocks: Option<&str>,
    synced_at: Option<&str>,
) {
    electron_db::seed(
        conn,
        "tasks",
        &[
            ("id", text(id)),
            ("project_id", text("p-1")),
            ("title", text("Ship")),
            ("created_at", text(C)),
            ("modified_at", text(M)),
            ("clock", clock.map_or(Value::Null, text)),
            ("field_clocks", field_clocks.map_or(Value::Null, text)),
            ("synced_at", synced_at.map_or(Value::Null, text)),
        ],
    );
}

fn seed_intent(conn: &Connection, item_type: &str, id: &str, op: &str, args: &str) {
    electron_db::seed(
        conn,
        "sync_intents",
        &[
            ("type", text(item_type)),
            ("item_id", text(id)),
            ("op", text(op)),
            ("args", text(args)),
            ("created_at", Value::Integer(200)),
        ],
    );
}

fn seed_pending_delete(conn: &Connection, item_type: &str, id: &str, payload: &str) {
    electron_db::seed(
        conn,
        "sync_pending_deletes",
        &[
            ("type", text(item_type)),
            ("item_id", text(id)),
            ("payload", text(payload)),
            ("created_at", Value::Integer(300)),
        ],
    );
}

fn core(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

fn outbox(core: &Connection) -> Vec<(String, String, String)> {
    let mut rows = rows(core, "SELECT item_type, item_id, op FROM outbox");
    rows.sort();
    rows
}

fn owned(rows: &[(&str, &str, &str)]) -> Vec<(String, String, String)> {
    rows.iter()
        .map(|(a, b, c)| ((*a).to_owned(), (*b).to_owned(), (*c).to_owned()))
        .collect()
}

/// `(clock, field_clocks, deleted_at)` of the staged record.
fn record(core: &Connection, id: &str) -> (Option<String>, Option<String>, Option<i64>) {
    core.query_row(
        "SELECT clock, field_clocks, deleted_at FROM sync_items WHERE item_id = ?1",
        [id],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .unwrap()
}

fn intents_table(report: &VaultStageReport) -> (u64, u64, u64) {
    let table = &report.tables["data.db/sync_intents"];
    (table.source_count, table.target_count, table.dropped)
}

/// Each update ticks the record clock once and the field clocks of its `changedFields` under the
/// device, in `seq` order, after moving `_offline` ticks onto it; a create, and an update without
/// `changedFields`, tick every field. The dirty sweep leaves an item with an intent alone: its
/// rebind of the stored clock would push the edit at the clock it had before the intent.
#[test]
fn task_and_project_intents_go_out_with_the_clocks_electron_ticks() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", Some(r#"{"dev-A":2}"#));
    seed_task(
        &conn,
        "t-1",
        Some(r#"{"dev-A":5}"#),
        Some(r#"{"title":{"dev-A":5}}"#),
        Some(S),
    );
    seed_task(
        &conn,
        "t-off",
        Some(r#"{"dev-A":1,"_offline":1}"#),
        Some(r#"{"title":{"_offline":1}}"#),
        Some(C),
    );
    seed_task(&conn, "t-new", None, None, None);
    seed_intent(&conn, "task", "t-1", "update", r#"[["title"]]"#);
    seed_intent(&conn, "task", "t-off", "update", r#"[["dueDate"]]"#);
    seed_intent(&conn, "task", "t-new", "create", "[]");
    seed_intent(&conn, "task", "t-1", "update", r#"[["priority"]]"#);
    seed_intent(&conn, "project", "p-1", "update", "[]");
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(intents_table(&report), (5, 5, 0));
    let core = core(&vault);
    assert_eq!(
        outbox(&core),
        owned(&[
            ("project", "p-1", "upsert"),
            ("task", "t-1", "upsert"),
            ("task", "t-new", "create"),
            ("task", "t-off", "upsert"),
        ])
    );
    assert_eq!(
        record(&core, "t-1"),
        (
            Some(r#"{"dev-A":5,"device-electron":2}"#.into()),
            Some(
                r#"{"priority":{"device-electron":1},"title":{"dev-A":5,"device-electron":1}}"#
                    .into()
            ),
            None
        )
    );
    assert_eq!(
        record(&core, "t-off"),
        (
            Some(r#"{"dev-A":1,"device-electron":2}"#.into()),
            Some(r#"{"dueDate":{"device-electron":1},"title":{"device-electron":1}}"#.into()),
            None
        )
    );
    let (clock, field_clocks, _) = record(&core, "t-new");
    assert_eq!(clock.as_deref(), Some(r#"{"device-electron":1}"#));
    let field_clocks: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&field_clocks.unwrap()).unwrap();
    assert_eq!(field_clocks.len(), 16);
    assert!(
        field_clocks
            .values()
            .all(|c| *c == serde_json::json!({"device-electron":1}))
    );
    let (clock, field_clocks, _) = record(&core, "p-1");
    assert_eq!(clock.as_deref(), Some(r#"{"dev-A":2,"device-electron":1}"#));
    let field_clocks: serde_json::Map<String, serde_json::Value> =
        serde_json::from_str(&field_clocks.unwrap()).unwrap();
    assert_eq!(field_clocks.len(), 9);
    assert_eq!(
        field_clocks["name"],
        serde_json::json!({"dev-A":2,"device-electron":1})
    );
    // The projection the task merge reads holds the same clocks.
    let projected: String = core
        .query_row("SELECT field_clocks FROM tasks WHERE id = 't-1'", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert_eq!(
        projected,
        r#"{"priority":{"device-electron":1},"title":{"dev-A":5,"device-electron":1}}"#
    );
}

/// A delete intent repeats its `sync_pending_deletes` row, so one delete goes out; a delete
/// intent with no such row is recorded again and queued; a delete whose row exists again is
/// dropped with its pending delete (`dropStaleDelete`), so the task the user still has stays,
/// and its unpushed edit goes out.
#[test]
fn delete_intents_replay_once_and_a_stale_one_keeps_the_live_task() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", Some(r#"{"dev-A":1}"#));
    // Edited after its push: Electron's next start sweeps the edit once the stale intent is gone.
    seed_task(&conn, "t-live", Some(r#"{"dev-A":1}"#), None, Some(C));
    let snapshot = |id: &str, ticks: i64| format!(r#"{{"id":"{id}","clock":{{"dev-A":{ticks}}}}}"#);
    let args = |payload: String| serde_json::json!([payload]).to_string();
    seed_intent(
        &conn,
        "task",
        "t-live",
        "delete",
        &args(snapshot("t-live", 1)),
    );
    seed_pending_delete(&conn, "task", "t-live", &snapshot("t-live", 1));
    seed_intent(
        &conn,
        "task",
        "t-gone",
        "delete",
        &args(snapshot("t-gone", 4)),
    );
    seed_pending_delete(&conn, "task", "t-gone", &snapshot("t-gone", 4));
    seed_intent(
        &conn,
        "task",
        "t-orphan",
        "delete",
        &args(snapshot("t-orphan", 2)),
    );
    seed_intent(&conn, "project", "p-gone", "update", r#"[["name"]]"#);
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(intents_table(&report), (4, 2, 2));
    assert_eq!(report.dropped.get("staleDeleteIntents"), Some(&1));
    assert_eq!(report.dropped.get("stalePendingDeletes"), Some(&1));
    assert_eq!(report.dropped.get("syncIntentsWithoutRecord"), Some(&1));
    let core = core(&vault);
    assert_eq!(
        outbox(&core),
        owned(&[
            ("task", "t-gone", "delete"),
            ("task", "t-live", "upsert"),
            ("task", "t-orphan", "delete")
        ])
    );
    assert_eq!(
        record(&core, "t-live"),
        (Some(r#"{"dev-A":1}"#.into()), None, None)
    );
    assert_eq!(
        record(&core, "t-gone"),
        (
            Some(r#"{"dev-A":4,"device-electron":1}"#.into()),
            None,
            Some(300_000)
        )
    );
    assert_eq!(
        record(&core, "t-orphan"),
        (
            Some(r#"{"dev-A":2,"device-electron":1}"#.into()),
            None,
            Some(NOW_MS)
        )
    );
}

/// A row Electron's drain cannot read is left alone by it, so it is dropped and counted, and the
/// dirty sweep still owns its item.
#[test]
fn an_unreadable_intent_is_counted_and_its_item_still_swept() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", Some(r#"{"dev-A":1}"#));
    seed_task(
        &conn,
        "t-off",
        Some(r#"{"dev-A":1,"_offline":1}"#),
        None,
        Some(C),
    );
    seed_intent(&conn, "task", "t-off", "rename", "[]");
    seed_intent(
        &conn,
        "task",
        "t-off",
        "update",
        r#"{"changedFields":["title"]}"#,
    );
    seed_intent(&conn, "attachment", "t-off", "create", "[]");
    // Past serde_json's recursion limit (128): no JSON to Electron's reader either.
    let deep = format!("{}{}", "[".repeat(200), "]".repeat(200));
    seed_intent(&conn, "task", "t-off", "update", &deep);
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(intents_table(&report), (4, 0, 4));
    assert_eq!(report.dropped.get("unreadableSyncIntents"), Some(&4));
    let core = core(&vault);
    assert_eq!(outbox(&core), owned(&[("task", "t-off", "upsert")]));
    assert_eq!(
        record(&core, "t-off").0.as_deref(),
        Some(r#"{"dev-A":1,"device-electron":1}"#)
    );
}

/// The refusals: an intent of a type no shipped writer records, an args value over 8 MiB, a
/// `changedFields` list longer than any record has, and a definition delete with no snapshot of
/// a row that is still there.
#[test]
fn intents_the_import_cannot_replay_refuse_it() {
    let malformed = |e: &ImportError| {
        matches!(
            e,
            ImportError::MalformedRow {
                table: "sync_intents",
                ..
            }
        )
    };
    let refused = |item_type: &str, op: &str, args: &str| {
        let vault = Vault::new();
        let conn = vault.data_conn();
        seed_project(&conn, "p-1", Some(r#"{"dev-A":1}"#));
        seed_task(&conn, "t-1", Some(r#"{"dev-A":1}"#), None, Some(S));
        seed_tag(&conn, "t-1", Some(r#"{"dev-A":1}"#));
        seed_intent(&conn, item_type, "t-1", op, args);
        drop(conn);
        assert_refused(&vault, malformed);
    };
    refused("note", "update", "[]");
    let huge = serde_json::json!([["x".repeat(8 * 1024 * 1024)]]).to_string();
    refused("task", "update", &huge);
    let long: Vec<String> = (0..257).map(|n| format!("f{n}")).collect();
    let long = serde_json::json!([long]).to_string();
    refused("task", "update", &long);
    refused("tag_definition", "delete", "[]");
}

fn seed_tag(conn: &Connection, name: &str, clock: Option<&str>) {
    electron_db::seed(
        conn,
        "tag_definitions",
        &[
            ("name", text(name)),
            ("color", text("#ff0000")),
            ("clock", clock.map_or(Value::Null, text)),
            ("created_at", text(C)),
        ],
    );
}

fn seed_category(conn: &Connection, id: &str, clock: Option<&str>, deleted_at: Option<&str>) {
    electron_db::seed(
        conn,
        "tag_categories",
        &[
            ("id", text(id)),
            ("name", text("Old")),
            ("sort_order", Value::Integer(3)),
            ("clock", clock.map_or(Value::Null, text)),
            ("deleted_at", deleted_at.map_or(Value::Null, text)),
            ("created_at", text(C)),
            ("updated_at", text(M)),
        ],
    );
}

fn seed_property(conn: &Connection, name: &str, clock: Option<&str>) {
    electron_db::seed(
        conn,
        "property_definitions",
        &[
            ("name", text(name)),
            ("type", text("select")),
            ("clock", clock.map_or(Value::Null, text)),
            ("created_at", text(C)),
        ],
    );
}

fn payload(core: &Connection, item_type: &str, id: &str) -> serde_json::Value {
    let payload: String = core
        .query_row(
            "SELECT payload FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
            [item_type, id],
            |r| r.get(0),
        )
        .unwrap();
    serde_json::from_str(&payload).unwrap()
}

/// The TS CLI shipped in Electron records an intent with `args '[]'` for every tag schema write
/// (`apps/cli/src/app-core/tag-schema.ts:122-128`), and tag definitions are exempt from the dirty
/// sweep, so the intent is the edit's only way out. Each replays through its adapter: a create
/// or update ticks the record clock once under the device after moving `_offline` ticks onto it
/// (`nextLocalClock` past the delete clock for a re-created definition), and a category delete
/// with no snapshot is built from the soft-deleted row (`deleteFromLocalRow`).
#[test]
fn cli_tag_schema_intents_replay_through_their_adapters() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed_tag(&conn, "work", Some(r#"{"dev-A":2}"#));
    seed_tag(&conn, "home", Some(r#"{"dev-A":1,"_offline":2}"#));
    seed_category(&conn, "cat-new", None, None);
    seed_category(&conn, "cat-del", Some(r#"{"dev-A":4}"#), Some(M));
    seed_category(&conn, "cat-raw", None, Some(M));
    seed_property(&conn, "Due", None);
    electron_db::seed(
        &conn,
        "sync_tombstone_clocks",
        &[
            ("type", text("property_definition")),
            ("item_id", text("Due")),
            ("clock", text(r#"{"dev-B":3}"#)),
            ("updated_at", Value::Integer(50)),
        ],
    );
    seed_intent(&conn, "tag_definition", "work", "update", "[]");
    seed_intent(&conn, "tag_definition", "home", "update", "[]");
    seed_intent(&conn, "tag_definition", "gone", "update", "[]");
    seed_intent(&conn, "tag_category", "cat-new", "create", "[]");
    seed_intent(&conn, "tag_category", "cat-new", "update", "[]");
    seed_intent(&conn, "tag_category", "cat-del", "delete", "[]");
    seed_intent(&conn, "tag_category", "cat-raw", "delete", "[]");
    seed_intent(&conn, "property_definition", "Due", "create", "[]");
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(intents_table(&report), (8, 6, 2));
    assert_eq!(report.dropped.get("syncIntentsWithoutRecord"), Some(&2));
    let core = core(&vault);
    assert_eq!(
        outbox(&core),
        owned(&[
            ("property_definition", "Due", "create"),
            ("tag_category", "cat-del", "delete"),
            ("tag_category", "cat-new", "create"),
            ("tag_definition", "home", "upsert"),
            ("tag_definition", "work", "upsert"),
        ])
    );
    let clock = |id: &str| record(&core, id).0;
    assert_eq!(
        clock("work").as_deref(),
        Some(r#"{"dev-A":2,"device-electron":1}"#)
    );
    assert_eq!(
        clock("home").as_deref(),
        Some(r#"{"dev-A":1,"device-electron":3}"#)
    );
    assert_eq!(
        clock("cat-new").as_deref(),
        Some(r#"{"device-electron":2}"#)
    );
    assert_eq!(
        clock("Due").as_deref(),
        Some(r#"{"dev-B":3,"device-electron":1}"#)
    );
    assert_eq!(
        payload(&core, "tag_definition", "work")["clock"],
        serde_json::json!({"dev-A":2,"device-electron":1})
    );
    let (clock, _, deleted_at) = record(&core, "cat-del");
    assert_eq!(clock.as_deref(), Some(r#"{"dev-A":4,"device-electron":1}"#));
    assert_eq!(deleted_at, Some(NOW_MS));
    assert_eq!(
        payload(&core, "tag_category", "cat-del"),
        serde_json::json!({
            "name": "Old",
            "sortOrder": 3,
            "deletedAt": instants::to_iso8601(NOW_MS).unwrap(),
            "clock": {"dev-A":4,"device-electron":1}
        })
    );
    // An unclocked category's delete is pushed by nobody (`deleteFromLocalRow` returns null).
    assert_eq!(record(&core, "cat-raw").2, None);
}

/// With no sync device a create or update ticks `_offline` as `handleMissingDevice` does
/// (`incrementTaskClocksOffline`, `incrementProjectClocksOffline`): the record clock, and the
/// syncable fields of `changedFields` (every field for a project create or an update without it,
/// none for a task create), nothing rebound. The core push moves the ticks onto the device it
/// signs under, as the sweep's `_offline` rows (`sweep.rs`). A delete ticks `_offline` too
/// (`record-sync.ts:55-60`).
#[test]
fn without_a_device_intents_tick_offline_for_the_push_to_rebind() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", Some(r#"{"dev-A":2}"#));
    seed_project(&conn, "p-new", None);
    seed_task(
        &conn,
        "t-1",
        Some(r#"{"dev-A":5,"_offline":1}"#),
        Some(r#"{"title":{"dev-A":5}}"#),
        Some(S),
    );
    seed_task(&conn, "t-new", Some(r#"{"_offline":1}"#), None, None);
    seed_tag(&conn, "work", Some(r#"{"dev-A":2}"#));
    seed_intent(&conn, "task", "t-1", "update", r#"[["title","tags"]]"#);
    seed_intent(&conn, "task", "t-new", "create", "[]");
    seed_intent(&conn, "project", "p-1", "update", r#"[["name"]]"#);
    seed_intent(&conn, "project", "p-new", "create", "[]");
    seed_intent(&conn, "tag_definition", "work", "update", "[]");
    seed_intent(
        &conn,
        "task",
        "t-orphan",
        "delete",
        &serde_json::json!([r#"{"id":"t-orphan","clock":{"dev-A":2}}"#]).to_string(),
    );
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(intents_table(&report), (6, 6, 0));
    let core = core(&vault);
    assert_eq!(
        outbox(&core),
        owned(&[
            ("project", "p-1", "upsert"),
            ("project", "p-new", "create"),
            ("tag_definition", "work", "upsert"),
            ("task", "t-1", "upsert"),
            ("task", "t-new", "create"),
            ("task", "t-orphan", "delete"),
        ])
    );
    assert_eq!(
        record(&core, "t-1"),
        (
            Some(r#"{"_offline":2,"dev-A":5}"#.into()),
            Some(r#"{"title":{"_offline":1,"dev-A":5}}"#.into()),
            None
        )
    );
    let fields = |id: &str| -> serde_json::Map<String, serde_json::Value> {
        serde_json::from_str(&record(&core, id).1.unwrap()).unwrap()
    };
    let (clock, _, _) = record(&core, "t-new");
    assert_eq!(clock.as_deref(), Some(r#"{"_offline":2}"#));
    let t_new = fields("t-new");
    assert_eq!(t_new.len(), 16);
    assert!(
        t_new
            .values()
            .all(|c| *c == serde_json::json!({"_offline":1}))
    );
    assert_eq!(
        record(&core, "p-1").0.as_deref(),
        Some(r#"{"_offline":1,"dev-A":2}"#)
    );
    let p_1 = fields("p-1");
    assert_eq!(p_1["name"], serde_json::json!({"_offline":1,"dev-A":2}));
    assert_eq!(p_1["color"], serde_json::json!({"dev-A":2}));
    assert_eq!(
        record(&core, "p-new").0.as_deref(),
        Some(r#"{"_offline":1}"#)
    );
    assert!(
        fields("p-new")
            .values()
            .all(|c| *c == serde_json::json!({"_offline":1}))
    );
    assert_eq!(
        record(&core, "work").0.as_deref(),
        Some(r#"{"_offline":1,"dev-A":2}"#)
    );
    assert_eq!(
        record(&core, "t-orphan"),
        (
            Some(r#"{"_offline":1,"dev-A":2}"#.into()),
            None,
            Some(NOW_MS)
        )
    );
}
