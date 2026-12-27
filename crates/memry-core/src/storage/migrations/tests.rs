use super::*;
use crate::storage::Db;

pub(super) fn table_names(db: &Db) -> Vec<String> {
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
fn a_fresh_data_database_reaches_the_latest_version() {
    let db = migrated(DATA_MIGRATIONS);

    let version = db
        .call_blocking(|conn| user_version(conn))
        .expect("user_version");
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

    let names = table_names(&db);
    // Source of record, §A.2.
    for expected in [
        "attachments",
        "local_notifications",
        "meta",
        "note_bodies",
        "note_body_sync",
        "note_body_tags",
        "note_positions",
        "note_snapshot_outside_writes",
        "note_snapshots",
        "outbox",
        "sync_cursors",
        "sync_history",
        "sync_items",
        "sync_quarantine",
        "sync_refused_items",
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
        "calendar_device_calendars",
        "calendar_device_sources",
        "calendar_event_alerts",
        "calendar_events",
        "calendar_external_events",
        "calendar_local_events",
        "calendar_push_queue",
        "calendar_source_states",
        "calendar_sources",
        "folders",
        "inbox_attachment_releases",
        "inbox_attachment_uploads",
        "inbox_jobs",
        "inbox_item_tags",
        "inbox_items",
        "item_icon_colors",
        "journal_aliases",
        "journal_entries",
        "note_tags",
        "notes",
        "pdf_highlights",
        "project_links",
        "project_statuses",
        "projects",
        "property_definitions",
        "recently_opened",
        "reminder_fire_repeats",
        "reminders",
        "saved_filter_expressions",
        "saved_filters",
        "search_recent_icons",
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
    assert_eq!(version, latest_version(INDEX_MIGRATIONS));

    let names = table_names(&db);
    for expected in [
        "block_link_refs",
        "extracted_text",
        "file_text_jobs",
        "fts_inbox",
        "fts_notes",
        "fts_pdf_highlights",
        "fts_tasks",
        "index_meta",
        "note_embedding_hashes",
        "note_fold_chunks",
        "note_frontmatter_hashes",
        "note_links",
        "note_properties",
        "note_stats",
        "pdf_highlight_refs",
        "portal_refs",
        "property_refs",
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
    assert_eq!(version, latest_version(DATA_MIGRATIONS));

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
    // The projections 0002 and 0003 added are present and empty, and so is
    // 0004's tombstone-clock table (#2409).
    assert!(table_names(&db).iter().any(|n| n == "notes"));
    assert!(table_names(&db).iter().any(|n| n == "saved_filters"));
    assert!(table_names(&db).iter().any(|n| n == "bookmarks"));
    assert!(
        table_names(&db)
            .iter()
            .any(|n| n == "sync_tombstone_clocks")
    );
}

#[test]
fn a_database_at_0041_keeps_its_versions_and_gains_their_outside_write_marks_at_0042() {
    let failed = |err: rusqlite::Error| StorageError::Failed {
        what: err.to_string(),
    };
    let versions = |db: &Db| {
        db.call_blocking(|conn| {
            let mut statement = conn
                .prepare("SELECT id, content, reason FROM note_snapshots ORDER BY id")
                .map_err(failed)?;
            let rows = statement
                .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                .map_err(failed)?;
            rows.collect::<Result<Vec<(String, String, String)>, _>>()
                .map_err(failed)
        })
        .expect("versions")
    };
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..41]))
        .expect("migrate to 41");
    db.call_blocking(|conn| {
        conn.execute_batch(
            "INSERT INTO note_snapshots
               (id, note_id, content, title, word_count, content_hash, reason, created_at)
             VALUES
               ('v1', 'n1', 'mine', 'A note', 1, 'h1', 'significant', '2026-11-06T10:00:00.000Z'),
               ('v2', 'n1', 'quit', 'A note', 1, 'h2', 'close', '2026-11-06T10:00:01.000Z')",
        )
        .map_err(failed)
    })
    .expect("versions kept before 0042");
    let before = versions(&db);
    assert!(
        !table_names(&db)
            .iter()
            .any(|n| n == "note_snapshot_outside_writes")
    );

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..42]))
        .expect("step forward");

    assert_eq!(version, 42);
    assert_eq!(versions(&db), before);
    // No version kept before 0042 is marked as an outside write: their `reason` stays as kept.
    let marks: i64 = db
        .call_blocking(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM note_snapshot_outside_writes",
                [],
                |row| row.get(0),
            )
            .map_err(failed)
        })
        .expect("marks");
    assert_eq!(marks, 0);
}

#[test]
fn a_database_at_0041_gains_reminder_fires_at_0042() {
    let db = Db::open_in_memory().expect("open");
    let at_42 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..42]))
        .expect("migrate to 42");
    assert_eq!(at_42, 42);
    assert!(!table_names(&db).iter().any(|n| n == "reminder_fires"));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..43]))
        .expect("step forward");

    assert_eq!(version, 43);
    assert!(table_names(&db).iter().any(|n| n == "reminder_fires"));
}

#[test]
fn a_database_at_0042_gains_inbox_suggestion_feedback_at_0043() {
    let db = Db::open_in_memory().expect("open");
    let at_43 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..43]))
        .expect("migrate to 43");
    assert_eq!(at_43, 43);
    assert!(
        !table_names(&db)
            .iter()
            .any(|n| n == "inbox_suggestion_feedback")
    );

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..44]))
        .expect("step forward");

    assert_eq!(version, 44);
    assert!(
        table_names(&db)
            .iter()
            .any(|n| n == "inbox_suggestion_feedback")
    );
}

#[test]
fn a_database_at_0043_gains_graph_layouts_at_0044() {
    let db = Db::open_in_memory().expect("open");
    let at_44 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..44]))
        .expect("migrate to 44");
    assert_eq!(at_44, 44);
    assert!(!table_names(&db).iter().any(|n| n == "graph_layouts"));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..45]))
        .expect("step forward");

    assert_eq!(version, 45);
    assert!(table_names(&db).iter().any(|n| n == "graph_layouts"));
}

#[test]
fn a_database_at_0044_gains_attachment_revivals_at_0045() {
    let db = Db::open_in_memory().expect("open");
    let at_45 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..45]))
        .expect("migrate to 45");
    assert_eq!(at_45, 45);
    assert!(
        !table_names(&db)
            .iter()
            .any(|n| n == "attachment_revived_notes")
    );

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..46]))
        .expect("step forward");

    assert_eq!(version, 46);
    assert!(
        table_names(&db)
            .iter()
            .any(|n| n == "attachment_revived_notes")
    );
}

#[test]
fn a_database_at_0045_gains_note_pulled_marks_at_0046() {
    let db = Db::open_in_memory().expect("open");
    let at_46 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..46]))
        .expect("migrate to 46");
    assert_eq!(at_46, 46);
    assert!(!table_names(&db).iter().any(|n| n == "note_pulled_marks"));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..47]))
        .expect("step forward");

    assert_eq!(version, 47);
    assert!(table_names(&db).iter().any(|n| n == "note_pulled_marks"));
}

#[test]
fn a_database_at_0046_gains_canvas_scene_marks_at_0047() {
    let db = Db::open_in_memory().expect("open");
    let at_47 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..47]))
        .expect("migrate to 47");
    assert_eq!(at_47, 47);
    assert!(!table_names(&db).iter().any(|n| n == "canvas_scene_marks"));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..48]))
        .expect("step forward");

    assert_eq!(version, 48);
    assert!(table_names(&db).iter().any(|n| n == "canvas_scene_marks"));
}

#[test]
fn a_database_at_0047_gains_calendar_device_calendars_at_0048() {
    let db = Db::open_in_memory().expect("open");
    let at_48 = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..48]))
        .expect("migrate to 48");
    assert_eq!(at_48, 48);
    assert!(
        !table_names(&db)
            .iter()
            .any(|n| n == "calendar_device_calendars")
    );

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..49]))
        .expect("step forward");

    assert_eq!(version, 49);
    assert!(
        table_names(&db)
            .iter()
            .any(|n| n == "calendar_device_calendars")
    );
}

#[test]
fn a_database_at_0049_gains_the_inbox_processing_error_at_0050() {
    let db = Db::open_in_memory().expect("open");
    let view_columns = |db: &Db| {
        db.call_blocking(|conn| {
            let failed = |err: rusqlite::Error| StorageError::Failed {
                what: err.to_string(),
            };
            let mut statement = conn
                .prepare("SELECT name FROM pragma_table_info('inbox_view')")
                .map_err(failed)?;
            let names = statement
                .query_map([], |row| row.get::<_, String>(0))
                .map_err(failed)?;
            names.collect::<Result<Vec<_>, _>>().map_err(failed)
        })
        .expect("columns")
    };
    db.call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..49]))
        .expect("migrate to 49");
    assert!(!view_columns(&db).iter().any(|n| n == "processing_error"));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..50]))
        .expect("step forward");

    assert_eq!(version, 50);
    let columns = view_columns(&db);
    assert!(columns.iter().any(|n| n == "processing_error"));
    assert!(columns.iter().any(|n| n == "attachment_id"), "{columns:?}");
}

#[test]
fn a_database_at_0052_gains_calendar_device_sources_at_0053() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..52]))
        .expect("migrate to 52");
    let has = |db: &Db| {
        table_names(db)
            .iter()
            .any(|n| n == "calendar_device_sources")
    };
    assert!(!has(&db));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..53]))
        .expect("step forward");

    assert_eq!(version, 53);
    assert!(has(&db));
}

#[test]
fn a_database_at_0053_gains_the_sync_items_live_index_at_0054() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..53]))
        .expect("migrate to 53");
    let has = |db: &Db| {
        db.call_blocking(|conn| {
            conn.query_row(
                "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'index' AND name = 'sync_items_live'",
                [],
                |row| row.get::<_, i64>(0),
            )
            .map_err(|err| StorageError::Failed {
                what: err.to_string(),
            })
        })
        .expect("schema")
            == 1
    };
    assert!(!has(&db));

    let version = db
        .call_blocking(|conn| run(conn, &DATA_MIGRATIONS[..54]))
        .expect("step forward");

    assert_eq!(version, 54);
    assert!(has(&db));
}

#[test]
fn a_migration_interrupted_between_commit_and_pragma_recovers() {
    let db = Db::open_in_memory().expect("open");

    db.call_blocking(|conn| run(conn, DATA_MIGRATIONS))
        .expect("migrate");
    // Earlier builds' crash window: the statements committed, the counter did not.
    db.call_blocking(|conn| Ok(conn.execute_batch("PRAGMA user_version = 0")))
        .expect("call")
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
    // The whole failing migration rolled back, so its half is not there.
    let names = table_names(&db);
    assert!(names.iter().any(|n| n == "kept"));
    assert!(!names.iter().any(|n| n == "added"));
}

#[test]
fn run_atomic_leaves_a_failed_migration_and_its_counter_untouched() {
    const FAILING: &[Migration] = &[
        Migration {
            version: 1,
            name: "first",
            sql: "CREATE TABLE a (n INTEGER); INSERT INTO a VALUES (1)",
        },
        Migration {
            version: 2,
            name: "second",
            sql: "CREATE TABLE b (n INTEGER); CREATE TABLE a (n INTEGER)",
        },
    ];
    let db = Db::open_in_memory().expect("open");

    let failure = db
        .call_blocking(|conn| Ok(run_atomic(conn, FAILING)))
        .expect("call")
        .expect_err("the second migration collides with the first");

    assert_eq!((failure.version, failure.name), (2, "second"));
    let (version, rows, has_b) = db
        .call_blocking(|conn| {
            Ok((
                user_version(conn)?,
                conn.query_row("SELECT COUNT(*) FROM a", [], |r| r.get::<_, i64>(0))
                    .unwrap_or(-1),
                conn.query_row(
                    "SELECT COUNT(*) FROM sqlite_master WHERE name = 'b'",
                    [],
                    |r| r.get::<_, i64>(0),
                )
                .unwrap_or(-1),
            ))
        })
        .expect("state");
    // Migration 1 committed with its counter; migration 2 rolled back whole.
    assert_eq!((version, rows, has_b), (1, 1, 0));
}
