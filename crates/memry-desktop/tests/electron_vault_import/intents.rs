//! `sync_intents`: the task and project changes Electron committed with no push yet, replayed
//! as its runtime start drains them (`drainSyncIntents`, `sync-intents.ts:133-196`) before its
//! dirty sweep and pending delete replay (`recoverDirtyItems`, `dirty-recovery.ts:645-690`).

use memry_core::storage::import::DATA_FILE;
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

/// The refusals: an intent of a type no tasks-domain write records, an args value over 8 MiB, a
/// `changedFields` list longer than any record has, and a change to mint with no device.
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
    let refused = |item_type: &str,
                   args: &str,
                   device: Option<&'static str>,
                   check: &dyn Fn(&ImportError) -> bool| {
        let mut vault = Vault::new();
        vault.device_id = device;
        let conn = vault.data_conn();
        seed_project(&conn, "p-1", Some(r#"{"dev-A":1}"#));
        seed_task(&conn, "t-1", Some(r#"{"dev-A":1}"#), None, Some(S));
        seed_intent(&conn, item_type, "t-1", "update", args);
        drop(conn);
        assert_refused(&vault, check);
    };
    refused("note", "[]", Some("device-electron"), &malformed);
    let huge = serde_json::json!([["x".repeat(8 * 1024 * 1024)]]).to_string();
    refused("task", &huge, Some("device-electron"), &malformed);
    let long: Vec<String> = (0..257).map(|n| format!("f{n}")).collect();
    let long = serde_json::json!([long]).to_string();
    refused("task", &long, Some("device-electron"), &malformed);
    refused("task", r#"[["title"]]"#, None, &|e| {
        matches!(e, ImportError::ClockWithoutDevice)
    });
}
