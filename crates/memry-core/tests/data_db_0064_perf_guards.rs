//! Regression and query-plan tests for data.db migration 0064
//! (`large_notes_suggest_links_attach_indexes`) and batched `note_stats::day_stats_of`.
//! Every query plan is asserted BOTH pre-`ANALYZE` (matching production) and
//! post-`ANALYZE`. Complexity checks assert plans and statement counts, never
//! wall-clock time.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};

use memry_core::api::large_notes::warn_bytes;
use memry_core::domain::calendar_items::alerts::{AlertEvalOptions, process_due_alerts};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::domain::inbox::suggest_history;
#[cfg(feature = "markdown")]
use memry_core::domain::note_stats::{self, MeasuredFile, NoteStatsRow};
use memry_core::domain::note_tasks::note_project_ids;
use memry_core::domain::projects::projects_for_item;
use memry_core::domain::{attachment_uploads, attachments};
use memry_core::protocol::envelope::NOTE_SYNC_MAX_BYTES;
use memry_core::storage::Db;
#[cfg(feature = "markdown")]
use memry_core::storage::migrations::INDEX_MIGRATIONS;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, latest_version};
use memry_core::sync::attachments::store::download_failures::{self, FailureReason};
use memry_core::sync::hardening::body_state::{self, SizeStatus};
#[cfg(feature = "markdown")]
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, params};

#[cfg(feature = "markdown")]
thread_local! {
    static STMT_COUNT: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(feature = "markdown")]
fn on_stmt(event: TraceEvent<'_>) {
    if matches!(event, TraceEvent::Stmt(_, sql) if !sql.starts_with("-- ")) {
        STMT_COUNT.with(|c| c.set(c.get() + 1));
    }
}

#[cfg(feature = "markdown")]
fn count_stmts<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize) {
    STMT_COUNT.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, STMT_COUNT.with(std::cell::Cell::get))
}

fn explain(conn: &Connection, sql: &str) -> Vec<String> {
    explain_params(conn, sql, [])
}

fn explain_params<P: rusqlite::Params>(conn: &Connection, sql: &str, params: P) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EQP");
    stmt.query_map(params, |row| row.get::<_, String>(3))
        .expect("query EQP")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect EQP")
}

fn assert_no_table_scan(name: &str, phase: &str, details: &[String], table_alias: &str) {
    let joined = details.join(" | ");
    let bad = format!("SCAN {table_alias}");
    for line in details {
        let is_plain_scan = line == &bad
            || (line.starts_with(&format!("{bad} ")) && !line.contains("USING COVERING INDEX"));
        assert!(
            !is_plain_scan,
            "[{phase}] {name} performed table scan on {table_alias}: {joined}"
        );
    }
}

fn seed_realistic_data(conn: &Connection) {
    let warn = warn_bytes();
    let tx = conn.unchecked_transaction().unwrap();
    for i in 0..800i64 {
        let id = format!("n-{i:04}");
        let deleted = (i % 100 == 0).then_some(1i64);
        let att_id = (i % 80 == 1).then(|| format!("bin-att-{i:04}"));
        let file_type = if att_id.is_some() { "pdf" } else { "markdown" };
        tx.execute(
            "INSERT INTO notes (id, title, file_type, attachment_id, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, format!("Note {i}"), file_type, att_id, deleted],
        )
        .unwrap();
        let file_size: Option<i64> = if i == 5 {
            None
        } else if i == 6 {
            Some(warn)
        } else if i == 7 {
            Some(NOTE_SYNC_MAX_BYTES as i64 + 10)
        } else {
            Some(1024 + i)
        };
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
             VALUES (?1, ?2, ?3, ?4, ?5, 100)",
            params![
                id,
                format!("notes/{id}.md"),
                file_type,
                file_size,
                i64::from(i % 50 == 2)
            ],
        )
        .unwrap();
    }
    for i in 0..400i64 {
        let id = format!("in-{i:04}");
        let filed = i % 3 != 0;
        let dest = format!("projects/dest-{:02}", i % 20);
        let action = if i % 4 == 0 { "note" } else { "folder" };
        tx.execute(
            "INSERT INTO inbox_items (id, type, title, filed_at, filed_to, filed_action, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                if i % 5 == 0 { "link" } else { "note" },
                format!("Cap {i}"),
                filed.then_some(1_000 + i),
                filed.then_some(dest),
                filed.then_some(action),
                (i % 41 == 0).then_some(1i64),
            ],
        )
        .unwrap();
    }
    for p in 0..15i64 {
        tx.execute(
            "INSERT INTO projects (id, name, color, position, deleted_at)
             VALUES (?1, ?2, '#fff', ?3, ?4)",
            params![
                format!("p-{p:02}"),
                format!("Project {p:02}"),
                p,
                (p == 14).then_some(1i64)
            ],
        )
        .unwrap();
    }
    for i in 0..600i64 {
        let item_type = match i % 3 {
            0 => "note",
            1 => "calendar_event",
            _ => "task",
        };
        tx.execute(
            "INSERT INTO project_links (id, project_id, item_type, item_id, position, created_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                format!("pl-{i:04}"),
                format!("p-{:02}", i % 15),
                item_type,
                format!("item-{:03}", i % 120),
                i % 10,
                10_000 + i,
                (i % 25 == 0).then_some(1i64),
            ],
        )
        .unwrap();
    }
    for i in 0..400i64 {
        let id = format!("att-{i:04}");
        let downloaded = i >= 12;
        tx.execute(
            "INSERT INTO attachments (attachment_id, note_refs, remote_size, local_path)
             VALUES (?1, ?2, ?3, ?4)",
            params![
                id,
                if i % 10 == 9 { "[]" } else { "[\"n-0001\"]" },
                100 + i,
                downloaded.then(|| format!("images/{id}")),
            ],
        )
        .unwrap();
    }
    for i in 0..20i64 {
        let att_id = format!("att-{i:04}");
        download_failures::record_failure(
            &tx,
            "*",
            &att_id,
            FailureReason::Transient,
            "503",
            5_000 + i,
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_attachment_uploads (attachment_id, note_id, created_at)
             VALUES (?1, ?2, ?3)",
            params![format!("up-{i:04}"), format!("n-{:04}", i % 5), 1_000 + i],
        )
        .unwrap();
    }
    for i in 0..600i64 {
        tx.execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, corrupt_reason)
             VALUES ('note', ?1, '{}', 'full', ?2, ?3)",
            params![
                format!("si-{i:04}"),
                1_000 + i,
                (i < 3).then_some("payload is not valid JSON"),
            ],
        )
        .unwrap();
    }
    for i in 0..400i64 {
        let day = 1 + (i % 28);
        let month = 1 + ((i / 28) % 12);
        let start = format!("2026-{month:02}-{day:02}T10:00:00.000Z");
        tx.execute(
            "INSERT INTO calendar_events (id, title, start_at, reminders, archived_at, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                format!("ev-{i:04}"),
                format!("Event {i}"),
                start,
                (i % 20 == 0).then_some(
                    "{\"useDefault\":false,\"overrides\":[{\"method\":\"popup\",\"minutes\":10}]}",
                ),
                (i % 40 == 0).then_some("2026-01-01T00:00:00.000Z"),
                (i % 60 == 0).then_some(1i64),
            ],
        )
        .unwrap();
    }
    tx.commit().unwrap();
}

fn assert_all_plans(conn: &Connection, phase: &str) {
    let warn = warn_bytes();

    // 1. large_note_candidates (3-branch deduplicating UNION + CROSS JOIN)
    let large_sql = "SELECT f.note_id, COALESCE(n.title, j.date, ''), f.path
                       FROM (
                         SELECT note_id FROM note_large_files
                         UNION
                         SELECT note_id
                           FROM note_files
                          WHERE file_type = 'markdown' AND local_only = 0 AND file_size IS NULL
                         UNION
                         SELECT note_id
                           FROM note_files
                          WHERE file_type = 'markdown' AND local_only = 0 AND file_size >= ?1
                       ) c
                       CROSS JOIN note_files f ON f.note_id = c.note_id
                       LEFT JOIN notes n ON n.id = f.note_id
                       LEFT JOIN journal_entries j ON j.id = f.note_id
                      WHERE f.file_type = 'markdown' AND f.local_only = 0
                        AND n.deleted_at IS NULL AND j.deleted_at IS NULL";
    let plan = explain_params(conn, large_sql, [warn]);
    let joined = plan.join(" | ");
    assert_eq!(
        plan.iter()
            .filter(|l| l.contains("SEARCH note_files USING COVERING INDEX idx_note_files_md_size"))
            .count(),
        2,
        "[{phase}] large_note_candidates must covering-seek idx_note_files_md_size in both note_files branches: {joined}"
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH f USING INDEX sqlite_autoindex_note_files_1")),
        "[{phase}] large_note_candidates outer join must PK-seek note_files f: {joined}"
    );
    assert_no_table_scan("large_note_candidates", phase, &plan, "note_files");
    assert_no_table_scan("large_note_candidates", phase, &plan, "f");

    // 2a. inbox::suggest_history::filing_patterns
    let fp_sql = "SELECT filed_to, filed_action, count(*),
                         (SELECT l.id FROM inbox_items l
                           WHERE l.deleted_at IS NULL AND l.type = 'note' AND l.filed_at IS NOT NULL
                             AND l.filed_to = i.filed_to AND l.filed_action = i.filed_action
                           ORDER BY l.filed_at DESC, l.id DESC LIMIT 1)
                    FROM inbox_items i
                   WHERE deleted_at IS NULL AND type = 'note' AND filed_at IS NOT NULL
                     AND filed_to IS NOT NULL AND filed_action IS NOT NULL
                   GROUP BY filed_to, filed_action
                   ORDER BY count(*) DESC, filed_to, filed_action
                   LIMIT 10";
    let plan = explain(conn, fp_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH i USING COVERING INDEX idx_inbox_items_filed_patterns")),
        "[{phase}] filing_patterns outer must use covering index: {joined}"
    );
    assert!(
        plan.iter()
            .any(|l| l.contains("SEARCH l USING COVERING INDEX idx_inbox_items_filed_patterns")),
        "[{phase}] filing_patterns subquery must use covering index: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE FOR GROUP BY"),
        "[{phase}] filing_patterns must not use temp B-tree for GROUP BY: {joined}"
    );
    assert_no_table_scan("filing_patterns", phase, &plan, "i");
    assert_no_table_scan("filing_patterns", phase, &plan, "l");

    // 2b. inbox::suggest_history::recent_destinations
    let rd_sql = "SELECT filed_to, count(*) FROM inbox_items
                   WHERE deleted_at IS NULL AND filed_at IS NOT NULL
                     AND filed_action = 'folder' AND filed_to IS NOT NULL
                   GROUP BY filed_to
                   ORDER BY count(*) DESC, filed_to
                   LIMIT 5";
    let plan = explain(conn, rd_sql);
    let joined = plan.join(" | ");
    assert!(
        plan.iter()
            .any(|l| l.contains("USING COVERING INDEX idx_inbox_items_filed_folder")),
        "[{phase}] recent_destinations must use covering index: {joined}"
    );
    assert!(
        !joined.contains("TEMP B-TREE FOR GROUP BY"),
        "[{phase}] recent_destinations must not use temp B-tree for GROUP BY: {joined}"
    );
    assert_no_table_scan("recent_destinations", phase, &plan, "inbox_items");

    // 3. All 5 project_links item lookups
    for (name, sql, forbid_sort) in [
        (
            "projects::contents::projects_for_item",
            "SELECT p.id, p.name, p.color, p.icon
               FROM project_links l
               JOIN projects p ON p.id = l.project_id AND p.deleted_at IS NULL
              WHERE l.item_type = 'note' AND l.item_id = 'item-001' AND l.deleted_at IS NULL
              ORDER BY l.created_at, l.id",
            true,
        ),
        (
            "note_tasks::project::note_project_ids",
            "SELECT l.project_id
               FROM project_links l
               JOIN projects p ON p.id = l.project_id AND p.deleted_at IS NULL
              WHERE l.item_type = 'note' AND l.item_id = 'item-001' AND l.deleted_at IS NULL
              ORDER BY l.created_at, l.id",
            true,
        ),
        (
            "calendar_items::reads::linked_projects",
            "SELECT p.id, p.name, p.color, p.archived_at IS NOT NULL
               FROM project_links l JOIN projects p ON p.id = l.project_id
              WHERE l.deleted_at IS NULL AND p.deleted_at IS NULL
                AND l.item_type = 'calendar_event' AND l.item_id = 'item-001'
              ORDER BY p.name",
            false,
        ),
        (
            "projects::note_property::linked_projects",
            "SELECT DISTINCT l.project_id
               FROM project_links l
               JOIN projects p ON p.id = l.project_id
              WHERE l.item_id = 'item-001' AND l.deleted_at IS NULL AND p.deleted_at IS NULL
              ORDER BY l.project_id",
            false,
        ),
        (
            "tasks::undo_done::is_referenced",
            "SELECT EXISTS (SELECT 1 FROM project_links
                             WHERE item_type = 'task' AND item_id = 'item-001' AND deleted_at IS NULL)",
            true,
        ),
    ] {
        let plan = explain(conn, sql);
        let joined = plan.join(" | ");
        assert!(
            plan.iter()
                .any(|l| l.contains("SEARCH ") && l.contains("USING COVERING INDEX idx_project_links_item_live")),
            "[{phase}] {name} must use covering index idx_project_links_item_live: {joined}"
        );
        if forbid_sort {
            assert!(
                !joined.contains("TEMP B-TREE"),
                "[{phase}] {name} must not use TEMP B-TREE: {joined}"
            );
        }
    }

    // 4a. attachments::missing_downloads
    let md_sql = "SELECT wanted.attachment_id FROM (
                    SELECT attachment_id FROM attachments
                    WHERE local_path IS NULL AND note_refs IS NOT NULL AND note_refs != '[]'
                    UNION
                    SELECT attachment_id FROM notes
                    WHERE deleted_at IS NULL AND attachment_id IS NOT NULL AND attachment_id != ''
                  ) wanted LEFT JOIN attachments cached USING (attachment_id)
                  WHERE cached.local_path IS NULL
                    AND NOT EXISTS (SELECT 1 FROM attachment_download_failures failure
                      WHERE failure.attachment_id = wanted.attachment_id
                        AND (failure.next_attempt_at IS NULL OR failure.next_attempt_at > 1000))
                  ORDER BY cached.remote_size IS NULL, cached.remote_size ASC, wanted.attachment_id ASC";
    let plan = explain(conn, md_sql);
    let joined = plan.join(" | ");
    assert!(
        joined.contains("idx_attachments_wanted_missing"),
        "[{phase}] missing_downloads must use idx_attachments_wanted_missing: {joined}"
    );
    assert!(
        joined.contains("idx_notes_live_attachment_id"),
        "[{phase}] missing_downloads must use idx_notes_live_attachment_id: {joined}"
    );
    assert!(
        joined.contains("idx_attachment_download_failures_att"),
        "[{phase}] missing_downloads must use idx_attachment_download_failures_att: {joined}"
    );
    assert!(
        !joined.contains("AUTOMATIC"),
        "[{phase}] missing_downloads must not build an automatic transient index: {joined}"
    );
    assert_no_table_scan("missing_downloads", phase, &plan, "attachments");
    assert_no_table_scan("missing_downloads", phase, &plan, "notes");
    assert_no_table_scan("missing_downloads", phase, &plan, "failure");

    // 4b. download_failures::clear_attachment
    let plan = explain(
        conn,
        "DELETE FROM attachment_download_failures WHERE attachment_id = 'att-0001'",
    );
    let joined = plan.join(" | ");
    assert!(
        joined.contains(
            "SEARCH attachment_download_failures USING INDEX idx_attachment_download_failures_att"
        ),
        "[{phase}] clear_attachment must seek idx_attachment_download_failures_att: {joined}"
    );

    // 4c. attachment_uploads::ids_for_note
    let plan = explain(
        conn,
        "SELECT attachment_id FROM note_attachment_uploads WHERE note_id = 'n-0001'",
    );
    let joined = plan.join(" | ");
    assert!(
        joined.contains(
            "SEARCH note_attachment_uploads USING COVERING INDEX idx_note_attachment_uploads_note"
        ),
        "[{phase}] ids_for_note must seek covering index: {joined}"
    );

    // 4d. sync_items corrupt_reason count + inventory
    for (name, sql) in [
        (
            "first_sync::read_corrupt_count",
            "SELECT COUNT(*) FROM sync_items WHERE corrupt_reason IS NOT NULL",
        ),
        (
            "unopened::inventory",
            "SELECT item_type, corrupt_reason FROM sync_items WHERE corrupt_reason IS NOT NULL",
        ),
    ] {
        let plan = explain(conn, sql);
        let joined = plan.join(" | ");
        assert!(
            joined.contains("USING COVERING INDEX idx_sync_items_corrupt_reason"),
            "[{phase}] {name} must use covering partial index idx_sync_items_corrupt_reason: {joined}"
        );
        assert_no_table_scan(name, phase, &plan, "sync_items");
    }

    // 4e. alerts_load::load_native_events (parameterized, matching production alerts_load.rs)
    let native_bounded = "SELECT id FROM calendar_events
                           WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL
                             AND start_at <= ?1
                             AND (?2 IS NULL OR start_at >= ?2 OR end_at >= ?2
                                  OR (recurrence_rule IS NOT NULL AND recurrence_rule <> '' AND recurrence_rule <> 'null'))";
    let plan = explain_params(
        conn,
        native_bounded,
        params![
            Some("2026-06-01T00:00:00.000Z"),
            Some("2026-05-01T00:00:00.000Z")
        ],
    );
    let joined = plan.join(" | ");
    assert!(
        joined.contains("SEARCH calendar_events USING INDEX idx_calendar_events_reminders_live"),
        "[{phase}] load_native_events (bounded) must range-seek idx_calendar_events_reminders_live: {joined}"
    );

    let native_unbounded = "SELECT id FROM calendar_events
                             WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL
                               AND ?1 IS NULL
                               AND (?2 IS NULL OR start_at >= ?2 OR end_at >= ?2
                                    OR (recurrence_rule IS NOT NULL AND recurrence_rule <> '' AND recurrence_rule <> 'null'))";
    let plan = explain_params(
        conn,
        native_unbounded,
        params![Option::<&str>::None, Option::<&str>::None],
    );
    let joined = plan.join(" | ");
    assert!(
        joined.contains("idx_calendar_events_reminders_live"),
        "[{phase}] load_native_events (unbounded) must use idx_calendar_events_reminders_live: {joined}"
    );
}

#[test]
fn migration_0064_upgrades_from_v63_idempotently() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        assert_eq!(migrations::run(conn, &DATA_MIGRATIONS[..63])?, 63);
        seed_realistic_data(conn);
        assert_eq!(migrations::run(conn, &DATA_MIGRATIONS[..64])?, 64);
        let version = migrations::run(conn, DATA_MIGRATIONS)?;
        assert_eq!(version, latest_version(DATA_MIGRATIONS));

        // Crash-window idempotent re-run.
        conn.execute_batch(DATA_MIGRATIONS[63].sql).unwrap();

        for index_name in [
            "idx_note_files_md_size",
            "idx_inbox_items_filed_patterns",
            "idx_inbox_items_filed_folder",
            "idx_project_links_item_live",
            "idx_attachments_wanted_missing",
            "idx_notes_live_attachment_id",
            "idx_attachment_download_failures_att",
            "idx_note_attachment_uploads_note",
            "idx_sync_items_corrupt_reason",
            "idx_calendar_events_reminders_live",
        ] {
            let exists: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                    [index_name],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(exists, 1, "missing index {index_name}");
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn all_0064_queries_use_optimal_plans_pre_and_post_analyze() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run(conn, DATA_MIGRATIONS)?;
        seed_realistic_data(conn);
        assert_all_plans(conn, "pre-ANALYZE");
        conn.execute_batch("ANALYZE;").unwrap();
        assert_all_plans(conn, "post-ANALYZE");
        Ok(())
    })
    .unwrap();
}

#[test]
fn large_note_candidates_matches_full_scan_and_stats_only_candidates() {
    let db = Db::open_in_memory().unwrap();
    let warn = warn_bytes() as u64;
    let max = NOTE_SYNC_MAX_BYTES as u64;

    db.call_blocking(move |conn| {
        migrations::run(conn, DATA_MIGRATIONS)?;
        // Empty database yields zero candidates.
        assert!(body_state::large_note_candidates(conn)?.is_empty());

        let tx = conn.unchecked_transaction().unwrap();
        let mut disk_sizes: HashMap<String, Option<u64>> = HashMap::new();
        for i in 0..500u64 {
            let id = format!("small-{i:04}");
            let path = format!("notes/{id}.md");
            tx.execute("INSERT INTO notes (id, title) VALUES (?1, ?2)", params![id, id])
                .unwrap();
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES (?1, ?2, 'markdown', ?3, 0, 10)",
                params![id, path, (i + 1) as i64],
            )
            .unwrap();
            disk_sizes.insert(path, Some(i + 1));
        }
        struct LargeCase {
            id: &'static str,
            file_type: &'static str,
            db_size: Option<i64>,
            local_only: bool,
            deleted: bool,
            disk_size: Option<u64>,
        }
        let case = |id, file_type, db_size, local_only, deleted, disk_size| LargeCase {
            id,
            file_type,
            db_size,
            local_only,
            deleted,
            disk_size,
        };
        let cases = [
            case("below-1", "markdown", Some(warn as i64 - 1), false, false, Some(warn - 1)),
            case("at-warn", "markdown", Some(warn as i64), false, false, Some(warn)),
            case("at-max", "markdown", Some(max as i64), false, false, Some(max)),
            case("over", "markdown", Some(max as i64 + 1), false, false, Some(max + 1)),
            case("null-over", "markdown", None, false, false, Some(max + 50)),
            case("null-small", "markdown", None, false, false, Some(100)),
            case("shrunk", "markdown", Some(max as i64 + 9), false, false, Some(500)),
            case("missing-disk", "markdown", Some(max as i64 + 9), false, false, None),
            case("local-big", "markdown", Some(max as i64 + 99), true, false, Some(max + 99)),
            case("pdf-big", "pdf", Some(max as i64 + 99), false, false, Some(max + 99)),
            case("deleted-big", "markdown", Some(max as i64 + 99), false, true, Some(max + 99)),
        ];
        for c in &cases {
            let path = format!("notes/{}.md", c.id);
            tx.execute(
                "INSERT INTO notes (id, title, file_type, deleted_at) VALUES (?1, ?2, ?3, ?4)",
                params![
                    c.id,
                    format!("Title {}", c.id),
                    c.file_type,
                    c.deleted.then_some(1i64)
                ],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, 10)",
                params![c.id, path, c.file_type, c.db_size, i64::from(c.local_only)],
            )
            .unwrap();
            disk_sizes.insert(path, c.disk_size);
        }
        // Existing small note (< 1 MiB) that grew past NOTE_SYNC_MAX_BYTES on disk:
        // consumer recorded `note_large_files` and intentionally left `note_files.file_size`
        // at the smaller CRDT size (2048). Must still be discovered and measured.
        tx.execute(
            "INSERT INTO notes (id, title) VALUES ('grown-large', 'Title grown-large')",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
             VALUES ('grown-large', 'notes/grown-large.md', 'markdown', 2048, 0, 10)",
            [],
        )
        .unwrap();
        tx.execute("INSERT INTO note_large_files (note_id) VALUES ('grown-large')", [])
            .unwrap();
        disk_sizes.insert("notes/grown-large.md".to_owned(), Some(max + 25));

        // Deduplication + filtering on `note_large_files`:
        // - `over` is in BOTH `note_large_files` AND `file_size >= warn` -> returned ONCE.
        // - `local-big` and `deleted-big` in `note_large_files` -> still excluded.
        tx.execute(
            "INSERT OR IGNORE INTO note_large_files (note_id) VALUES ('over'), ('local-big'), ('deleted-big')",
            [],
        )
        .unwrap();

        // Live and deleted journal days at or above warn_bytes.
        tx.execute(
            "INSERT INTO journal_entries (id, date) VALUES ('j-live', '2026-11-01')",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
             VALUES ('j-live', 'journal/2026-11-01.md', 'markdown', ?1, 0, 10)",
            params![warn as i64 + 10],
        )
        .unwrap();
        disk_sizes.insert("journal/2026-11-01.md".to_owned(), Some(warn + 10));

        tx.execute(
            "INSERT INTO journal_entries (id, date, deleted_at) VALUES ('j-del', '2026-11-02', 1)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
             VALUES ('j-del', 'journal/2026-11-02.md', 'markdown', ?1, 0, 10)",
            params![max as i64 + 10],
        )
        .unwrap();
        disk_sizes.insert("journal/2026-11-02.md".to_owned(), Some(max + 10));
        tx.commit().unwrap();

        let candidates = body_state::large_note_candidates(conn)?;
        // Only the 9 qualifying live syncing markdown rows (at-warn, at-max, over,
        // null-over, null-small, shrunk, missing-disk, grown-large, j-live) — never the
        // 500 small notes, never duplicated, never local_only or deleted.
        assert_eq!(candidates.len(), 9);

        let stat_calls = AtomicUsize::new(0);
        let result = body_state::large_notes(candidates, |path| {
            stat_calls.fetch_add(1, Ordering::Relaxed);
            disk_sizes.get(path).copied().flatten()
        });
        assert_eq!(stat_calls.load(Ordering::Relaxed), 9);
        let actual: Vec<(&str, &str, u64, SizeStatus)> = result
            .notes
            .iter()
            .map(|n| (n.id.as_str(), n.title.as_str(), n.size_bytes, n.status))
            .collect();
        assert_eq!(
            actual,
            vec![
                ("null-over", "Title null-over", max + 50, SizeStatus::Over),
                ("grown-large", "Title grown-large", max + 25, SizeStatus::Over),
                ("over", "Title over", max + 1, SizeStatus::Over),
                ("at-max", "Title at-max", max, SizeStatus::Approaching),
                ("j-live", "2026-11-01", warn + 10, SizeStatus::Approaching),
                ("at-warn", "Title at-warn", warn, SizeStatus::Approaching),
            ]
        );

        // Headless fallback (`all_large_note_candidates`) also finds a note whose file grew
        // offline while neither `note_files.file_size` nor `note_large_files` was updated.
        disk_sizes.insert("notes/small-0000.md".to_owned(), Some(max + 77));
        let headless = body_state::large_notes(body_state::all_large_note_candidates(conn)?, |p| {
            disk_sizes.get(p).copied().flatten()
        });
        assert_eq!(headless.notes[0].id, "small-0000");
        assert_eq!(headless.notes[0].size_bytes, max + 77);
        assert_eq!(headless.notes[0].status, SizeStatus::Over);
        Ok(())
    })
    .unwrap();
}

#[test]
fn suggest_history_project_links_attachments_and_alerts_parity_under_0064() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run(conn, DATA_MIGRATIONS)?;
        // Empty-table smoke checks.
        assert!(suggest_history::filing_patterns(conn, "note")?.is_empty());
        assert!(suggest_history::recent_destinations(conn)?.is_empty());
        assert!(projects_for_item(conn, "note", "n-1")?.is_empty());
        assert!(note_project_ids(conn, "n-1")?.is_empty());
        assert!(attachments::missing_downloads(conn, 10_000)?.is_empty());
        assert!(attachment_uploads::ids_for_note(conn, "n-1")?.is_empty());

        seed_realistic_data(conn);

        // Compare `missing_downloads` against the pre-0064 SQL without `local_path IS NULL` pushdown.
        let now = 5_000i64;
        let optimized = attachments::missing_downloads(conn, now)?;
        let oracle: Vec<String> = conn
            .prepare(
                "SELECT wanted.attachment_id FROM (
                   SELECT attachment_id FROM attachments
                   WHERE note_refs IS NOT NULL AND note_refs != '[]'
                   UNION
                   SELECT attachment_id FROM notes
                   WHERE deleted_at IS NULL AND attachment_id IS NOT NULL AND attachment_id != ''
                 ) wanted LEFT JOIN attachments cached USING (attachment_id)
                 WHERE cached.local_path IS NULL
                   AND NOT EXISTS (SELECT 1 FROM attachment_download_failures failure
                     WHERE failure.attachment_id = wanted.attachment_id
                       AND (failure.next_attempt_at IS NULL OR failure.next_attempt_at > ?1))
                 ORDER BY cached.remote_size IS NULL, cached.remote_size ASC, wanted.attachment_id ASC",
            )
            .unwrap()
            .query_map([now], |r| r.get::<_, String>(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap();
        assert_eq!(optimized, oracle);
        assert!(!optimized.is_empty());

        // Suggest history returns non-empty deterministic results.
        let patterns = suggest_history::filing_patterns(conn, "note")?;
        assert_eq!(patterns.len(), 10);
        let recent = suggest_history::recent_destinations(conn)?;
        assert_eq!(recent.len(), 5);

        // Project links item lookups agree and respect ordering & deleted projects.
        let p_refs = projects_for_item(conn, "note", "item-000")?;
        let p_ids = note_project_ids(conn, "item-000")?;
        assert_eq!(
            p_refs.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            p_ids.iter().map(String::as_str).collect::<Vec<_>>()
        );
        assert!(!p_ids.is_empty());
        assert!(!p_ids.iter().any(|id| id == "p-14")); // deleted project excluded

        // Alert evaluation returns real due alerts from live reminder events.
        // Event `ev-0140` starts at `2026-06-01T10:00:00.000Z` with a 10-minute reminder;
        // evaluate at 2026-06-01T09:55:00.000Z.
        let zone = FixedZone(0);
        let now_ms = memry_core::storage::repositories::instants::to_epoch_ms(
            "2026-06-01T09:55:00.000Z",
        )
        .unwrap();
        let opts = AlertEvalOptions {
            now_ms,
            default_event_reminder_minutes: None,
            local_timezone: "UTC",
            zone: &zone,
            named_zones: &HashMap::new(),
            notify_external_events: false,
            repeat_interval_ms: None,
        };
        let due = process_due_alerts(conn, &opts)?;
        assert!(
            due.iter().any(|alert| alert.event_id == "ev-0140"),
            "expected ev-0140 to fire, got {due:?}"
        );
        Ok(())
    })
    .unwrap();
}

#[cfg(feature = "markdown")]
#[test]
fn note_day_stats_batched_parity_and_constant_statements() {
    let index = Db::open_in_memory().unwrap();
    index
        .call_blocking(|conn| {
            migrations::run(conn, INDEX_MIGRATIONS)?;
            let mut rows = Vec::new();
            let mut ids = Vec::new();
            for day in 1..=365u32 {
                let id = format!("j-2026-{day:03}");
                ids.push(id.clone());
                let body = format!("---\ntags: [daily, day-{day}]\n---\nhello world {day}");
                rows.push(NoteStatsRow::measured(
                    MeasuredFile {
                        note_id: id,
                        file_hash: format!("hash-{day}"),
                        text: body,
                        properties: Vec::new(),
                    },
                    Some(format!("2026-01-{:02}", (day % 28) + 1)),
                ));
            }
            note_stats::write(conn, &rows, 1_000)?;

            // Empty slice executes zero SQL statements.
            let (empty, stmts) = count_stmts(conn, || note_stats::day_stats_of(conn, &[], false));
            assert!(empty?.is_empty());
            assert_eq!(stmts, 0);

            // Include a missing id to verify omission parity.
            ids.push("missing-day".to_owned());

            for include_tags in [false, true] {
                let (batched, stmts) =
                    count_stmts(conn, || note_stats::day_stats_of(conn, &ids, include_tags));
                let batched = batched?;
                assert_eq!(stmts, 1, "expected 1 statement for 366 ids");
                assert_eq!(batched.len(), 365);
                assert!(!batched.contains_key("missing-day"));
                for id in ids.iter().take(10) {
                    let single = note_stats::read(conn, id)?.expect("stored");
                    let got = &batched[id];
                    assert_eq!(got.word_count, single.stats.word_count);
                    assert_eq!(got.character_count, single.stats.character_count);
                    if include_tags {
                        let file = got.file.as_ref().expect("file tags");
                        assert_eq!(file.header_tags, single.stats.header_tags);
                        assert_eq!(file.word_count, single.stats.word_count);
                        assert_eq!(file.file_hash, single.file_hash);
                    } else {
                        assert!(got.file.is_none());
                    }
                }
            }

            for phase in ["pre-ANALYZE", "post-ANALYZE"] {
                if phase == "post-ANALYZE" {
                    conn.execute_batch("ANALYZE;").unwrap();
                }
                let plan = explain(
                    conn,
                    "SELECT note_id, word_count, character_count
                       FROM note_stats
                      WHERE note_id IN (SELECT value FROM json_each('[\"j-2026-001\"]'))",
                );
                let joined = plan.join(" | ");
                assert!(
                    joined.contains("SEARCH note_stats USING INDEX sqlite_autoindex_note_stats_1"),
                    "[{phase}] day_stats_of must PK-seek note_stats: {joined}"
                );
            }
            Ok(())
        })
        .unwrap();
}
