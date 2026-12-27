//! Deterministic regression tests for migration 0061 (`tag_indexes_and_field_holders`),
//! pre-folded tag indexes, task field holders, and bonus partial indexes.
//! Counts SQLite query plans and VM/fullscan steps only — never wall-clock time.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};

use memry_core::domain::note_list::{self, NoteListQuery, NoteSort};
use memry_core::domain::tasks::list::{self as task_list, ListQuery as TaskListQuery};
use memry_core::domain::{bookmarks, canvas, inbox, reads, tag_admin, task_records};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, latest_version};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::{Value, json};

const NOW_MS: i64 = 1_796_000_000_000;

thread_local! {
    static VM_STEPS: Cell<i64> = const { Cell::new(0) };
    static FULLSCAN_STEPS: Cell<i64> = const { Cell::new(0) };
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(stmt, _) = event {
        let vm = i64::from(stmt.get_status(StatementStatus::VmStep));
        let fs = i64::from(stmt.get_status(StatementStatus::FullscanStep));
        VM_STEPS.with(|c| c.set(c.get() + vm));
        FULLSCAN_STEPS.with(|c| c.set(c.get() + fs));
    }
}

fn count_steps<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, i64, i64) {
    conn.set_prepared_statement_cache_capacity(0);
    VM_STEPS.with(|c| c.set(0));
    FULLSCAN_STEPS.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    conn.set_prepared_statement_cache_capacity(64);
    (
        out,
        VM_STEPS.with(Cell::get),
        FULLSCAN_STEPS.with(Cell::get),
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

fn apply_seed(conn: &Connection, item_type: &str, item_id: &str, payload: Value) {
    let rec = InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: payload.to_string(),
        server_cursor: None,
        signer_device_id: Some("dev-1".to_owned()),
        updated_at: NOW_MS,
        deleted_at: None,
    };
    let out = sync_items::apply_remote_in(conn, &rec, NOW_MS).expect("apply");
    assert_eq!(out, ApplyOutcome::Applied);
}

#[test]
fn migration_0061_upgrades_from_v60_idempotently_and_handles_unicode_tags() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        assert_eq!(migrations::run(conn, &DATA_MIGRATIONS[..60])?, 60);
        // Seed notes (including Unicode & case variants + one deleted note), body tags,
        // journal day, tasks (filled fields, tombstone-only fields, unreadable payload),
        // inbox tags, canvas, bookmark, and calendar override BEFORE migration 0061.
        conn.execute_batch(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at) VALUES
               ('note', 'n1', '{\"title\":\"N1\",\"tags\":[\"Project\",\"ÜBER\",\"İstanbul\"]}', 'full', 1),
               ('note', 'n2', '{\"title\":\"N2\",\"tags\":[\"project\",\"über\",\"i\u{0307}stanbul\"]}', 'full', 1),
               ('note', 'n-del', '{\"title\":\"Del\",\"tags\":[\"Project\",\"ghost\"]}', 'full', 1),
               ('journal', 'j2026-11-30', '{\"date\":\"2026-11-30\",\"tags\":[\"İş\"]}', 'full', 1),
               ('task', 't1', '{\"title\":\"T1\",\"projectId\":\"p1\",\"tags\":[\"Project\",\"ΟΔΟΣ\"],\"fields\":{\"Phone\":{\"v\":\"444\",\"t\":1},\"Cleared\":{\"v\":null,\"t\":2},\"Bad\":\"str\"}}', 'full', 1),
               ('task', 't2', '{\"title\":\"T2\",\"projectId\":\"p1\",\"tags\":[\"οδος\"],\"fields\":{\"Cleared\":{\"v\":null,\"t\":2}}}', 'full', 1),
               ('task', 't-bad', '[1]', 'full', 1),
               ('inbox', 'i1', '{\"type\":\"link\",\"title\":\"I1\",\"sourceUrl\":\"https://a.test\"}', 'full', 1),
               ('canvas', 'c1', '{\"id\":\"c1\",\"vaultId\":\"v\",\"title\":\"C1\",\"scene\":\"{}\",\"ownerNoteId\":\"n1\"}', 'full', 1);
             INSERT INTO notes (id, title, created_at, modified_at) VALUES
               ('n1', 'N1', 1, 10), ('n2', 'N2', 1, 20);
             INSERT INTO notes (id, title, created_at, modified_at, deleted_at) VALUES
               ('n-del', 'Del', 1, 30, 999);
             INSERT INTO note_tags (note_id, tag, position) VALUES
               ('n1', 'Project', 0), ('n1', 'ÜBER', 1), ('n1', 'İstanbul', 2),
               ('n2', 'project', 0), ('n2', 'über', 1), ('n2', 'i\u{0307}stanbul', 2),
               ('j2026-11-30', 'İş', 0);
             INSERT INTO note_tags (note_id, tag, position, deleted_at) VALUES
               ('n-del', 'Project', 0, 999), ('n-del', 'ghost', 1, 999);
             INSERT INTO note_body_tags (note_id, tag) VALUES
               ('n1', 'über'), ('n2', 'i\u{0307}ş'), ('n-del', 'ghost');
             INSERT INTO journal_entries (id, date, created_at, modified_at) VALUES
               ('j2026-11-30', '2026-11-30', 1, 1);
             INSERT INTO tasks (id, title, project_id, position, tags) VALUES
               ('t1', 'T1', 'p1', 0, '[\"Project\",\"ΟΔΟΣ\",\"dup\",\"dup\"]'),
               ('t2', 'T2', 'p1', 1, '[\"οδος\"]'),
               ('t-bad', 'Bad', 'p1', 2, '[]');
             INSERT INTO inbox_items (id, type, title, source_url, created_at) VALUES
               ('i1', 'link', 'I1', 'https://a.test', 1);
             INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES
               ('i1', 'ÜBER', 1);
             INSERT INTO canvases (id, vault_id, title, owner_note_id, created_at, updated_at) VALUES
               ('c1', 'v', 'C1', 'n1', 1, 1);
             INSERT INTO bookmarks (id, item_type, item_id, position) VALUES
               ('b1', 'note', 'n1', 0);
             INSERT INTO calendar_events (id, title, start_at, parent_event_id, original_start_time) VALUES
               ('e1', 'Ov', '2026-11-30T09:00:00Z', 's1', '2026-11-30T09:00:00Z');",
        )
        .expect("seed v60");

        let version = migrations::run_data(conn)?;
        assert_eq!(version, latest_version(DATA_MIGRATIONS));
        assert!(version >= 61);

        // Crash-window idempotency: re-running 0061 SQL + run_data succeeds with zero drift.
        conn.execute_batch(DATA_MIGRATIONS[60].sql)
            .expect("re-run 0061");
        migrations::run_data(conn)?;

        let owed: i64 = conn
            .query_row("SELECT COUNT(*) FROM tag_folds_owed", [], |r| r.get(0))
            .expect("owed");
        assert_eq!(owed, 0, "all Unicode folds settled during run_data");

        // Verify Unicode & case-variant queries match identically and exclude deleted note.
        let uber_ids: Vec<String> = reads::notes_tagged(conn, "ÜBER")?
            .into_iter()
            .map(|n| n.id)
            .collect();
        assert_eq!(uber_ids, vec!["n2", "n1"]);

        let ist_ids: Vec<String> = reads::notes_tagged(conn, "istanbul")?
            .into_iter()
            .map(|n| n.id)
            .collect();
        assert_eq!(ist_ids, vec!["n2", "n1"]);

        let is_ids: Vec<String> = reads::notes_tagged(conn, "İş")?
            .into_iter()
            .map(|n| n.id)
            .collect();
        assert_eq!(is_ids, vec!["n2"]);

        let j_is: Vec<String> = reads::journals_tagged(conn, "i\u{0307}ş")?
            .into_iter()
            .map(|n| n.id)
            .collect();
        assert_eq!(j_is, vec!["j2026-11-30"]);

        let all_tags = reads::tags(conn)?;
        assert!(
            !all_tags.iter().any(|t| t.name == "ghost"),
            "deleted note tag must not appear: {all_tags:?}"
        );
        let proj = all_tags
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case("project"))
            .expect("project");
        assert_eq!(proj.note_count, 2);

        let admin = tag_admin::list(conn)?;
        let odos = admin
            .iter()
            .find(|t| t.name == "ΟΔΟΣ" || t.name == "οδος")
            .expect("odos");
        assert_eq!((odos.notes, odos.journals, odos.tasks), (0, 0, 2));
        let dup_admin = admin.iter().find(|t| t.name == "dup").expect("dup admin");
        assert_eq!(dup_admin.tasks, 1, "tag_admin counts distinct tasks");

        let tcounts = task_list::tag_counts(conn)?;
        let dup_tc = tcounts.iter().find(|t| t.tag == "dup").expect("dup count");
        assert_eq!(
            dup_tc.count, 2,
            "tasks::list::tag_counts preserves duplicate array entries"
        );

        // Soft-deleting then reviving a note updates `note_tag_index.note_live` via triggers.
        conn.execute("UPDATE notes SET deleted_at = 500 WHERE id = 'n1'", [])
            .expect("soft delete n1");
        let after_del = reads::tags(conn)?;
        let proj_after_del = after_del
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case("project"))
            .expect("project after delete");
        assert_eq!(proj_after_del.note_count, 1);
        conn.execute("UPDATE notes SET deleted_at = NULL WHERE id = 'n1'", [])
            .expect("revive n1");
        let after_revive = reads::tags(conn)?;
        let proj_after_revive = after_revive
            .iter()
            .find(|t| t.name.eq_ignore_ascii_case("project"))
            .expect("project after revive");
        assert_eq!(proj_after_revive.note_count, 2);

        let fh = task_records::field_holders(conn)?;
        assert_eq!(fh.unreadable, vec!["t-bad"]);
        assert_eq!(fh.holders.len(), 2);
        assert_eq!(fh.holders[0].id, "t1");
        assert_eq!(fh.holders[0].fields, vec!["Phone"]);
        assert_eq!(fh.holders[1].id, "t2");
        assert!(fh.holders[1].fields.is_empty());

        Ok(())
    })
    .expect("upgrade");
}

#[test]
fn migration_0061_runs_on_raw_sqlite_connection_without_udfs() {
    let mut conn = Connection::open_in_memory().expect("raw open");
    let version = migrations::run(&mut conn, DATA_MIGRATIONS).expect("raw migrate");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

    conn.execute_batch(
        "INSERT INTO note_tags (note_id, tag, position) VALUES ('n1', 'Work', 0), ('n1', 'ÜBER', 1);
         INSERT INTO note_body_tags (note_id, tag) VALUES ('n1', 'Body'), ('n1', 'İstanbul');
         INSERT INTO tasks (id, title, project_id, tags) VALUES ('t1', 'T', 'p', '[\"Work\",\"ÜBER\"]');
         INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES ('i1', 'Cap', 1), ('i1', 'İş', 2);
         INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at) VALUES
           ('task', 't-malformed', '{bad json', 'full', 1),
           ('task', 't-array', '[1,2]', 'full', 1),
           ('task', 't-ok', '{\"fields\":{\"a\":{\"v\":1,\"t\":1},\"b\":{\"v\":null,\"t\":2},\"c\":\"str\"}}', 'full', 1);",
    )
    .expect("raw inserts trigger safely without UDFs");

    let unreadable: Vec<String> = {
        let mut s = conn
            .prepare("SELECT task_id FROM task_unreadable_payloads ORDER BY task_id")
            .unwrap();
        s.query_map([], |r| r.get(0))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    assert_eq!(unreadable, vec!["t-array", "t-malformed"]);

    let fields: Vec<(String, String)> = {
        let mut s = conn
            .prepare("SELECT task_id, field_name FROM task_field_names")
            .unwrap();
        s.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<Result<_, _>>()
            .unwrap()
    };
    assert_eq!(fields, vec![("t-ok".to_owned(), "a".to_owned())]);
}

#[test]
fn tag_queries_and_bonus_indexes_use_indexed_seeks_before_and_after_analyze() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = open_data(&dir.path().join("data.db")).expect("open");

    db.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().unwrap();
        apply_seed(
            &tx,
            "project",
            "p1",
            json!({
                "name": "P1", "color": "#000", "position": 0, "isInbox": true,
                "statuses": [], "links": [], "clock": {"d": 1},
                "fieldClocks": {"name": {"d": 1}},
                "createdAt": "2026-01-01T00:00:00Z", "modifiedAt": "2026-01-01T00:00:00Z"
            }),
        );
        for i in 0..600usize {
            let tag = if i < 5 {
                "RareTag".to_owned()
            } else {
                format!("common-{}", i % 20)
            };
            let id = format!("n-{i:04}");
            apply_seed(
                &tx,
                "note",
                &id,
                json!({
                    "title": format!("Note {i}"),
                    "tags": [tag, format!("extra-{}", i % 30)],
                    "clock": {"d": 1},
                    "createdAt": "2026-01-01T00:00:00Z",
                    "modifiedAt": "2026-01-01T00:00:00Z"
                }),
            );
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'markdown', ?3)",
                params![id, format!("Note {i}.md"), NOW_MS],
            )
            .unwrap();
            let bt = if i == 5 {
                "raretag".to_owned()
            } else {
                format!("body-{}", i % 25)
            };
            tx.execute(
                "INSERT OR IGNORE INTO note_body_tags (note_id, tag) VALUES (?1, ?2)",
                params![id, bt],
            )
            .unwrap();

            let tid = format!("t-{i:04}");
            let ttag = if i < 5 {
                "RareTag".to_owned()
            } else {
                format!("ttag-{}", i % 20)
            };
            let fields = if i < 12 {
                json!({"priority_score": {"v": i, "t": 1}})
            } else {
                json!({})
            };
            apply_seed(
                &tx,
                "task",
                &tid,
                json!({
                    "title": format!("Task {i}"), "projectId": "p1", "priority": 0, "position": i,
                    "tags": [ttag], "fields": fields, "clock": {"d": 1},
                    "fieldClocks": {"title": {"d": 1}},
                    "createdAt": "2026-01-01T00:00:00Z", "modifiedAt": "2026-01-01T00:00:00Z"
                }),
            );
        }
        for i in 0..200usize {
            let iid = format!("i-{i:04}");
            apply_seed(
                &tx,
                "inbox",
                &iid,
                json!({
                    "type": "link", "title": format!("Link {i}"),
                    "sourceUrl": format!("https://example.com/{i}"),
                    "clock": {"d": 1}, "createdAt": "2026-01-01T00:00:00Z"
                }),
            );
            let bid = format!("bmk_note_n-{i:04}");
            apply_seed(
                &tx,
                "bookmark",
                &bid,
                json!({
                    "itemType": "note", "itemId": format!("n-{i:04}"),
                    "position": i, "clock": {"d": 1}
                }),
            );
        }
        for i in 0..60usize {
            let cid = format!("c-{i:03}");
            let owner = (i < 2).then_some("n-0000");
            apply_seed(
                &tx,
                "canvas",
                &cid,
                json!({
                    "id": cid, "vaultId": "v", "title": format!("C {i}"),
                    "scene": "{}", "ownerNoteId": owner, "clock": {"d": 1},
                    "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z"
                }),
            );
        }
        for i in 0..200usize {
            let eid = format!("e-{i:04}");
            let parent = (i < 10).then_some("series-1");
            let orig = parent.map(|_| format!("2026-11-{:02}T09:00:00Z", (i % 28) + 1));
            apply_seed(
                &tx,
                "calendar_event",
                &eid,
                json!({
                    "title": format!("E {i}"), "startAt": "2026-11-30T09:00:00Z",
                    "timezone": "UTC", "isAllDay": false,
                    "parentEventId": parent, "originalStartTime": orig,
                    "clock": {"d": 1}, "fieldClocks": {"title": {"d": 1}}
                }),
            );
        }
        tx.commit().unwrap();

        let check_plans = |conn: &Connection, stage: &str| {
            let dup = explain(
                conn,
                "SELECT i.id FROM inbox_items i
                  CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
                  WHERE i.deleted_at IS NULL AND i.source_url = 'https://example.com/3'
                    AND i.filed_at IS NULL AND i.archived_at IS NULL AND json_valid(s.payload)
                  ORDER BY i.created_at, i.id LIMIT 1",
            );
            assert!(
                dup.iter().any(|s| s.contains("idx_inbox_items_source_url")),
                "{stage}: duplicate_by_url plan: {dup:?}"
            );
            assert!(
                !dup.iter().any(|s| s.contains("TEMP B-TREE")),
                "{stage}: duplicate_by_url unexpected sort: {dup:?}"
            );

            let cnv = explain(
                conn,
                "SELECT c.id FROM canvases c
                  CROSS JOIN sync_items s ON s.item_type = 'canvas' AND s.item_id = c.id
                  WHERE c.owner_note_id = 'n-0000' AND c.deleted_at IS NULL AND s.deleted_at IS NULL
                  ORDER BY c.id",
            );
            assert!(
                cnv.iter().any(|s| s.contains("idx_canvases_owner_note")),
                "{stage}: canvases plan: {cnv:?}"
            );
            assert!(
                !cnv.iter().any(|s| s.contains("TEMP B-TREE")),
                "{stage}: canvases unexpected sort: {cnv:?}"
            );

            let bmk = explain(
                conn,
                "SELECT id FROM bookmarks WHERE item_type = 'note' AND item_id = 'n-0050' AND deleted_at IS NULL ORDER BY id",
            );
            assert!(
                bmk.iter().any(|s| s.contains("idx_bookmarks_item")),
                "{stage}: bookmarks plan: {bmk:?}"
            );

            let cal = explain(
                conn,
                "SELECT parent_event_id, original_start_time FROM calendar_events
                  WHERE deleted_at IS NULL AND original_start_time IS NOT NULL
                    AND parent_event_id IN ('series-1')",
            );
            assert!(
                cal.iter().any(|s| s.contains("idx_calendar_events_parent")),
                "{stage}: calendar_events plan: {cal:?}"
            );

            for (label, sql) in [
                (
                    "reads::tags stream",
                    "SELECT tag_folded, note_id, tag FROM note_tag_index
                      WHERE note_live = 1 ORDER BY tag_folded, note_id",
                ),
                (
                    "tag_admin::list docs stream",
                    "SELECT tag_folded, note_id, sync_kind, tag FROM note_tag_index
                      WHERE sync_kind > 0 ORDER BY tag_folded, note_id",
                ),
                (
                    "tag_admin::list tasks stream",
                    "SELECT tag_folded, task_id, tag FROM task_tags
                      WHERE sync_live = 1 ORDER BY tag_folded, task_id",
                ),
            ] {
                let steps = explain(conn, sql);
                assert!(
                    !steps.iter().any(|s| s.contains("TEMP B-TREE")),
                    "{stage}: {label} unexpected sort: {steps:?}"
                );
            }
        };

        check_plans(conn, "before ANALYZE");

        // Rare-tag lookup touches O(hits) rows, not O(vault notes).
        let (tagged, nt_vm, nt_fs) = count_steps(conn, || reads::notes_tagged(conn, "raretag").unwrap());
        assert_eq!(tagged.len(), 6);
        assert_eq!(nt_fs, 0, "notes_tagged must not full-scan: fs={nt_fs}");
        assert!(nt_vm < 5_000, "notes_tagged rare hit took {nt_vm} VM steps");

        let nlq = NoteListQuery {
            tags: vec!["raretag".into()],
            sort: NoteSort::Modified,
            limit: 100,
            ..NoteListQuery::default()
        };
        let (page, nl_vm, nl_fs) = count_steps(conn, || note_list::list(conn, &nlq).unwrap());
        assert_eq!(page.total, 6);
        assert_eq!(nl_fs, 0, "note_list(tag) must not full-scan: fs={nl_fs}");
        assert!(nl_vm < 8_000, "note_list(tag) rare hit took {nl_vm} VM steps");

        let tlq = TaskListQuery {
            tags: vec!["raretag".into()],
            limit: 100,
            ..TaskListQuery::default()
        };
        let (tpage, _, _) = count_steps(conn, || task_list::page(conn, &tlq).unwrap());
        assert_eq!(tpage.tasks.len(), 5);

        let (dup, dup_vm, dup_fs) = count_steps(conn, || {
            inbox::duplicate_by_url(conn, "https://example.com/3").unwrap()
        });
        assert!(dup.is_some());
        assert_eq!(dup_fs, 0);
        assert!(dup_vm < 500, "duplicate_by_url took {dup_vm} VM steps");

        let (owned, cnv_vm, cnv_fs) =
            count_steps(conn, || canvas::list_owned_by(conn, "n-9999").unwrap());
        assert!(owned.is_empty());
        assert_eq!(cnv_fs, 0);
        assert!(cnv_vm < 100, "list_owned_by miss took {cnv_vm} VM steps");

        let (bmk_hit, bmk_vm, bmk_fs) = count_steps(conn, || {
            bookmarks::is_bookmarked(conn, "note", "n-0050").unwrap()
        });
        assert!(bmk_hit);
        assert_eq!(bmk_fs, 0);
        assert!(bmk_vm < 100, "is_bookmarked took {bmk_vm} VM steps");

        // Differential check of `field_holders` against direct payload parsing.
        let got = task_records::field_holders(conn).unwrap();
        let mut expected_fields: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        for i in 0..600usize {
            let tid = format!("t-{i:04}");
            let set = if i < 12 {
                BTreeSet::from(["priority_score".to_owned()])
            } else {
                BTreeSet::new()
            };
            expected_fields.insert(tid, set);
        }
        assert!(got.unreadable.is_empty());
        assert_eq!(got.holders.len(), 600);
        for h in &got.holders {
            let actual: BTreeSet<String> = h.fields.iter().cloned().collect();
            assert_eq!(actual, expected_fields[&h.id], "holder {}", h.id);
        }

        conn.execute_batch("ANALYZE;").unwrap();
        check_plans(conn, "after ANALYZE");
        Ok(())
    })
    .expect("checks");
}

#[cfg(feature = "markdown")]
#[test]
fn search_tag_rows_handles_adopted_headers_external_removals_and_descendants() {
    use memry_core::api::vault::Vault;
    use memry_core::domain::folder_view::{ItemKind, RowSet};
    use memry_core::domain::note_stats::{self, NoteStats, NoteStatsRow};
    use memry_core::domain::tag_schema;

    let dir = tempfile::tempdir().expect("tempdir");
    let vault = Vault::open("v-tag-rows".into(), dir.path().display().to_string()).unwrap();
    let search = vault.search(None).unwrap();
    let db = vault.db_handle();

    db.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().unwrap();
        apply_seed(
            &tx,
            "tag_definition",
            "area",
            json!({
                "name": "area", "color": "teal", "colorAuthored": true,
                "schema": {"t": 1, "extends": null, "fields": [{"name": "owner"}]},
                "clock": {"d": 1}, "createdAt": "2026-01-01T00:00:00Z"
            }),
        );
        apply_seed(
            &tx,
            "project",
            "p1",
            json!({
                "name": "P1", "color": "#000", "position": 0, "isInbox": true,
                "statuses": [], "links": [], "clock": {"d": 1},
                "fieldClocks": {"name": {"d": 1}},
                "createdAt": "2026-01-01T00:00:00Z", "modifiedAt": "2026-01-01T00:00:00Z"
            }),
        );
        // n-normal: record has Area/Sub + ÜBER
        apply_seed(
            &tx,
            "note",
            "n-normal",
            json!({"title": "Normal", "tags": ["Area/Sub", "ÜBER"], "clock": {"d": 1}}),
        );
        // n-adopted: record has NO tags, index header_tags has ["area"]
        apply_seed(
            &tx,
            "note",
            "n-adopted",
            json!({"title": "Adopted", "tags": [], "clock": {"d": 1}}),
        );
        // n-removed: record still has ["area"], but current disk header removed it
        apply_seed(
            &tx,
            "note",
            "n-removed",
            json!({"title": "Removed", "tags": ["area"], "clock": {"d": 1}}),
        );
        for id in ["n-normal", "n-adopted", "n-removed"] {
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES (?1, ?2, 'markdown', ?3)",
                params![id, format!("{id}.md"), NOW_MS],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_file_hashes (note_id, file_hash) VALUES (?1, ?2)",
                params![id, format!("hash-{id}")],
            )
            .unwrap();
        }
        apply_seed(
            &tx,
            "task",
            "t1",
            json!({
                "title": "T1", "projectId": "p1", "priority": 0, "position": 0,
                "tags": ["area/child", "über"], "fields": {"owner": {"v": "kaan", "t": 1}},
                "clock": {"d": 1}, "fieldClocks": {"title": {"d": 1}}
            }),
        );
        apply_seed(
            &tx,
            "inbox",
            "i1",
            json!({"type": "note", "title": "I1", "clock": {"d": 1}, "createdAt": "2026-01-01T00:00:00Z"}),
        );
        tx.execute(
            "INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES ('i1', 'Area/Sub', 1), ('i1', 'ÜBER', 2)",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();
    // Settle the raw-SQL Unicode inbox tag inserted directly above.
    db.call_blocking(migrations::run_data).unwrap();

    let idx = memry_core::storage::open_index(&dir.path().join("index.db")).unwrap();
    idx.db
        .call_blocking(|conn| {
            note_stats::write(
                conn,
                &[
                    NoteStatsRow {
                        note_id: "n-adopted".into(),
                        file_hash: "hash-n-adopted".into(),
                        date: None,
                        stats: NoteStats {
                            word_count: 10,
                            character_count: 50,
                            snippet: String::new(),
                            cover: None,
                            task_ids: Vec::new(),
                            header_tags: vec!["area".into()],
                            header_read: true,
                            frontmatter_hash: None,
                        },
                        properties: Vec::new(),
                    },
                    NoteStatsRow {
                        note_id: "n-removed".into(),
                        file_hash: "hash-n-removed".into(),
                        date: None,
                        stats: NoteStats {
                            word_count: 10,
                            character_count: 50,
                            snippet: String::new(),
                            cover: None,
                            task_ids: Vec::new(),
                            header_tags: vec!["other".into()],
                            header_read: true,
                            frontmatter_hash: None,
                        },
                        properties: Vec::new(),
                    },
                ],
                NOW_MS,
            )
            .map(drop)
        })
        .unwrap();
    drop(idx);

    let mut ids: Vec<(String, Option<ItemKind>)> = search
        .tag_rows("area", &[])
        .unwrap()
        .into_iter()
        .map(|r| (r.id, r.kind))
        .collect();
    ids.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        ids,
        vec![
            ("i1".into(), Some(ItemKind::Inbox)),
            ("n-adopted".into(), Some(ItemKind::Note)),
            ("n-normal".into(), Some(ItemKind::Note)),
            ("t1".into(), Some(ItemKind::Task)),
        ],
        "must include adopted header note + descendants and exclude externally removed note"
    );

    let mut both: Vec<String> = search
        .tag_rows("area", &["über".into()])
        .unwrap()
        .into_iter()
        .map(|r| r.id)
        .collect();
    both.sort();
    assert_eq!(both, vec!["i1", "n-normal", "t1"]);

    let note_ids = search.tag_note_ids("area", &["über".into()]).unwrap();
    assert_eq!(note_ids, vec!["n-normal"]);

    let resolved = db
        .read_blocking(|c| tag_schema::resolved(c, &|_| None))
        .unwrap();
    let objs = search
        .field_tag_rows(&resolved, "area", &[], RowSet::Objects)
        .unwrap()
        .unwrap();
    let mut obj_ids: Vec<String> = objs.rows.into_iter().map(|r| r.id).collect();
    obj_ids.sort();
    // n-adopted has `area` in header; n-normal has `Area/Sub` (not exact `area`) and no header row;
    // t1 has `area/child` (not exact `area`).
    assert_eq!(obj_ids, vec!["n-adopted"]);

    let mentions = search
        .field_tag_rows(&resolved, "area", &[], RowSet::Mentions)
        .unwrap()
        .unwrap();
    let mut men_ids: Vec<String> = mentions.rows.into_iter().map(|r| r.id).collect();
    men_ids.sort();
    assert_eq!(men_ids, vec!["i1", "n-normal", "t1"]);
}

#[test]
fn dual_note_journal_carrier_and_nocase_updates_and_padded_tags_stay_exact() {
    let dir = tempfile::tempdir().expect("tempdir");
    let db = open_data(&dir.path().join("data.db")).expect("open");

    db.call_blocking(|conn| {
        // 1. Dual live `note` + `journal` sync_items for the same journal day (#5730).
        apply_seed(
            conn,
            "journal",
            "j2026-11-30",
            json!({
                "date": "2026-11-30",
                "tags": ["dual"],
                "clock": {"d": 1}
            }),
        );
        apply_seed(
            conn,
            "note",
            "j2026-11-30",
            json!({
                "title": "2026-11-30",
                "tags": ["dual"],
                "clock": {"d": 1}
            }),
        );
        let sync_kind: i64 = conn
            .query_row(
                "SELECT sync_kind FROM note_tag_index WHERE note_id = 'j2026-11-30' AND tag_folded = 'dual'",
                [],
                |r| r.get(0),
            )
            .expect("sync_kind");
        assert_eq!(sync_kind, 3, "dual live note+journal must set bitmask 3");

        let listed = tag_admin::list(conn)?;
        let dual = listed.iter().find(|t| t.name == "dual").expect("dual in list");
        assert_eq!((dual.notes, dual.journals, dual.tasks), (0, 1, 0));

        // Deleting `dual` must rewrite BOTH live sync_items payloads (journal + note).
        let deleted = tag_admin::delete(conn, "dual", "dev-1", NOW_MS + 10)?;
        assert_eq!(deleted, 2, "delete must rewrite both journal and note carriers");
        for item_type in ["journal", "note"] {
            let payload: String = conn
                .query_row(
                    "SELECT payload FROM sync_items WHERE item_type = ?1 AND item_id = 'j2026-11-30'",
                    [item_type],
                    |r| r.get(0),
                )
                .expect("payload");
            let parsed: Value = serde_json::from_str(&payload).unwrap();
            assert_eq!(parsed["tags"], json!([]), "{item_type} still carried dual");
        }

        // 2. ASCII case-only UPDATEs under COLLATE NOCASE must fire triggers and update spelling.
        conn.execute_batch(
            "INSERT INTO notes (id, title, created_at, modified_at) VALUES ('n-case', 'Case', 1, 1);
             INSERT INTO note_tags (note_id, tag, position) VALUES ('n-case', 'Work', 0), ('n-case', 'aÜ', 1);
             INSERT INTO note_body_tags (note_id, tag) VALUES ('n-case', 'Body');
             INSERT INTO inbox_items (id, type, title, created_at) VALUES ('i-case', 'note', 'I', 1);
             INSERT INTO inbox_item_tags (item_id, tag, created_at) VALUES ('i-case', 'Cap', 1);",
        )
        .expect("seed case");
        migrations::run_data(conn)?;

        conn.execute_batch(
            "UPDATE note_tags SET tag = 'work' WHERE note_id = 'n-case' AND tag = 'Work';
             UPDATE note_tags SET tag = 'AÜ' WHERE note_id = 'n-case' AND tag = 'aÜ';
             UPDATE note_body_tags SET tag = 'body' WHERE note_id = 'n-case' AND tag = 'Body';
             UPDATE inbox_item_tags SET tag = 'cap' WHERE item_id = 'i-case' AND tag = 'Cap';",
        )
        .expect("case-only updates");
        migrations::run_data(conn)?;

        let nt_tag: String = conn
            .query_row(
                "SELECT tag FROM note_tag_index WHERE note_id = 'n-case' AND source = 0 AND tag_folded = 'work'",
                [],
                |r| r.get(0),
            )
            .expect("nt work");
        assert_eq!(nt_tag, "work");
        let nt_uni: String = conn
            .query_row(
                "SELECT tag FROM note_tag_index WHERE note_id = 'n-case' AND source = 0 AND tag_folded = 'aü'",
                [],
                |r| r.get(0),
            )
            .expect("nt aü");
        assert_eq!(nt_uni, "AÜ");
        let bt_tag: String = conn
            .query_row(
                "SELECT tag FROM note_tag_index WHERE note_id = 'n-case' AND source = 1 AND tag_folded = 'body'",
                [],
                |r| r.get(0),
            )
            .expect("bt body");
        assert_eq!(bt_tag, "body");
        let inbox_tag: String = conn
            .query_row(
                "SELECT tag FROM inbox_item_tags_folded WHERE item_id = 'i-case' AND tag_folded = 'cap'",
                [],
                |r| r.get(0),
            )
            .expect("inbox cap");
        assert_eq!(inbox_tag, "cap");

        // 3. Whitespace-padded tag in `tag_admin::list` must not double-count with trimmed sibling.
        apply_seed(
            conn,
            "project",
            "p-pad",
            json!({
                "name": "Pad", "color": "#000", "position": 0, "isInbox": true,
                "statuses": [], "links": [], "clock": {"d": 1},
                "fieldClocks": {"name": {"d": 1}},
                "createdAt": "2026-01-01T00:00:00Z", "modifiedAt": "2026-01-01T00:00:00Z"
            }),
        );
        apply_seed(
            conn,
            "note",
            "n-pad",
            json!({"title": "PadNote", "tags": ["padtag", " padtag "], "clock": {"d": 1}}),
        );
        apply_seed(
            conn,
            "task",
            "t-pad",
            json!({
                "title": "PadTask", "projectId": "p-pad", "priority": 0, "position": 0,
                "tags": ["padtag", " padtag "], "fields": {},
                "clock": {"d": 1}, "fieldClocks": {"title": {"d": 1}}
            }),
        );
        let padded_cnt: i64 = conn
            .query_row("SELECT COUNT(*) FROM tag_padded_rows", [], |r| r.get(0))
            .expect("padded_cnt");
        assert!(padded_cnt >= 2, "padded rows must be tracked: {padded_cnt}");

        let admin = tag_admin::list(conn)?;
        let pad = admin
            .iter()
            .find(|t| t.name.trim() == "padtag")
            .expect("padtag in admin");
        assert_eq!(
            (pad.notes, pad.journals, pad.tasks),
            (1, 0, 1),
            "padded and trimmed tags on the same item must count once"
        );

        // Removing the padded tags clears `tag_padded_rows` so fast paths resume.
        conn.execute(
            "DELETE FROM note_tags WHERE note_id = 'n-pad' AND tag = ' padtag '",
            [],
        )
        .unwrap();
        conn.execute(
            "UPDATE tasks SET tags = '[\"padtag\"]' WHERE id = 't-pad'",
            [],
        )
        .unwrap();
        let remaining_padded: i64 = conn
            .query_row("SELECT COUNT(*) FROM tag_padded_rows", [], |r| r.get(0))
            .expect("remaining_padded");
        assert_eq!(remaining_padded, 0, "clearing padded tags must empty tracker");

        Ok(())
    })
    .expect("review fixes");
}

#[cfg(feature = "markdown")]
#[test]
fn search_tag_rows_finds_whitespace_padded_tags() {
    use memry_core::api::vault::Vault;
    use memry_core::domain::folder_view::ItemKind;

    let dir = tempfile::tempdir().expect("tempdir");
    let vault = Vault::open("v-padded".into(), dir.path().display().to_string()).unwrap();
    let search = vault.search(None).unwrap();
    let db = vault.db_handle();

    db.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().unwrap();
        apply_seed(
            &tx,
            "project",
            "p1",
            json!({
                "name": "P1", "color": "#000", "position": 0, "isInbox": true,
                "statuses": [], "links": [], "clock": {"d": 1},
                "fieldClocks": {"name": {"d": 1}},
                "createdAt": "2026-01-01T00:00:00Z", "modifiedAt": "2026-01-01T00:00:00Z"
            }),
        );
        apply_seed(
            &tx,
            "note",
            "n-space",
            json!({"title": "SpaceNote", "tags": [" work "], "clock": {"d": 1}}),
        );
        apply_seed(
            &tx,
            "note",
            "n-nbsp",
            json!({"title": "NbspNote", "tags": ["\u{00A0}work\u{00A0}"], "clock": {"d": 1}}),
        );
        for id in ["n-space", "n-nbsp"] {
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES (?1, ?2, 'markdown', ?3)",
                params![id, format!("{id}.md"), NOW_MS],
            )
            .unwrap();
        }
        apply_seed(
            &tx,
            "task",
            "t-space",
            json!({
                "title": "SpaceTask", "projectId": "p1", "priority": 0, "position": 0,
                "tags": [" work "], "fields": {},
                "clock": {"d": 1}, "fieldClocks": {"title": {"d": 1}}
            }),
        );
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();

    let mut found: Vec<(String, Option<ItemKind>)> = search
        .tag_rows("work", &[])
        .unwrap()
        .into_iter()
        .map(|r| (r.id, r.kind))
        .collect();
    found.sort_by(|a, b| a.0.cmp(&b.0));
    assert_eq!(
        found,
        vec![
            ("n-nbsp".into(), Some(ItemKind::Note)),
            ("n-space".into(), Some(ItemKind::Note)),
            ("t-space".into(), Some(ItemKind::Task)),
        ],
        "Search::tag_rows must find both ASCII-padded and NBSP-padded tags"
    );

    let mut note_ids = search.tag_note_ids("work", &[]).unwrap();
    note_ids.sort();
    assert_eq!(note_ids, vec!["n-nbsp", "n-space"]);
}
