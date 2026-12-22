use super::*;
use crate::api::vault::Vault;

// Frozen schema from main c52b6845bdf, data migrations 20–22. Keep it independent
// of the candidate DDL so a change to the shipped names or keys cannot pass here.
const IOS_DDL: [&str; 3] = [
    "CREATE TABLE note_opens (
        item_type TEXT NOT NULL, item_id TEXT NOT NULL, title TEXT NOT NULL,
        opened_at INTEGER NOT NULL, PRIMARY KEY (item_type, item_id)
    );
    CREATE INDEX note_opens_opened ON note_opens (opened_at);",
    "CREATE TABLE note_previews (note_id TEXT PRIMARY KEY, runs TEXT NOT NULL);",
    "CREATE TABLE item_icon_colors (
        item_type TEXT NOT NULL, item_id TEXT NOT NULL, icon_color TEXT NOT NULL,
        PRIMARY KEY (item_type, item_id)
    );",
];

const IOS_ROWS: [(&str, &str, &str); 3] = [
    (
        "INSERT INTO note_opens VALUES ('journal', '2026-12-17', 'Thursday', 123)",
        "SELECT title || ':' || opened_at FROM note_opens WHERE item_type = 'journal' AND item_id = '2026-12-17'",
        "Thursday:123",
    ),
    (
        r#"INSERT INTO note_previews VALUES ('n', '[{"text":"kept","marks":["bold"]}]')"#,
        "SELECT runs FROM note_previews WHERE note_id = 'n'",
        r#"[{"text":"kept","marks":["bold"]}]"#,
    ),
    (
        "INSERT INTO item_icon_colors VALUES ('note', 'n', '#2155aa')",
        "SELECT icon_color FROM item_icon_colors WHERE item_type = 'note' AND item_id = 'n'",
        "#2155aa",
    ),
];

const TARGET_ROWS: [(&str, &str, &str); 3] = [
    (
        "INSERT INTO note_snapshots (id, note_id, content, title, content_hash, reason, created_at)
         VALUES ('s', 'n', 'version body', 'Plan', 'h', 'manual', '2026-12-17T00:00:00Z')",
        "SELECT content FROM note_snapshots WHERE id = 's'",
        "version body",
    ),
    (
        r#"INSERT INTO local_settings VALUES ('general', '{"unknownSetting":true}', 42)"#,
        "SELECT value FROM local_settings WHERE key = 'general'",
        r#"{"unknownSetting":true}"#,
    ),
    (
        "INSERT INTO note_files (note_id, path, indexed_at) VALUES ('n', 'Café/Plan.md', 99)",
        "SELECT path FROM note_files WHERE note_id = 'n'",
        "Café/Plan.md",
    ),
];

fn historical_vault(
    ios: bool,
    version: u32,
    committed_next: bool,
) -> (tempfile::TempDir, Vec<(&'static str, &'static str)>) {
    let dir = tempfile::Builder::new()
        .prefix("memry-migration-history-")
        .tempdir()
        .expect("vault directory");
    let mut db = Connection::open(dir.path().join("data.db")).expect("historical data.db");
    db.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
        .expect("shipped writer settings");
    let applied = version as usize + usize::from(committed_next);
    let common = if ios { 19 } else { applied };
    run(&mut db, &DATA_MIGRATIONS[..common]).expect("historical migrations");

    let mut kept = vec![("SELECT value FROM meta WHERE key = 'device.id'", "dev-1")];
    db.execute_batch(
        "INSERT INTO meta (key, value) VALUES ('device.id', 'dev-1');
         INSERT INTO notes (id, title, emoji, created_at, modified_at)
         VALUES ('n', 'Plan', '☀️', 1, 1);",
    )
    .expect("existing device and note rows");
    if ios {
        for ddl in &IOS_DDL[..applied - 19] {
            db.execute_batch(ddl).expect("shipped iOS DDL");
        }
        for (insert, select, expected) in &IOS_ROWS[..applied - 19] {
            db.execute_batch(insert).expect("historical iOS row");
            kept.push((*select, *expected));
        }
    } else {
        for (insert, select, expected) in &TARGET_ROWS[..(applied - 19).min(3)] {
            db.execute_batch(insert).expect("historical target row");
            kept.push((*select, *expected));
        }
        if applied >= 37 {
            db.execute_batch("INSERT INTO recently_opened VALUES ('note', 'n', 456)")
                .expect("existing target recent");
            kept.push((
                "SELECT CAST(opened_at AS TEXT) FROM recently_opened WHERE item_type = 'note' AND item_id = 'n'",
                "456",
            ));
        }
        if applied >= 56 {
            let (insert, select, expected) = IOS_ROWS[2];
            db.execute_batch(insert)
                .expect("existing target icon color");
            kept.push((select, expected));
        }
    }
    db.pragma_update(None, "user_version", version)
        .expect("historical counter");
    (dir, kept)
}

fn open_three_times(dir: &tempfile::TempDir, kept: &[(&str, &str)], case: &str) {
    for attempt in 0..3 {
        let context = format!("{case}, open {attempt}");
        let vault = open_vault(dir).unwrap_or_else(|err| panic!("{context}: {err}"));
        let notes = vault.notes().list().expect("list existing notes");
        assert_eq!(notes.len(), 1, "{context}");
        assert_eq!(
            (&*notes[0].id, &*notes[0].title),
            ("n", "Plan"),
            "{context}"
        );
        drop(vault);
        let db = Connection::open(dir.path().join("data.db")).expect("inspect reopened file");
        for sql in [
            "SELECT s.content, r.detail FROM note_snapshots s, recovery_log r LIMIT 0",
            "SELECT key, value FROM local_settings LIMIT 0",
            "SELECT note_id, path FROM note_files LIMIT 0",
            "SELECT title FROM note_opens INDEXED BY note_opens_opened WHERE opened_at > 0",
            "SELECT note_id, runs FROM note_previews LIMIT 0",
            "SELECT item_type, item_id, icon_color FROM item_icon_colors LIMIT 0",
        ] {
            db.prepare(sql)
                .unwrap_or_else(|err| panic!("{context}: {sql}: {err}"));
        }
        for (select, expected) in kept {
            let found = db
                .query_row(select, [], |r| r.get::<_, String>(0))
                .unwrap_or_else(|err| panic!("{context}: {select}: {err}"));
            assert_eq!(&found, expected, "{context}: {select}");
        }
        assert_eq!(
            user_version(&db).expect("version"),
            latest_version(DATA_MIGRATIONS),
            "{context}"
        );
        let integrity: String = db
            .query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .expect("integrity check");
        assert_eq!(integrity, "ok", "{context}");
    }
}

fn open_vault(dir: &tempfile::TempDir) -> Result<Vault, StorageError> {
    Vault::open("vault".into(), dir.path().to_str().expect("UTF-8").into())
}

#[test]
fn shipped_ios_history_opens_and_keeps_rows_through_two_reopens() {
    for (version, committed_next) in [
        (19, true),
        (20, false),
        (20, true),
        (21, false),
        (21, true),
        (22, false),
    ] {
        let (dir, kept) = historical_vault(true, version, committed_next);
        open_three_times(
            &dir,
            &kept,
            &format!("iOS v{version}, committed_next={committed_next}"),
        );
    }
}

#[test]
fn shipped_target_history_opens_and_keeps_rows_through_two_reopens() {
    for version in [20, 21, 22, 23, 55, 56] {
        let (dir, kept) = historical_vault(false, version, false);
        open_three_times(&dir, &kept, &format!("target v{version}"));
    }
}

#[test]
fn an_earlier_target_open_can_leave_the_ios_collision_past_v22() {
    for (ios_version, target_version) in [(20, 56), (21, 56), (22, 23)] {
        let (dir, kept) = historical_vault(true, ios_version, false);
        let mut db = Connection::open(dir.path().join("data.db")).expect("historical file");
        // Replay exactly what the pre-repair target could commit, including
        // stopping one step before its first read of the missing note_files.
        assert_eq!(
            run(&mut db, &DATA_MIGRATIONS[..target_version]).expect("old target steps"),
            target_version as u32
        );
        drop(db);
        open_three_times(
            &dir,
            &kept,
            &format!("iOS v{ios_version} then target v{target_version}"),
        );
    }
}

#[test]
fn target_then_ios_can_leave_only_the_color_table_as_a_collision_marker() {
    let (dir, kept) = historical_vault(false, 21, false);
    let mut db = Connection::open(dir.path().join("data.db")).expect("historical file");
    db.execute_batch(IOS_DDL[2])
        .expect("iOS v22 after target v21");
    let (insert, select, expected) = IOS_ROWS[2];
    db.execute_batch(insert).expect("iOS color");
    db.pragma_update(None, "user_version", 22)
        .expect("iOS counter");
    run(&mut db, &DATA_MIGRATIONS[..23]).expect("v23 before note_files read");
    drop(db);
    let mut kept = kept;
    kept.push((select, expected));
    open_three_times(&dir, &kept, "target v21, iOS v22, then target v23");
}

#[test]
fn an_ios_color_table_does_not_skip_the_target_v56_backfill() {
    let (dir, mut kept) = historical_vault(true, 22, false);
    let mut db = Connection::open(dir.path().join("data.db")).expect("historical file");
    // Simulate a committed overlap repair and a stop just before v56.
    for step in &DATA_MIGRATIONS[19..22] {
        db.execute_batch(step.sql)
            .expect("repair the skipped table");
    }
    run(&mut db, &DATA_MIGRATIONS[..55]).expect("steps through v55");
    db.execute_batch(
        r##"INSERT INTO sync_items (item_type, item_id, payload_state, payload, updated_at)
        VALUES ('note', 'other', 'full', '{"emoji":"⭐","iconColor":"#734ab4"}', 1)"##,
    )
    .expect("color from a payload not projected yet");
    drop(db);
    kept.push((
        "SELECT icon_color FROM item_icon_colors WHERE item_type = 'note' AND item_id = 'other'",
        "#734ab4",
    ));
    open_three_times(&dir, &kept, "v55 with a pre-existing iOS color table");
}

#[test]
fn vault_open_refuses_populated_incompatible_overlap_tables_without_writes() {
    for (ios, version, table, ddl, select) in [
        (false, 56, "note_opens",
         "CREATE TABLE Note_Opens (item_type TEXT, item_id TEXT, opened_at INTEGER, PRIMARY KEY(item_type, item_id));
          INSERT INTO note_opens VALUES ('note', 'keep', 123);",
         "SELECT item_id FROM note_opens"),
        (false, 56, "note_previews",
         "CREATE TABLE note_previews (note_id TEXT, runs TEXT);
          INSERT INTO note_previews VALUES ('keep', '[]');",
         "SELECT note_id FROM note_previews"),
        (false, 55, "item_icon_colors",
         "CREATE TABLE item_icon_colors (item_type TEXT, item_id TEXT, icon_color TEXT, PRIMARY KEY(item_id));
          INSERT INTO item_icon_colors VALUES ('note', 'keep', 'orange');",
         "SELECT item_id FROM item_icon_colors"),
        (true, 22, "local_settings",
         "CREATE TABLE local_settings (key TEXT PRIMARY KEY, value TEXT);
          INSERT INTO local_settings VALUES ('keep', '{}');",
         "SELECT key FROM local_settings"),
        (false, 56, "note_previews",
         "CREATE TABLE note_previews (note_id TEXT PRIMARY KEY, runs TEXT, extra TEXT NOT NULL);
          INSERT INTO note_previews VALUES ('keep', '[]', 'only this build can write');",
         "SELECT note_id FROM note_previews"),
    ] {
        let (dir, _) = historical_vault(ios, version, false);
        let path = dir.path().join("data.db");
        let db = Connection::open(&path).expect("historical file");
        db.execute_batch(ddl).expect("incompatible populated table");
        let schema_version = |db: &Connection| -> i64 {
            db.query_row("PRAGMA schema_version", [], |r| r.get(0)).expect("schema version")
        };
        let before = schema_version(&db);
        drop(db);

        let outcome = open_vault(&dir);
        let db = Connection::open(path).expect("file after rejected open");
        assert!(matches!(outcome, Err(StorageError::Migration { what, .. }) if what.contains(table)), "{table}: Vault::open must reject the shape");
        assert_eq!(user_version(&db).expect("version"), version);
        assert_eq!(schema_version(&db), before);
        let original: String = db.query_row(select, [], |r| r.get(0)).expect("original row");
        assert_eq!(original, "keep");
    }
}

fn settings_with_additive_default(default: &str) -> tempfile::TempDir {
    let (dir, _) = historical_vault(false, 56, false);
    let db = Connection::open(dir.path().join("data.db")).expect("historical file");
    db.execute_batch(&format!(
        "DROP TABLE local_settings;
         CREATE TABLE local_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL,
              updated_at INTEGER NOT NULL, extra TEXT NOT NULL DEFAULT {default});
         INSERT INTO local_settings VALUES ('ai.summarizeAgent', 'old', 42, 'kept');"
    ))
    .expect("populated settings fixture");
    dir
}

#[test]
fn vault_open_settings_default_refuses_sql_null_without_writes() {
    for default in ["NULL", "null", "(NuLl)", "(( /* comment */ nUlL ))"] {
        let dir = settings_with_additive_default(default);
        let outcome = open_vault(&dir);
        let db = Connection::open(dir.path().join("data.db")).expect("file after open");
        assert!(
            matches!(outcome, Err(StorageError::Migration { version: 56, what }) if what.contains("local_settings")),
            "accepted {default}"
        );
        assert_eq!(user_version(&db).expect("version"), 56);
        let kept: (String, i64, String) = db.query_row(
            "SELECT value, updated_at, extra FROM local_settings WHERE key = 'ai.summarizeAgent'",
            [], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        ).expect("original settings row");
        assert_eq!(kept, ("old".into(), 42, "kept".into()));
    }
}

#[test]
fn vault_open_settings_default_allows_text_null_and_shipped_upserts() {
    let dir = settings_with_additive_default("(('NULL'))");
    let vault = open_vault(&dir).expect("open with a non-null default");
    let db = crate::storage::open_data(&dir.path().join("data.db")).expect("vault data");
    db.call_blocking(|conn| {
        use crate::domain::app_settings::put_local_text_in;
        put_local_text_in(conn, "ai.summarizeAgent", "updated", 43)?;
        put_local_text_in(conn, "ai.newSetting", "inserted", 44)?;
        Ok(())
    })
    .expect("shipped local settings upserts");
    drop((db, vault));
    open_three_times(
        &dir,
        &[
            (
                "SELECT value || ':' || extra FROM local_settings WHERE key = 'ai.summarizeAgent'",
                "updated:kept",
            ),
            (
                "SELECT value || ':' || extra FROM local_settings WHERE key = 'ai.newSetting'",
                "inserted:NULL",
            ),
        ],
        "non-null additive settings default",
    );
}

#[test]
fn vault_open_accepts_additive_columns_on_both_histories() {
    for (ios, version, table) in [(true, 22, "note_opens"), (false, 56, "note_files")] {
        let (dir, mut kept) = historical_vault(ios, version, false);
        let db = Connection::open(dir.path().join("data.db")).expect("historical file");
        db.execute_batch(&format!(
            "ALTER TABLE {table} ADD COLUMN extra TEXT NOT NULL DEFAULT 'default';
             UPDATE {table} SET extra = 'kept';"
        ))
        .expect("compatible extension");
        drop(db);
        kept.push((
            if ios {
                "SELECT extra FROM note_opens"
            } else {
                "SELECT extra FROM note_files"
            },
            "kept",
        ));
        open_three_times(&dir, &kept, table);
    }
}

#[test]
fn a_failed_overlap_repair_keeps_the_original_version_and_rows_for_retry() {
    let (dir, kept) = historical_vault(true, 22, false);
    let path = dir.path().join("data.db");
    let db = Connection::open(&path).expect("historical file");
    db.execute_batch("CREATE TABLE idx_note_files_local_only (collision TEXT)")
        .expect("make the last DDL statement fail");
    drop(db);
    assert!(matches!(
        open_vault(&dir),
        Err(StorageError::Migration { version: 22, what }) if what.contains("idx_note_files_local_only")
    ));
    let db = Connection::open(path).expect("file after failed open");
    assert_eq!(user_version(&db).expect("version"), 22);
    let recreated: i64 = db
        .query_row(
            "SELECT COUNT(*) FROM sqlite_schema
         WHERE name IN ('note_snapshots', 'recovery_log', 'local_settings', 'note_files')",
            [],
            |r| r.get(0),
        )
        .expect("schema after failed open");
    assert_eq!(recreated, 0);
    db.execute_batch("DROP TABLE idx_note_files_local_only")
        .expect("remove test collision before retry");
    drop(db);
    open_three_times(&dir, &kept, "retry after rolled-back DDL");
}
