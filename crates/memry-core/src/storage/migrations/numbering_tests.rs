//! Data migration numbering (#4052, #4438, #5221, #5917): main shipped 13..19, while feat/tauri-v2
//! builds had used 13..22, then 15..24, then 17..28, then 18..38, then 19..48, for their own. Files written under any
//! numbering open through
//! [`open_data`], the real entry point, and end with the schema of a fresh database, every row
//! and the calendar cursors reset.

use std::path::{Path, PathBuf};

use rusqlite::Connection;

use super::*;
use crate::storage::open_data;
use crate::storage::test_support::{TempDir, temp_dir};

/// feat/tauri-v2's own data migrations, in the order every numbering gave them.
const FEAT_OWN: [&str; 10] = [
    "note_snapshots",
    "local_settings",
    "note_files",
    "notes_device_tables",
    "note_file_hashes",
    "note_identity",
    "wiki_name_keys",
    "vault_locks",
    "note_large_files",
    "note_file_marks",
];

fn copy(migration: &Migration, version: u32) -> Migration {
    Migration {
        version,
        name: migration.name,
        sql: migration.sql,
    }
}

fn shared(count: usize) -> impl Iterator<Item = Migration> {
    DATA_MIGRATIONS[..count].iter().map(|m| copy(m, m.version))
}

/// The version an earlier feat/tauri-v2 build gave its first own migration: 13 before #4052,
/// 15 until main's 15 and 16 were merged.
const EARLIER_FEAT_FIRSTS: [u32; 2] = [13, 15];

/// The list an earlier feat/tauri-v2 build ran: main's up to `first - 1`, then its own from
/// `first`.
fn earlier_feat_list(first: u32) -> Vec<Migration> {
    let own = FEAT_OWN.iter().zip(first..).map(|(name, version)| {
        let migration = DATA_MIGRATIONS
            .iter()
            .find(|m| m.name == *name)
            .unwrap_or_else(|| panic!("no data migration named {name}"));
        copy(migration, version)
    });
    shared(first as usize - 1).chain(own).collect()
}

/// The list main shipped: 1..19.
fn main_list() -> Vec<Migration> {
    shared(19).collect()
}

fn has_table(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table' AND name = ?1",
        [name],
        |row| row.get::<_, i64>(0),
    )
    .expect("schema")
        == 1
}

/// Every table, index and trigger with its SQL: equal schemas mean no migration was skipped.
fn schema(conn: &Connection) -> Vec<(String, String, Option<String>)> {
    let mut statement = conn
        .prepare(
            "SELECT type, name, sql FROM sqlite_schema
             WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .expect("prepare");
    statement
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .expect("query")
        .collect::<Result<_, _>>()
        .expect("rows")
}

fn fresh_schema() -> Vec<(String, String, Option<String>)> {
    let mut conn = Connection::open_in_memory().expect("open");
    run(&mut conn, DATA_MIGRATIONS).expect("migrate");
    schema(&conn)
}

/// The rows a user's file holds; a row goes only into a table the file has.
const ROWS: [(&str, &str); 8] = [
    (
        "meta",
        "INSERT INTO meta (key, value) VALUES ('device.id', 'dev-1')",
    ),
    (
        "note_attachment_uploads",
        "INSERT INTO note_attachment_uploads (attachment_id, note_id, created_at)
         VALUES ('a1', 'n1', 1)",
    ),
    (
        "attachment_download_failures",
        "INSERT INTO attachment_download_failures
           (id, owner_id, attachment_id, reason, attempts, updated_at)
         VALUES ('n1::a2', 'n1', 'a2', 'missing', 1, 1)",
    ),
    (
        "note_snapshots",
        "INSERT INTO note_snapshots (id, note_id, content, title, content_hash, reason, created_at)
         VALUES ('s1', 'n1', 'body', 'Plan', 'h', 'manual', '2026-11-01T00:00:00Z')",
    ),
    (
        "local_settings",
        "INSERT INTO local_settings (key, value, updated_at) VALUES ('general', '{}', 1)",
    ),
    (
        "note_files",
        "INSERT INTO note_files (note_id, path, indexed_at) VALUES ('n1', 'Plan.md', 1)",
    ),
    (
        "vault_locks",
        "INSERT INTO vault_locks (id, target_kind, target, locked, created_at, updated_at)
         VALUES ('note:n1', 'note', 'n1', 1, 1, 1)",
    ),
    (
        "note_large_files",
        "INSERT INTO note_large_files (note_id) VALUES ('n1')",
    ),
];

/// A row of main's `attachment_download_failures` (data 0019), keyed by `attachment_id` alone.
const MAIN_DOWNLOAD_FAILURE: &str =
    "INSERT INTO attachment_download_failures (attachment_id, reason, attempts, updated_at)
     VALUES ('a2', 'not_found', 1, 1)";

fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
        [table, column],
        |row| row.get(0),
    )
    .expect("columns")
}

const CALENDAR: &str = "
    INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
    VALUES ('calendar_source', 'src-1',
            '{\"provider\":\"google\",\"kind\":\"calendar\",\"syncCursor\":\"tok-1\"}',
            'full', 1);
    INSERT INTO calendar_sources (id, provider, kind, remote_id, sync_cursor)
    VALUES ('src-1', 'google', 'calendar', 'work@example.com', 'tok-1');";

/// A `data.db` file as a build running `list` left it at `version`, with rows in it.
///
/// In WAL with `synchronous` NORMAL, as every build's writer leaves `data.db`
/// (`pragmas::configure_writer`). SQLite's default rollback journal costs about 90 ms a commit
/// on the Windows runners, two commits a migration, which ran these tests past nextest's
/// 300 s limit (#4768).
fn file_at(list: &[Migration], version: u32) -> (TempDir, PathBuf, Vec<&'static str>) {
    let dir = temp_dir("numbering");
    let path = dir.path().join("data.db");
    let mut conn = Connection::open(&path).expect("create");
    conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;")
        .expect("a writer's journal");
    assert_eq!(
        run(&mut conn, &list[..version as usize]).expect("migrate"),
        version
    );
    conn.execute_batch(CALENDAR).expect("a calendar");
    let mut seeded = Vec::new();
    for (table, sql) in ROWS {
        if table == "attachment_download_failures" && !has_column(&conn, table, "owner_id") {
            // main's shape, which `attachment_sync` drops with its throttles (#5917).
            if has_table(&conn, table) {
                conn.execute_batch(MAIN_DOWNLOAD_FAILURE).expect(table);
            }
            continue;
        }
        if has_table(&conn, table) {
            conn.execute_batch(sql).expect(table);
            seeded.push(table);
        }
    }
    (dir, path, seeded)
}

fn cursors(conn: &Connection) -> (Option<String>, Option<String>) {
    conn.query_row(
        "SELECT (SELECT json_extract(payload, '$.syncCursor') FROM sync_items
                  WHERE item_id = 'src-1'),
                (SELECT sync_cursor FROM calendar_sources WHERE id = 'src-1')",
        [],
        |row| Ok((row.get(0)?, row.get(1)?)),
    )
    .expect("cursors")
}

fn assert_same_schema(
    found: &[(String, String, Option<String>)],
    expected: &[(String, String, Option<String>)],
    what: &str,
) {
    let missing: Vec<_> = expected.iter().filter(|o| !found.contains(o)).collect();
    let extra: Vec<_> = found.iter().filter(|o| !expected.contains(o)).collect();
    assert!(
        missing.is_empty() && extra.is_empty(),
        "{what}: schema differs; missing {missing:?}, extra {extra:?}"
    );
}

/// Opens the file through the app's entry point and checks it ended complete with its rows.
fn open_and_check(path: &Path, seeded: &[&str], what: &str) -> Connection {
    drop(open_data(path).unwrap_or_else(|err| panic!("{what}: open: {err}")));
    let conn = Connection::open(path).expect("a reader");
    assert_eq!(
        user_version(&conn).expect("version"),
        latest_version(DATA_MIGRATIONS),
        "{what}"
    );
    assert_same_schema(&schema(&conn), &fresh_schema(), what);
    for table in seeded {
        let count: i64 = conn
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .expect("count");
        assert_eq!(count, 1, "{what}: a row of {table} was lost");
    }
    conn
}

/// After the first open this device pulls again and stores a new cursor. A later open must
/// keep it: the numbering is settled once, not on every open.
fn reopen_keeps_a_later_cursor(path: &Path, conn: Connection, what: &str) {
    conn.execute_batch(
        "UPDATE sync_items SET payload = json_set(payload, '$.syncCursor', 'tok-2')
          WHERE item_id = 'src-1';
         UPDATE calendar_sources SET sync_cursor = 'tok-2' WHERE id = 'src-1';",
    )
    .expect("a later pull");
    let before = schema(&conn);
    drop(conn);
    drop(open_data(path).expect("reopen"));
    let conn = Connection::open(path).expect("a reader");
    assert_eq!(
        user_version(&conn).expect("version"),
        latest_version(DATA_MIGRATIONS),
        "{what}"
    );
    assert_same_schema(&schema(&conn), &before, what);
    assert_eq!(
        cursors(&conn),
        (Some("tok-2".to_owned()), Some("tok-2".to_owned())),
        "{what}: the reopen ran the cursor resets again"
    );
}

/// Test machines hold files an earlier feat/tauri-v2 build migrated under its own numbering:
/// `note_snapshots` at 13 (or 15) and on to `note_file_marks` at 22 (or 24). They keep every
/// row, gain what they lack, and get the main migrations their numbers took. A file numbered
/// from 13 never ran main's calendar cursor resets, so its cursors end reset; one numbered
/// from 15 ran them before its cursor was stored, so its cursor stays.
#[test]
fn a_file_numbered_by_an_earlier_feat_build_is_renumbered_once_and_gets_mains_migrations() {
    for first in EARLIER_FEAT_FIRSTS {
        let list = earlier_feat_list(first);
        for version in first..first + 10 {
            for crashed in [false, true] {
                earlier_feat_file_opens(&list, first, version, crashed);
            }
        }
    }
}

/// Before main's 17 `search_recents` was merged (#4438), feat/tauri-v2 numbered all its own
/// migrations from 17: `note_snapshots` at 17 on to `agent_records` at 28. Such a file is two
/// steps behind this numbering and never ran `search_recents`, `note_attachment_uploads` or
/// `attachment_download_failures`; it gains all three and lands three up.
#[test]
fn a_file_numbered_from_17_gains_search_recents_and_lands_on_this_numbering() {
    let list: Vec<Migration> = shared(16)
        .chain(DATA_MIGRATIONS[19..].iter().map(|m| copy(m, m.version - 3)))
        .collect();
    for version in 17..=28 {
        for crashed in [false, true] {
            earlier_feat_file_opens(&list, 17, version, crashed);
        }
    }
}

/// Before main's 18 `note_attachment_uploads` was merged (#5221), feat/tauri-v2 numbered its own
/// migrations from 18: `note_snapshots` at 18 on to `readwise` at 38. Such a file is one step
/// behind this numbering and never ran `note_attachment_uploads` or
/// `attachment_download_failures`; it gains both and lands two up.
#[test]
fn a_file_numbered_from_18_gains_note_attachment_uploads_and_lands_on_this_numbering() {
    let list: Vec<Migration> = shared(17)
        .chain(DATA_MIGRATIONS[19..].iter().map(|m| copy(m, m.version - 2)))
        .collect();
    for version in 18..=38 {
        for crashed in [false, true] {
            earlier_feat_file_opens(&list, 18, version, crashed);
        }
    }
}

/// A file main took to 18 that a pre-sync feat/tauri-v2 build (own migrations from 18) then
/// opened: that build saw 18 as its own `note_snapshots`, skipped it, and ran `local_settings`
/// at 19 on to `readwise` at 38. It gains `attachment_download_failures` and `note_snapshots`
/// and lands two up with every row.
#[test]
fn a_file_main_took_to_18_then_a_build_numbered_from_18_opened_gains_note_snapshots() {
    let list: Vec<Migration> = shared(18)
        .chain(DATA_MIGRATIONS[20..].iter().map(|m| copy(m, m.version - 2)))
        .collect();
    for version in 19..=38 {
        for crashed in [false, true] {
            earlier_feat_file_opens(&list, 18, version, crashed);
        }
    }
}

/// Before main's 19 `attachment_download_failures` was merged (#5917), feat/tauri-v2 numbered
/// its own migrations from 19: `note_snapshots` at 19 on to `calendar_device_calendars` at 48.
/// Such a file is one step behind this numbering and never ran `attachment_download_failures`;
/// it gains it and lands one up.
#[test]
fn a_file_numbered_from_19_gains_attachment_download_failures_and_lands_on_this_numbering() {
    let list: Vec<Migration> = shared(18)
        .chain(DATA_MIGRATIONS[19..].iter().map(|m| copy(m, m.version - 1)))
        .collect();
    for version in 19..=48 {
        for crashed in [false, true] {
            earlier_feat_file_opens(&list, 19, version, crashed);
        }
    }
}

/// A file main took to 19 that a build numbered from 19 then opened: that build saw 19 as its
/// own `note_snapshots`, skipped it, and ran `local_settings` at 20 on to
/// `calendar_device_calendars` at 48. It gains `note_snapshots` and lands one up with every row.
/// That build never took such a file past 34: its `attachment_sync` at 35 met main's
/// `attachment_download_failures`, kept it, and failed on the `owner_id` index.
#[test]
fn a_file_main_took_to_19_then_a_build_numbered_from_19_opened_gains_note_snapshots() {
    let list: Vec<Migration> = shared(19)
        .chain(DATA_MIGRATIONS[20..].iter().map(|m| copy(m, m.version - 1)))
        .collect();
    for version in 20..=34 {
        for crashed in [false, true] {
            earlier_feat_file_opens(&list, 19, version, crashed);
        }
    }
}

fn earlier_feat_file_opens(list: &[Migration], first: u32, version: u32, crashed: bool) {
    let what = format!("feat numbering from {first} at {version}, crash window {crashed}");
    let (_dir, path, seeded) = file_at(list, version);
    // From `note_file_hashes` on the hashes are kept apart from `note_files`, so a hash
    // with no `note_file_hashes` row stays without one. Re-running `note_file_hashes`
    // would backfill it: the file must land past the migrations it ran, not one short.
    let hashes_owned = version >= first + 4;
    if hashes_owned {
        let conn = Connection::open(&path).expect("open");
        conn.execute_batch("UPDATE note_files SET content_hash = 'h-1'")
            .expect("a hash");
    }
    if crashed && let Some(next) = list.get(version as usize) {
        let conn = Connection::open(&path).expect("open");
        conn.execute_batch(next.sql)
            .expect("the next migration commits");
    }

    let conn = open_and_check(&path, &seeded, &what);
    let cursor = (first > 14).then(|| "tok-1".to_owned());
    assert_eq!(cursors(&conn), (cursor.clone(), cursor), "{what}: cursors");
    if hashes_owned {
        assert!(
            !file_hash_backfilled(&conn),
            "{what}: an old migration ran again"
        );
    }
    reopen_keeps_a_later_cursor(&path, conn, &what);
}

fn file_hash_backfilled(conn: &Connection) -> bool {
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM note_file_hashes WHERE note_id = 'n1')",
        [],
        |row| row.get(0),
    )
    .expect("note_file_hashes")
}

/// A file at an old version that lacks the table of an earlier old migration did not come
/// from an earlier build, whatever its counter says. It is refused and left as found.
#[test]
fn an_old_numbered_file_missing_an_earlier_table_is_refused_untouched() {
    for first in EARLIER_FEAT_FIRSTS {
        let version = first + 4;
        let (_dir, path, _) = file_at(&earlier_feat_list(first), version);
        let conn = Connection::open(&path).expect("open");
        conn.execute_batch("DROP TABLE local_settings")
            .expect("drop the old local_settings");
        drop(conn);
        refused_untouched(&path, version);
    }
}

fn refused_untouched(path: &Path, version: u32) {
    let err = open_data(path)
        .err()
        .expect("a file missing local_settings must not open");
    assert!(
        matches!(&err, StorageError::Migration { what, .. } if what.contains("local_settings")),
        "{err:?}"
    );
    let conn = Connection::open(path).expect("a reader");
    assert_eq!(user_version(&conn).expect("version"), version);
    assert_eq!(
        cursors(&conn),
        (Some("tok-1".to_owned()), Some("tok-1".to_owned()))
    );
    assert!(!has_table(&conn, "local_settings"), "no migration ran");
}

/// iOS and the CLI on main leave `data.db` at 13..19; a desktop build opening it adds the
/// tables main does not have and keeps main's attachments waiting to upload. A file at 13 still
/// owes 14's reset; a later file owes none, so the cursor its device pulled since stays.
#[test]
fn a_file_main_left_at_13_to_19_gains_the_desktop_tables() {
    let list = main_list();
    for version in 13..=19 {
        let cursor = (version > 13).then(|| "tok-1".to_owned());
        let what = format!("main at {version}");
        let (_dir, path, seeded) = file_at(&list, version);
        let mains: &[&str] = match version {
            18.. => &["meta", "note_attachment_uploads"],
            _ => &["meta"],
        };
        assert_eq!(seeded, mains, "main has none of the desktop tables");

        let conn = open_and_check(&path, &seeded, &what);
        let throttles: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM attachment_download_failures",
                [],
                |row| row.get(0),
            )
            .expect("count");
        assert_eq!(
            throttles, 0,
            "{what}: main's retry throttles go with its shape"
        );
        assert_eq!(cursors(&conn), (cursor.clone(), cursor), "{what}");
        reopen_keeps_a_later_cursor(&path, conn, &what);
    }
}

/// A file this numbering wrote is never mistaken for an earlier one, at any version and in
/// the crash window of §A.0, where the next migration has committed and its counter has not.
#[test]
fn a_file_under_this_numbering_is_never_renumbered() {
    for version in 12..latest_version(DATA_MIGRATIONS) {
        for crashed in [false, true] {
            let what = format!("this numbering at {version}, crash window {crashed}");
            let (_dir, path, seeded) = file_at(DATA_MIGRATIONS, version);
            if crashed {
                let conn = Connection::open(&path).expect("open");
                conn.execute_batch(DATA_MIGRATIONS[version as usize].sql)
                    .expect("the next migration commits");
            }

            let conn = open_and_check(&path, &seeded, &what);
            reopen_keeps_a_later_cursor(&path, conn, &what);
        }
    }
}
