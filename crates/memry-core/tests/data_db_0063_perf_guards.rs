//! Regression tests for data.db migration 0063 (`behind_orphans_calendar_indexes`),
//! `note_files::behind_bodies`, `calendar_items::projection_notes`, `inbox::{fetching_count,
//! reviewable_count}`, and batched `reminders::due_window` target hydration.
//! Complexity checks assert SQLite query plans, statement counts, VM steps, and
//! full-scan steps — never wall-clock time.

use std::cell::Cell;
use std::collections::HashMap;

use memry_core::crdt::update_log;
use memry_core::domain::calendar_items::projection::{self, RangeInput};
use memry_core::domain::calendar_items::zone::FixedZone;
use memry_core::domain::inbox;
use memry_core::domain::note_files::{self, NoteFileStat, StampMark};
use memry_core::domain::reminders;
use memry_core::storage::Db;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, latest_version};
use memry_core::storage::repositories::instants;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::json;

thread_local! {
    static VM_STEPS: Cell<i64> = const { Cell::new(0) };
    static FULLSCANS: Cell<i64> = const { Cell::new(0) };
    static STMT_COUNT: Cell<usize> = const { Cell::new(0) };
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(statement, _) = event {
        STMT_COUNT.with(|c| c.set(c.get() + 1));
        VM_STEPS
            .with(|c| c.set(c.get() + i64::from(statement.get_status(StatementStatus::VmStep))));
        FULLSCANS.with(|c| {
            c.set(c.get() + i64::from(statement.get_status(StatementStatus::FullscanStep)))
        });
    }
}

fn measure<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize, i64, i64) {
    conn.set_prepared_statement_cache_capacity(0);
    STMT_COUNT.with(|c| c.set(0));
    VM_STEPS.with(|c| c.set(0));
    FULLSCANS.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (
        out,
        STMT_COUNT.with(Cell::get),
        VM_STEPS.with(Cell::get),
        FULLSCANS.with(Cell::get),
    )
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

/// Exact full-scan oracle for `note_files::behind_bodies`.
fn behind_bodies_oracle(conn: &Connection) -> Vec<String> {
    let mut stmt = conn
        .prepare(
            "SELECT note_id FROM note_files
              WHERE file_type = 'markdown' AND content_hash IS NOT NULL
                AND (
                  EXISTS (SELECT 1 FROM note_file_marks m
                           WHERE m.note_id = note_files.note_id
                             AND m.indexed_at = note_files.indexed_at
                             AND (EXISTS (SELECT 1 FROM yjs_updates u
                                           WHERE u.doc_id = note_files.note_id
                                             AND u.seq >= m.server_seq)
                                  OR EXISTS (SELECT 1 FROM yjs_updates u
                                              WHERE u.doc_id = 'local.' || note_files.note_id
                                                AND u.seq >= m.local_seq)
                                  OR EXISTS (SELECT 1 FROM yjs_snapshots s
                                              WHERE s.doc_id = note_files.note_id
                                                AND s.last_seq >= m.server_seq)
                                  OR EXISTS (SELECT 1 FROM yjs_snapshots s
                                              WHERE s.doc_id = 'local.' || note_files.note_id
                                                AND s.last_seq >= m.local_seq)))
                  OR EXISTS (SELECT 1 FROM yjs_updates u
                              WHERE u.doc_id IN (note_files.note_id, 'local.' || note_files.note_id)
                                AND u.created_at > note_files.indexed_at)
                  OR EXISTS (SELECT 1 FROM yjs_snapshots s
                              WHERE s.doc_id IN (note_files.note_id, 'local.' || note_files.note_id)
                                AND s.compacted_at > note_files.indexed_at)
                )
              ORDER BY note_id",
        )
        .unwrap();
    stmt.query_map([], |r| r.get(0))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

fn stat(id: &str, path: &str, indexed_at: i64) -> NoteFileStat {
    NoteFileStat {
        note_id: id.to_owned(),
        path: path.to_owned(),
        file_type: "markdown".to_owned(),
        mime_type: None,
        file_size: Some(12),
        content_hash: Some("hash1".to_owned()),
        file_hash: Some("hash1".to_owned()),
        indexed_at,
    }
}

fn cal_input(props: Vec<&str>, show_created: bool) -> RangeInput {
    RangeInput {
        start_at: "2026-11-01T00:00:00.000Z".to_owned(),
        end_at: "2026-12-01T00:00:00.000Z".to_owned(),
        include_unselected_sources: false,
        include_completed_tasks: false,
        include_external: false,
        external_providers: None,
        enabled_property_names: props.into_iter().map(str::to_owned).collect(),
        show_notes_by_created: show_created,
        local_timezone: "UTC".to_owned(),
        include_task_occurrences: false,
        now_ms: instants::to_epoch_ms("2026-11-15T00:00:00.000Z").unwrap(),
        event_zones: Some(HashMap::new()),
    }
}

#[test]
fn migration_0063_upgrades_from_v62_idempotently_and_backfills_existing_rows() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        assert_eq!(migrations::run(conn, &DATA_MIGRATIONS[..62])?, 62);
        let created_nov = instants::to_epoch_ms("2026-11-14T10:00:00.000Z").unwrap();
        conn.execute_batch(&format!(
            "INSERT INTO note_files (note_id, path, file_type, content_hash, indexed_at) VALUES
               ('b-srv', 'b-srv.md', 'markdown', 'h', 100),
               ('b-loc', 'b-loc.md', 'markdown', 'h', 100),
               ('b-snap', 'b-snap.md', 'markdown', 'h', 100),
               ('b-mark', 'b-mark.md', 'markdown', 'h', 100),
               ('clean', 'clean.md', 'markdown', 'h', 100),
               ('no-hash', 'no-hash.md', 'markdown', NULL, 100),
               ('img', 'img.png', 'image', 'h', 100);
             INSERT INTO note_file_marks (note_id, indexed_at, server_seq, local_seq) VALUES
               ('b-mark', 100, 1, 1),
               ('clean', 100, 2, 2);
             INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at) VALUES
               ('b-srv', 1, x'00', 101),
               ('local.b-loc', 1, x'00', 101),
               ('local.b-mark', 1, x'00', 100),
               ('clean', 1, x'00', 100),
               ('no-hash', 1, x'00', 200),
               ('img', 1, x'00', 200);
             INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at) VALUES
               ('local.b-snap', x'00', 1, 101);
             INSERT INTO notes (id, title, file_type, properties, created_at, deleted_at) VALUES
               ('n-due', 'Due', 'markdown', '{{\"due\":\"2026-11-10\",\"n\":42}}', 1, NULL),
               ('n-esc', 'Esc', 'markdown', '{{\"\\u0064ue\":\"2026-11-11\"}}', 1, NULL),
               ('n-bad', 'Bad', 'markdown', '{{not-json', 1, NULL),
               ('n-arr', 'Arr', 'markdown', '[1,2,3]', 1, NULL),
               ('n-del', 'Del', 'markdown', '{{\"due\":\"2026-11-12\"}}', 1, 999),
               ('n-cre', 'Cre', 'markdown', NULL, {created_nov}, NULL);"
        ))
        .unwrap();

        let version = migrations::run_data(conn)?;
        assert_eq!(version, latest_version(DATA_MIGRATIONS));
        assert!(version >= 63);
        // Crash-window idempotency.
        conn.execute_batch(DATA_MIGRATIONS[62].sql).unwrap();

        assert_eq!(
            note_files::behind_bodies(conn)?,
            vec!["b-loc", "b-mark", "b-snap", "b-srv"]
        );
        assert_eq!(note_files::behind_bodies(conn)?, behind_bodies_oracle(conn));

        let items = projection::range(conn, &FixedZone(0), &cal_input(vec!["due"], true))?;
        let ids: Vec<&str> = items.iter().map(|i| i.projection_id.as_str()).collect();
        assert_eq!(
            ids,
            vec!["note:n-due:due", "note:n-esc:due", "note-created:n-cre"]
        );
        Ok(())
    })
    .unwrap();

    // Raw SQLite connection without custom Rust UDFs must also migrate cleanly.
    let mut raw = Connection::open_in_memory().unwrap();
    assert_eq!(
        migrations::run(&mut raw, DATA_MIGRATIONS).unwrap(),
        latest_version(DATA_MIGRATIONS)
    );
}

#[test]
fn note_body_dirty_tracks_every_lifecycle_transition_without_false_negatives() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let check = |label: &str| {
            assert_eq!(
                note_files::behind_bodies(conn).unwrap(),
                behind_bodies_oracle(conn),
                "parity mismatch at: {label}"
            );
        };

        // 1. Update lands BEFORE note_files row exists, then note_files row arrives with older stamp.
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('pre-row', 1, x'00', 200)",
            [],
        )
        .unwrap();
        note_files::upsert_stats_as(conn, &[stat("pre-row", "pre-row.md", 100)], StampMark::Now)?;
        check("update before note_files insert (clock behind)");

        // 2. Catch up with newer indexed_at + StampMark::Now clears dirty.
        note_files::upsert_stats_as(conn, &[stat("pre-row", "pre-row.md", 250)], StampMark::Now)?;
        check("caught up via StampMark::Now");

        // 3. Concurrent write-back race: StampMark::At(old_mark) while a newer update landed in same ms.
        let mut s = stat("race", "race.md", 300);
        note_files::upsert_stats_as(conn, std::slice::from_ref(&s), StampMark::Now)?;
        let before_edit = note_files::stamped_mark(conn, "race")?.expect("mark");
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('local.race', 1, x'00', 300)",
            [],
        )
        .unwrap();
        s.indexed_at = 300;
        note_files::upsert_stats_as(conn, &[s], StampMark::At(before_edit))?;
        assert_eq!(note_files::behind_bodies(conn)?, vec!["race"]);
        check("StampMark::At keeps dirty when concurrent update landed");

        // 4. Local fold prunes yjs_updates into yjs_snapshots: still behind until stamped.
        let tx = conn.unchecked_transaction().unwrap();
        update_log::fold_local_in(&tx, "race", &[0, 0], 300).unwrap();
        tx.commit().unwrap();
        check("after fold_local_in pruning yjs_updates");

        // 5. Purge clears both logs and dirty mark.
        update_log::purge(conn, "race").unwrap();
        check("after purge");

        // 6. content_hash NULL -> non-NULL while log is ahead makes it behind.
        let mut no_hash = stat("late-hash", "late-hash.md", 100);
        no_hash.content_hash = None;
        note_files::upsert_stats_as(conn, &[no_hash], StampMark::Now)?;
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('late-hash', 1, x'00', 200)",
            [],
        )
        .unwrap();
        check("while content_hash IS NULL");
        note_files::set_hash(conn, "late-hash", Some("h2"))?;
        assert_eq!(note_files::behind_bodies(conn)?, vec!["late-hash"]);
        check("after content_hash becomes non-NULL");

        // 7. Journal day behind its body, then removed.
        note_files::upsert_stats_as(
            conn,
            &[stat("j2026-11-10", "journal/2026-11-10.md", 100)],
            StampMark::Now,
        )?;
        conn.execute(
            "INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at)
             VALUES ('j2026-11-10', x'00', 1, 150)",
            [],
        )
        .unwrap();
        check("journal snapshot ahead");
        note_files::remove(conn, "j2026-11-10")?;
        check("after note_files::remove");

        // 8. Older-build style direct SQL UPDATE moving indexed_at backwards.
        note_files::upsert_stats_as(conn, &[stat("old-build", "old.md", 500)], StampMark::Now)?;
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('old-build', 1, x'00', 400)",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE note_files SET indexed_at = 300 WHERE note_id = 'old-build'",
            [],
        )
        .unwrap();
        check("after direct SQL indexed_at regression");

        // 9. Clean-note compaction (`fold_local_in` with `compacted_at <= indexed_at` and
        // `last_seq < local_seq`) must leave `note_body_dirty` empty (no unbounded growth).
        note_files::remove(conn, "pre-row")?;
        note_files::remove(conn, "late-hash")?;
        note_files::remove(conn, "old-build")?;
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('local.compact-clean', 1, x'00', 100), ('local.compact-clean', 2, x'00', 100)",
            [],
        )
        .unwrap();
        note_files::upsert_stats_as(
            conn,
            &[stat("compact-clean", "compact-clean.md", 100)],
            StampMark::Now,
        )?;
        let tx = conn.unchecked_transaction().unwrap();
        update_log::fold_local_in(&tx, "compact-clean", &[0, 0], 100).unwrap();
        tx.commit().unwrap();
        let dirty_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM note_body_dirty", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            dirty_count, 0,
            "clean compaction must not dirty note_body_dirty"
        );
        check("after clean-note fold_local_in");

        // 10. Deleting a `note_file_marks` row clears a mark-only dirty entry while keeping
        // clock-behind notes dirty.
        let mut mark_del = stat("mark-del", "mark-del.md", 200);
        note_files::upsert_stats_as(conn, std::slice::from_ref(&mark_del), StampMark::Now)?;
        let mark_before = note_files::stamped_mark(conn, "mark-del")?.expect("mark");
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('local.mark-del', 1, x'00', 200)",
            [],
        )
        .unwrap();
        mark_del.indexed_at = 200;
        note_files::upsert_stats_as(conn, &[mark_del], StampMark::At(mark_before))?;
        assert_eq!(note_files::behind_bodies(conn)?, vec!["mark-del"]);
        conn.execute("DELETE FROM note_file_marks WHERE note_id = 'mark-del'", [])
            .unwrap();
        let dirty_after_del: i64 = conn
            .query_row("SELECT COUNT(*) FROM note_body_dirty", [], |r| r.get(0))
            .unwrap();
        assert_eq!(
            dirty_after_del, 0,
            "deleting mark clears mark-only dirty row"
        );
        check("after DELETE FROM note_file_marks (mark-only)");

        // Clock-behind note stays in `note_body_dirty` after `DELETE FROM note_file_marks`.
        note_files::upsert_stats_as(
            conn,
            &[stat("mark-del-clock", "mark-del-clock.md", 100)],
            StampMark::Now,
        )?;
        conn.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('mark-del-clock', 1, x'00', 250)",
            [],
        )
        .unwrap();
        conn.execute(
            "DELETE FROM note_file_marks WHERE note_id = 'mark-del-clock'",
            [],
        )
        .unwrap();
        assert_eq!(note_files::behind_bodies(conn)?, vec!["mark-del-clock"]);
        check("after DELETE FROM note_file_marks (clock-behind)");
        Ok(())
    })
    .unwrap();
}

#[test]
fn note_date_properties_handles_mutations_soft_delete_restore_and_journals() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let note_ids = |conn: &Connection, props: Vec<&str>| -> Vec<String> {
            projection::range(conn, &FixedZone(0), &cal_input(props, false))
                .unwrap()
                .into_iter()
                .map(|i| i.projection_id)
                .collect()
        };

        // Insert diverse shapes: valid, nested object/array/number, malformed JSON, boundary dates.
        conn.execute_batch(
            "INSERT INTO notes (id, title, file_type, properties) VALUES
               ('n1', 'One', 'markdown', '{\"due\":\"2026-11-01T00:00:00.000Z\",\"end\":\"2026-12-01T00:00:00.000Z\",\"other\":\"2026-11-15\"}'),
               ('n2', 'Two', 'markdown', '{\"due\":[\"2026-11-10\"],\"nested\":{\"due\":\"2026-11-10\"},\"num\":20261110}'),
               ('n3', 'Bad', 'markdown', '{broken'),
               ('n4', 'Null', 'markdown', NULL),
               ('j2026-11-10', 'Day', 'markdown', '{\"due\":\"2026-11-10\"}'),
               ('custom-j', 'CustomDay', 'markdown', '{\"due\":\"2026-11-10\"}');
             INSERT INTO journal_entries (id, date) VALUES ('custom-j', '2026-11-10');",
        )
        .unwrap();
        assert_eq!(
            note_ids(conn, vec!["due", "end", "other"]),
            vec!["note:n1:due", "note:n1:other"]
        );

        // Multi-property UPDATE replaces old values and adds new ones.
        conn.execute(
            "UPDATE notes SET properties = '{\"due\":\"2026-11-20\",\"review\":\"2026-11-21\"}'
              WHERE id = 'n1'",
            [],
        )
        .unwrap();
        assert_eq!(
            note_ids(conn, vec!["due", "other", "review"]),
            vec!["note:n1:due", "note:n1:review"]
        );

        // Soft-delete removes from index; restore brings back; hard-delete cleans up.
        conn.execute("UPDATE notes SET deleted_at = 500 WHERE id = 'n1'", [])
            .unwrap();
        assert!(note_ids(conn, vec!["due", "review"]).is_empty());

        conn.execute("UPDATE notes SET deleted_at = NULL WHERE id = 'n1'", [])
            .unwrap();
        assert_eq!(
            note_ids(conn, vec!["due", "review"]),
            vec!["note:n1:due", "note:n1:review"]
        );

        conn.execute("DELETE FROM notes WHERE id = 'n1'", [])
            .unwrap();
        assert!(note_ids(conn, vec!["due", "review"]).is_empty());
        let remaining: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM note_date_properties WHERE note_id = 'n1'",
                [],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(remaining, 0);
        Ok(())
    })
    .unwrap();
}

#[test]
fn inbox_counts_and_reminders_due_window_match_oracle_with_corrupt_and_chunks() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let now = instants::to_epoch_ms("2026-11-15T12:00:00.000Z").unwrap();
        let put_inbox = |id: &str, payload: &str, deleted: Option<i64>| {
            sync_items::apply_remote_in(
                conn,
                &InboundRecord {
                    item_type: "inbox".to_owned(),
                    item_id: id.to_owned(),
                    payload_json: payload.to_owned(),
                    server_cursor: None,
                    signer_device_id: None,
                    updated_at: now,
                    deleted_at: deleted,
                },
                now,
            )
            .unwrap()
        };
        put_inbox(
            "i-pend",
            &json!({"type": "link", "title": "P", "processingStatus": "pending"}).to_string(),
            None,
        );
        put_inbox(
            "i-proc",
            &json!({"type": "link", "title": "Pr", "processingStatus": "processing", "snoozedUntil": "2026-11-20T00:00:00.000Z"}).to_string(),
            None,
        );
        put_inbox(
            "i-filed-pend",
            &json!({"type": "link", "title": "F", "processingStatus": "pending", "filedAt": "2026-11-14T00:00:00.000Z"}).to_string(),
            None,
        );
        put_inbox(
            "i-rem-unviewed",
            &json!({"type": "reminder", "title": "R1"}).to_string(),
            None,
        );
        put_inbox(
            "i-rem-viewed",
            &json!({"type": "reminder", "title": "R2", "viewedAt": "2026-11-15T00:00:00.000Z"}).to_string(),
            None,
        );
        put_inbox(
            "i-note",
            &json!({"type": "note", "title": "N"}).to_string(),
            None,
        );
        put_inbox(
            "i-del",
            &json!({"type": "note", "title": "D", "processingStatus": "pending"}).to_string(),
            Some(now),
        );

        let check_inbox_oracle = |conn: &Connection| {
            let expected_fetching: i64 = conn
                .query_row(
                    "SELECT count(*) FROM inbox_view
                      WHERE deleted_at IS NULL AND filed_at IS NULL AND archived_at IS NULL
                        AND processing_status IN ('pending', 'processing')",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            let expected_reviewable: i64 = conn
                .query_row(
                    "SELECT count(*) FROM inbox_view
                      WHERE deleted_at IS NULL AND filed_at IS NULL AND snoozed_until IS NULL
                        AND archived_at IS NULL AND (type != 'reminder' OR viewed_at_raw IS NULL)",
                    [],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(inbox::fetching_count(conn).unwrap(), expected_fetching);
            assert_eq!(inbox::reviewable_count(conn).unwrap(), expected_reviewable);
        };
        assert_eq!(inbox::fetching_count(conn)?, 2);
        assert_eq!(inbox::reviewable_count(conn)?, 3);
        check_inbox_oracle(conn);

        // Overwrite `i-note` and `i-rem-unviewed` with corrupt invalid JSON -> defensive CASE
        // guard and corrupt fallback must never throw and must match `inbox_view`.
        put_inbox("i-note", "{not-json", None);
        assert_eq!(inbox::reviewable_count(conn)?, 2);
        check_inbox_oracle(conn);
        put_inbox("i-rem-unviewed", "{not-json-reminder", None);
        assert_eq!(inbox::reviewable_count(conn)?, 1);
        check_inbox_oracle(conn);

        // Reminders: >500 targets and >500 `reminder_fires` rows to exercise chunking + every
        // target type & edge case (including snoozed and re-armed fire history).
        let remind_at_ms = instants::to_epoch_ms("2026-11-15T09:00:00.000Z").unwrap();
        let snooze_at_ms = instants::to_epoch_ms("2026-11-15T09:30:00.000Z").unwrap();
        let rt2_remind_ms = instants::to_epoch_ms("2026-11-15T08:30:00.000Z").unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        tx.execute(
            "INSERT INTO projects (id, name, color) VALUES ('p1', 'Alpha', '#fff')",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO projects (id, name, color, deleted_at) VALUES ('p-del', 'Gone', '#000', 1)",
            [],
        )
        .unwrap();
        for i in 0..520usize {
            let nid = format!("n-{i:04}");
            let rid = format!("rn-{i:04}");
            tx.execute(
                "INSERT INTO notes (id, title) VALUES (?1, ?2)",
                params![nid, format!("Note {i}")],
            )
            .unwrap();
            let kind = match i % 3 {
                0 => "note",
                1 => "note_date",
                _ => "highlight",
            };
            tx.execute(
                "INSERT INTO reminders (id, target_type, target_id, remind_at, status)
                 VALUES (?1, ?2, ?3, '2026-11-15T09:00:00.000Z', 'pending')",
                params![rid, kind, nid],
            )
            .unwrap();
            // Seed fire rows across all 520 reminders (crossing BATCH_CHUNK=500):
            // even indices fired at current `remind_at`, odd indices fired at an earlier instant.
            let fired_for = if i % 2 == 0 {
                remind_at_ms
            } else {
                remind_at_ms - 60_000
            };
            tx.execute(
                "INSERT INTO reminder_fires (reminder_id, fired_for_ms, fired_at_ms)
                 VALUES (?1, ?2, ?3)",
                params![rid, fired_for, fired_for + 500],
            )
            .unwrap();
        }
        tx.execute_batch(
            "INSERT INTO tasks (id, title, project_id, due_date, due_time, completed_at) VALUES
               ('t-live', 'LiveT', 'p1', '2026-11-16', '10:00', NULL),
               ('t-done', 'DoneT', 'p-del', NULL, NULL, '2026-11-14T00:00:00Z');
             INSERT INTO reminders (id, target_type, target_id, remind_at, status, snoozed_until) VALUES
               ('rt-1', 'task', 't-live', '2026-11-15T08:00:00.000Z', 'pending', NULL),
               ('rt-2', 'task', 't-done', '2026-11-15T08:30:00.000Z', 'snoozed', '2026-11-15T09:30:00.000Z'),
               ('rt-miss', 'task', 't-missing', '2026-11-15T08:40:00.000Z', 'pending', NULL),
               ('rj-1', 'journal', '2026-11-15', '2026-11-15T08:50:00.000Z', 'pending', NULL),
               ('ru-1', 'future_type', 'x', '2026-11-15T08:55:00.000Z', 'pending', NULL),
               ('rf-future', 'journal', '2026-11-20', '2026-11-20T08:00:00.000Z', 'pending', NULL);",
        )
        .unwrap();
        // Snoozed reminder `rt-2`: fired at its original `remind_at`, not yet at `snoozed_until`
        // (so `fired_at_ms` is None while `triggered_at_ms` keeps the earlier fire).
        tx.execute(
            "INSERT INTO reminder_fires (reminder_id, fired_for_ms, fired_at_ms)
             VALUES ('rt-2', ?1, ?2), ('rt-2', ?3, ?4)",
            params![
                rt2_remind_ms,
                rt2_remind_ms + 1_000,
                snooze_at_ms - 120_000,
                snooze_at_ms - 119_000
            ],
        )
        .unwrap();
        tx.commit().unwrap();

        let (due, stmts, _, _) = measure(conn, || reminders::due_window(conn, Some(now)).unwrap());
        assert_eq!(due.len(), 525);
        // 1 reminders query + 1 EXISTS(reminder_fires) + 2 fire chunks + 2 note chunks + 1 task chunk = 7.
        assert!(
            stmts <= 8,
            "expected batched hydration (<=8 stmts), got {stmts}"
        );
        for item in &due {
            let expected = reminders::target_of(conn, &item.reminder)?;
            assert_eq!(item.target_title, expected.title);
            assert_eq!(item.target_exists, expected.exists);
            assert_eq!(item.target_completed, expected.completed);
            assert_eq!(item.target_due_date, expected.due_date);
            assert_eq!(item.target_due_time, expected.due_time);
            assert_eq!(item.target_project, expected.project_name);
            let oracle = reminders::get(conn, &item.reminder.id)?
                .expect("reminder exists");
            assert_eq!(item.reminder.fired_at_ms, oracle.fired_at_ms);
            assert_eq!(item.reminder.triggered_at_ms, oracle.triggered_at_ms);
        }
        Ok(())
    })
    .unwrap();
}

#[test]
fn migration_0063_query_plans_and_step_bounds_hold_before_and_after_analyze() {
    let db = Db::open_in_memory().unwrap();
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let nov_ms = instants::to_epoch_ms("2026-11-10T10:00:00.000Z").unwrap();
        let old_ms = instants::to_epoch_ms("2025-01-01T10:00:00.000Z").unwrap();
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..1_500usize {
            let id = format!("n-{i:04}");
            let props = if i < 20 {
                format!("{{\"due\":\"2026-11-{:02}\"}}", 1 + (i % 20))
            } else {
                "{}".to_owned()
            };
            let created = if i < 15 { nov_ms + i as i64 } else { old_ms };
            tx.execute(
                "INSERT INTO notes (id, title, file_type, properties, created_at, modified_at)
                 VALUES (?1, ?2, 'markdown', ?3, ?4, ?4)",
                params![id, format!("Note {i}"), props, created],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, content_hash, indexed_at)
                 VALUES (?1, ?2, 'markdown', 'h', 100)",
                params![id, format!("notes/n-{i:04}.md")],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO yjs_snapshots (doc_id, snapshot, last_seq, compacted_at)
                 VALUES (?1, x'00', 1, 90)",
                params![id],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_file_marks (note_id, indexed_at, server_seq, local_seq)
                 VALUES (?1, 100, 2, 1)",
                params![id],
            )
            .unwrap();
        }
        for i in 0..400usize {
            let id = format!("ib-{i:04}");
            let kind = if i < 10 { "reminder" } else { "note" };
            let payload = format!("{{\"type\":\"{kind}\",\"title\":\"I\"}}");
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
                 VALUES ('inbox', ?1, ?2, 'full', 1)",
                params![id, payload],
            )
            .unwrap();
            let filed: Option<i64> = (i >= 100).then_some(1);
            tx.execute(
                "INSERT INTO inbox_items (id, type, title, filed_at) VALUES (?1, ?2, 'I', ?3)",
                params![id, kind, filed],
            )
            .unwrap();
        }
        tx.commit().unwrap();

        let check_stage = |conn: &Connection, stage: &str| {
            // 1. behind_bodies scans only note_body_dirty (0 rows -> tiny VM steps).
            let bb_plan = explain(
                conn,
                "SELECT note_body_dirty.note_id FROM note_body_dirty
                  CROSS JOIN note_files ON note_files.note_id = note_body_dirty.note_id
                  WHERE note_files.file_type = 'markdown' AND note_files.content_hash IS NOT NULL
                  ORDER BY note_body_dirty.note_id",
            );
            assert!(
                bb_plan.iter().any(|s| s.contains("SCAN note_body_dirty"))
                    && !bb_plan.iter().any(|s| s.contains("SCAN note_files")),
                "{stage}: behind_bodies plan: {bb_plan:?}"
            );
            let (behind, _, bb_vm, bb_fs) =
                measure(conn, || note_files::behind_bodies(conn).unwrap());
            assert!(behind.is_empty());
            assert_eq!(bb_fs, 0, "{stage}: behind_bodies full-scanned");
            assert!(
                bb_vm < 100,
                "{stage}: behind_bodies 0-dirty took {bb_vm} VM steps"
            );

            // 2. Calendar note_date_properties + created_at plans.
            let prop_plan = explain(
                conn,
                "SELECT n.id, n.title, note_date_properties.value
                   FROM note_date_properties
                   CROSS JOIN notes n ON n.id = note_date_properties.note_id
                  WHERE note_date_properties.name = 'due'
                    AND note_date_properties.value >= '2026-11-01'
                    AND note_date_properties.value < '2026-12-01'
                    AND n.deleted_at IS NULL
                    AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
            );
            assert!(
                prop_plan
                    .iter()
                    .any(|s| s.contains("SEARCH note_date_properties USING PRIMARY KEY"))
                    && !prop_plan.iter().any(|s| s.contains("SCAN n")),
                "{stage}: note_date_properties plan: {prop_plan:?}"
            );
            let created_plan = explain(
                conn,
                "SELECT n.id, n.title, n.created_at FROM notes n
                  WHERE n.deleted_at IS NULL AND n.file_type = 'markdown'
                    AND n.created_at >= 1 AND n.created_at < 2
                    AND NOT EXISTS (SELECT 1 FROM journal_entries j WHERE j.id = n.id)",
            );
            assert!(
                created_plan
                    .iter()
                    .any(|s| s.contains("INDEX idx_notes_live_md_created")),
                "{stage}: show_notes_by_created plan: {created_plan:?}"
            );
            let (cal, _, _, cal_fs) = measure(conn, || {
                projection::range(conn, &FixedZone(0), &cal_input(vec!["due"], true)).unwrap()
            });
            // 19 date-property notes (day 01 is < start_at "2026-11-01T00:00:00.000Z")
            // + 14 created-date notes (n-0009 deduplicates against its same-day due property).
            assert_eq!(cal.len(), 33);
            assert_eq!(cal_fs, 0, "{stage}: calendar projection full-scanned");

            // 3. inbox fetching_count + reviewable_count plans.
            let fetch_plan = explain(
                conn,
                "SELECT count(*)
                   FROM sync_items s INDEXED BY idx_sync_items_inbox_pending
                   CROSS JOIN inbox_items i ON i.id = s.item_id
                  WHERE s.item_type = 'inbox' AND s.payload IS NOT NULL AND json_valid(s.payload)
                    AND json_extract(s.payload, '$.processingStatus') IN ('pending', 'processing')
                    AND i.deleted_at IS NULL AND i.filed_at IS NULL AND i.archived_at IS NULL",
            );
            assert!(
                fetch_plan
                    .iter()
                    .any(|s| s.contains("idx_sync_items_inbox_pending")),
                "{stage}: fetching_count plan: {fetch_plan:?}"
            );
            let (fetching, _, f_vm, f_fs) = measure(conn, || inbox::fetching_count(conn).unwrap());
            assert_eq!(fetching, 0);
            assert_eq!(f_fs, 0, "{stage}: fetching_count full-scanned");
            assert!(
                f_vm < 100,
                "{stage}: fetching_count 0-pending took {f_vm} VM steps"
            );
            let rev_plan = explain(
                conn,
                "SELECT count(*)
                   FROM inbox_items i INDEXED BY idx_inbox_items_active_type
                  WHERE i.deleted_at IS NULL AND i.filed_at IS NULL
                    AND i.snoozed_until IS NULL AND i.archived_at IS NULL
                    AND i.type != 'reminder'
                    AND EXISTS (SELECT 1 FROM sync_items s INDEXED BY sync_items_live
                                 WHERE s.item_type = 'inbox' AND s.item_id = i.id
                                   AND s.deleted_at IS NULL AND s.payload IS NOT NULL)",
            );
            assert!(
                rev_plan
                    .iter()
                    .any(|s| s.contains("idx_inbox_items_active_type"))
                    && rev_plan.iter().any(|s| s.contains("sync_items_live")),
                "{stage}: reviewable_count plan: {rev_plan:?}"
            );
            let (rev, _, _, r_fs) = measure(conn, || inbox::reviewable_count(conn).unwrap());
            assert_eq!(rev, 100);
            // Scans only the 100 active rows in the partial index, not all 400 inbox_items.
            assert!(
                r_fs <= 105,
                "{stage}: reviewable_count scanned {r_fs} steps (expected <=105 active rows)"
            );
        };

        check_stage(conn, "before ANALYZE");
        conn.execute_batch("ANALYZE;").unwrap();
        check_stage(conn, "after ANALYZE");
        Ok(())
    })
    .unwrap();
}
