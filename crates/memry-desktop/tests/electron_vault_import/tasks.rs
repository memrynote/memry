//! Stage 36d2: tasks, projects and task activity. Each expected payload is the string Electron's
//! handler (`buildPushPayload`) returns for the seeded rows; the dirty rows reach the outbox as
//! Electron's runtime-start sweep (`recoverDirtyItems`) queues them.

use memry_core::storage::import::DATA_FILE;
use memry_desktop::electron_import::ImportError;
use rusqlite::Connection;
use rusqlite::types::Value;

use super::queue::{rows, text};
use super::{Vault, assert_refused, electron_db, import};

const C: &str = "2026-01-02T03:04:05.000Z";
const M: &str = "2026-01-03T03:04:05.000Z";
const S: &str = "2026-01-04T03:04:05.000Z";
/// Within the 90 day task activity retention of `NOW_MS` (2027-01-15T08:00:00Z).
const RECENT: &str = "2027-01-10T00:00:00.000Z";

fn int(n: i64) -> Value {
    Value::Integer(n)
}

fn opt(value: Option<&str>) -> Value {
    value.map_or(Value::Null, text)
}

fn core(vault: &Vault) -> Connection {
    Connection::open(vault.core().join(DATA_FILE)).unwrap()
}

fn one<T: rusqlite::types::FromSql>(conn: &Connection, sql: &str) -> T {
    conn.query_row(sql, [], |row| row.get(0)).unwrap()
}

fn payload(core: &Connection, item_type: &str, id: &str) -> String {
    core.query_row(
        "SELECT payload FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
        [item_type, id],
        |row| row.get(0),
    )
    .unwrap()
}

/// The staged outbox, sorted.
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

struct Sync<'a> {
    clock: Option<&'a str>,
    field_clocks: Option<&'a str>,
    synced_at: Option<&'a str>,
    modified_at: &'a str,
}

const SYNCED: Sync<'static> = Sync {
    clock: Some(r#"{"dev-A":1}"#),
    field_clocks: None,
    synced_at: Some(S),
    modified_at: M,
};

fn seed_project(conn: &Connection, id: &str, extra: &[(&str, Value)], sync: &Sync<'_>) {
    let mut values = vec![
        ("id", text(id)),
        ("name", text("Work")),
        ("color", text("#ff0000")),
        ("position", int(1)),
        ("is_inbox", int(0)),
        ("created_at", text(C)),
        ("modified_at", text(sync.modified_at)),
        ("clock", opt(sync.clock)),
        ("field_clocks", opt(sync.field_clocks)),
        ("synced_at", opt(sync.synced_at)),
    ];
    values.retain(|(column, _)| !extra.iter().any(|(set, _)| set == column));
    values.extend(extra.iter().cloned());
    electron_db::seed(conn, "projects", &values);
}

fn seed_task(conn: &Connection, id: &str, extra: &[(&str, Value)], sync: &Sync<'_>) {
    let mut values = vec![
        ("id", text(id)),
        ("project_id", text("p-1")),
        ("title", text("Loose")),
        ("created_at", text(C)),
        ("modified_at", text(sync.modified_at)),
        ("clock", opt(sync.clock)),
        ("field_clocks", opt(sync.field_clocks)),
        ("synced_at", opt(sync.synced_at)),
    ];
    values.retain(|(column, _)| !extra.iter().any(|(set, _)| set == column));
    values.extend(extra.iter().cloned());
    electron_db::seed(conn, "tasks", &values);
}

fn seed_activity(conn: &Connection, id: &str, created_at: &str, sync: &Sync<'_>) {
    electron_db::seed(
        conn,
        "task_activity",
        &[
            ("id", text(id)),
            ("task_id", text("t-1")),
            ("action", text("updated")),
            ("field", text("title")),
            ("old_value", text(r#""Old""#)),
            ("new_value", text(r#""Ship""#)),
            ("actor", text("user")),
            ("device_id", text("dev-A")),
            ("created_at", text(created_at)),
            ("clock", opt(sync.clock)),
            ("synced_at", opt(sync.synced_at)),
        ],
    );
}

fn seed_pairs(conn: &Connection, table: &str, key: &str, column: &str, rows: &[(&str, &str)]) {
    for (parent, value) in rows {
        electron_db::seed(conn, table, &[(key, text(parent)), (column, text(value))]);
    }
}

#[test]
fn tasks_projects_and_activity_import_as_the_records_electron_pushes() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    // The Inbox every Electron open writes: no clock until the seed after a pull.
    seed_project(
        &conn,
        "inbox",
        &[("is_inbox", int(1)), ("icon", text("inbox"))],
        &Sync {
            clock: None,
            synced_at: None,
            ..SYNCED
        },
    );
    seed_project(
        &conn,
        "p-1",
        &[("home_note_id", text("n-1"))],
        &Sync {
            clock: Some(r#"{"dev-A":2}"#),
            field_clocks: Some(r#"{"name":{"dev-A":2}}"#),
            ..SYNCED
        },
    );
    for (id, name, position, default, done) in [("s-1", "Todo", 0, 1, 0), ("s-2", "Done", 1, 0, 1)]
    {
        electron_db::seed(
            &conn,
            "statuses",
            &[
                ("id", text(id)),
                ("project_id", text("p-1")),
                ("name", text(name)),
                ("color", text("#111111")),
                ("position", int(position)),
                ("is_default", int(default)),
                ("is_done", int(done)),
                ("created_at", text(C)),
            ],
        );
    }
    electron_db::seed(
        &conn,
        "project_links",
        &[
            ("id", text("l-1")),
            ("project_id", text("p-1")),
            ("item_type", text("note")),
            ("item_id", text("n-1")),
            ("pinned", int(1)),
            ("created_at", text(C)),
        ],
    );
    seed_task(
        &conn,
        "t-1",
        &[
            ("status_id", text("s-1")),
            ("title", text("Ship")),
            ("description", text("d")),
            ("priority", int(2)),
            ("position", int(3)),
            ("due_date", text("2026-02-01")),
            ("due_time", text("09:30")),
            ("duration_minutes", int(45)),
            ("repeat_config", text(r#"{"b":1,"a":2}"#)),
            ("repeat_from", text("due")),
            ("source_note_id", text("n-1")),
            ("fields", text(r#"{"k":1}"#)),
        ],
        &Sync {
            clock: Some(r#"{"dev-A":5}"#),
            field_clocks: Some(r#"{"title":{"dev-A":5}}"#),
            ..SYNCED
        },
    );
    seed_task(&conn, "t-2", &[("project_id", text("inbox"))], &SYNCED);
    seed_pairs(
        &conn,
        "task_tags",
        "task_id",
        "tag",
        &[("t-1", "b"), ("t-1", "A")],
    );
    seed_pairs(
        &conn,
        "task_notes",
        "task_id",
        "note_id",
        &[("t-1", "n-2"), ("t-1", "n-1")],
    );
    seed_pairs(
        &conn,
        "task_canvases",
        "task_id",
        "canvas_id",
        &[("t-1", "c-1")],
    );
    seed_activity(&conn, "a-1", C, &SYNCED);
    // A tag of a gone task: Electron's cascade normally removes it.
    conn.pragma_update(None, "foreign_keys", false).unwrap();
    seed_pairs(&conn, "task_tags", "task_id", "tag", &[("gone", "x")]);
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    assert_eq!(report.dropped.get("taskTagsWithoutTask"), Some(&1));
    let core = core(&vault);

    assert_eq!(
        payload(&core, "task", "t-1"),
        format!(
            r#"{{"id":"t-1","projectId":"p-1","statusId":"s-1","parentId":null,"title":"Ship","description":"d","priority":2,"position":3,"dueDate":"2026-02-01","dueTime":"09:30","durationMinutes":45,"startDate":null,"repeatConfig":{{"b":1,"a":2}},"repeatFrom":"due","sourceNoteId":"n-1","completedAt":null,"archivedAt":null,"clock":{{"dev-A":5}},"fieldClocks":{{"title":{{"dev-A":5}}}},"syncedAt":"{S}","createdAt":"{C}","modifiedAt":"{M}","fields":{{"k":1}},"tags":["A","b"],"linkedNoteIds":["n-1","n-2"],"linkedCanvasIds":["c-1"]}}"#
        )
    );
    assert_eq!(
        payload(&core, "task", "t-2"),
        format!(
            r#"{{"id":"t-2","projectId":"inbox","statusId":null,"parentId":null,"title":"Loose","description":null,"priority":0,"position":0,"dueDate":null,"dueTime":null,"durationMinutes":null,"startDate":null,"repeatConfig":null,"repeatFrom":null,"sourceNoteId":null,"completedAt":null,"archivedAt":null,"clock":{{"dev-A":1}},"fieldClocks":null,"syncedAt":"{S}","createdAt":"{C}","modifiedAt":"{M}","tags":[],"linkedNoteIds":[],"linkedCanvasIds":[]}}"#
        )
    );
    assert_eq!(
        payload(&core, "project", "p-1"),
        format!(
            r##"{{"id":"p-1","name":"Work","description":null,"color":"#ff0000","icon":null,"position":1,"isInbox":false,"createdAt":"{C}","modifiedAt":"{M}","archivedAt":null,"homeNoteId":"n-1","clock":{{"dev-A":2}},"fieldClocks":{{"name":{{"dev-A":2}}}},"syncedAt":"{S}","statuses":[{{"id":"s-1","projectId":"p-1","name":"Todo","color":"#111111","position":0,"isDefault":true,"isDone":false,"createdAt":"{C}"}},{{"id":"s-2","projectId":"p-1","name":"Done","color":"#111111","position":1,"isDefault":false,"isDone":true,"createdAt":"{C}"}}],"links":[{{"id":"l-1","projectId":"p-1","itemType":"note","itemId":"n-1","position":0,"pinned":1,"createdAt":"{C}"}}]}}"##
        )
    );
    assert_eq!(
        payload(&core, "task_activity", "a-1"),
        format!(
            r#"{{"id":"a-1","taskId":"t-1","action":"updated","field":"title","oldValue":"\"Old\"","newValue":"\"Ship\"","actor":"user","deviceId":"dev-A","createdAt":"{C}","clock":{{"dev-A":1}},"syncedAt":"{S}"}}"#
        )
    );

    // The projections the task and project screens read.
    let task: (String, String, String, String, String) = core
        .query_row(
            "SELECT project_id, status_id, tags, linked_note_ids, field_clocks FROM tasks
              WHERE id = 't-1'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
        )
        .unwrap();
    assert_eq!(
        task,
        (
            "p-1".into(),
            "s-1".into(),
            r#"["A","b"]"#.into(),
            r#"["n-1","n-2"]"#.into(),
            r#"{"title":{"dev-A":5}}"#.into()
        )
    );
    let links: Vec<(String, String, String)> = rows(
        &core,
        "SELECT task_id, target_type, target_id FROM task_links ORDER BY target_id",
    );
    assert_eq!(
        links,
        owned(&[
            ("t-1", "canvas", "c-1"),
            ("t-1", "note", "n-1"),
            ("t-1", "note", "n-2")
        ])
    );
    assert_eq!(one::<i64>(&core, "SELECT count(*) FROM tasks"), 2);
    assert_eq!(
        one::<String>(&core, "SELECT group_concat(id) FROM projects ORDER BY id"),
        "inbox,p-1"
    );
    assert_eq!(
        one::<i64>(
            &core,
            "SELECT count(*) FROM project_statuses WHERE project_id = 'p-1'"
        ),
        2
    );
    assert_eq!(
        one::<String>(&core, "SELECT item_id FROM project_links"),
        "n-1"
    );
    assert_eq!(one::<i64>(&core, "SELECT count(*) FROM task_activity"), 1);
    // The unclocked Inbox waits for the seed after the pull, as in Electron; nothing is dirty.
    assert_eq!(
        one::<Option<String>>(
            &core,
            "SELECT clock FROM sync_items WHERE item_id = 'inbox'"
        ),
        None
    );
    assert_eq!(outbox(&core), Vec::new());
}

/// `recoverDirtyTasks`, `recoverDirtyProjects` and `recoverDirtyTaskActivity`, and the pending
/// delete of a task (`flushPendingLocalDeletes`).
#[test]
fn dirty_tasks_projects_and_activity_go_out_as_electron_sweeps_queue_them() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    // Edited since its last sync: a recovered update at its stored clock.
    seed_project(
        &conn,
        "p-1",
        &[],
        &Sync {
            synced_at: Some(C),
            ..SYNCED
        },
    );
    // Never synced, edited offline: a create, `_offline` rebound to the device, then every
    // clock ticked once.
    seed_task(
        &conn,
        "t-new",
        &[],
        &Sync {
            clock: Some(r#"{"_offline":2}"#),
            field_clocks: Some(r#"{"title":{"_offline":2}}"#),
            synced_at: None,
            ..SYNCED
        },
    );
    // No clock at all: the sweep has no clock filter for tasks.
    seed_task(
        &conn,
        "t-bare",
        &[],
        &Sync {
            clock: None,
            synced_at: None,
            ..SYNCED
        },
    );
    // Synced, then edited offline: the rebound clocks, unticked.
    seed_task(
        &conn,
        "t-off",
        &[],
        &Sync {
            clock: Some(r#"{"dev-A":1,"_offline":1}"#),
            field_clocks: Some(r#"{"title":{"_offline":1}}"#),
            synced_at: Some(C),
            ..SYNCED
        },
    );
    seed_activity(
        &conn,
        "a-new",
        RECENT,
        &Sync {
            clock: None,
            synced_at: None,
            ..SYNCED
        },
    );
    seed_activity(
        &conn,
        "a-old",
        C,
        &Sync {
            clock: None,
            synced_at: None,
            ..SYNCED
        },
    );
    electron_db::seed(
        &conn,
        "sync_pending_deletes",
        &[
            ("type", text("task")),
            ("item_id", text("t-gone")),
            ("payload", text(r#"{"id":"t-gone","clock":{"dev-A":4}}"#)),
            ("created_at", int(300)),
        ],
    );
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    let core = core(&vault);
    assert_eq!(
        outbox(&core),
        owned(&[
            ("project", "p-1", "upsert"),
            ("task", "t-bare", "create"),
            ("task", "t-gone", "delete"),
            ("task", "t-new", "create"),
            ("task", "t-off", "upsert"),
            ("task_activity", "a-new", "create"),
        ])
    );
    let clocks = |id: &str| -> (Option<String>, Option<String>) {
        core.query_row(
            "SELECT clock, field_clocks FROM sync_items WHERE item_id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap()
    };
    let every_field = |first: &str, others: &str| {
        let fields = [
            "archivedAt",
            "completedAt",
            "description",
            "dueDate",
            "dueTime",
            "durationMinutes",
            "parentId",
            "position",
            "priority",
            "projectId",
            "repeatConfig",
            "repeatFrom",
            "sourceNoteId",
            "startDate",
            "statusId",
            "title",
        ];
        let entries: Vec<String> = fields
            .iter()
            .map(|f| format!(r#""{f}":{}"#, if *f == "title" { first } else { others }))
            .collect();
        format!("{{{}}}", entries.join(","))
    };
    let one_tick = r#"{"device-electron":1}"#;
    assert_eq!(
        clocks("t-new"),
        (
            Some(r#"{"device-electron":3}"#.into()),
            Some(every_field(r#"{"device-electron":3}"#, one_tick))
        )
    );
    assert_eq!(
        clocks("t-bare"),
        (Some(one_tick.into()), Some(every_field(one_tick, one_tick)))
    );
    assert_eq!(
        clocks("t-off"),
        (
            Some(r#"{"dev-A":1,"device-electron":1}"#.into()),
            Some(r#"{"title":{"device-electron":1}}"#.into())
        )
    );
    assert_eq!(clocks("p-1"), (Some(r#"{"dev-A":1}"#.into()), None));
    assert_eq!(clocks("a-new").0.as_deref(), Some(one_tick));
    // Past the retention cutoff: never pushed, kept as Electron keeps it.
    assert_eq!(clocks("a-old").0, None);
    // The minted clocks reach the projection the merge reads.
    assert_eq!(
        one::<String>(&core, "SELECT field_clocks FROM tasks WHERE id = 't-off'"),
        r#"{"title":{"device-electron":1}}"#
    );
    assert_eq!(
        one::<String>(
            &core,
            "SELECT clock FROM sync_items WHERE item_id = 't-gone'"
        ),
        r#"{"dev-A":4,"device-electron":1}"#
    );
}

/// A task with no clock is pushed with a minted one, and minting needs the previous app's device.
#[test]
fn an_unclocked_task_without_an_electron_device_is_refused() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", &[], &SYNCED);
    seed_task(
        &conn,
        "t-bare",
        &[],
        &Sync {
            clock: None,
            synced_at: None,
            ..SYNCED
        },
    );
    assert_refused(&vault, |e| matches!(e, ImportError::ClockWithoutDevice));
}

/// A vault never signed in to sync: Electron's push sends no `_offline` field clock (it holds the
/// payload back until device registration rebinds it). The import has no device, so the queued
/// task's field clocks lose their `_offline` entries; a real device's entries stay.
#[test]
fn a_dirty_task_without_an_electron_device_is_queued_without_offline_field_clocks() {
    let mut vault = Vault::new();
    vault.device_id = None;
    let conn = vault.data_conn();
    seed_project(&conn, "p-1", &[], &SYNCED);
    seed_task(
        &conn,
        "t-off",
        &[],
        &Sync {
            clock: Some(r#"{"_offline":2}"#),
            field_clocks: Some(r#"{"title":{"_offline":2},"dueDate":{"dev-A":1,"_offline":1}}"#),
            synced_at: None,
            ..SYNCED
        },
    );
    drop(conn);

    let report = import(&vault);
    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    let core = core(&vault);
    assert_eq!(outbox(&core), owned(&[("task", "t-off", "create")]));
    let stripped = r#"{"dueDate":{"dev-A":1},"title":{}}"#;
    assert_eq!(
        one::<String>(
            &core,
            "SELECT field_clocks FROM sync_items WHERE item_id = 't-off'"
        ),
        stripped
    );
    assert_eq!(
        one::<String>(&core, "SELECT field_clocks FROM tasks WHERE id = 't-off'"),
        stripped
    );
    assert!(
        payload(&core, "task", "t-off").contains(&format!(r#""fieldClocks":{stripped}"#)),
        "{}",
        payload(&core, "task", "t-off")
    );
    // The record clock is the core push's to rebind (`wire_clock`).
    assert_eq!(
        one::<String>(
            &core,
            "SELECT clock FROM sync_items WHERE item_id = 't-off'"
        ),
        r#"{"_offline":2}"#
    );
}
