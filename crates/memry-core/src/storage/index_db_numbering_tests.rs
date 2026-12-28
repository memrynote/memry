use super::*;

/// feat/tauri-v2 builds before #4438 numbered their own index migrations from 3, where main's
/// 0003 `fts_inbox` now sits. A file one of them left at 3..6 is past 0003 by its counter and
/// never ran it, so it is rebuilt rather than failing every inbox pass.
#[test]
fn an_index_numbered_before_fts_inbox_without_it_is_rebuilt() {
    assert_eq!(MAIN_TABLES[0], (3, "fts_inbox"));
    assert_eq!(INDEX_MIGRATIONS[2].name, "fts_inbox");
    for old in 3..=6u32 {
        let dir = temp_dir("index-pre-shift");
        let path = dir.path().join("index.db");
        // Own migrations from 3: neither main's 0003 nor its 0004 (#6112).
        let list: Vec<migrations::Migration> = INDEX_MIGRATIONS
            .iter()
            .filter(|m| m.version < 3 || m.version > 4)
            .map(|m| migrations::Migration {
                version: if m.version > 4 {
                    m.version - 2
                } else {
                    m.version
                },
                ..*m
            })
            .collect();
        let db = Db::open_with(&path, Profile::Index).expect("open");
        db.call_blocking(|conn| {
            migrations::run_atomic(conn, &list[..old as usize])?;
            conn.execute_batch("INSERT INTO index_meta (key, value) VALUES ('k', 'v')")
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })
        })
        .expect("a pre-shift index");
        drop(db);

        let opened = open_or_rebuild(&path).expect("open");

        assert!(
            opened
                .rebuild_reason
                .as_deref()
                .is_some_and(|reason| reason.contains("fts_inbox")),
            "old {old}: {:?}",
            opened.rebuild_reason
        );
        let inbox: i64 = opened
            .db
            .call_blocking(|conn| {
                conn.query_row("SELECT COUNT(*) FROM fts_inbox", [], |row| row.get(0))
                    .map_err(|err| StorageError::Failed {
                        what: err.to_string(),
                    })
            })
            .expect("fts_inbox is there");
        assert_eq!(inbox, 0);
        drop(opened);
        assert_eq!(
            row_count(&set_aside_copy(dir.path(), "old")),
            1,
            "old {old}"
        );
    }
}

/// Each table in `sqlite_schema` with its SQL, for comparing two files' schemas.
fn schema(db: &Db) -> Vec<(String, Option<String>)> {
    db.call_blocking(|conn| {
        let mut statement = conn
            .prepare(
                "SELECT name, sql FROM sqlite_schema
                 WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
        statement
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
            .and_then(|rows| rows.collect())
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
    })
    .expect("schema")
}

fn file_text_rows(db: &Db) -> i64 {
    db.call_blocking(|conn| {
        conn.query_row("SELECT COUNT(*) FROM extracted_text", [], |row| row.get(0))
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
    })
    .expect("extracted_text is there")
}

fn kept_rows(db: &Db) -> i64 {
    db.call_blocking(|conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM index_meta WHERE key = 'kept'",
            [],
            |row| row.get(0),
        )
        .map_err(|err| StorageError::Failed {
            what: err.to_string(),
        })
    })
    .expect("index_meta is there")
}

/// An index at `list[..old]` with one `index_meta` row, and one `extracted_text` row when the
/// list created the table.
fn index_at(path: &Path, list: &[migrations::Migration], old: usize) {
    let db = Db::open_with(path, Profile::Index).expect("open");
    db.call_blocking(|conn| {
        migrations::run_atomic(conn, &list[..old])?;
        conn.execute_batch("INSERT INTO index_meta (key, value) VALUES ('kept', 'v')")
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
        if list[..old].iter().any(|m| m.name == "file_text") {
            conn.execute_batch(
                "INSERT INTO extracted_text (note_id, source, part, method, text)
                 VALUES ('n1', '', 1, 'ocr', 'Rechnung')",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
        }
        Ok(())
    })
    .expect("an index an earlier build left");
}

/// main's index list is this list's first four entries, so an iOS `index.db` at main's latest
/// (4, `file_text`, #5987) migrates in place to the latest version with its rows and ends with
/// the schema of a fresh file.
#[test]
fn an_index_at_mains_file_text_migrates_in_place_with_its_rows() {
    assert_eq!(MAIN_TABLES[1], (4, "extracted_text"));
    assert_eq!(INDEX_MIGRATIONS[3].name, "file_text");
    let dir = temp_dir("index-main-4");
    let fresh = open_or_rebuild(&dir.path().join("fresh.db")).expect("fresh");
    let path = dir.path().join("index.db");
    index_at(&path, INDEX_MIGRATIONS, 4);

    let opened = open_or_rebuild(&path).expect("open");

    assert!(
        opened.rebuild_reason.is_none(),
        "{:?}",
        opened.rebuild_reason
    );
    assert_eq!(
        opened
            .db
            .call_blocking(|conn| user_version(conn))
            .expect("version"),
        migrations::latest_version(INDEX_MIGRATIONS)
    );
    assert_eq!(file_text_rows(&opened.db), 1);
    assert_eq!(schema(&opened.db), schema(&fresh.db));
}

/// feat/tauri-v2 builds before #6112 ran their own 4..9 (`note_stats` .. `property_refs`, now
/// 5..10) and created `file_text` at 10. A file one of them left at 4..9 lacks only
/// `extracted_text`, so it is repaired in place: 0004 runs, the counter moves up by one, and it
/// migrates on with its rows. One at 10..13 holds what this list's 10..13 hold and migrates in
/// place with its rows. Either way it ends with a fresh file's schema.
#[test]
fn an_index_feat_numbered_before_file_text_moved_to_4_opens() {
    let mut feat: Vec<migrations::Migration> = INDEX_MIGRATIONS
        .iter()
        .filter(|m| m.name != "file_text")
        .map(|m| migrations::Migration {
            version: if (5..=10).contains(&m.version) {
                m.version - 1
            } else {
                m.version
            },
            ..*m
        })
        .chain(
            INDEX_MIGRATIONS
                .iter()
                .filter(|m| m.name == "file_text")
                .map(|m| migrations::Migration { version: 10, ..*m }),
        )
        .collect();
    feat.sort_by_key(|m| m.version);
    assert_eq!(
        feat.iter().map(|m| m.name).collect::<Vec<_>>()[3..],
        [
            "note_stats",
            "note_stats_header_read",
            "note_fold_chunks",
            "block_refs",
            "embedding_state",
            "property_refs",
            "file_text",
            "note_embedding_hashes",
            "canvas_refs",
            "embed_links",
            "fts_tasks_id",
            "note_frontmatter_hash",
            "fts_notes_inbox_id",
            "property_object_linked_indexes",
            "portal_links_and_fold_chunks_indexes",
        ]
    );
    let dir = temp_dir("index-feat-file-text");
    let fresh = open_or_rebuild(&dir.path().join("fresh.db")).expect("fresh");
    for old in 4..=13usize {
        let path = dir.path().join(format!("index-{old}.db"));
        index_at(&path, &feat, old);

        let opened = open_or_rebuild(&path).expect("open");

        assert!(
            opened.rebuild_reason.is_none(),
            "old {old}: {:?}",
            opened.rebuild_reason
        );
        assert_eq!(kept_rows(&opened.db), 1, "old {old}");
        assert_eq!(
            file_text_rows(&opened.db),
            i64::from(old >= 10),
            "old {old}"
        );
        assert_eq!(
            opened
                .db
                .call_blocking(|conn| user_version(conn))
                .expect("version"),
            migrations::latest_version(INDEX_MIGRATIONS),
            "old {old}"
        );
        assert_eq!(schema(&opened.db), schema(&fresh.db), "old {old}");
    }
}
