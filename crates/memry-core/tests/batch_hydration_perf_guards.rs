//! Regression, parity, chunk-boundary, and pre-/post-`ANALYZE` query-plan guards for
//! zero-migration batched hydration in `memry-core`:
//! - `projects::contents`, `projects::contents_many`, `projects::names_by_ids`
//! - `note_list::titles_by_ids`, `note_list::file_refs_by_ids`
//! - `tasks::list::titles_by_ids`
//! - `calendar_items::reads::event_titles_by_ids`
//! - `inbox::archived_matching`, `inbox::archived_count`

use std::cell::Cell;
use std::collections::HashMap;

use memry_core::domain::calendar_items::reads;
use memry_core::domain::note_list;
use memry_core::domain::projects;
use memry_core::domain::tasks::list as task_list;
use memry_core::storage::Db;
use memry_core::storage::migrations::{DATA_MIGRATIONS, run};
use memry_core::storage::nested_tx;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, params};
use serde_json::json;

thread_local! {
    static STMT_COUNT: Cell<usize> = const { Cell::new(0) };
}

fn on_stmt(event: TraceEvent<'_>) {
    if matches!(event, TraceEvent::Stmt(_, sql) if !sql.starts_with("-- ")) {
        STMT_COUNT.with(|c| c.set(c.get() + 1));
    }
}

fn count_stmts<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize) {
    STMT_COUNT.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, STMT_COUNT.with(Cell::get))
}

fn explain(conn: &Connection, sql: &str, params: &[&dyn rusqlite::ToSql]) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map(params, |row| row.get::<_, String>(3))
        .expect("query EQP")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect EQP")
}

fn assert_no_table_scan(name: &str, phase: &str, details: &[String], alias: &str) {
    let joined = details.join(" | ");
    let bad = format!("SCAN {alias}");
    for line in details {
        let is_plain_scan = line == &bad
            || (line.starts_with(&format!("{bad} ")) && !line.contains("USING COVERING INDEX"));
        assert!(
            !is_plain_scan,
            "[{phase}] {name} performed table scan on {alias}: {joined}"
        );
    }
}

#[test]
fn batched_sql_queries_use_indexes_pre_and_post_analyze() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        run(conn, DATA_MIGRATIONS)?;
        let tx = nested_tx::begin(conn).expect("tx");
        for i in 0..800i64 {
            let id = format!("n-{i:04}");
            let deleted = (i % 20 == 0).then_some(100i64);
            tx.execute(
                "INSERT INTO notes (id, title, file_type, attachment_id, modified_at, deleted_at)
                 VALUES (?1, ?2, 'markdown', NULL, ?3, ?4)",
                params![id, format!("Note {i}"), 1_700_000_000_000i64 + i, deleted],
            )
            .unwrap();
            if i % 10 != 0 {
                tx.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                     VALUES (?1, ?2, 'markdown', 100, 0, 100)",
                    params![id, format!("notes/{id}.md")],
                )
                .unwrap();
            }
            let pid = format!("p-{i:04}");
            tx.execute(
                "INSERT INTO projects (id, name, color, position, is_inbox, deleted_at)
                 VALUES (?1, ?2, '#fff', ?3, 0, ?4)",
                params![pid, format!("Proj {i}"), i, deleted],
            )
            .unwrap();
            let tid = format!("t-{i:04}");
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, priority, position, deleted_at)
                 VALUES (?1, ?2, 'p-0001', 0, ?3, ?4)",
                params![tid, format!("Task {i}"), i, deleted],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES ('task', ?1, '{}', 'full', 100, ?2)",
                params![tid, deleted],
            )
            .unwrap();
            let eid = format!("e-{i:04}");
            tx.execute(
                "INSERT INTO calendar_events (id, title, start_at, timezone, is_all_day, deleted_at)
                 VALUES (?1, ?2, '2026-01-01T10:00:00Z', 'UTC', 0, ?3)",
                params![eid, format!("Event {i}"), deleted],
            )
            .unwrap();
            let iid = format!("in-{i:04}");
            let archived = (i % 5 == 0).then_some(1_700_000_000_000i64 + i);
            tx.execute(
                "INSERT INTO inbox_items (id, type, title, archived_at, created_at, deleted_at)
                 VALUES (?1, 'note', ?2, ?3, ?4, NULL)",
                params![iid, format!("Inbox {i}"), archived, 1_700_000_000_000i64 + i],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES ('inbox', ?1, '{}', 'full', 100, NULL)",
                params![iid],
            )
            .unwrap();
        }
        tx.commit().expect("commit");

        for phase in ["pre-ANALYZE", "post-ANALYZE"] {
            let p1 = explain(
                conn,
                "SELECT n.id, n.title, n.emoji, ic.icon_color, n.file_type, n.mime_type,
                        f.file_size, n.modified_at, f.path
                   FROM notes n
                   LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id
                   LEFT JOIN note_files f ON f.note_id = n.id
                  WHERE n.id IN (?1, ?2, ?3) AND n.deleted_at IS NULL",
                &[&"n-0001", &"n-0002", &"n-0003"],
            );
            assert_no_table_scan("projects::contents note_rows", phase, &p1, "n");
            assert_no_table_scan("projects::contents icon_colors", phase, &p1, "ic");
            assert_no_table_scan("projects::contents note_files", phase, &p1, "f");

            let p2 = explain(
                conn,
                "SELECT n.id, n.title FROM notes n JOIN note_files f ON f.note_id = n.id
                  WHERE n.deleted_at IS NULL AND n.id IN (?1, ?2, ?3)",
                &[&"n-0001", &"n-0002", &"n-0003"],
            );
            assert_no_table_scan("note_list::titles_by_ids notes", phase, &p2, "n");
            assert_no_table_scan("note_list::titles_by_ids files", phase, &p2, "f");

            let p3 = explain(
                conn,
                "SELECT t.id, t.title FROM tasks t
                   CROSS JOIN sync_items s INDEXED BY sync_items_live
                     ON s.item_type = 'task' AND s.item_id = t.id
                  WHERE t.deleted_at IS NULL AND s.deleted_at IS NULL AND s.payload IS NOT NULL
                    AND t.id IN (?1, ?2, ?3)",
                &[&"t-0001", &"t-0002", &"t-0003"],
            );
            assert_no_table_scan("tasks::list::titles_by_ids tasks", phase, &p3, "t");
            assert_no_table_scan("tasks::list::titles_by_ids sync_items", phase, &p3, "s");

            let p4 = explain(
                conn,
                "SELECT id, name FROM projects WHERE id IN (?1, ?2) AND deleted_at IS NULL",
                &[&"p-0001", &"p-0002"],
            );
            assert_no_table_scan("projects::names_by_ids", phase, &p4, "projects");

            let p5 = explain(
                conn,
                "SELECT id, title FROM calendar_events WHERE id IN (?1, ?2) AND deleted_at IS NULL",
                &[&"e-0001", &"e-0002"],
            );
            assert_no_table_scan(
                "calendar_items::reads::event_titles_by_ids",
                phase,
                &p5,
                "calendar_events",
            );

            let p6 = explain(
                conn,
                "SELECT p.id, s.payload FROM projects p
                   LEFT JOIN sync_items s ON s.item_type = 'project' AND s.item_id = p.id
                  WHERE p.id IN (?1, ?2) AND p.deleted_at IS NULL",
                &[&"p-0001", &"p-0002"],
            );
            assert_no_table_scan("projects::links_of_live_many projects", phase, &p6, "p");
            assert_no_table_scan("projects::links_of_live_many sync_items", phase, &p6, "s");

            let p7 = explain(
                conn,
                "SELECT a.id FROM inbox_items a
                  WHERE a.deleted_at IS NULL AND a.archived_at IS NOT NULL
                    AND (?1 IS NULL OR a.title LIKE ?1 OR a.content LIKE ?1)
                    AND EXISTS (SELECT 1 FROM inbox_view v WHERE v.id = a.id)
                  ORDER BY a.archived_at DESC, a.id
                  LIMIT ?2 OFFSET ?3",
                &[&Option::<String>::None, &50i64, &0i64],
            );
            assert!(
                p7.iter()
                    .any(|line| line.contains("inbox_items_archived")),
                "[{phase}] inbox::archived_matching should use inbox_items_archived: {p7:#?}"
            );

            let p8 = explain(
                conn,
                "SELECT count(*) FROM inbox_items i INDEXED BY inbox_items_archived
                  WHERE i.deleted_at IS NULL AND i.archived_at IS NOT NULL
                    AND (?1 IS NULL OR i.title LIKE ?1 OR i.content LIKE ?1)
                    AND EXISTS (
                      SELECT 1 FROM sync_items s INDEXED BY sync_items_live
                       WHERE s.item_type = 'inbox' AND s.item_id = i.id
                         AND s.deleted_at IS NULL AND s.payload IS NOT NULL
                    )",
                &[&Option::<String>::None],
            );
            assert!(
                p8.iter().any(|line| line.contains("inbox_items_archived"))
                    && p8.iter().any(|line| line.contains("sync_items_live")),
                "[{phase}] inbox::archived_count should use inbox_items_archived + sync_items_live: {p8:#?}"
            );

            conn.execute_batch("ANALYZE").expect("analyze");
        }
        Ok(())
    })
    .expect("EQP checks");
}

#[test]
fn projects_contents_and_many_batch_across_chunk_boundary_with_exact_parity() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        run(conn, DATA_MIGRATIONS)?;
        let tx = nested_tx::begin(conn).expect("tx");
        let mut links = Vec::new();
        // 620 notes (mix of markdown, pdf, deleted, missing file row) + 540 events (>500 chunks).
        for i in 0..620i64 {
            let id = format!("n-{i:04}");
            let file_type = if i % 5 == 0 { "pdf" } else { "markdown" };
            let deleted = (i % 31 == 0).then_some(100i64);
            tx.execute(
                "INSERT INTO notes (id, title, file_type, mime_type, modified_at, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![
                    id,
                    format!("Title {:04}", 1000 - i),
                    file_type,
                    (file_type == "pdf").then_some("application/pdf"),
                    1_700_000_000_000i64 + i,
                    deleted,
                ],
            )
            .unwrap();
            if i % 7 != 0 {
                tx.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                     VALUES (?1, ?2, ?3, ?4, 0, 100)",
                    params![id, format!("folder/{id}.md"), file_type, 100 + i],
                )
                .unwrap();
            }
            links.push(json!({
                "id": format!("ln-{i:04}"),
                "itemType": if i % 3 == 0 { "file" } else { "note" },
                "itemId": id,
                "position": i % 4,
                "pinned": i64::from(i % 2 == 0),
                "createdAt": "2026-01-01T00:00:00.000Z"
            }));
        }
        // Duplicate link to the same note must preserve both entries, matching legacy loop.
        links.push(json!({
            "id": "ln-dup",
            "itemType": "note",
            "itemId": "n-0001",
            "position": 0,
            "pinned": 1,
            "createdAt": "2026-01-02T00:00:00.000Z"
        }));
        for i in 0..540i64 {
            let id = format!("e-{i:04}");
            let deleted = (i % 29 == 0).then_some(100i64);
            tx.execute(
                "INSERT INTO calendar_events (id, title, start_at, timezone, is_all_day, deleted_at)
                 VALUES (?1, ?2, ?3, 'UTC', 0, ?4)",
                params![
                    id,
                    format!("Evt {i}"),
                    format!("2026-05-{:02}T{:02}:00:00Z", (i % 28) + 1, i % 24),
                    deleted
                ],
            )
            .unwrap();
            links.push(json!({
                "id": format!("le-{i:04}"),
                "itemType": "calendar_event",
                "itemId": id,
                "position": i,
                "pinned": 0,
                "createdAt": "2026-01-01T00:00:00.000Z"
            }));
        }
        let payload = json!({ "id": "proj-big", "name": "Big", "links": links }).to_string();
        tx.execute(
            "INSERT INTO projects (id, name, color, position, is_inbox, deleted_at)
             VALUES ('proj-big', 'Big', '#fff', 0, 0, NULL),
                    ('proj-empty', 'Empty', '#fff', 1, 0, NULL),
                    ('proj-del', 'Del', '#fff', 2, 0, 100)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
             VALUES ('project', 'proj-big', ?1, 'full', 100, NULL),
                    ('project', 'proj-empty', '{}', 'full', 100, NULL)",
            params![payload],
        )
        .unwrap();
        tx.commit().expect("commit");

        // Statement count: 1 get + 1 sync_items load + 2 note chunks + 2 event chunks = 6 stmts!
        let (big, stmts) = count_stmts(conn, || projects::contents(conn, "proj-big"));
        let big = big?;
        assert_eq!(stmts, 6, "expected 6 batched statements, got {stmts}");

        // Verify path population matches `note_files` presence.
        let note_1 = big.notes.iter().find(|n| n.id == "n-0001").unwrap();
        assert_eq!(note_1.path.as_deref(), Some("folder/n-0001.md"));
        let note_7 = big.notes.iter().find(|n| n.id == "n-0007").unwrap();
        assert_eq!(note_7.path, None);
        assert!(big.notes.iter().all(|n| n.id != "n-0031"), "deleted note excluded");
        // Duplicate link to n-0001 yields 2 entries.
        assert_eq!(big.notes.iter().filter(|n| n.id == "n-0001").count(), 2);
        // Events sorted by start_at ascending.
        assert!(
            big.events
                .windows(2)
                .all(|w| w[0].start_at <= w[1].start_at)
        );

        // `contents_many` matches individual `contents` calls and drops deleted/ghost projects.
        let (many, many_stmts) = count_stmts(conn, || {
            projects::contents_many(conn, &["proj-big", "proj-empty", "proj-del", "ghost"])
        });
        let many = many?;
        assert_eq!(many_stmts, 5, "expected 5 batched statements, got {many_stmts}");
        assert_eq!(many.get("proj-big"), Some(&big));
        assert_eq!(
            many.get("proj-empty"),
            Some(&projects::ProjectContents::default())
        );
        assert!(!many.contains_key("proj-del"));
        assert!(!many.contains_key("ghost"));

        // Empty input runs 0 queries.
        let (empty, empty_stmts) = count_stmts(conn, || projects::contents_many(conn, &[]));
        assert!(empty?.is_empty());
        assert_eq!(empty_stmts, 0);
        Ok(())
    })
    .expect("projects contents batching");
}

#[test]
fn note_task_project_event_title_batches_match_single_lookups_across_chunk_boundary() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        run(conn, DATA_MIGRATIONS)?;
        let tx = nested_tx::begin(conn).expect("tx");
        let n = 620i64;
        for i in 0..n {
            let id = format!("id-{i:04}");
            let deleted = (i % 15 == 0).then_some(100i64);
            let file_type = if i % 4 == 0 { "pdf" } else { "markdown" };
            let att_id = (i % 8 == 0).then(|| format!("att-{i:04}"));
            tx.execute(
                "INSERT INTO notes (id, title, file_type, attachment_id, deleted_at)
                 VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, format!("Note {i}"), file_type, att_id, deleted],
            )
            .unwrap();
            if i % 9 != 0 {
                tx.execute(
                    "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                     VALUES (?1, ?2, ?3, 50, 0, 100)",
                    params![id, format!("notes/{id}.md"), file_type],
                )
                .unwrap();
            }
            let archived = (i % 11 == 0).then_some("2026-01-01T00:00:00Z");
            tx.execute(
                "INSERT INTO projects (id, name, color, position, is_inbox, archived_at, deleted_at)
                 VALUES (?1, ?2, '#fff', ?3, 0, ?4, ?5)",
                params![id, format!("Project {i}"), i, archived, deleted],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO tasks (id, title, project_id, priority, position, deleted_at)
                 VALUES (?1, ?2, 'id-0001', 0, ?3, ?4)",
                params![id, format!("Task {i}"), i, deleted],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES ('task', ?1, '{}', 'full', 100, ?2)",
                params![id, deleted],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO calendar_events (id, title, start_at, timezone, is_all_day, deleted_at)
                 VALUES (?1, ?2, '2026-01-01T10:00:00Z', 'UTC', 0, ?3)",
                params![id, format!("Event {i}"), deleted],
            )
            .unwrap();
        }
        // Journal entry with a `note_files` row must NOT appear in `titles_by_ids` (matching `by_id`).
        tx.execute(
            "INSERT INTO journal_entries (id, date, deleted_at) VALUES ('j-1', '2026-04-01', NULL)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
             VALUES ('j-1', 'journal/2026-04-01.md', 'markdown', 10, 0, 100)",
            [],
        )
        .unwrap();
        tx.commit().expect("commit");

        let mut owned: Vec<String> = (0..n).map(|i| format!("id-{i:04}")).collect();
        owned.push("j-1".to_owned());
        owned.push("ghost".to_owned());
        owned.push("id-0001".to_owned()); // duplicate
        let refs: Vec<&str> = owned.iter().map(String::as_str).collect();

        // Empty inputs run 0 statements.
        let (_, s0) = count_stmts(conn, || note_list::titles_by_ids(conn, &[]));
        assert_eq!(s0, 0);
        let (_, s1) = count_stmts(conn, || task_list::titles_by_ids(conn, &[]));
        assert_eq!(s1, 0);
        let (_, s2) = count_stmts(conn, || projects::names_by_ids(conn, &[]));
        assert_eq!(s2, 0);
        let (_, s3) = count_stmts(conn, || reads::event_titles_by_ids(conn, &[]));
        assert_eq!(s3, 0);

        // 622 unique ids -> 2 chunks of <=500.
        let (note_titles, stmts) = count_stmts(conn, || note_list::titles_by_ids(conn, &refs));
        let note_titles = note_titles?;
        assert_eq!(stmts, 2);
        assert!(!note_titles.contains_key("j-1"), "journals excluded like by_id");
        assert!(!note_titles.contains_key("ghost"));
        let expected_notes: HashMap<String, String> = (0..n)
            .filter(|i| i % 15 != 0 && i % 9 != 0)
            .map(|i| (format!("id-{i:04}"), format!("Note {i}")))
            .collect();
        assert_eq!(note_titles, expected_notes);

        let (file_refs, stmts) = count_stmts(conn, || note_list::file_refs_by_ids(conn, &refs));
        let file_refs = file_refs?;
        assert_eq!(stmts, 2);
        assert_eq!(file_refs.len(), expected_notes.len());
        assert_eq!(file_refs["id-0008"].attachment_id.as_deref(), Some("att-0008"));
        assert_eq!(file_refs["id-0008"].file_type, "pdf");

        let (task_titles, stmts) = count_stmts(conn, || task_list::titles_by_ids(conn, &refs));
        let task_titles = task_titles?;
        assert_eq!(stmts, 2);
        assert_eq!(task_titles.len(), (0..n).filter(|i| i % 15 != 0).count());

        let (proj_names, stmts) = count_stmts(conn, || projects::names_by_ids(conn, &refs));
        let proj_names = proj_names?;
        assert_eq!(stmts, 2);
        assert!(proj_names.contains_key("id-0011"), "archived project included");
        assert!(!proj_names.contains_key("id-0015"), "deleted project excluded");

        let (event_titles, stmts) = count_stmts(conn, || reads::event_titles_by_ids(conn, &refs));
        let event_titles = event_titles?;
        assert_eq!(stmts, 2);
        assert_eq!(event_titles.len(), (0..n).filter(|i| i % 15 != 0).count());
        Ok(())
    })
    .expect("title batch parity");
}
