//! Regression, query-plan, sibling-plan, and parity tests for data.db migration
//! 0067 (`calendar_events` live repeating series, `readwise_highlights::between`,
//! `journal_entries` On This Day, `outbox` CRDT docs) and
//! `filed_tags::matching_header_note_ids_by_fold` (`note_header_tags`).

use std::collections::{HashMap, HashSet};

use memry_core::domain::calendar_items::event_series::IS_SERIES_SQL;
use memry_core::domain::calendar_items::projection::{RangeInput, range};
use memry_core::domain::calendar_items::zone::LocalZone;
use memry_core::domain::journal_ops::reads as journal_reads;
#[cfg(feature = "markdown")]
use memry_core::domain::note_stats::{self, MeasuredFile, NoteStatsRow};
use memry_core::domain::readwise_highlights::{self, IndexRow, Record};
#[cfg(feature = "markdown")]
use memry_core::domain::tags::{fold, tag_key};
#[cfg(feature = "markdown")]
use memry_core::storage::migrations::INDEX_MIGRATIONS;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, latest_version};
use memry_core::storage::nested_tx;
use memry_core::sync::outbox::{self, OP_CRDT_UPDATE, OP_DELETE};
use rusqlite::{Connection, ToSql, params};

struct UtcZone;

impl LocalZone for UtcZone {
    fn offset_ms(&self, _utc_ms: i64) -> i64 {
        0
    }
}

fn eqp(conn: &Connection, sql: &str, bind: &[&dyn ToSql]) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("prepare EXPLAIN QUERY PLAN");
    stmt.query_map(bind, |row| row.get::<_, String>(3))
        .expect("query EXPLAIN QUERY PLAN")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect EXPLAIN QUERY PLAN")
}

fn seed_data(conn: &Connection, dense: bool) {
    let tx = nested_tx::begin(conn).expect("tx");
    let n_events = if dense { 1_200 } else { 200 };
    for i in 0..n_events {
        let id = format!("ev-{i:04}");
        let month = (i % 12) + 1;
        let day = (i % 28) + 1;
        let start = format!("2025-{month:02}-{day:02}T09:00:00.000Z");
        let end = format!("2025-{month:02}-{day:02}T10:00:00.000Z");
        let rrule = if i % 40 == 0 {
            Some(r#"{"rrule":"FREQ=WEEKLY;INTERVAL=1"}"#)
        } else {
            None
        };
        let reminders = if i % 10 == 0 {
            Some(r#"[{"minutes":15}]"#)
        } else {
            None
        };
        let deleted: Option<i64> = (i % 25 == 0).then_some(1_700_000_000_000);
        tx.execute(
            "INSERT INTO calendar_events (id, title, start_at, end_at, recurrence_rule,
                 reminders, deleted_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            params![
                id,
                format!("Event {i}"),
                start,
                end,
                rrule,
                reminders,
                deleted
            ],
        )
        .expect("insert event");
    }

    let n_highlights = if dense { 2_000 } else { 300 };
    for i in 0..n_highlights {
        let day_of_year = i % 365;
        let month = (day_of_year / 30).min(11) + 1;
        let day = (day_of_year % 28) + 1;
        let ts = format!("2025-{month:02}-{day:02}T12:{:02}:00.000Z", i % 60);
        let (h_at, c_at) = if i % 4 == 0 {
            (None, Some(ts))
        } else {
            (Some(ts.clone()), Some(ts))
        };
        let deleted = i64::from(i % 15 == 0);
        tx.execute(
            "INSERT INTO readwise_highlights (highlight_id, book_id, highlighted_at, created_at, deleted)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![i as i64 + 1, (i % 50) as i64 + 1, h_at, c_at, deleted],
        )
        .expect("insert highlight");
    }

    let n_days = if dense { 1_000 } else { 200 };
    for i in 0..n_days {
        let year = 2018 + (i / 250);
        let month = ((i % 250) / 21).min(11) + 1;
        let day = (i % 28) + 1;
        let date = format!("{year:04}-{month:02}-{day:02}");
        let id = format!("j{date}-{i}");
        let deleted: Option<i64> = (i % 30 == 0).then_some(1_700_000_000_000);
        tx.execute(
            "INSERT OR IGNORE INTO journal_entries (id, date, deleted_at) VALUES (?1, ?2, ?3)",
            params![id, date, deleted],
        )
        .expect("insert journal");
    }

    let n_outbox = if dense { 1_500 } else { 250 };
    for i in 0..n_outbox {
        let (item_type, op, next_attempt): (&str, &str, Option<i64>) = if i % 25 == 0 {
            ("note", OP_CRDT_UPDATE, None)
        } else if i % 50 == 1 {
            ("note", OP_CRDT_UPDATE, Some(2_000_000_000_000))
        } else if i % 40 == 2 {
            ("note", OP_DELETE, None)
        } else {
            ("task", "upsert", None)
        };
        tx.execute(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at, next_attempt_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                item_type,
                format!("item-{}", i % 100),
                op,
                i as i64,
                next_attempt
            ],
        )
        .expect("insert outbox");
    }
    tx.commit().expect("commit seed");
}

fn assert_all_plans(conn: &Connection, phase: &str) {
    // 1. calendar_events live repeating series uses idx_calendar_events_live_series.
    let series_sql = format!(
        "SELECT id, title, description, start_at, end_at, is_all_day, timezone,
                color_id, target_calendar_id, attendees, recurrence_rule, recurrence_exceptions
           FROM calendar_events
          WHERE deleted_at IS NULL AND archived_at IS NULL
            AND recurrence_rule IS NOT NULL AND recurrence_rule <> ''
            AND start_at < ?1 AND {IS_SERIES_SQL}"
    );
    let end_at = "2026-02-01T00:00:00.000Z";
    let series_plan = eqp(conn, &series_sql, &[&end_at]);
    assert!(
        series_plan
            .iter()
            .any(|l| l
                .contains("SEARCH calendar_events USING INDEX idx_calendar_events_live_series")),
        "[{phase}] calendar series plan: {series_plan:#?}"
    );

    // 2. readwise_highlights::between uses covering idx_readwise_highlights_live_at.
    let from = "2025-05-01T00:00:00.000Z";
    let to = "2025-05-03T00:00:00.000Z";
    let rw_plan = eqp(
        conn,
        "SELECT highlight_id, book_id, coalesce(highlighted_at, created_at) AS at
           FROM readwise_highlights
          WHERE deleted = 0
            AND coalesce(highlighted_at, created_at) >= ?1
            AND coalesce(highlighted_at, created_at) < ?2
          ORDER BY highlight_id",
        &[&from, &to],
    );
    assert!(
        rw_plan.iter().any(|l| l.contains(
            "SEARCH readwise_highlights USING COVERING INDEX idx_readwise_highlights_live_at"
        )),
        "[{phase}] readwise_highlights::between plan: {rw_plan:#?}"
    );

    // 3. journal_entries same_day_entries uses idx_journal_entries_live_mmdd.
    for (first, second) in [("04-15", "04-15"), ("02-29", "02-28")] {
        let j_plan = eqp(
            conn,
            "SELECT id, date FROM journal_entries
              WHERE deleted_at IS NULL AND substr(date, 6) IN (?1, ?2)
              ORDER BY date DESC",
            &[&first, &second],
        );
        assert!(
            j_plan
                .iter()
                .any(|l| l
                    .contains("SEARCH journal_entries USING INDEX idx_journal_entries_live_mmdd")),
            "[{phase}] journal same_day ({first},{second}) plan: {j_plan:#?}"
        );
    }

    // 4. outbox::crdt_docs and crdt_docs_without_delete use covering idx_outbox_crdt_item
    //    with no temp B-tree for DISTINCT.
    let crdt_docs_plan = eqp(
        conn,
        &format!("SELECT DISTINCT item_id FROM outbox WHERE op = '{OP_CRDT_UPDATE}'"),
        &[],
    );
    assert!(
        crdt_docs_plan
            .iter()
            .any(|l| l.contains("USING COVERING INDEX idx_outbox_crdt_item")),
        "[{phase}] crdt_docs plan: {crdt_docs_plan:#?}"
    );
    assert!(
        !crdt_docs_plan.iter().any(|l| l.contains("USE TEMP B-TREE")),
        "[{phase}] crdt_docs unexpected temp B-tree: {crdt_docs_plan:#?}"
    );

    let crdt_no_del_plan = eqp(
        conn,
        &format!(
            "SELECT DISTINCT body.item_id FROM outbox body
              WHERE body.op = '{OP_CRDT_UPDATE}' AND NOT EXISTS (
                    SELECT 1 FROM outbox gone
                     WHERE gone.item_type IN ('note', 'journal')
                       AND gone.item_id = body.item_id
                       AND gone.op = ?1)"
        ),
        &[&OP_DELETE],
    );
    assert!(
        crdt_no_del_plan
            .iter()
            .any(|l| l.contains("USING COVERING INDEX idx_outbox_crdt_item")),
        "[{phase}] crdt_docs_without_delete outer plan: {crdt_no_del_plan:#?}"
    );
    assert!(
        crdt_no_del_plan
            .iter()
            .any(|l| l.contains("SEARCH gone USING INDEX outbox_item")),
        "[{phase}] crdt_docs_without_delete inner plan: {crdt_no_del_plan:#?}"
    );
    assert!(
        !crdt_no_del_plan
            .iter()
            .any(|l| l.contains("USE TEMP B-TREE")),
        "[{phase}] crdt_docs_without_delete unexpected temp B-tree: {crdt_no_del_plan:#?}"
    );

    // Sibling non-regression plan checks across all 4 tables.
    let start_at = "2025-05-01T00:00:00.000Z";
    let single_ev_plan = eqp(
        conn,
        &format!(
            "SELECT id, start_at FROM calendar_events
              WHERE deleted_at IS NULL AND archived_at IS NULL
                AND start_at < ?1 AND coalesce(end_at, start_at) >= ?2 AND NOT {IS_SERIES_SQL}"
        ),
        &[&end_at, &start_at],
    );
    assert!(
        !single_ev_plan
            .iter()
            .any(|l| l.contains("idx_calendar_events_live_series")),
        "[{phase}] single calendar events hijacked: {single_ev_plan:#?}"
    );

    let alerts_plan = eqp(
        conn,
        "SELECT id, start_at FROM calendar_events
          WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL
            AND start_at <= ?1",
        &[&end_at],
    );
    assert!(
        alerts_plan
            .iter()
            .any(|l| l.contains("idx_calendar_events_reminders_live")),
        "[{phase}] calendar alerts hijacked: {alerts_plan:#?}"
    );

    let book_id = 7i64;
    let rw_book_plan = eqp(
        conn,
        "UPDATE readwise_highlights SET deleted = 1 WHERE book_id IN (?1)",
        &[&book_id],
    );
    assert!(
        rw_book_plan
            .iter()
            .any(|l| l.contains("idx_readwise_highlights_book_id")),
        "[{phase}] readwise book delete hijacked: {rw_book_plan:#?}"
    );

    let d1 = "2025-01-01";
    let d2 = "2025-01-31";
    let j_range_plan = eqp(
        conn,
        "SELECT id, date FROM journal_entries
          WHERE deleted_at IS NULL AND date >= ?1 AND date <= ?2
          ORDER BY date",
        &[&d1, &d2],
    );
    assert!(
        j_range_plan
            .iter()
            .any(|l| l.contains("sqlite_autoindex_journal_entries_2")),
        "[{phase}] journal live_entries hijacked: {j_range_plan:#?}"
    );
    assert!(
        !j_range_plan.iter().any(|l| l.contains("USE TEMP B-TREE")),
        "[{phase}] journal live_entries temp B-tree: {j_range_plan:#?}"
    );

    let now_ms = 1_500_000_000_000i64;
    let held_plan = eqp(
        conn,
        &format!(
            "SELECT id FROM outbox
              WHERE (next_attempt_at IS NULL OR next_attempt_at <= ?1)
                AND NOT (op = ?2 AND EXISTS (
                      SELECT 1 FROM outbox held
                       WHERE held.op = '{OP_CRDT_UPDATE}' AND held.item_id = outbox.item_id
                         AND +held.id < outbox.id AND held.next_attempt_at IS NOT NULL
                         AND held.next_attempt_at > ?1))"
        ),
        &[&now_ms, &OP_CRDT_UPDATE],
    );
    assert!(
        held_plan.iter().any(|l| l.contains("idx_outbox_crdt_held")),
        "[{phase}] outbox::claim held subquery hijacked off idx_outbox_crdt_held: {held_plan:#?}"
    );
}

#[test]
fn data_db_0067_upgrades_from_0066_and_is_idempotent() {
    let mut conn = Connection::open_in_memory().expect("open");
    assert_eq!(
        migrations::run(&mut conn, &DATA_MIGRATIONS[..66]).expect("migrate to 66"),
        66
    );
    seed_data(&conn, false);

    let version = migrations::run(&mut conn, DATA_MIGRATIONS).expect("upgrade to latest");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

    // Crash-window re-run of 0067 SQL is a clean no-op.
    conn.execute_batch(DATA_MIGRATIONS[66].sql)
        .expect("idempotent 0067 re-run");

    for index in [
        "idx_calendar_events_live_series",
        "idx_readwise_highlights_live_at",
        "idx_journal_entries_live_mmdd",
        "idx_outbox_crdt_item",
    ] {
        let count: i64 = conn
            .query_row(
                "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = ?1",
                [index],
                |r| r.get(0),
            )
            .expect("check index");
        assert_eq!(count, 1, "missing index {index}");
    }
}

#[test]
fn data_db_0067_query_plans_hold_pre_and_post_analyze_across_distributions() {
    for (label, seed_mode) in [
        ("empty", None),
        ("sparse", Some(false)),
        ("dense", Some(true)),
    ] {
        let mut conn = Connection::open_in_memory().expect("open");
        migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");
        if let Some(dense) = seed_mode {
            seed_data(&conn, dense);
        }
        assert_all_plans(&conn, &format!("{label}/pre-ANALYZE"));
        conn.execute_batch("ANALYZE").expect("ANALYZE");
        assert_all_plans(&conn, &format!("{label}/post-ANALYZE"));
    }
}

#[cfg(feature = "markdown")]
#[test]
fn filed_tags_matching_header_by_fold_plans_and_parity() {
    let mut index = Connection::open_in_memory().expect("open index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("migrate index");

    let mut rows = Vec::new();
    for (id, md) in [
        ("n-work", "---\ntags: [Work, Dev/Rust]\n---\nbody"),
        ("n-sub", "---\ntags: [work/sub, work-2, worker]\n---\nbody"),
        ("n-tr-1", "---\ntags: [\"İş\"]\n---\nbody"),
        ("n-tr-2", "---\ntags: [\"i\u{0307}ş/Alt\"]\n---\nbody"),
        ("n-dotless", "---\ntags: [\"ış\"]\n---\nbody"),
        ("n-empty", "---\ntags: []\n---\nbody"),
    ] {
        rows.push(NoteStatsRow::measured(
            MeasuredFile {
                note_id: id.to_owned(),
                file_hash: format!("h-{id}"),
                text: md.to_owned(),
                properties: Vec::new(),
            },
            None,
        ));
    }
    for i in 0..200usize {
        rows.push(NoteStatsRow::measured(
            MeasuredFile {
                note_id: format!("n-bulk-{i:03}"),
                file_hash: format!("hb-{i}"),
                text: format!("---\ntags: [bulk-{}]\n---\nbody", i % 30),
                properties: Vec::new(),
            },
            None,
        ));
    }
    note_stats::write(&index, &rows, 1_000).expect("write stats");

    // Pre- and post-ANALYZE query plans for exact and descendants modes.
    for phase in ["pre-ANALYZE", "post-ANALYZE"] {
        if phase == "post-ANALYZE" {
            index.execute_batch("ANALYZE").expect("ANALYZE");
        }
        let wanted = "work";
        let (lo, hi) = ("work/", "work0");
        let p_exact = eqp(
            &index,
            "SELECT note_id FROM note_header_tags WHERE tag_folded = ?1",
            &[&wanted],
        );
        assert!(
            p_exact
                .iter()
                .any(|l| l.contains("SEARCH note_header_tags USING PRIMARY KEY")),
            "[{phase}] exact plan: {p_exact:#?}"
        );
        let p_desc = eqp(
            &index,
            "SELECT note_id FROM note_header_tags
              WHERE tag_folded = ?1 OR (tag_folded >= ?2 AND tag_folded < ?3)",
            &[&wanted, &lo, &hi],
        );
        assert!(
            p_desc
                .iter()
                .any(|l| l.contains("SEARCH note_header_tags USING PRIMARY KEY")),
            "[{phase}] descendants plan: {p_desc:#?}"
        );
    }

    let brute = |wanted: &str, descendants: bool| -> HashSet<String> {
        let mut stmt = index
            .prepare("SELECT note_id, header_tags FROM note_stats WHERE header_tags <> '[]'")
            .expect("prepare");
        stmt.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
            .expect("query")
            .filter_map(|res| {
                let (id, raw) = res.expect("row");
                let tags: Vec<String> = serde_json::from_str(&raw).expect("json");
                let hit = tags.iter().any(|tag| {
                    let f = fold(tag);
                    f == wanted
                        || (descendants
                            && f.strip_prefix(wanted).is_some_and(|r| r.starts_with('/')))
                });
                hit.then_some(id)
            })
            .collect()
    };

    for (query, desc) in [
        ("work", false),
        ("work", true),
        ("dev", false),
        ("dev", true),
        ("iş", false),
        ("iş", true),
        ("ış", false),
        ("ış", true),
        ("", false),
        ("", true),
        (" work ", false),
        (" work ", true),
        ("missing", true),
    ] {
        let got = note_stats::filed_tags::matching_header_note_ids_by_fold(&index, query, desc)
            .expect("matching_header_note_ids_by_fold");
        assert_eq!(
            got,
            brute(query, desc),
            "parity mismatch query={query:?} desc={desc}"
        );
    }

    // Unsettled non-ASCII fallback: mark owed and remove from note_header_tags.
    index
        .execute_batch(
            "DELETE FROM note_header_tags WHERE note_id = 'n-tr-1';
             INSERT INTO index_header_tag_folds_owed (note_id) VALUES ('n-tr-1');",
        )
        .expect("simulate unsettled");
    let fallback_hit =
        note_stats::filed_tags::matching_header_note_ids_by_fold(&index, &tag_key("İŞ"), false)
            .expect("fallback");
    assert_eq!(fallback_hit, HashSet::from(["n-tr-1".to_owned()]));
}

#[test]
fn functional_parity_calendar_readwise_journal_and_outbox() {
    let mut conn = Connection::open_in_memory().expect("open");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");

    // 1. Calendar repeating series + non-series edge cases (`{}`, `{"rrule":""}`, archived, deleted).
    conn.execute_batch(
        "INSERT INTO calendar_events (id, title, start_at, end_at, recurrence_rule)
         VALUES
           ('series-live', 'Weekly', '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z',
            '{\"rrule\":\"FREQ=WEEKLY;INTERVAL=1\"}'),
           ('series-empty', 'Cleared', '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z', '{}'),
           ('series-blank', 'Blank', '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z',
            '{\"rrule\":\"\"}'),
           ('single', 'One-off', '2026-01-15T11:00:00.000Z', '2026-01-15T12:00:00.000Z', NULL);
         INSERT INTO calendar_events (id, title, start_at, end_at, recurrence_rule, archived_at)
         VALUES ('series-arch', 'Arch', '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z',
                 '{\"rrule\":\"FREQ=WEEKLY;INTERVAL=1\"}', '2026-01-02T00:00:00.000Z');
         INSERT INTO calendar_events (id, title, start_at, end_at, recurrence_rule, deleted_at)
         VALUES ('series-del', 'Del', '2026-01-01T09:00:00.000Z', '2026-01-01T10:00:00.000Z',
                 '{\"rrule\":\"FREQ=WEEKLY;INTERVAL=1\"}', 100);",
    )
    .expect("seed events");
    let input = RangeInput {
        start_at: "2026-01-10T00:00:00.000Z".to_owned(),
        end_at: "2026-01-20T00:00:00.000Z".to_owned(),
        include_unselected_sources: false,
        include_completed_tasks: false,
        include_external: false,
        external_providers: None,
        enabled_property_names: Vec::new(),
        show_notes_by_created: false,
        local_timezone: "UTC".to_owned(),
        include_task_occurrences: false,
        now_ms: 1_768_000_000_000,
        event_zones: Some(HashMap::new()),
    };
    let items = range(&conn, &UtcZone, &input).expect("calendar range");
    let source_ids: HashSet<&str> = items.iter().map(|i| i.source_id.as_str()).collect();
    assert_eq!(source_ids, HashSet::from(["series-live", "single"]));

    // 2. Readwise highlights::between: highlighted_at, created_at fallback, deleted, NULLs, bounds.
    let rows = vec![
        IndexRow {
            highlight_id: 20,
            book_id: 1,
            highlighted_at: Some("2026-03-10T00:00:00.000Z".into()),
            created_at: Some("2026-03-01T00:00:00.000Z".into()),
            deleted: false,
        },
        IndexRow {
            highlight_id: 10,
            book_id: 2,
            highlighted_at: None,
            created_at: Some("2026-03-10T12:00:00.000Z".into()),
            deleted: false,
        },
        IndexRow {
            highlight_id: 30,
            book_id: 2,
            highlighted_at: Some("2026-03-11T00:00:00.000Z".into()),
            created_at: None,
            deleted: false,
        },
        IndexRow {
            highlight_id: 40,
            book_id: 3,
            highlighted_at: Some("2026-03-10T08:00:00.000Z".into()),
            created_at: None,
            deleted: true,
        },
        IndexRow {
            highlight_id: 50,
            book_id: 3,
            highlighted_at: None,
            created_at: None,
            deleted: false,
        },
    ];
    let rec = Record {
        rows: &rows,
        rebuild: false,
        deleted_books: &[],
        ready_key: "ready",
        pending_key: "pending",
    };
    readwise_highlights::record(&mut conn, &rec, 1, |_, _| None).expect("record");
    let found = readwise_highlights::between(
        &conn,
        "2026-03-10T00:00:00.000Z",
        "2026-03-11T00:00:00.000Z",
    )
    .expect("between");
    let found_ids: Vec<(i64, i64, &str)> = found
        .iter()
        .map(|h| (h.highlight_id, h.book_id, h.at.as_str()))
        .collect();
    assert_eq!(
        found_ids,
        vec![
            (10, 2, "2026-03-10T12:00:00.000Z"),
            (20, 1, "2026-03-10T00:00:00.000Z"),
        ]
    );

    // 3. Journal same_day_entries (including leap-day Feb 29 -> Feb 28 non-leap).
    conn.execute_batch(
        "INSERT INTO journal_entries (id, date, deleted_at) VALUES
           ('j2024-02-29', '2024-02-29', NULL),
           ('j2024-02-28', '2024-02-28', NULL),
           ('j2023-02-28', '2023-02-28', NULL),
           ('j2022-02-28', '2022-02-28', 100),
           ('j2020-02-29', '2020-02-29', NULL);",
    )
    .expect("seed journal");
    let same = journal_reads::same_day_entries(&conn, "2024-02-29", "2026-01-01")
        .expect("same_day_entries");
    let dates: Vec<&str> = same.iter().map(|e| e.date.as_str()).collect();
    assert_eq!(dates, vec!["2023-02-28", "2020-02-29"]);

    // 4. Outbox crdt_docs & crdt_docs_without_delete.
    conn.execute_batch(&format!(
        "INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES
           ('note', 'doc-a', '{OP_CRDT_UPDATE}', 1),
           ('note', 'doc-a', '{OP_CRDT_UPDATE}', 2),
           ('note', 'doc-b', '{OP_CRDT_UPDATE}', 3),
           ('note', 'doc-b', '{OP_DELETE}', 4),
           ('note', 'doc-c', '{OP_CRDT_UPDATE}', 5),
           ('task', 'doc-c', '{OP_DELETE}', 6),
           ('task', 'task-1', 'upsert', 7);"
    ))
    .expect("seed outbox");
    let mut all_crdt = outbox::crdt_docs(&conn).expect("crdt_docs");
    all_crdt.sort();
    assert_eq!(all_crdt, vec!["doc-a", "doc-b", "doc-c"]);
    let mut safe_crdt = outbox::crdt_docs_without_delete(&conn).expect("crdt_docs_without_delete");
    safe_crdt.sort();
    assert_eq!(safe_crdt, vec!["doc-a", "doc-c"]);
}
