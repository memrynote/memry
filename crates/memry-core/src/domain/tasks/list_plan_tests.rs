//! The task reads probe each task's `sync_items` record through the
//! `sync_items_live` partial index (migration 0054, #7585), not the table row.

use super::LIVE;
use crate::storage::{open_data, open_index};

fn plan_on(conn: &rusqlite::Connection, sql: &str) -> Vec<String> {
    let mut statement = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("explain");
    statement
        .query_map([], |row| row.get::<_, String>(3))
        .expect("query plan")
        .collect::<Result<Vec<_>, _>>()
        .expect("rows")
}

fn plan(sql: &str) -> Vec<String> {
    let dir = tempfile::tempdir().expect("temp dir");
    let db = open_data(&dir.path().join("data.db")).expect("open data.db");
    db.read_blocking(|conn| Ok(plan_on(conn, sql)))
        .expect("plan")
}

#[test]
fn the_task_reads_probe_live_records_through_the_partial_index() {
    let reads = [
        // `page`: the ordered page scan and the `total` count.
        format!(
            "SELECT t.id {LIVE} AND t.completed_at IS NULL AND t.archived_at IS NULL
              ORDER BY t.position ASC, t.id"
        ),
        format!("SELECT COUNT(*) {LIVE} AND t.completed_at IS NULL AND t.archived_at IS NULL"),
        // `stats::stats`.
        format!(
            "SELECT COUNT(*), COALESCE(SUM(t.due_date < '2026-04-16'), 0)
             {LIVE} AND t.archived_at IS NULL"
        ),
        // `subtasks` and the dated views (`ids_where`).
        format!("SELECT t.id {LIVE} AND t.parent_id = 'a1' ORDER BY t.position, t.id"),
    ];
    for sql in &reads {
        let steps = plan(sql);
        assert!(
            steps
                .iter()
                .any(|step| step.contains("sync_items") && step.contains("sync_items_live")),
            "{sql}\n{steps:?}"
        );
    }
}

#[test]
fn day_context_and_indexed_property_plans_hold_pre_and_post_analyze() {
    let dir = tempfile::tempdir().expect("temp dir");
    let data = open_data(&dir.path().join("data.db")).expect("open data.db");
    let index = open_index(&dir.path().join("index.db"))
        .expect("open index.db")
        .db;

    // Seed realistic rows so post-ANALYZE stats reflect skewed production cardinalities.
    data.call_blocking(|conn| {
        let tx = crate::storage::nested_tx::begin(conn).map_err(crate::domain::notes::failed)?;
        for i in 0..500_i64 {
            let id = format!("t-{i:04}");
            let due = format!("2026-{:02}-{:02}", (i % 12) + 1, (i % 28) + 1);
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, position, due_date)
                 VALUES (?1, 'task', 'inbox', ?2, ?3)",
                rusqlite::params![id, i, due],
            )
            .map_err(crate::domain::notes::failed)?;
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('task', ?1, '{}', 'ok', 100)",
                rusqlite::params![id],
            )
            .map_err(crate::domain::notes::failed)?;
        }
        tx.commit().map_err(crate::domain::notes::failed)
    })
    .expect("seed data");

    index
        .call_blocking(|conn| {
            let tx =
                crate::storage::nested_tx::begin(conn).map_err(crate::domain::notes::failed)?;
            for i in 0..500_i64 {
                let id = format!("n-{i:04}");
                tx.execute(
                    "INSERT INTO note_stats (
                        note_id, file_hash, word_count, character_count, snippet,
                        task_ids, header_tags, header_read, indexed_at
                     ) VALUES (?1, 'h', 0, 0, '', '[]', '[]', 1, 100)",
                    rusqlite::params![id],
                )
                .map_err(crate::domain::notes::failed)?;
                tx.execute(
                    "INSERT INTO note_properties (note_id, name, value, type)
                     VALUES (?1, 'mood', 'good', 'text')",
                    rusqlite::params![id],
                )
                .map_err(crate::domain::notes::failed)?;
            }
            tx.commit().map_err(crate::domain::notes::failed)
        })
        .expect("seed index");

    let check_data = |phase: &str| {
        let overdue_sql = format!(
            "SELECT COUNT(*) {LIVE}
                AND t.archived_at IS NULL
                AND t.completed_at IS NULL
                AND t.due_date IS NOT NULL
                AND t.due_date > ''
                AND t.due_date < '2026-06-15'"
        );
        let due_sql = format!(
            "SELECT t.id {LIVE}
                AND t.archived_at IS NULL
                AND t.completed_at IS NULL
                AND t.due_date IS NOT NULL
                AND t.due_date = '2026-06-15'
             ORDER BY t.position, t.id"
        );
        let live_one_sql = "SELECT n.id, f.path, n.file_type, n.attachment_id,
                                   COALESCE(f.local_only, 0), n.attachment_references
                              FROM notes n LEFT JOIN note_files f ON f.note_id = n.id
                             WHERE n.deleted_at IS NULL AND n.id = 'n-0001'";
        data.read_blocking(|conn| {
            for (name, sql) in [("overdue", &overdue_sql), ("due", &due_sql)] {
                let steps = plan_on(conn, sql);
                assert!(
                    steps.iter().any(|s| s.contains("idx_tasks_due_date")),
                    "{phase} {name} must use idx_tasks_due_date: {steps:?}"
                );
                assert!(
                    steps.iter().any(|s| s.contains("sync_items_live")),
                    "{phase} {name} must probe sync_items_live: {steps:?}"
                );
            }
            let one_steps = plan_on(conn, live_one_sql);
            assert!(
                one_steps
                    .iter()
                    .any(|s| s.contains("SEARCH n USING INDEX sqlite_autoindex_notes_1")),
                "{phase} live_notes(Some) must PK-seek notes: {one_steps:?}"
            );
            Ok(())
        })
        .expect("check data plans");
    };

    let check_index = |phase: &str| {
        let stats_sql = "SELECT note_id, file_hash, indexed_at FROM note_stats
                          WHERE note_id IN (SELECT value FROM json_each('[\"n-0001\"]'))
                            AND header_read = 1 AND file_hash IS NOT NULL";
        let props_sql = "SELECT note_id, name, value, type, rowid FROM note_properties
                          WHERE note_id IN (SELECT value FROM json_each('[\"n-0001\"]'))";
        index
            .read_blocking(|conn| {
                let stats_steps = plan_on(conn, stats_sql);
                assert!(
                    stats_steps.iter().any(|s| s
                        .contains("SEARCH note_stats USING INDEX sqlite_autoindex_note_stats_1")),
                    "{phase} note_stats json_each must seek PK: {stats_steps:?}"
                );
                let props_steps = plan_on(conn, props_sql);
                assert!(
                    props_steps.iter().any(|s| s.contains(
                        "SEARCH note_properties USING INDEX sqlite_autoindex_note_properties_1"
                    )),
                    "{phase} note_properties json_each must seek PK: {props_steps:?}"
                );
                Ok(())
            })
            .expect("check index plans");
    };

    check_data("pre-ANALYZE");
    check_index("pre-ANALYZE");

    data.call_blocking(|conn| {
        conn.execute_batch("ANALYZE")
            .map_err(crate::domain::notes::failed)
    })
    .expect("analyze data");
    index
        .call_blocking(|conn| {
            conn.execute_batch("ANALYZE")
                .map_err(crate::domain::notes::failed)
        })
        .expect("analyze index");

    check_data("post-ANALYZE");
    check_index("post-ANALYZE");
}

#[test]
fn cli_task_bookmark_and_carried_plans_hold_pre_and_post_analyze() {
    let dir = tempfile::tempdir().expect("temp dir");
    let data = open_data(&dir.path().join("data.db")).expect("open data.db");

    data.call_blocking(|conn| {
        let tx = crate::storage::nested_tx::begin(conn).map_err(crate::domain::notes::failed)?;
        for i in 0..600_i64 {
            let id = format!("t-{i:04}");
            let proj = format!("proj-{:02}", i % 20);
            let due = if i % 4 == 0 {
                Some(format!("2026-{:02}-{:02}", (i % 12) + 1, (i % 28) + 1))
            } else {
                None
            };
            let parent = (i % 5 == 0 && i >= 5).then(|| format!("t-{:04}", i - 5));
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, parent_id, position, due_date, linked_note_ids)
                 VALUES (?1, 'task', ?2, ?3, ?4, ?5, ?6)",
                rusqlite::params![id, proj, parent, i, due, format!("[\"n-{:04}\"]", i % 600)],
            )
            .map_err(crate::domain::notes::failed)?;
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('task', ?1, '{}', 'ok', 100)",
                rusqlite::params![id],
            )
            .map_err(crate::domain::notes::failed)?;

            let nid = format!("n-{i:04}");
            let path = format!("dir{:02}/note-{i:04}.md", i % 20);
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'markdown', 100)",
                rusqlite::params![nid, path],
            )
            .map_err(crate::domain::notes::failed)?;

            let bid = format!("bmk_note_{nid}");
            tx.execute(
                "INSERT INTO bookmarks (id, item_type, item_id, position, created_at)
                 VALUES (?1, 'note', ?2, ?3, 100)",
                rusqlite::params![bid, nid, i],
            )
            .map_err(crate::domain::notes::failed)?;
        }
        tx.commit().map_err(crate::domain::notes::failed)
    })
    .expect("seed data");

    let check = |phase: &str| {
        let due_on_sql = format!(
            "SELECT t.id {LIVE}
                AND t.archived_at IS NULL
                AND t.completed_at IS NULL
                AND t.due_date IS NOT NULL
                AND t.due_date = '2026-06-15'"
        );
        let due_between_sql = format!(
            "SELECT t.id {LIVE}
                AND t.archived_at IS NULL
                AND t.completed_at IS NULL
                AND t.due_date IS NOT NULL
                AND t.due_date >= '2026-06-15'
                AND t.due_date <= '2026-06-22'"
        );
        let overdue_sql = format!(
            "SELECT t.id {LIVE}
                AND t.archived_at IS NULL
                AND t.completed_at IS NULL
                AND t.due_date IS NOT NULL
                AND t.due_date > ''
                AND t.due_date < '2026-03-01'"
        );
        let all_stats_sql = format!(
            "SELECT COUNT(*),
                    COALESCE(SUM(t.completed_at IS NOT NULL AND t.completed_at <> ''), 0),
                    COALESCE(SUM(t.archived_at IS NOT NULL AND t.archived_at <> ''), 0),
                    COALESCE(SUM(COALESCE(t.completed_at, '') = ''
                                 AND t.due_date IS NOT NULL
                                 AND t.due_date <> ''
                                 AND t.due_date < '2026-06-15'), 0),
                    COALESCE(SUM(COALESCE(t.completed_at, '') = ''
                                 AND t.due_date IS NOT NULL
                                 AND t.due_date <> ''
                                 AND t.due_date = '2026-06-15'), 0)
             {LIVE}"
        );
        let next_pos_sql =
            format!("SELECT COALESCE(MAX(t.position) + 1, 0) {LIVE} AND t.project_id = 'proj-01'");
        let existing_sql = format!("SELECT t.id {LIVE} AND t.id IN ('t-0001', 't-0002', 't-0003')");
        let carried_tasks_sql =
            format!("SELECT t.id, t.linked_note_ids {LIVE} AND t.id IN ('t-0001', 't-0002')");
        let parent_list: String = (0..50)
            .map(|k| format!("'t-{:04}'", k * 5))
            .collect::<Vec<_>>()
            .join(", ");
        let subtask_refs_sql = format!(
            "SELECT t.parent_id, t.id, t.source_note_id, t.linked_note_ids
             {LIVE} AND t.parent_id IN ({parent_list})
             ORDER BY t.parent_id, t.position, t.id"
        );
        let note_files_ids_sql =
            "SELECT note_id, path FROM note_files WHERE note_id IN ('n-0001', 'n-0002')";
        let note_files_exist_sql =
            "SELECT note_id FROM note_files WHERE note_id IN ('n-0001', 'n-0002')";
        let note_files_prefix_sql = "SELECT note_id, path FROM note_files WHERE path >= 'dir01/' AND path < 'dir010' ORDER BY path";
        let bookmark_live_ids_sql = "SELECT id FROM bookmarks WHERE item_type = 'note' AND item_id = 'n-0001' AND deleted_at IS NULL ORDER BY id";

        data.read_blocking(|conn| {
            for (name, sql) in [
                ("open_due_on", &due_on_sql),
                ("open_due_between", &due_between_sql),
                ("open_overdue", &overdue_sql),
            ] {
                let steps = plan_on(conn, sql);
                assert!(
                    steps.iter().any(|s| s.contains("idx_tasks_due_date")),
                    "{phase} {name} must drive from idx_tasks_due_date: {steps:?}"
                );
                assert!(
                    steps.iter().any(|s| s.contains("sync_items_live")),
                    "{phase} {name} must probe sync_items_live: {steps:?}"
                );
                assert!(
                    !steps.iter().any(|s| s.starts_with("SCAN t")),
                    "{phase} {name} must not scan tasks: {steps:?}"
                );
            }

            let stats_steps = plan_on(conn, &all_stats_sql);
            assert!(
                stats_steps.iter().any(|s| s.contains("sync_items_live")),
                "{phase} all_stats must probe sync_items_live: {stats_steps:?}"
            );

            let pos_steps = plan_on(conn, &next_pos_sql);
            assert!(
                pos_steps.iter().any(|s| s.contains("SEARCH t USING")
                    && (s.contains("idx_tasks_live_project")
                        || s.contains("tasks_project_parent"))),
                "{phase} next_project_position must index-seek project_id: {pos_steps:?}"
            );
            assert!(
                pos_steps.iter().any(|s| s.contains("sync_items_live")),
                "{phase} next_project_position must probe sync_items_live: {pos_steps:?}"
            );
            assert!(
                !pos_steps.iter().any(|s| s.starts_with("SCAN t")),
                "{phase} next_project_position must not scan tasks: {pos_steps:?}"
            );

            for (name, sql) in [
                ("existing_ids", &existing_sql),
                ("filter_carried_tasks", &carried_tasks_sql),
            ] {
                let steps = plan_on(conn, sql);
                assert!(
                    steps
                        .iter()
                        .any(|s| s.contains("SEARCH t USING INDEX sqlite_autoindex_tasks_1")),
                    "{phase} {name} must PK-seek tasks: {steps:?}"
                );
                assert!(
                    steps.iter().any(|s| s.contains("sync_items_live")),
                    "{phase} {name} must probe sync_items_live: {steps:?}"
                );
            }

            let subtask_steps = plan_on(conn, &subtask_refs_sql);
            assert!(
                subtask_steps
                    .iter()
                    .any(|s| s.contains("SEARCH t USING INDEX tasks_parent")),
                "{phase} note_refs_for_tasks subtasks must seek tasks_parent: {subtask_steps:?}"
            );
            assert!(
                subtask_steps.iter().any(|s| s.contains("sync_items_live")),
                "{phase} note_refs_for_tasks subtasks must probe sync_items_live: {subtask_steps:?}"
            );
            assert!(
                !subtask_steps.iter().any(|s| s.starts_with("SCAN t")),
                "{phase} note_refs_for_tasks subtasks must not scan tasks: {subtask_steps:?}"
            );
            assert!(
                !subtask_steps.iter().any(|s| s.contains("TEMP B-TREE")),
                "{phase} note_refs_for_tasks subtasks must not temp-sort: {subtask_steps:?}"
            );

            let nf_ids_steps = plan_on(conn, note_files_ids_sql);
            assert!(
                nf_ids_steps
                    .iter()
                    .any(|s| s
                        .contains("SEARCH note_files USING INDEX sqlite_autoindex_note_files_1")),
                "{phase} resolve_delete_targets(ids) must PK-seek note_files: {nf_ids_steps:?}"
            );

            let nf_exist_steps = plan_on(conn, note_files_exist_sql);
            assert!(
                nf_exist_steps
                    .iter()
                    .any(|s| s.contains("sqlite_autoindex_note_files_1")),
                "{phase} surviving note_files check must PK-seek note_files: {nf_exist_steps:?}"
            );

            let nf_prefix_steps = plan_on(conn, note_files_prefix_sql);
            assert!(
                nf_prefix_steps
                    .iter()
                    .any(|s| s
                        .contains("SEARCH note_files USING INDEX sqlite_autoindex_note_files_2")),
                "{phase} resolve_delete_targets(folders) must use UNIQUE(path): {nf_prefix_steps:?}"
            );
            assert!(
                !nf_prefix_steps.iter().any(|s| s.contains("TEMP B-TREE")),
                "{phase} resolve_delete_targets(folders) must not temp-sort: {nf_prefix_steps:?}"
            );

            let bmk_steps = plan_on(conn, bookmark_live_ids_sql);
            assert!(
                bmk_steps
                    .iter()
                    .any(|s| s.contains("SEARCH bookmarks USING")
                        && s.contains("idx_bookmarks_item")),
                "{phase} bookmarks::live_ids must seek idx_bookmarks_item: {bmk_steps:?}"
            );
            assert!(
                !bmk_steps.iter().any(|s| s.contains("TEMP B-TREE")),
                "{phase} bookmarks::live_ids must not temp-sort: {bmk_steps:?}"
            );

            Ok(())
        })
        .expect("check data plans");
    };

    check("pre-ANALYZE");
    data.call_blocking(|conn| {
        conn.execute_batch("ANALYZE")
            .map_err(crate::domain::notes::failed)
    })
    .expect("analyze data");
    check("post-ANALYZE");
}
