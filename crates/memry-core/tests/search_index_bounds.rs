//! Regression tests for #4661 + 3 FTS ID-scan siblings and O(changed) `Search::reindex()`.
//!
//! Counts `EXPLAIN QUERY PLAN` plans, SQL statements, fullscan steps, and indexed row counts —
//! never wall-clock time.

use std::cell::RefCell;

use memry_core::api::errors::StorageError;
use memry_core::api::vault::Vault;
use memry_core::domain::search::semantic::{self, SemanticHit};
use memry_core::domain::search::{
    self, Groups, LinkChanges, NOTES_WATERMARK_KEY, RESUME_KEY, SearchFilter, inbox as fts_inbox,
};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use memry_core::storage::open_index;
use memry_core::storage::repositories::sync_items::{self, InboundRecord};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, OptionalExtension as _, StatementStatus};

const NOW: i64 = 1_760_000_000_000;

thread_local! {
    static STMTS: RefCell<Vec<(String, i64)>> = const { RefCell::new(Vec::new()) };
}

fn trace_stmt(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(stmt, _) = event {
        let sql = stmt.sql().trim().to_owned();
        if !sql.starts_with("-- ") {
            let fscan = i64::from(stmt.get_status(StatementStatus::FullscanStep));
            STMTS.with(|list| list.borrow_mut().push((sql, fscan)));
        }
    }
}

fn capture_sql<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, Vec<(String, i64)>) {
    STMTS.with(|list| list.borrow_mut().clear());
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(trace_stmt));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    let recorded = STMTS.with(|list| list.take());
    (out, recorded)
}

fn put(
    conn: &Connection,
    item_type: &str,
    id: &str,
    payload: &str,
    deleted_at: Option<i64>,
    at: i64,
) {
    let rec = InboundRecord {
        item_type: item_type.to_owned(),
        item_id: id.to_owned(),
        payload_json: payload.to_owned(),
        server_cursor: Some(1),
        signer_device_id: Some("dev".to_owned()),
        updated_at: at,
        deleted_at,
    };
    sync_items::apply_remote(conn, &rec, at).expect("apply");
}

fn eqp(conn: &Connection, sql: &str) -> Vec<String> {
    let mut stmt = conn
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .expect("eqp");
    stmt.query_map([], |row| row.get::<_, String>(3))
        .expect("rows")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect")
}

#[test]
fn fts_content_c0_queries_use_id_indexes_and_never_scan_virtual_tables() {
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data mig");
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index mig");

    for i in 0..80 {
        let aliases = if i == 5 {
            r#","aliases":["ExactAlias"]"#
        } else {
            ""
        };
        put(
            &data,
            "note",
            &format!("n{i:03}"),
            &format!(r#"{{"title":"Note {i}"{aliases}}}"#),
            None,
            NOW + i,
        );
        put(
            &data,
            "inbox",
            &format!("i{i:03}"),
            &format!(r#"{{"title":"Inbox {i}","content":"Body {i}","type":"note"}}"#),
            None,
            NOW + i,
        );
    }
    search::reindex(&data, &index, NOW + 100).expect("reindex");

    let notes_plan = eqp(
        &index,
        "SELECT c1 FROM fts_notes_content WHERE c0 = 'n005' ORDER BY id LIMIT 1",
    );
    assert!(
        notes_plan
            .iter()
            .any(|p| p.contains("USING INDEX idx_fts_notes_content_id")),
        "expected indexed seek on fts_notes_content: {notes_plan:?}"
    );
    let inbox_plan = eqp(
        &index,
        "SELECT id FROM fts_inbox_content WHERE c0 = 'i005' ORDER BY id",
    );
    assert!(
        inbox_plan
            .iter()
            .any(|p| p.starts_with("SEARCH ") && p.contains("idx_fts_inbox_content_id")),
        "expected indexed seek on fts_inbox_content: {inbox_plan:?}"
    );

    // 1. refresh_note_fts (#4661)
    let (_, stmts) = capture_sql(&index, || {
        search::refresh_note_fts(&data, &index, None, "n005", NOW + 200).expect("refresh_note_fts");
    });
    assert!(
        !stmts.iter().any(|(s, _)| s.contains("fts_notes WHERE id")),
        "refresh_note_fts scanned fts_notes by id: {stmts:#?}"
    );

    // 2. semantic::fuse (sibling #1)
    let hits: Vec<SemanticHit> = (0..20)
        .map(|i| SemanticHit {
            note_id: format!("n{i:03}"),
            cosine: 0.9 - (i as f32) * 0.01,
        })
        .collect();
    let (groups, stmts) = capture_sql(&index, || {
        let mut g = Groups::default();
        semantic::fuse(&data, &index, &mut g, &hits, &SearchFilter::default(), 20).expect("fuse");
        g
    });
    assert_eq!(groups.notes.len(), 20);
    assert!(
        !stmts.iter().any(|(s, _)| s.contains("fts_notes WHERE id")),
        "semantic::fuse scanned fts_notes by id: {stmts:#?}"
    );

    // 3. alias lookup (names.rs:127 sibling #2)
    let (groups, stmts) = capture_sql(&index, || {
        search::search(&data, &index, "ExactAlias", &SearchFilter::default(), 10).expect("alias")
    });
    assert_eq!(groups.notes.len(), 1);
    assert_eq!(groups.notes[0].id, "n005");
    assert!(
        !stmts.iter().any(|(s, _)| s.contains("fts_notes WHERE id")),
        "alias lookup scanned fts_notes by id: {stmts:#?}"
    );

    // 4. inbox::upsert & inbox::delete (sibling #3)
    let (_, stmts) = capture_sql(&index, || {
        fts_inbox::upsert(&data, &index, "i005").expect("upsert");
        fts_inbox::delete(&index, "i006").expect("delete");
    });
    assert!(
        !stmts.iter().any(|(s, _)| s.contains("fts_inbox WHERE id")),
        "inbox upsert/delete scanned fts_inbox by id: {stmts:#?}"
    );
}

#[test]
fn noop_and_single_save_reindex_stay_o_of_changed_not_o_of_vault() {
    let dir = crate::support::scratch_dir("reindex-bounds");
    let vault = Vault::open("v".to_owned(), dir.path().display().to_string()).expect("open");
    let db = vault.db_handle();
    db.call_blocking(|conn| {
        let tx = conn.transaction().expect("tx");
        for i in 0..250 {
            put(
                &tx,
                "note",
                &format!("n{i:04}"),
                &format!(r#"{{"title":"Note {i}"}}"#),
                None,
                NOW + i,
            );
            put(
                &tx,
                "task",
                &format!("t{i:04}"),
                &format!(r#"{{"title":"Task {i}","projectId":"p"}}"#),
                None,
                NOW + i,
            );
            put(
                &tx,
                "inbox",
                &format!("i{i:04}"),
                &format!(r#"{{"title":"Inbox {i}","type":"note"}}"#),
                None,
                NOW + i,
            );
        }
        tx.commit().expect("commit");
        Ok::<_, StorageError>(())
    })
    .expect("seed");

    let search = vault.search(None).expect("search");
    let first = search.reindex().expect("full");
    assert!(first.full);
    assert_eq!(first.notes_indexed, 250);

    // No-op reindex: 0 rows indexed, 0 writer transactions on index.db!
    let idx = search.index_handle();
    idx.call_blocking(|c| {
        c.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(trace_stmt));
        Ok::<_, StorageError>(())
    })
    .unwrap();
    STMTS.with(|l| l.borrow_mut().clear());
    let noop = search.reindex().expect("noop");
    let noop_index_writer_stmts = STMTS.with(|l| l.take());
    assert!(!noop.full);
    assert_eq!((noop.notes_indexed, noop.tasks_indexed), (0, 0));
    assert!(
        noop_index_writer_stmts.is_empty(),
        "noop reindex should not touch index.db writer: {noop_index_writer_stmts:#?}"
    );

    // 1-note edit: indexes exactly 1 note, 0 tasks, never full-scans fts_notes_content or notes!
    db.call_blocking(|conn| {
        put(
            conn,
            "note",
            "n0042",
            r#"{"title":"Note 42 Edited"}"#,
            None,
            NOW + 5_000,
        );
        Ok::<_, StorageError>(())
    })
    .expect("edit 1");

    db.call_blocking(|c| {
        c.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(trace_stmt));
        Ok::<_, StorageError>(())
    })
    .unwrap();
    STMTS.with(|l| l.borrow_mut().clear());
    let one = search.reindex().expect("1-note");
    let stmts = STMTS.with(|l| l.take());
    assert!(!one.full);
    assert_eq!((one.notes_indexed, one.tasks_indexed), (1, 0));
    assert!(
        !stmts
            .iter()
            .any(|(s, _)| s.contains("SELECT id, c0 FROM fts_notes_content")),
        "1-note reindex full-scanned fts_notes_content: {stmts:#?}"
    );
    assert!(
        !stmts
            .iter()
            .any(|(s, fscan)| s.contains("FROM notes") && *fscan > 50),
        "1-note reindex full-scanned notes table: {stmts:#?}"
    );
}

#[test]
fn same_millisecond_ties_lower_id_edits_and_tombstones_are_never_missed() {
    let mut data = Connection::open_in_memory().expect("data");
    migrations::run(&mut data, DATA_MIGRATIONS).expect("data");
    let mut index = Connection::open_in_memory().expect("index");
    migrations::run(&mut index, INDEX_MIGRATIONS).expect("index");

    let tie = NOW + 1_000;
    put(
        &data,
        "note",
        "tie-m",
        r#"{"title":"Middle Initial"}"#,
        None,
        tie,
    );
    put(
        &data,
        "task",
        "task-m",
        r#"{"title":"Task Initial","projectId":"p"}"#,
        None,
        tie,
    );
    put(
        &data,
        "inbox",
        "inb-m",
        r#"{"title":"Inbox Initial","type":"note"}"#,
        None,
        tie,
    );
    search::reindex(&data, &index, tie).expect("initial");

    // No-op at same timestamp indexes 0 rows
    let noop = search::reindex(&data, &index, tie).expect("noop");
    assert_eq!(
        (noop.notes_indexed, noop.tasks_indexed, noop.inbox_indexed),
        (0, 0, 0)
    );

    // Insert LOWER id at the EXACT SAME millisecond!
    put(
        &data,
        "note",
        "tie-a",
        r#"{"title":"Lower Id Same Ms"}"#,
        None,
        tie,
    );
    put(
        &data,
        "task",
        "task-a",
        r#"{"title":"Lower Task Same Ms","projectId":"p"}"#,
        None,
        tie,
    );
    put(
        &data,
        "inbox",
        "inb-a",
        r#"{"title":"Lower Inbox Same Ms","type":"note"}"#,
        None,
        tie,
    );
    let after_lower = search::reindex(&data, &index, tie).expect("lower id tie");
    assert!(after_lower.notes_indexed >= 1);
    assert!(after_lower.tasks_indexed >= 1);
    assert!(after_lower.inbox_indexed >= 1);
    let hits = search::search(
        &data,
        &index,
        "Lower Id Same Ms",
        &SearchFilter::default(),
        10,
    )
    .unwrap();
    assert_eq!(
        hits.notes.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
        ["tie-a"]
    );

    // Edit SAME id at the EXACT SAME millisecond!
    put(
        &data,
        "note",
        "tie-m",
        r#"{"title":"Middle Edited Same Ms"}"#,
        None,
        tie,
    );
    search::reindex(&data, &index, tie).expect("same id edit tie");
    let hits = search::search(
        &data,
        &index,
        "Middle Edited Same Ms",
        &SearchFilter::default(),
        10,
    )
    .unwrap();
    assert_eq!(
        hits.notes.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
        ["tie-m"]
    );

    // Tombstone at the EXACT SAME millisecond!
    put(&data, "note", "tie-a", "{}", Some(tie), tie);
    let after_del = search::reindex(&data, &index, tie).expect("same ms tombstone");
    assert_eq!(after_del.notes_removed, 1);
    let count: i64 = index
        .query_row(
            "SELECT count(*) FROM fts_notes_content WHERE c0 = 'tie-a'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 0);
}

#[test]
fn external_connection_writes_to_data_db_invalidate_change_log_via_data_version() {
    let dir = crate::support::scratch_dir("external-writer");
    let vault = Vault::open("ext".to_owned(), dir.path().display().to_string()).expect("open");
    vault
        .db_handle()
        .call_blocking(|conn| {
            put(conn, "note", "n1", r#"{"title":"Original"}"#, None, NOW);
            Ok::<_, StorageError>(())
        })
        .unwrap();
    let search = vault.search(None).expect("search");
    search.reindex().expect("initial");
    assert_eq!(search.reindex().expect("noop").notes_indexed, 0);

    // Another process / separate raw Connection writes directly to data.db!
    let external = Connection::open(dir.path().join("data.db")).expect("ext conn");
    put(
        &external,
        "note",
        "n2",
        r#"{"title":"External Process Note"}"#,
        None,
        NOW + 500,
    );
    drop(external);

    let after = search.reindex().expect("after external write");
    assert_eq!(
        after.notes_indexed, 1,
        "external write must be detected via PRAGMA data_version"
    );
    let hits = search
        .search("External Process Note".to_owned(), None, 10)
        .expect("search");
    assert_eq!(
        hits.notes.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
        ["n2"]
    );
}

#[test]
fn upgrading_pre_migration_v15_index_db_preserves_rows_and_legacy_watermarks() {
    let dir = crate::support::scratch_dir("upgrade-v15");
    let data_path = dir.path().join("data.db");
    let index_path = dir.path().join("index.db");

    let vault = Vault::open("upg".to_owned(), dir.path().display().to_string()).expect("open");
    vault
        .db_handle()
        .call_blocking(|conn| {
            put(conn, "note", "n1", r#"{"title":"Legacy Alpha"}"#, None, NOW);
            put(
                conn,
                "task",
                "t1",
                r#"{"title":"Legacy Task","projectId":"p"}"#,
                None,
                NOW,
            );
            put(
                conn,
                "inbox",
                "i1",
                r#"{"title":"Legacy Inbox","type":"note"}"#,
                None,
                NOW,
            );
            Ok::<_, StorageError>(())
        })
        .unwrap();

    // Build an index.db at schema version 15 with legacy integer watermarks (no .tie keys!).
    {
        let mut old = Connection::open(&index_path).expect("old index");
        migrations::run(&mut old, &INDEX_MIGRATIONS[..15]).expect("run 1..15");
        let data_ver: i64 = Connection::open(&data_path)
            .unwrap()
            .query_row("PRAGMA user_version", [], |r| r.get(0))
            .unwrap();
        old.execute_batch(&format!(
            "INSERT INTO fts_notes (id, title, content, tags) VALUES ('n1', 'Legacy Alpha', '', '');
             INSERT INTO fts_tasks (id, title, description, tags) VALUES ('t1', 'Legacy Task', '', '');
             INSERT INTO fts_inbox (id, title, content, transcription, source_title)
               VALUES ('i1', 'Legacy Inbox', '', '', '');
             INSERT INTO index_meta (key, value) VALUES
               ('data.user_version', '{data_ver}'),
               ('stamps.version', '6'),
               ('{NOTES_WATERMARK_KEY}', '{NOW}'),
               ('watermark.fts_tasks', '{NOW}'),
               ('watermark.fts_inbox', '{NOW}');"
        ))
        .expect("seed v15");
    }

    let opened = open_index(&index_path).expect("migrate in place");
    assert_eq!(
        opened.rebuild_reason, None,
        "must migrate in place, not rebuild"
    );
    drop(opened);

    let search = vault.search(None).expect("open upgraded search");
    // First reindex on legacy watermarks (missing .tie) safely checks boundary once, then settles.
    let first = search.reindex().expect("first after upgrade");
    assert!(!first.full, "legacy watermarks stay incremental");
    let second = search.reindex().expect("second after upgrade");
    assert_eq!((second.notes_indexed, second.tasks_indexed), (0, 0));

    let hits = search.search("Legacy Alpha".to_owned(), None, 10).unwrap();
    assert_eq!(
        hits.notes.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
        ["n1"]
    );
}

#[test]
fn resumed_multibatch_pass_does_not_lose_writes_before_resume_cursor() {
    let run_case = |label: &str, edit_at: i64, title: &str, cold_followup: bool| {
        let dir = crate::support::scratch_dir(label);
        let vault = Vault::open(label.to_owned(), dir.path().display().to_string()).expect("open");
        vault
            .db_handle()
            .call_blocking(|conn| {
                let tx = conn.transaction().expect("tx");
                for i in 0..210 {
                    put(
                        &tx,
                        "note",
                        &format!("n{i:04}"),
                        &format!(r#"{{"title":"Seed {i}"}}"#),
                        None,
                        NOW,
                    );
                }
                tx.commit().expect("commit");
                Ok::<_, StorageError>(())
            })
            .expect("seed");

        let search = vault.search(None).expect("search");
        let idx = search.index_handle();
        let has_resume = || {
            idx.read_blocking(|c| {
                c.query_row(
                    "SELECT value FROM index_meta WHERE key = ?1",
                    [RESUME_KEY],
                    |r| r.get::<_, String>(0),
                )
                .optional()
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
            })
            .unwrap()
            .is_some()
        };
        let completed = search
            .reindex_until(&has_resume, &mut LinkChanges::default())
            .expect("paused pass");
        assert!(!completed, "{label}: expected stop after first batch");
        assert!(has_resume(), "{label}: RESUME_KEY must be persisted");

        // Write n0000 (guaranteed <= notes_after since batch 1 starts at n0000) while paused.
        vault
            .db_handle()
            .call_blocking(|conn| {
                put(
                    conn,
                    "note",
                    "n0000",
                    &format!(r#"{{"title":"{title}"}}"#),
                    None,
                    edit_at,
                );
                Ok::<_, StorageError>(())
            })
            .expect("edit paused note");

        // Resume finishes the paused pass; must clear tie hash & skip caching SyncedAnchor.
        search.reindex().expect("resume pass");
        assert!(!has_resume(), "{label}: RESUME_KEY cleared after resume");
        let tie_left: Option<String> = idx
            .read_blocking(|c| {
                c.query_row(
                    "SELECT value FROM index_meta WHERE key = 'watermark.fts_notes.tie'",
                    [],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
            })
            .unwrap();
        assert_eq!(tie_left, None, "{label}: resumed pass must clear tie hash");

        let (_reopened_vault, followup) = if cold_followup {
            drop(idx);
            drop(search);
            drop(vault);
            let fresh =
                Vault::open(label.to_owned(), dir.path().display().to_string()).expect("reopen");
            let fresh_search = fresh.search(None).expect("cold reopen");
            (fresh, fresh_search)
        } else {
            (vault, search)
        };
        let after = followup.reindex().expect("follow-up reindex");
        assert!(
            after.notes_indexed >= 1,
            "{label}: follow-up pass must index paused write"
        );
        let hits = followup.search(title.to_owned(), None, 10).expect("search");
        assert_eq!(
            hits.notes.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(),
            ["n0000"],
            "{label}: edited note must be searchable"
        );
    };

    run_case(
        "resume-later-inproc",
        NOW + 500,
        "Paused Later Inproc",
        false,
    );
    run_case("resume-same-ms-inproc", NOW, "Paused Same Inproc", false);
    run_case("resume-same-ms-cold", NOW, "Paused Same Cold", true);
}

#[cfg(feature = "markdown")]
#[test]
fn unfed_markdown_file_edits_are_reindexed_until_fed() {
    use std::fs::{self, File};
    use std::io;
    use std::path::{Path, PathBuf};
    use std::sync::Arc;

    use memry_core::sync::attachments::queue::VaultFiles;

    struct DirFiles(PathBuf);
    impl VaultFiles for DirFiles {
        fn root(&self) -> &Path {
            &self.0
        }
        fn open(&self, rel: &str) -> io::Result<File> {
            File::open(self.0.join(rel))
        }
        fn is_reachable(&self) -> bool {
            true
        }
        fn list_files(&self, rel_dir: &str) -> io::Result<Vec<String>> {
            let mut names = Vec::new();
            for entry in fs::read_dir(self.0.join(rel_dir))? {
                names.push(entry?.file_name().to_string_lossy().into_owned());
            }
            names.sort();
            Ok(names)
        }
    }

    let dir = crate::support::scratch_dir("unfed-file-reindex");
    let vault = Vault::open("unfed".to_owned(), dir.path().display().to_string()).expect("open");
    fs::create_dir_all(dir.path().join("journal")).unwrap();
    let rel = "journal/2026-12-15.md";
    let file_path = dir.path().join(rel);
    fs::write(&file_path, "---\ndate: '2026-12-15'\n---\ndayocelot\n").unwrap();

    vault
        .db_handle()
        .call_blocking(|conn| {
            put(
                conn,
                "journal",
                "j2026-12-15",
                r#"{"date":"2026-12-15"}"#,
                None,
                NOW,
            );
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, content_hash, local_only, indexed_at)
                 VALUES ('j2026-12-15', ?1, 'markdown', NULL, 0, ?2)",
                rusqlite::params![rel, NOW],
            )
            .unwrap();
            // Another note moves watermark.fts_notes strictly past the journal's synced_at.
            put(conn, "note", "n-later", r#"{"title":"Later"}"#, None, NOW + 5_000);
            Ok::<_, StorageError>(())
        })
        .unwrap();

    let files: Arc<dyn VaultFiles> = Arc::new(DirFiles(dir.path().to_path_buf()));
    let search = vault
        .search_keeping_index(Some(Arc::clone(&files)))
        .expect("search");
    search.reindex().expect("initial");
    assert_eq!(
        search
            .search("dayocelot".to_owned(), None, 10)
            .unwrap()
            .journals
            .iter()
            .map(|h| h.id.as_str())
            .collect::<Vec<_>>(),
        ["j2026-12-15"]
    );

    // Edit disk file without touching journal_entries.synced_at or sync_items.
    fs::write(
        &file_path,
        "---\ndate: '2026-12-15'\n---\ndayocelot\n\ndaypangolin\n",
    )
    .unwrap();
    let after_edit = search
        .reindex()
        .expect("in-process reindex after disk edit");
    assert_eq!(after_edit.notes_indexed, 1);
    assert_eq!(
        search
            .search("daypangolin".to_owned(), None, 10)
            .unwrap()
            .journals
            .iter()
            .map(|h| h.id.as_str())
            .collect::<Vec<_>>(),
        ["j2026-12-15"]
    );

    // Once the app feeds the file (content_hash IS NOT NULL), no-op reindex returns to 0 rows.
    vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "UPDATE note_files SET content_hash = 'fed-hash' WHERE note_id = 'j2026-12-15'",
                [],
            )
            .unwrap();
            Ok::<_, StorageError>(())
        })
        .unwrap();
    search.reindex().expect("settle after feed");
    let noop = search.reindex().expect("noop once fed");
    assert_eq!((noop.notes_indexed, noop.tasks_indexed), (0, 0));
}
