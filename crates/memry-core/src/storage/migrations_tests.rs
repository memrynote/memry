use super::*;
use crate::storage::Db;

fn table_names(db: &Db) -> Vec<String> {
    db.call_blocking(|conn| {
        let mut stmt = conn
            .prepare(
                "SELECT name FROM sqlite_schema
                 WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%'
                 ORDER BY name",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
        let names = stmt
            .query_map([], |row| row.get::<_, String>(0))
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?
            .collect::<Result<Vec<_>, _>>()
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
        Ok(names)
    })
    .expect("table names")
}

fn migrated(migrations: &'static [Migration]) -> Db {
    let db = Db::open_in_memory().expect("open");
    let version = db
        .call_blocking(|conn| run(conn, migrations))
        .expect("migrate");
    assert_eq!(version, latest_version(migrations));
    db
}

#[test]
fn versions_are_strictly_ascending_from_one() {
    for migrations in [DATA_MIGRATIONS, INDEX_MIGRATIONS, VECTOR_MIGRATIONS] {
        for (index, migration) in migrations.iter().enumerate() {
            let expected = u32::try_from(index + 1).expect("migration count fits u32");
            assert_eq!(migration.version, expected, "{}", migration.name);
        }
    }
}

#[test]
fn a_fresh_data_database_reaches_the_latest_version() {
    let db = migrated(DATA_MIGRATIONS);

    let version = db
        .call_blocking(|conn| user_version(conn))
        .expect("user_version");
    assert_eq!(version, 22);

    let names = table_names(&db);
    // Source of record, §A.2.
    for expected in [
        "attachment_download_failures",
        "attachments",
        "local_notifications",
        "meta",
        "note_bodies",
        "note_body_tags",
        "note_previews",
        "outbox",
        "sync_cursors",
        "sync_items",
        "sync_tombstone_clocks",
        "yjs_doc_epochs",
        "yjs_snapshots",
        "yjs_updates",
    ] {
        assert!(names.iter().any(|n| n == expected), "missing {expected}");
    }
    // Typed projections, §A.4.
    for expected in [
        "calendar_bindings",
        "calendar_events",
        "calendar_external_events",
        "calendar_local_events",
        "calendar_push_queue",
        "calendar_source_states",
        "calendar_sources",
        "folders",
        "inbox_attachment_releases",
        "inbox_attachment_uploads",
        "inbox_item_tags",
        "inbox_items",
        "item_icon_colors",
        "journal_aliases",
        "journal_entries",
        "note_tags",
        "note_opens",
        "notes",
        "project_links",
        "project_statuses",
        "projects",
        "property_definitions",
        "reminders",
        "saved_filter_expressions",
        "saved_filters",
        "search_recents",
        "settings",
        "settings_field_clocks",
        "tag_categories",
        "tag_definitions",
        "task_activity",
        "tasks",
        "templates",
    ] {
        assert!(names.iter().any(|n| n == expected), "missing {expected}");
    }
}

#[test]
fn a_fresh_index_database_reaches_the_latest_version() {
    let db = migrated(INDEX_MIGRATIONS);

    let version = db
        .call_blocking(|conn| user_version(conn))
        .expect("user_version");
    assert_eq!(version, 4);

    let names = table_names(&db);
    for expected in [
        "extracted_text",
        "file_text_jobs",
        "fts_inbox",
        "fts_notes",
        "fts_tasks",
        "index_meta",
        "note_links",
        "note_properties",
    ] {
        assert!(names.iter().any(|n| n == expected), "missing {expected}");
    }
}

#[test]
fn running_again_is_a_no_op() {
    let db = migrated(DATA_MIGRATIONS);
    let before = table_names(&db);

    let version = db
        .call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("second run");

    assert_eq!(version, latest_version(DATA_MIGRATIONS));
    assert_eq!(table_names(&db), before);
}

#[test]
fn an_older_database_steps_forward_without_losing_rows() {
    let db = Db::open_in_memory().expect("open");

    // A database that only ever saw 0001, with a user's row in it.
    db.call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..1]))
        .expect("first migration");
    db.call_blocking(|conn| {
        conn.execute(
            "INSERT INTO sync_items
               (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('note', 'abc123def456', '{\"unmodelled\":1}', 'full', 1757700000000)",
            [],
        )
        .map_err(|err| StorageError::Failed {
            what: err.to_string(),
        })
    })
    .expect("insert");

    let version = db
        .call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("step forward");
    assert_eq!(version, 22);

    let (count, payload): (i64, String) = db
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT COUNT(*), payload FROM sync_items WHERE item_id = 'abc123def456'",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("row survives");

    assert_eq!(count, 1);
    // Verbatim, §A.1: a migration is not an excuse to re-serialise a payload.
    assert_eq!(payload, "{\"unmodelled\":1}");
    assert!(table_names(&db).iter().any(|n| n == "notes"));
    assert!(table_names(&db).iter().any(|n| n == "saved_filters"));
    assert!(table_names(&db).iter().any(|n| n == "bookmarks"));
    assert!(table_names(&db).iter().any(|n| n == "item_icon_colors"));
    assert!(
        table_names(&db)
            .iter()
            .any(|n| n == "sync_tombstone_clocks")
    );
}

#[test]
fn a_migration_interrupted_between_commit_and_pragma_recovers() {
    let db = Db::open_in_memory().expect("open");

    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("migrate");
    db.call_blocking(|conn| set_user_version(conn, 0))
        .expect("rewind");

    let version = db
        .call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("re-run");

    assert_eq!(version, latest_version(DATA_MIGRATIONS));
}

#[test]
fn a_failing_migration_leaves_the_previous_version_in_place() {
    static BROKEN: &[Migration] = &[
        Migration {
            version: 1,
            name: "ok",
            sql: "CREATE TABLE IF NOT EXISTS kept (id TEXT PRIMARY KEY);",
        },
        Migration {
            version: 2,
            name: "broken",
            sql: "CREATE TABLE IF NOT EXISTS added (id TEXT); SELECT nonexistent_fn();",
        },
    ];

    let db = Db::open_in_memory().expect("open");
    let err = db
        .call_blocking(|conn| run(conn, BROKEN))
        .expect_err("second migration fails");

    assert!(matches!(err, StorageError::Migration { version: 2, .. }));

    let version = db
        .call_blocking(|conn| user_version(conn))
        .expect("user_version");
    assert_eq!(version, 1);
    let names = table_names(&db);
    assert!(names.iter().any(|n| n == "kept"));
    assert!(!names.iter().any(|n| n == "added"));
}

/// 0015 recovers the rules an older build stored in the verbatim payload
/// but never projected; only an object counts.
#[test]
fn saved_filter_expressions_backfill_from_stored_payloads() {
    let db = Db::open_in_memory().expect("open");
    let rows = db
        .call_blocking(|conn| {
            run(conn, &DATA_MIGRATIONS[..14])?;
            conn.execute_batch(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at) VALUES
                   ('filter', 'f1', '{\"name\":\"a\",\"expression\":{\"match\":\"all\",\"rules\":[]}}', 'full', 1),
                   ('filter', 'f2', '{\"name\":\"b\",\"expression\":null}', 'full', 1),
                   ('filter', 'f3', NULL, 'metadata', 1),
                   ('note', 'n1', '{\"expression\":{}}', 'full', 1);",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
            run(conn, DATA_MIGRATIONS)?;
            let mut statement = conn
                .prepare("SELECT filter_id, expression FROM saved_filter_expressions")
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                .and_then(Iterator::collect::<rusqlite::Result<Vec<(String, String)>>>)
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            Ok(rows)
        })
        .expect("migrate");
    assert_eq!(
        rows,
        [("f1".to_owned(), r#"{"match":"all","rules":[]}"#.to_owned())]
    );
}

#[test]
fn an_older_inbox_database_gains_the_attachment_id_view_column() {
    let db = Db::open_in_memory().expect("open");
    let rows = db
        .call_blocking(|conn| {
            run(conn, &DATA_MIGRATIONS[..15])?;
            conn.execute_batch(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at) VALUES
                   ('inbox', 'i1', '{\"type\":\"image\",\"attachmentPath\":\"attachments/inbox/i1/a.png\"}', 'full', 1),
                   ('inbox', 'i2', '{\"type\":\"image\",\"attachmentId\":\"att-2\"}', 'full', 1);
                 INSERT INTO inbox_items (id, type, title) VALUES ('i1', 'image', 'a'), ('i2', 'image', 'b');",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
            assert_eq!(run(conn, &DATA_MIGRATIONS[..16])?, 16);
            let mut statement = conn
                .prepare("SELECT id, attachment_path, attachment_id FROM inbox_view ORDER BY id")
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .and_then(
                    Iterator::collect::<rusqlite::Result<Vec<(String, Option<String>, Option<String>)>>>,
                )
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            for table in ["inbox_attachment_uploads", "inbox_attachment_releases"] {
                let count: i64 = conn
                    .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| row.get(0))
                    .map_err(|err| StorageError::Failed {
                        what: err.to_string(),
                    })?;
                assert_eq!(count, 0, "{table} is not backfilled");
            }
            Ok(rows)
        })
        .expect("migrate");
    assert_eq!(
        rows,
        [
            (
                "i1".to_owned(),
                Some("attachments/inbox/i1/a.png".to_owned()),
                None
            ),
            ("i2".to_owned(), None, Some("att-2".to_owned())),
        ]
    );
}

#[test]
fn icon_colors_backfill_from_stored_payloads() {
    let db = Db::open_in_memory().expect("open");
    let rows = db
        .call_blocking(|conn| {
            run(conn, &DATA_MIGRATIONS[..21])?;
            conn.execute_batch(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at) VALUES
                   ('note', 'n1', '{\"emoji\":\"🚀\",\"iconColor\":\"coral\"}', 'full', 1, NULL),
                   ('note', 'n2', '{\"emoji\":\"🚀\",\"iconColor\":null}', 'full', 1, NULL),
                   ('note', 'n3', '{\"emoji\":\"🚀\",\"iconColor\":\"blue\"}', 'full', 1, 100),
                   ('folder_config', 'Work', '{\"icon\":\"icon:Folder01Icon\",\"iconColor\":\"teal\"}', 'full', 1, NULL),
                   ('canvas', 'c1', '{\"icon\":\"🎨\",\"iconColor\":\"future-swatch\"}', 'full', 1, NULL),
                   ('task', 't1', '{\"iconColor\":\"red\"}', 'full', 1, NULL);",
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })?;
            run(conn, DATA_MIGRATIONS)?;
            let mut statement = conn
                .prepare("SELECT item_type, item_id, icon_color FROM item_icon_colors ORDER BY item_type, item_id")
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .and_then(Iterator::collect::<rusqlite::Result<Vec<(String, String, String)>>>)
                .map_err(|err| StorageError::Failed {
                    what: err.to_string(),
                })?;
            Ok(rows)
        })
        .expect("migrate");
    assert_eq!(
        rows,
        [
            (
                "canvas".to_owned(),
                "c1".to_owned(),
                "future-swatch".to_owned()
            ),
            (
                "folder_config".to_owned(),
                "Work".to_owned(),
                "teal".to_owned()
            ),
            ("note".to_owned(), "n1".to_owned(), "coral".to_owned()),
        ]
    );
}
