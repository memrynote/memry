//! Regression tests for migration 0062 (`note_list_and_file_indexes`), bulk
//! `note_list::list` hydration, inverted `note_files::rows_of_deleted_notes`,
//! indexed `note_files::by_filename_lower`, and `vectors.db` `scan_each`.
//! Every complexity check counts SQLite query plans, VM steps, or full-scan
//! steps — never wall-clock time.

use std::cell::Cell;
use std::collections::{BTreeMap, BTreeSet};

use memry_core::domain::note_files;
use memry_core::domain::note_list::{self, ListedNote, NoteListQuery, NoteSort};
use memry_core::domain::search::semantic::{NEIGHBOURS, QUERY_FLOOR, nearest, nearest_in};
use memry_core::semantic::{DIMENSION, Vector, truncate_renormalize};
use memry_core::storage::Db;
use memry_core::storage::migrations::{self, DATA_MIGRATIONS, latest_version};
use memry_core::storage::vector_db::{self, NoteState, VectorBytes, VectorStore};
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};

thread_local! {
    static VM_STEPS: Cell<i64> = const { Cell::new(0) };
    static FULLSCANS: Cell<i64> = const { Cell::new(0) };
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(statement, _) = event {
        VM_STEPS
            .with(|c| c.set(c.get() + i64::from(statement.get_status(StatementStatus::VmStep))));
        FULLSCANS.with(|c| {
            c.set(c.get() + i64::from(statement.get_status(StatementStatus::FullscanStep)))
        });
    }
}

fn measure<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, i64, i64) {
    conn.set_prepared_statement_cache_capacity(0);
    VM_STEPS.with(|c| c.set(0));
    FULLSCANS.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, VM_STEPS.with(Cell::get), FULLSCANS.with(Cell::get))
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
fn migration_0062_upgrades_from_v61_idempotently_and_preserves_rows() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        assert_eq!(migrations::run(conn, &DATA_MIGRATIONS[..61])?, 61);
        conn.execute_batch(
            "INSERT INTO notes (id, title, modified_at, deleted_at) VALUES
               ('live-1', 'Live', 100, NULL),
               ('del-1', 'Deleted', 90, 500);
             INSERT INTO journal_entries (id, date, modified_at, deleted_at) VALUES
               ('j2026-01-01', '2026-01-01', 110, NULL),
               ('j2026-01-02', '2026-01-02', 80, 500);
             INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES
               ('live-1', 'notes/live.md', 'markdown', 1),
               ('del-1', 'notes/del.md', 'markdown', 1),
               ('img-1', 'attachments/Pic.PNG', 'image', 1);",
        )
        .unwrap();

        let version = migrations::run_data(conn)?;
        assert_eq!(version, latest_version(DATA_MIGRATIONS));
        assert!(version >= 62);

        // Crash-window idempotency: re-running migration 0062 SQL is a clean no-op.
        conn.execute_batch(DATA_MIGRATIONS[61].sql).unwrap();

        for idx in [
            "idx_notes_live_modified",
            "idx_note_files_type_path",
            "idx_notes_deleted",
            "idx_journal_entries_deleted",
        ] {
            let count: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'index' AND name = ?1",
                    [idx],
                    |r| r.get(0),
                )
                .unwrap();
            assert_eq!(count, 1, "missing index {idx}");
        }

        let notes: i64 = conn
            .query_row("SELECT COUNT(*) FROM notes", [], |r| r.get(0))
            .unwrap();
        let files: i64 = conn
            .query_row("SELECT COUNT(*) FROM note_files", [], |r| r.get(0))
            .unwrap();
        assert_eq!((notes, files), (2, 3));
        Ok(())
    })
    .expect("migration 0062 upgrade");

    // Raw SQLite connection without custom Rust UDFs must also migrate cleanly.
    let mut raw = Connection::open_in_memory().expect("raw");
    assert_eq!(
        migrations::run(&mut raw, DATA_MIGRATIONS).expect("raw migrate"),
        latest_version(DATA_MIGRATIONS)
    );
}

#[test]
fn migration_0062_query_plans_eliminate_full_scans_before_and_after_analyze() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let tx = conn.unchecked_transaction().unwrap();
        for i in 0..1_500usize {
            let id = format!("n-{i:04}");
            tx.execute(
                "INSERT INTO notes (id, title, created_at, modified_at) VALUES (?1, ?2, ?3, ?4)",
                params![id, format!("Note {i}"), i as i64, 1_000_000 + i as i64],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'markdown', 1)",
                params![id, format!("notes/f{:02}/n-{i:04}.md", i % 30)],
            )
            .unwrap();
            let tag = if i < 5 { "raretag" } else { "common" };
            tx.execute(
                "INSERT INTO note_tags (note_id, tag, position) VALUES (?1, ?2, 0)",
                params![id, tag],
            )
            .unwrap();
            if i % 10 == 0 {
                tx.execute(
                    "INSERT INTO note_body_tags (note_id, tag) VALUES (?1, 'bodytag')",
                    params![id],
                )
                .unwrap();
                tx.execute(
                    "INSERT INTO item_icon_colors (item_type, item_id, icon_color)
                     VALUES ('note', ?1, '#112233')",
                    params![id],
                )
                .unwrap();
            }
        }
        tx.commit().unwrap();

        let check_stage = |conn: &Connection, stage: &str| {
            // 1. Default note_list page uses idx_notes_live_modified with zero temp sort.
            let nl_plan = explain(
                conn,
                "SELECT n.id FROM notes n CROSS JOIN note_files f ON f.note_id = n.id
                  WHERE n.deleted_at IS NULL
                  ORDER BY n.modified_at DESC, n.id LIMIT 21 OFFSET 0",
            );
            assert!(
                nl_plan
                    .iter()
                    .any(|s| s.contains("idx_notes_live_modified")),
                "{stage}: note_list must use idx_notes_live_modified: {nl_plan:?}"
            );
            assert!(
                !nl_plan.iter().any(|s| s.contains("TEMP B-TREE")),
                "{stage}: note_list must not temp-sort: {nl_plan:?}"
            );

            // 2. Selective folder & tag queries must NOT full-scan notes via idx_notes_live_modified.
            let folder_plan = explain(
                conn,
                "SELECT n.id FROM notes n JOIN note_files f ON f.note_id = n.id
                  WHERE n.deleted_at IS NULL AND f.path >= 'notes/f00/' AND f.path < 'notes/f000'
                  ORDER BY +n.modified_at DESC, n.id LIMIT 21 OFFSET 0",
            );
            assert!(
                !folder_plan
                    .iter()
                    .any(|s| s.contains("idx_notes_live_modified") || s.starts_with("SCAN n")),
                "{stage}: folder list must drive from note_files(path), not notes: {folder_plan:?}"
            );
            let (_, folder_vm, folder_fs) = measure(conn, || {
                note_list::list(
                    conn,
                    &NoteListQuery {
                        folder: Some("notes/f00".into()),
                        sort: NoteSort::Modified,
                        limit: 20,
                        ..Default::default()
                    },
                )
                .unwrap()
            });
            assert_eq!(
                folder_fs, 0,
                "{stage}: folder list full-scanned ({folder_vm} VM)"
            );

            let (tag_page, tag_vm, tag_fs) = measure(conn, || {
                note_list::list(
                    conn,
                    &NoteListQuery {
                        tags: vec!["raretag".into()],
                        sort: NoteSort::Modified,
                        limit: 20,
                        ..Default::default()
                    },
                )
                .unwrap()
            });
            assert_eq!(tag_page.total, 5);
            assert_eq!(tag_fs, 0, "{stage}: tag list full-scanned ({tag_vm} VM)");

            // 3. by_filename_lower uses covering idx_note_files_type_path with O(1) work for 0 images.
            let bf_plan = explain(
                conn,
                "SELECT path FROM note_files WHERE file_type = 'image' ORDER BY path",
            );
            assert!(
                bf_plan
                    .iter()
                    .any(|s| s.contains("COVERING INDEX idx_note_files_type_path")),
                "{stage}: by_filename_lower plan: {bf_plan:?}"
            );
            assert!(
                !bf_plan.iter().any(|s| s.contains("TEMP B-TREE")),
                "{stage}: by_filename_lower unexpected sort: {bf_plan:?}"
            );
            let names: BTreeSet<String> = ["missing.png".into()].into();
            let (found, bf_vm, bf_fs) = measure(conn, || {
                note_files::by_filename_lower(conn, "image", &names).unwrap()
            });
            assert!(found.is_empty());
            assert_eq!(bf_fs, 0, "{stage}: by_filename_lower full-scanned");
            assert!(
                bf_vm < 100,
                "{stage}: by_filename_lower 0-img took {bf_vm} VM steps"
            );

            // 4. rows_of_deleted_notes uses partial deleted indexes with O(1) work for 0 deleted.
            let del_plan = explain(
                conn,
                "WITH deleted_ids(id) AS (
                   SELECT n.id FROM notes n
                    WHERE n.deleted_at IS NOT NULL
                      AND NOT EXISTS (SELECT 1 FROM journal_entries d
                                       WHERE d.id = n.id AND d.deleted_at IS NULL)
                   UNION
                   SELECT j.id FROM journal_entries j
                    WHERE j.deleted_at IS NOT NULL
                 )
                 SELECT f.note_id FROM deleted_ids d
                 CROSS JOIN note_files f ON f.note_id = d.id
                 WHERE f.file_type = 'markdown' ORDER BY f.path",
            );
            assert!(
                del_plan.iter().any(|s| s.contains("idx_notes_deleted"))
                    && del_plan
                        .iter()
                        .any(|s| s.contains("idx_journal_entries_deleted")),
                "{stage}: rows_of_deleted_notes plan: {del_plan:?}"
            );
            let (deleted, del_vm, del_fs) =
                measure(conn, || note_files::rows_of_deleted_notes(conn).unwrap());
            assert!(deleted.is_empty());
            assert!(
                del_vm < 150,
                "{stage}: rows_of_deleted_notes 0-deleted took {del_vm} VM steps (fs={del_fs})"
            );
        };

        check_stage(conn, "before ANALYZE");
        conn.execute_batch("ANALYZE;").unwrap();
        check_stage(conn, "after ANALYZE");
        Ok(())
    })
    .expect("query plan checks");
}

#[test]
fn note_list_bulk_hydration_matches_single_row_oracle_across_modes_and_unicode_tags() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let tx = conn.unchecked_transaction().unwrap();
        // 620 live notes crosses both ID_CHUNK_SIZE (500) and BULK_SCAN_MIN_ROWS (512).
        for i in 0..620usize {
            let id = format!("n-{i:04}");
            let folder = if i % 3 == 0 {
                "work/sub"
            } else if i % 3 == 1 {
                "work"
            } else {
                "personal"
            };
            let title = format!("Title {:03}", (i * 17) % 100);
            let emoji = (i % 7 == 0).then_some("🔥");
            let aliases = if i % 5 == 0 {
                Some(r#"["Alias A","Alias B"]"#)
            } else {
                None
            };
            let props = if i % 6 == 0 {
                Some(r#"{"status":"active","priority":2}"#)
            } else {
                None
            };
            tx.execute(
                "INSERT INTO notes (id, title, emoji, aliases, properties, created_at, modified_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)",
                params![
                    id,
                    title,
                    emoji,
                    aliases,
                    props,
                    10_000 + (i as i64 % 40) * 100,
                    20_000 + (i as i64 % 50) * 100
                ],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, local_only, indexed_at)
                 VALUES (?1, ?2, 'markdown', ?3, 1)",
                params![id, format!("{folder}/n-{i:04}.md"), i64::from(i % 11 == 0)],
            )
            .unwrap();

            // Deliberately cover: empty tags, equal-position COLLATE NOCASE ties,
            // deleted frontmatter tags, Unicode tags, and >8 tags (HashSet branch).
            match i % 6 {
                0 => {} // empty tags
                1 => {
                    tx.execute(
                        "INSERT INTO note_tags (note_id, tag, position, deleted_at) VALUES
                           (?1, 'Beta', 0, NULL),
                           (?1, 'alpha', 0, NULL),
                           (?1, 'DeletedTag', 1, 999),
                           (?1, 'Café', 2, NULL)",
                        params![id],
                    )
                    .unwrap();
                    tx.execute(
                        "INSERT INTO note_body_tags (note_id, tag) VALUES
                           (?1, 'café'),
                           (?1, 'ALPHA'),
                           (?1, 'BodyFirst'),
                           (?1, 'BodySecond')",
                        params![id],
                    )
                    .unwrap();
                }
                2 => {
                    // Body tags only (no frontmatter tags).
                    tx.execute(
                        "INSERT INTO note_body_tags (note_id, tag) VALUES (?1, 'Übung'), (?1, 'zeta')",
                        params![id],
                    )
                    .unwrap();
                }
                3 => {
                    // >8 header tags to exercise the HashSet deduplication path.
                    for t in 0..10 {
                        tx.execute(
                            "INSERT INTO note_tags (note_id, tag, position) VALUES (?1, ?2, ?3)",
                            params![id, format!("ManyTag{t:02}"), t as i64],
                        )
                        .unwrap();
                    }
                    tx.execute(
                        "INSERT INTO note_body_tags (note_id, tag) VALUES
                           (?1, 'manytag03'), (?1, 'ExtraBody')",
                        params![id],
                    )
                    .unwrap();
                }
                _ => {
                    tx.execute(
                        "INSERT INTO note_tags (note_id, tag, position) VALUES (?1, 'Shared', 0)",
                        params![id],
                    )
                    .unwrap();
                }
            }
            if i % 4 == 0 {
                tx.execute(
                    "INSERT INTO item_icon_colors (item_type, item_id, icon_color)
                     VALUES ('note', ?1, ?2)",
                    params![id, format!("#{:06x}", i * 97)],
                )
                .unwrap();
            }
        }
        // Soft-deleted note (must never appear in list).
        tx.execute(
            "INSERT INTO notes (id, title, modified_at, deleted_at) VALUES ('gone', 'Gone', 999999, 1)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, indexed_at)
             VALUES ('gone', 'work/gone.md', 'markdown', 1)",
            [],
        )
        .unwrap();
        // Live journal entry for `include_journals = true`.
        tx.execute(
            "INSERT INTO journal_entries (id, date, created_at, modified_at)
             VALUES ('j2026-03-10', '2026-03-10', 50000, 50000)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_files (note_id, path, file_type, indexed_at)
             VALUES ('j2026-03-10', 'journal/2026-03-10.md', 'markdown', 1)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_tags (note_id, tag, position) VALUES ('j2026-03-10', 'Café', 0)",
            [],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO note_body_tags (note_id, tag) VALUES ('j2026-03-10', 'JournalBody')",
            [],
        )
        .unwrap();
        tx.commit().unwrap();
        migrations::run_data(conn)?;

        let assert_matches_oracle = |query: &NoteListQuery| {
            let page = note_list::list(conn, query).expect("list");
            for note in &page.notes {
                let expected: ListedNote = if query.include_journals {
                    note_list::entry_by_id(conn, &note.id)
                } else {
                    note_list::by_id(conn, &note.id)
                }
                .expect("oracle")
                .expect("row exists");
                assert_eq!(note, &expected, "mismatch for note {} under {query:?}", note.id);
            }
            page
        };

        // Exhaust all sort orders x directions, small key-lookup + large bulk-scan pages.
        for sort in [NoteSort::Modified, NoteSort::Created, NoteSort::Title] {
            for ascending in [false, true] {
                let small = assert_matches_oracle(&NoteListQuery {
                    sort,
                    ascending,
                    limit: 25,
                    offset: 10,
                    ..Default::default()
                });
                assert_eq!(small.total, 620);
                assert_eq!(small.notes.len(), 25);
                assert!(small.has_more);

                let large = assert_matches_oracle(&NoteListQuery {
                    sort,
                    ascending,
                    limit: 620,
                    offset: 0,
                    ..Default::default()
                });
                assert_eq!(large.notes.len(), 620);
                assert!(!large.has_more);
            }
        }

        // Folder prefixes, Unicode tag filters, journals, limit=0, offset>=total.
        for query in [
            NoteListQuery {
                folder: Some("work".into()),
                limit: 550,
                ..Default::default()
            },
            NoteListQuery {
                folder: Some("work/sub".into()),
                limit: 50,
                offset: 5,
                ..Default::default()
            },
            NoteListQuery {
                tags: vec!["café".into()],
                limit: 100,
                include_journals: true,
                ..Default::default()
            },
            NoteListQuery {
                tags: vec!["übung".into()],
                limit: 100,
                ..Default::default()
            },
            NoteListQuery {
                include_journals: true,
                limit: 650,
                ..Default::default()
            },
        ] {
            assert_matches_oracle(&query);
        }

        let zero_limit = note_list::list(
            conn,
            &NoteListQuery {
                limit: 0,
                offset: 0,
                ..Default::default()
            },
        )?;
        assert_eq!((zero_limit.notes.len(), zero_limit.total, zero_limit.has_more), (0, 620, true));

        let past_end = note_list::list(
            conn,
            &NoteListQuery {
                limit: 50,
                offset: 620,
                ..Default::default()
            },
        )?;
        assert_eq!((past_end.notes.len(), past_end.total, past_end.has_more), (0, 620, false));
        Ok(())
    })
    .expect("note_list parity");
}

#[test]
fn rows_of_deleted_notes_and_by_filename_lower_preserve_all_edge_cases() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        migrations::run_data(conn)?;
        let tx = conn.unchecked_transaction().unwrap();
        let mut expected_deleted: Vec<(String, bool)> = Vec::new();
        for i in 0..50usize {
            let id = format!("del-n-{i:02}");
            let path = format!("notes/del-{i:02}.md");
            tx.execute(
                "INSERT INTO notes (id, title, deleted_at) VALUES (?1, ?1, 100)",
                params![id],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO note_files (note_id, path, file_type, indexed_at)
                 VALUES (?1, ?2, 'markdown', 1)",
                params![id, path],
            )
            .unwrap();
            let owed = i % 10 == 0;
            if owed {
                tx.execute(
                    "INSERT INTO note_place_owed (note_id, from_path, marked_at)
                     VALUES (?1, 'old.md', 100)",
                    params![id],
                )
                .unwrap();
            }
            expected_deleted.push((id, owed));
        }
        // Tombstoned in BOTH notes and journal_entries: must appear ONCE (no UNION ALL dup).
        tx.execute_batch(
            "INSERT INTO notes (id, title, deleted_at) VALUES ('both-del', 'Both', 100);
             INSERT INTO journal_entries (id, date, deleted_at) VALUES ('both-del', '2026-01-01', 100);
             INSERT INTO note_files (note_id, path, file_type, indexed_at)
               VALUES ('both-del', 'a-both.md', 'markdown', 1);
             -- Tombstoned note shadowed by a live journal day (#5786): excluded.
             INSERT INTO notes (id, title, deleted_at) VALUES ('shadowed', 'Shadow', 100);
             INSERT INTO journal_entries (id, date, deleted_at) VALUES ('shadowed', '2026-01-02', NULL);
             INSERT INTO note_files (note_id, path, file_type, indexed_at)
               VALUES ('shadowed', 'a-shadowed.md', 'markdown', 1);
             -- Deleted non-markdown file: excluded.
             INSERT INTO notes (id, title, deleted_at) VALUES ('del-img', 'Img', 100);
             INSERT INTO note_files (note_id, path, file_type, indexed_at)
               VALUES ('del-img', 'attachments/del.png', 'image', 1);
             -- Embed filename test rows across file types, ASCII, German, and Greek final sigma.
             INSERT INTO note_files (note_id, path, file_type, indexed_at) VALUES
               ('i1', 'b/Photo.PNG', 'image', 1),
               ('i2', 'a/photo.png', 'image', 1),
               ('i3', 'docs/Ärger.PNG', 'image', 1),
               ('i4', 'greek/ΟΣ.png', 'image', 1),
               ('i5', 'greek/ΟΣ-1.png', 'image', 1),
               ('p1', 'pdf/Photo.PNG', 'pdf', 1);",
        )
        .unwrap();
        tx.commit().unwrap();

        expected_deleted.insert(0, ("both-del".to_owned(), false));
        let got: Vec<(String, bool)> = note_files::rows_of_deleted_notes(conn)?
            .into_iter()
            .map(|(f, owed)| (f.note_id, owed))
            .collect();
        assert_eq!(got, expected_deleted);

        let names: BTreeSet<String> = ["photo.png", "ärger.png", "οσ.png", "ος-1.png", "nope.png"]
            .map(str::to_owned)
            .into();
        let found = note_files::by_filename_lower(conn, "image", &names)?;
        let expected_map = BTreeMap::from([
            ("photo.png".to_owned(), vec!["a/photo.png".to_owned(), "b/Photo.PNG".to_owned()]),
            ("ärger.png".to_owned(), vec!["docs/Ärger.PNG".to_owned()]),
            ("οσ.png".to_owned(), vec!["greek/ΟΣ.png".to_owned()]),
            ("ος-1.png".to_owned(), vec!["greek/ΟΣ-1.png".to_owned()]),
        ]);
        assert_eq!(found, expected_map);
        Ok(())
    })
    .expect("note_files edge cases");
}

#[test]
fn vector_scan_each_single_and_multi_key_and_dot_le_bytes_match_oracle() {
    let dir = tempfile::Builder::new()
        .prefix("memry-vec-0062-")
        .tempdir()
        .expect("dir");
    let db = vector_db::open(&dir.path().join("vectors.db"), true)
        .expect("open")
        .expect("opted in");

    let mut q_vals = [0.0f32; DIMENSION];
    q_vals[0] = 1.0;
    let query = truncate_renormalize(&q_vals).unwrap();
    let vec_at = |cosine: f32, seed: usize| -> VectorBytes {
        let mut vals = [0.0f32; DIMENSION];
        vals[0] = cosine;
        vals[1 + (seed % (DIMENSION - 1))] = (1.0 - cosine * cosine).max(0.0).sqrt();
        truncate_renormalize(&vals).unwrap().to_le_bytes()
    };

    // Verify `dot_le_bytes` is bit-identical to `from_le_bytes` + `dot`, and rejects bad inputs.
    for s in 0..32usize {
        let bytes = vec_at(0.1 + (s as f32) * 0.025, s);
        let expected = Vector::from_le_bytes(&bytes).map(|v| query.dot(&v));
        assert_eq!(
            query.dot_le_bytes(&bytes).map(f32::to_bits),
            expected.map(f32::to_bits)
        );
    }
    assert_eq!(query.dot_le_bytes(&[0u8; 100]), None);
    let mut nan_bytes = vec_at(0.9, 1);
    nan_bytes[16..20].copy_from_slice(&f32::NAN.to_le_bytes());
    assert_eq!(query.dot_le_bytes(&nan_bytes), None);

    // Populate single-key vectors in reverse note_id order with deliberate top-K ties.
    let mut oracle_rows = Vec::new();
    db.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().unwrap();
        let store = VectorStore::new(&tx);
        for i in (0..80usize).rev() {
            let note_id = format!("n-{i:03}");
            let c0 = if i % 2 == 0 {
                0.90
            } else {
                QUERY_FLOOR + (i as f32) * 0.002
            };
            let c1 = if i % 3 == 0 { 0.88 } else { 0.50 };
            let v0 = vec_at(c0, i * 2);
            let v1 = vec_at(c1, i * 2 + 1);
            oracle_rows.push((note_id.clone(), 0u32, v0));
            oracle_rows.push((note_id.clone(), 1u32, v1));
            store.replace_note(
                &NoteState {
                    note_id,
                    vector_key: "k1".into(),
                    input_version: 1,
                    source_key: [1; 32],
                    window_count: 2,
                },
                &[v0, v1],
                0,
            )?;
        }
        tx.commit().unwrap();
        Ok(())
    })
    .unwrap();

    let expected = nearest(&query, oracle_rows).unwrap();
    assert_eq!(expected.len(), NEIGHBOURS);

    // Single-key fast path: exact parity + plan scans `note_vectors` directly (no secondary index).
    db.read_blocking(|conn| {
        let plan = explain(conn, "SELECT note_id, window, embedding FROM note_vectors");
        assert!(
            plan.iter()
                .all(|s| !s.contains("sqlite_autoindex") && !s.contains("TEMP B-TREE")),
            "single-key scan must be rowid-sequential: {plan:?}"
        );
        let got = nearest_in(&VectorStore::new(conn), "k1", &query)?;
        assert_eq!(got, expected);
        assert!(nearest_in(&VectorStore::new(conn), "absent-key", &query)?.is_empty());
        Ok(())
    })
    .unwrap();

    // Add a second vector_key (higher cosine 0.99) -> triggers multi-key join path; k1 results unchanged.
    db.call_blocking(|conn| {
        VectorStore::new(conn).replace_note(
            &NoteState {
                note_id: "other-model".into(),
                vector_key: "k2".into(),
                input_version: 1,
                source_key: [2; 32],
                window_count: 1,
            },
            &[vec_at(0.99, 7)],
            0,
        )
    })
    .unwrap();

    db.read_blocking(|conn| {
        let multi_plan = explain(
            conn,
            "SELECT v.note_id, v.window, v.embedding
               FROM note_vectors v CROSS JOIN note_vector_state s ON s.note_id = v.note_id
              WHERE s.vector_key = 'k1'",
        );
        assert!(
            !multi_plan.iter().any(|s| s.contains("sqlite_autoindex_note_vectors_1") || s.contains("TEMP B-TREE")),
            "multi-key scan must avoid secondary-index seeks and temp sort: {multi_plan:?}"
        );
        let got = nearest_in(&VectorStore::new(conn), "k1", &query)?;
        assert_eq!(got, expected);
        let got_k2 = nearest_in(&VectorStore::new(conn), "k2", &query)?;
        assert_eq!(got_k2.len(), 1);
        assert_eq!(got_k2[0].note_id, "other-model");
        Ok(())
    })
    .unwrap();
}
