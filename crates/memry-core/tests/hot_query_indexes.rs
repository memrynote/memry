//! Deterministic regression tests for migration 0060 (`hot_query_indexes`) and
//! the batched `project_statuses` / `inbox` readers. Every check counts SQLite
//! query plans, statement counts, or VM steps — never wall-clock time.

use std::cell::Cell;

use memry_core::domain::{inbox, projects, task_records, tasks};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, latest_version};
use memry_core::sync::outbox;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::json;

const NOW_MS: i64 = 1_798_286_400_000;

thread_local! {
    static STMT_COUNT: Cell<usize> = const { Cell::new(0) };
    static VM_STEPS: Cell<i64> = const { Cell::new(0) };
}

fn on_stmt(_: TraceEvent<'_>) {
    STMT_COUNT.with(|c| c.set(c.get() + 1));
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(statement, _) = event {
        let steps = i64::from(statement.get_status(StatementStatus::VmStep));
        VM_STEPS.with(|c| c.set(c.get() + steps));
    }
}

fn count_stmts<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize) {
    STMT_COUNT.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, STMT_COUNT.with(Cell::get))
}

fn count_vm_steps<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, i64) {
    conn.set_prepared_statement_cache_capacity(0);
    VM_STEPS.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, VM_STEPS.with(Cell::get))
}

fn explain(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("query EQP")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect EQP")
}

#[test]
fn migration_0060_upgrades_from_v59_idempotently_and_preserves_rows() {
    let mut conn = Connection::open_in_memory().expect("open");
    assert_eq!(
        migrations::run(&mut conn, &DATA_MIGRATIONS[..59]).expect("migrate to 59"),
        59
    );
    conn.execute_batch(
        "INSERT INTO outbox (item_type, item_id, op, enqueued_at, next_attempt_at)
           VALUES ('note', 'n1', 'crdt-update', 1, 999);
         INSERT INTO projects (id, name, color, position, is_inbox)
           VALUES ('p1', 'Inbox', '#000', 0, 1);
         INSERT INTO project_statuses (id, project_id, name, color, position, is_default, is_done)
           VALUES ('s1', 'p1', 'Todo', '#000', 0, 1, 0);
         INSERT INTO tasks (id, title, project_id, status_id, due_date)
           VALUES ('t1', 'Task', 'p1', 's1', '2026-12-26');
         INSERT INTO inbox_items (id, type, title, snoozed_until, created_at)
           VALUES ('i1', 'note', 'Cap', 500, 1);
         INSERT INTO reminders (id, target_type, target_id, remind_at, status)
           VALUES ('r1', 'task', 't1', '2027-01-01T00:00:00Z', 'pending');",
    )
    .expect("seed v59 rows");

    let version = migrations::run(&mut conn, DATA_MIGRATIONS).expect("upgrade to latest");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));
    assert!(version >= 60);

    // Crash-window idempotency: re-running migration 60 SQL is a clean no-op.
    conn.execute_batch(DATA_MIGRATIONS[59].sql)
        .expect("idempotent re-run");

    for index in [
        "idx_outbox_crdt_held",
        "idx_project_statuses_project",
        "idx_inbox_items_snoozed_due",
        "idx_sync_items_inbox_pending",
        "idx_sync_items_inbox_pending_transcription",
        "idx_tasks_due_date",
        "idx_tasks_repeating_due",
        "idx_reminders_status_remind_at",
        "idx_reminders_snoozed_until",
        "idx_reminders_target",
    ] {
        let present: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'index' AND name = ?1",
                [index],
                |r| r.get(0),
            )
            .expect("check index");
        assert_eq!(present, 1, "missing index {index}");
    }

    for table in [
        "outbox",
        "projects",
        "project_statuses",
        "tasks",
        "inbox_items",
        "reminders",
    ] {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .expect("count");
        assert_eq!(count, 1, "row lost in {table}");
    }
}

#[test]
fn outbox_claim_uses_covering_index_and_linear_vm_steps_for_crdt_rows() {
    let mut conn = Connection::open_in_memory().expect("open");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");

    let notes = 1_500usize;
    let deferred = 10usize;
    {
        let tx = conn.transaction().expect("tx");
        for i in 0..notes {
            let id = format!("note_{i:04}");
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
                 VALUES ('note', ?1, 'upsert', 1)",
                params![id],
            )
            .expect("upsert");
            let next = (i < deferred).then_some(NOW_MS + 60_000);
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at, next_attempt_at)
                 VALUES ('note', ?1, 'crdt-update', X'0102', 2, ?2)",
                params![id, next],
            )
            .expect("crdt");
            if i < deferred {
                // Second CRDT row behind the deferred row must stay held.
                tx.execute(
                    "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
                     VALUES ('note', ?1, 'crdt-update', X'0304', 3)",
                    params![id],
                )
                .expect("held crdt");
            }
        }
        tx.commit().expect("commit");
    }

    let check_plan = |conn: &Connection, stage: &str| {
        let plan = explain(
            conn,
            "SELECT id FROM outbox
              WHERE (next_attempt_at IS NULL OR next_attempt_at <= 1798286400000)
                AND NOT (op = 'crdt-update' AND EXISTS (
                      SELECT 1 FROM outbox held
                       WHERE held.op = 'crdt-update' AND held.item_id = outbox.item_id
                         AND held.id < outbox.id AND held.next_attempt_at IS NOT NULL
                         AND held.next_attempt_at > 1798286400000))
              ORDER BY (op <> 'crdt-update'),
                       CASE WHEN op = 'crdt-update' THEN item_id ELSE '' END,
                       id
              LIMIT 100",
        );
        assert!(
            plan.iter()
                .any(|step| step.contains("idx_outbox_crdt_held")),
            "{stage}: expected idx_outbox_crdt_held, got {plan:?}"
        );
        assert!(
            !plan.iter().any(|step| step.contains("rowid<?")),
            "{stage}: O(N²) rowid<? scan still present: {plan:?}"
        );
    };

    check_plan(&conn, "before ANALYZE");
    let ((claimed, pending), steps_before) = count_vm_steps(&conn, || {
        let c = outbox::claim(&conn, NOW_MS, 100, &[], &[]).expect("claim");
        let p = outbox::pending(&conn, NOW_MS).expect("pending");
        (c, p)
    });
    assert_eq!(claimed.len(), 100);
    // All 10 deferred docs + their 10 held trailing rows must be excluded.
    assert_eq!(pending, notes * 2 - deferred);
    assert!(
        claimed
            .iter()
            .all(|r| !(r.op == outbox::OP_CRDT_UPDATE && r.item_id == "note_0000")),
        "held doc must not be claimed"
    );
    // O(N²) over 3,010 rows takes ~10M+ VM steps; indexed takes <500k.
    assert!(
        steps_before <= 300 * (notes * 2) as i64,
        "before ANALYZE: {steps_before} VM steps is super-linear"
    );

    conn.execute_batch("ANALYZE;").expect("analyze");
    check_plan(&conn, "after ANALYZE");
}

#[test]
fn project_statuses_index_and_batched_task_reads_take_constant_statements() {
    let mut conn = Connection::open_in_memory().expect("open");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");

    let num_projects = 120usize;
    {
        let tx = conn.transaction().expect("tx");
        for p in 0..num_projects {
            let pid = format!("proj_{p:03}");
            let archived = (p == num_projects - 1).then_some("2026-01-01T00:00:00Z");
            tx.execute(
                "INSERT INTO projects (id, name, color, position, is_inbox, archived_at)
                 VALUES (?1, ?2, '#000', ?3, ?4, ?5)",
                params![pid, format!("P{p}"), p as i64, i64::from(p == 0), archived],
            )
            .expect("project");
            for (pos, (suffix, is_def, is_done)) in
                [("todo", 1i64, 0i64), ("prog", 0, 0), ("done", 0, 1)]
                    .into_iter()
                    .enumerate()
            {
                tx.execute(
                    "INSERT INTO project_statuses (id, project_id, name, color, position, is_default, is_done)
                     VALUES (?1, ?2, ?3, '#000', ?4, ?5, ?6)",
                    params![format!("st_{p:03}_{suffix}"), pid, suffix, pos as i64, is_def, is_done],
                )
                .expect("status");
            }
        }
        for i in 0..num_projects {
            let tid = format!("task_{i:03}");
            let pid = format!("proj_{i:03}");
            let sid = format!("st_{i:03}_done");
            let payload = json!({
                "id": tid,
                "title": format!("Task {i}"),
                "projectId": pid,
                "statusId": sid,
                "priority": 1,
                "position": i,
                "clock": {"dev": 1}
            })
            .to_string();
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('task', ?1, ?2, 'full', ?3)",
                params![tid, payload, NOW_MS],
            )
            .expect("sync_item");
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, status_id, position)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![tid, format!("Task {i}"), pid, sid, i as i64],
            )
            .expect("task");
        }
        tx.commit().expect("commit");
    }

    let check_plan = |conn: &Connection, stage: &str| {
        let plan = explain(
            conn,
            "SELECT id, project_id, name, color, position, COALESCE(is_default, 0),
                    COALESCE(is_done, 0), created_at
               FROM project_statuses
              WHERE project_id = 'proj_001' AND deleted_at IS NULL
              ORDER BY position, id",
        );
        assert!(
            plan.iter()
                .any(|s| s.contains("idx_project_statuses_project")),
            "{stage}: expected idx_project_statuses_project, got {plan:?}"
        );
        assert!(
            !plan
                .iter()
                .any(|s| s.starts_with("SCAN project_statuses") || s.contains("TEMP B-TREE")),
            "{stage}: unexpected scan or sort: {plan:?}"
        );
    };

    check_plan(&conn, "before ANALYZE");

    let (all_tasks, stmts_all) = count_stmts(&conn, || task_records::all(&conn).expect("all"));
    assert_eq!(all_tasks.len(), num_projects);
    assert!(all_tasks.iter().all(|t| t.is_done()));
    assert!(
        stmts_all <= 3,
        "task_records::all ran {stmts_all} statements for {num_projects} projects"
    );

    let (one_by_ids, stmts_by_ids) = count_stmts(&conn, || {
        task_records::by_ids(&conn, &["task_042".to_owned()]).expect("by_ids")
    });
    assert_eq!(one_by_ids.len(), 1);
    assert!(one_by_ids[0].is_done());
    assert!(
        stmts_by_ids <= 3,
        "task_records::by_ids(1) ran {stmts_by_ids} statements"
    );

    let (list_got, stmts_get) =
        count_stmts(&conn, || tasks::list::get(&conn, "task_042").expect("get"));
    assert!(list_got.expect("found").task.is_done());
    assert!(
        stmts_get <= 6,
        "tasks::list::get ran {stmts_get} statements"
    );

    let (grouped, stmts_grouped) = count_stmts(&conn, || {
        projects::statuses_by_project(&conn, false).expect("statuses_by_project")
    });
    assert_eq!(grouped.len(), num_projects - 1);
    assert_eq!(stmts_grouped, 1);

    conn.execute_batch("ANALYZE;").expect("analyze");
    check_plan(&conn, "after ANALYZE");
}

#[test]
fn inbox_resurface_and_unfetched_links_use_partial_indexes_and_match_full_list() {
    let mut conn = Connection::open_in_memory().expect("open");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");

    {
        let tx = conn.transaction().expect("tx");
        for i in 0..500usize {
            let id = format!("inb_{i:04}");
            let is_link = i % 2 == 0;
            let typ = if is_link { "link" } else { "note" };
            let url = is_link.then(|| format!("https://example.com/{i}"));
            let payload = json!({
                "id": id,
                "type": typ,
                "title": format!("Item {i}"),
                "processingStatus": "complete",
                "sourceUrl": url,
                "createdAt": "2026-12-01T00:00:00Z",
                "clock": {"dev": 1}
            })
            .to_string();
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('inbox', ?1, ?2, 'full', ?3)",
                params![id, payload, NOW_MS],
            )
            .expect("sync");
            tx.execute(
                "INSERT INTO inbox_items (id, type, title, source_url, created_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, typ, format!("Item {i}"), url, NOW_MS - i as i64],
            )
            .expect("inbox");
        }
        tx.commit().expect("commit");
    }

    let check_plans = |conn: &Connection, stage: &str| {
        let has_due_plan = explain(
            conn,
            "SELECT EXISTS (
               SELECT 1
                 FROM inbox_items i
                 CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
                WHERE i.deleted_at IS NULL
                  AND i.filed_at IS NULL
                  AND i.snoozed_until IS NOT NULL
                  AND i.snoozed_until <= 1798286400000
                  AND json_valid(s.payload)
             )",
        );
        assert!(
            has_due_plan
                .iter()
                .any(|s| s.contains("idx_inbox_items_snoozed_due")),
            "{stage}: has_due_snoozed plan: {has_due_plan:?}"
        );

        let due_plan = explain(
            conn,
            "SELECT id FROM inbox_view
              WHERE deleted_at IS NULL AND snoozed_until IS NOT NULL
                AND snoozed_until <= 1798286400000 AND filed_at IS NULL
              ORDER BY snoozed_until, id",
        );
        assert!(
            due_plan
                .iter()
                .any(|s| s.contains("idx_inbox_items_snoozed_due")),
            "{stage}: due_snoozed plan: {due_plan:?}"
        );

        let unfetched_plan = explain(
            conn,
            "SELECT i.id
               FROM sync_items s INDEXED BY idx_sync_items_inbox_pending
               CROSS JOIN inbox_items i ON i.id = s.item_id
              WHERE s.item_type = 'inbox'
                AND s.payload IS NOT NULL
                AND json_valid(s.payload)
                AND json_extract(s.payload, '$.processingStatus') IN ('pending', 'processing')
                AND i.deleted_at IS NULL
                AND i.filed_at IS NULL
                AND i.archived_at IS NULL
                AND i.type = 'link'
                AND i.source_url IS NOT NULL
              ORDER BY i.created_at DESC, i.id",
        );
        assert!(
            unfetched_plan
                .iter()
                .any(|s| s.contains("idx_sync_items_inbox_pending")),
            "{stage}: unfetched_link_ids plan: {unfetched_plan:?}"
        );
        assert!(
            !unfetched_plan
                .iter()
                .any(|s| s.contains("inbox_items_archived") || s.starts_with("SCAN inbox_items")),
            "{stage}: unexpected inbox_items scan: {unfetched_plan:?}"
        );
    };

    check_plans(&conn, "before ANALYZE");

    // Idle paths touch O(1) rows regardless of 500 inbox items.
    let (resurfaced, resurf_steps) = count_vm_steps(&conn, || {
        inbox::states::resurface_due(&conn, "dev-1", NOW_MS).expect("resurface")
    });
    assert!(resurfaced.is_empty());
    assert!(
        resurf_steps < 200,
        "idle resurface_due took {resurf_steps} VM steps over 500 items"
    );

    let (unfetched, unfetched_steps) = count_vm_steps(&conn, || {
        inbox::unfetched_link_ids(&conn).expect("unfetched")
    });
    assert!(unfetched.is_empty());
    assert!(
        unfetched_steps < 200,
        "idle unfetched_link_ids took {unfetched_steps} VM steps over 500 items"
    );

    let (unfinished_voice, voice_steps) =
        count_vm_steps(&conn, || inbox::unfinished_voice_ids(&conn).expect("voice"));
    assert!(unfinished_voice.is_empty());
    assert!(
        voice_steps < 200,
        "idle unfinished_voice_ids took {voice_steps} VM steps over 500 items"
    );

    // Seed mixed edge cases (pending link, processing snoozed link, archived/filed/no-url/note pending)
    // and assert 100% equivalence with `inbox::list_active(conn, true)`.
    {
        let tx = conn.transaction().expect("tx");
        let cases = [
            (
                "link_pending",
                "link",
                Some("https://a.test"),
                "pending",
                None,
                None,
                None,
                NOW_MS + 2,
            ),
            (
                "link_proc_snoozed",
                "link",
                Some("https://b.test"),
                "processing",
                None,
                None,
                Some(NOW_MS + 1000),
                NOW_MS + 1,
            ),
            (
                "link_no_url",
                "link",
                None,
                "pending",
                None,
                None,
                None,
                NOW_MS + 3,
            ),
            (
                "link_archived",
                "link",
                Some("https://c.test"),
                "pending",
                None,
                Some(NOW_MS),
                None,
                NOW_MS + 4,
            ),
            (
                "link_filed",
                "link",
                Some("https://d.test"),
                "pending",
                Some(NOW_MS),
                None,
                None,
                NOW_MS + 5,
            ),
            (
                "note_pending",
                "note",
                Some("https://e.test"),
                "pending",
                None,
                None,
                None,
                NOW_MS + 6,
            ),
        ];
        for (id, typ, url, status, filed, archived, snoozed, created) in cases {
            let payload = json!({
                "id": id,
                "type": typ,
                "title": id,
                "processingStatus": status,
                "sourceUrl": url,
                "clock": {"dev": 1}
            })
            .to_string();
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('inbox', ?1, ?2, 'full', ?3)",
                params![id, payload, NOW_MS],
            )
            .expect("sync");
            tx.execute(
                "INSERT INTO inbox_items (id, type, title, source_url, filed_at, archived_at, snoozed_until, created_at)
                 VALUES (?1, ?2, ?1, ?3, ?4, ?5, ?6, ?7)",
                params![id, typ, url, filed, archived, snoozed, created],
            )
            .expect("inbox");
        }
        tx.commit().expect("commit");
    }

    let expected: Vec<String> = inbox::list_active(&conn, true)
        .expect("list_active")
        .into_iter()
        .filter(|item| {
            item.item_type == "link"
                && item.source_url.is_some()
                && matches!(
                    item.processing_status.as_deref(),
                    Some("pending" | "processing")
                )
        })
        .map(|item| item.id)
        .collect();
    let actual = inbox::unfetched_link_ids(&conn).expect("unfetched");
    assert_eq!(actual, expected);
    assert_eq!(actual, vec!["link_pending", "link_proc_snoozed"]);

    conn.execute_batch("ANALYZE;").expect("analyze");
    check_plans(&conn, "after ANALYZE");
}

#[test]
fn calendar_tasks_and_reminders_queries_use_additive_indexes_before_and_after_analyze() {
    let mut conn = Connection::open_in_memory().expect("open");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");

    {
        let tx = conn.transaction().expect("tx");
        for i in 0..500usize {
            let due = format!("2026-{:02}-{:02}", (i % 12) + 1, (i % 28) + 1);
            let rep =
                (i < 10).then_some(r#"{"frequency":"weekly","interval":1,"endType":"never"}"#);
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, due_date, repeat_config, position)
                 VALUES (?1, 'T', 'p1', ?2, ?3, ?4)",
                params![format!("t_{i:04}"), due, rep, i as i64],
            )
            .expect("task");
            let status = if i % 5 == 0 { "pending" } else { "dismissed" };
            tx.execute(
                "INSERT INTO reminders (id, target_type, target_id, remind_at, status)
                 VALUES (?1, 'task', ?2, '2027-01-01T00:00:00Z', ?3)",
                params![format!("r_{i:04}"), format!("t_{i:04}"), status],
            )
            .expect("reminder");
        }
        tx.commit().expect("commit");
    }

    let check = |conn: &Connection, stage: &str| {
        let cal_tasks = explain(
            conn,
            "SELECT t.id FROM tasks t
               LEFT JOIN sync_items s ON s.item_type = 'task' AND s.item_id = t.id
              WHERE t.deleted_at IS NULL AND t.due_date IS NOT NULL
                AND t.due_date >= '2026-12-01' AND t.due_date <= '2026-12-31'
                AND (0 OR t.completed_at IS NULL) AND t.archived_at IS NULL
              ORDER BY t.due_date, t.due_time, t.position",
        );
        assert!(
            cal_tasks.iter().any(|s| s.contains("idx_tasks_due_date")),
            "{stage}: cal_tasks plan: {cal_tasks:?}"
        );
        assert!(
            !cal_tasks
                .iter()
                .any(|s| s.starts_with("SCAN t") || s.contains("TEMP B-TREE")),
            "{stage}: cal_tasks scan/sort: {cal_tasks:?}"
        );

        let cal_rep = explain(
            conn,
            "SELECT t.id FROM tasks t
               LEFT JOIN sync_items s ON s.item_type = 'task' AND s.item_id = t.id
              WHERE t.deleted_at IS NULL AND t.repeat_config IS NOT NULL
                AND t.due_date IS NOT NULL AND t.due_date < '2026-12-31'
                AND t.completed_at IS NULL AND t.archived_at IS NULL",
        );
        assert!(
            cal_rep
                .iter()
                .any(|s| s.contains("idx_tasks_repeating_due")),
            "{stage}: cal_rep plan: {cal_rep:?}"
        );

        let rem_pending = explain(
            conn,
            "SELECT id, status, remind_at, snoozed_until FROM reminders
              WHERE deleted_at IS NULL AND status IN ('pending', 'snoozed')",
        );
        assert!(
            rem_pending
                .iter()
                .any(|s| s.contains("idx_reminders_status_remind_at")),
            "{stage}: rem_pending plan: {rem_pending:?}"
        );

        let rem_target = explain(
            conn,
            "SELECT r.id FROM reminders r
              WHERE r.target_type = 'task' AND r.target_id = 't_0001'
                AND r.deleted_at IS NULL
              ORDER BY r.remind_at, r.id",
        );
        assert!(
            rem_target
                .iter()
                .any(|s| s.contains("idx_reminders_target")),
            "{stage}: rem_target plan: {rem_target:?}"
        );
    };

    check(&conn, "before ANALYZE");
    conn.execute_batch("ANALYZE;").expect("analyze");
    check(&conn, "after ANALYZE");
}
