//! Repairs search tables whose FTS5 index is damaged while `index.db` is open.
//!
//! The open-time `quick_check` (`storage::index_db`) runs FTS5's own check too, and sets the
//! whole file aside when it fails, embedding state included. Damage that appears after the
//! open, such as garbage in a shadow table like `fts_notes_data`, fails every search and
//! reindex with `SQLITE_CORRUPT_VTAB` until the next launch. Desktop's answer
//! (`apps/desktop/src/main/database/fts-rebuild.ts:28-60`, `vault/index.ts:340-410`): once a
//! pass fails on corruption, FTS5's `integrity-check` names the damaged tables and they are
//! rebuilt. [`repair`] drops and recreates only those, with the indexes on their content
//! table (`fts_tasks`' id index from migration 0014, and `fts_notes`'/`fts_inbox`'s from
//! migration 0016), and clears their watermarks,
//! `data.user_version` and the resume point, so the next pass is a full one that refills
//! every search table from `data.db`. The rest of `index.db` (links, properties, embedding
//! state) is left alone.

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::storage::guard::is_damage;
use crate::storage::nested_tx;

use super::watermarks::{INBOX_TIE_KEY, NOTES_TIE_KEY, TASKS_TIE_KEY};
use super::{
    DATA_VERSION_KEY, INBOX_WATERMARK_KEY, NOTES_WATERMARK_KEY, RESUME_KEY, TASKS_WATERMARK_KEY,
    failed,
};

/// The search tables, their `index_meta` watermark, and their boundary tie key.
const TABLES: [(&str, &str, &str); 3] = [
    ("fts_notes", NOTES_WATERMARK_KEY, NOTES_TIE_KEY),
    ("fts_tasks", TASKS_WATERMARK_KEY, TASKS_TIE_KEY),
    ("fts_inbox", INBOX_WATERMARK_KEY, INBOX_TIE_KEY),
];

/// Whether a failed search or reindex may come from a damaged search table, and so is worth
/// [`repair`]'s check. [`StorageError::is_corrupt`] reads SQLite's generic text, while FTS5
/// reports its `SQLITE_CORRUPT_VTAB` with text of its own ("fts5: corrupt structure record
/// ...", "fts5: corruption found reading blob ..."). Text only buys the check; the rebuild
/// is decided by the check's error code.
pub fn suspects_damage(error: &StorageError) -> bool {
    const FTS5_SIGNALS: [&str; 2] = ["fts5: corrupt", "malformed inverted index"];
    match error {
        StorageError::Failed { what }
            if FTS5_SIGNALS.iter().any(|signal| what.contains(signal)) =>
        {
            true
        }
        _ => error.is_corrupt(),
    }
}

/// Runs FTS5's `integrity-check` over each search table, then drops and recreates the ones
/// it finds damaged, in one transaction on the `index.db` writer. Gives the rebuilt tables;
/// none when every table checks clean, and the index is then untouched.
///
/// Only `SQLITE_CORRUPT*` is a verdict. A lock, a busy writer or any other failure of the
/// check is returned as an error and rebuilds nothing (desktop #1585, `fts-rebuild.ts:24-38`).
pub fn repair(index: &Connection) -> Result<Vec<&'static str>, StorageError> {
    let transaction = nested_tx::begin(index).map_err(failed)?;
    let mut rebuilt = Vec::new();
    for (table, watermark, tie_key) in TABLES {
        match transaction.execute(
            &format!("INSERT INTO {table}({table}) VALUES('integrity-check')"),
            [],
        ) {
            Ok(_) => continue,
            Err(error) if is_damage(&error) => {}
            Err(error) => return Err(failed(error)),
        }
        let create = transaction
            .query_row(
                "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?1",
                params![table],
                |row| row.get::<_, String>(0),
            )
            .optional()
            .map_err(failed)?
            .ok_or_else(|| StorageError::Failed {
                what: format!("{table} has no schema row to recreate it from"),
            })?;
        // `DROP TABLE` drops the indexes on the FTS5 shadow tables with them.
        let indexes: Vec<String> = transaction
            .prepare(
                "SELECT sql FROM sqlite_master
                 WHERE type = 'index' AND tbl_name = ?1 || '_content' AND sql IS NOT NULL",
            )
            .and_then(|mut rows| rows.query_map(params![table], |row| row.get(0))?.collect())
            .map_err(failed)?;
        let mut rebuild = format!("DROP TABLE {table}; {create};");
        for index in indexes {
            rebuild.push_str(&format!(" {index};"));
        }
        transaction.execute_batch(&rebuild).map_err(failed)?;
        transaction
            .execute(
                "DELETE FROM index_meta WHERE key IN (?1, ?2, ?3, ?4)",
                params![watermark, tie_key, DATA_VERSION_KEY, RESUME_KEY],
            )
            .map_err(failed)?;
        rebuilt.push(table);
    }
    transaction.commit().map_err(failed)?;
    Ok(rebuilt)
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use rusqlite::Connection;

    use super::*;
    use crate::api::search::Search;
    use crate::storage::Db;
    use crate::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
    use crate::storage::repositories::sync_items::{self, InboundRecord};

    const NOW: i64 = 1_700_000_000_000;

    fn add_note(data: &Db, n: usize) {
        data.call_blocking(|conn| {
            let record = InboundRecord {
                item_type: "note".to_owned(),
                item_id: format!("note-{n}"),
                payload_json: format!(r#"{{"title":"Alpha {n}"}}"#),
                server_cursor: Some(1),
                signer_device_id: Some("device-a".to_owned()),
                updated_at: NOW,
                deleted_at: None,
            };
            sync_items::apply_remote(conn, &record, NOW)
        })
        .expect("apply a note");
    }

    /// Garbage in every block of `fts_notes_data`, the FTS5 index (structure record included).
    fn damage_notes(index: &Connection) {
        index
            .execute_batch("UPDATE fts_notes_data SET block = x'ffffffffffffffffffffffffffffffff';")
            .expect("damage fts_notes_data");
    }

    fn count(index: &Connection, sql: &str) -> i64 {
        index
            .query_row(sql, [], |row| row.get(0))
            .expect("count rows")
    }

    #[test]
    fn a_reindex_over_a_damaged_fts_notes_rebuilds_it_and_search_finds_every_note() {
        let dir = tempfile::Builder::new()
            .prefix("fts-repair")
            .tempdir()
            .expect("tempdir");
        let directory = dir.path().to_str().expect("utf-8 path");
        let data = Db::open_in_memory().expect("data.db");
        data.call_blocking(|conn| migrations::run(conn, DATA_MIGRATIONS).map(drop))
            .expect("data migrations");
        for n in 0..5 {
            add_note(&data, n);
        }
        let search =
            Search::over(data.clone(), Default::default(), directory, None).expect("open search");
        search.reindex().expect("first reindex");
        // Damaged while the vault is open: the open-time check, which runs FTS5's own check
        // too, only sees it at the next open.
        damage_notes(&Connection::open(dir.path().join("index.db")).expect("second connection"));
        let error = search
            .search("alpha".to_owned(), None, 50)
            .expect_err("search over the damaged table");
        assert!(suspects_damage(&error), "{error:?}");

        add_note(&data, 5);
        let summary = search.reindex().expect("the pass repairs and retries");
        assert!(summary.full, "the retried pass is a full one");
        assert_eq!(summary.notes_indexed, 6);
        let found = search
            .search("alpha".to_owned(), None, 50)
            .expect("search after the repair");
        assert_eq!(found.notes.len(), 6, "{:?}", found.notes);
    }

    fn index_with_rows() -> Connection {
        let mut index = Connection::open_in_memory().expect("index.db");
        migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrations");
        index
            .execute_batch(
                "INSERT INTO fts_notes (id, title, content, tags) VALUES ('n', 'Alpha', '', '');
                 INSERT INTO fts_tasks (id, title, description, tags) VALUES ('t', 'Beta', '', '');
                 INSERT INTO note_links (source_id, target_id, target_title) VALUES ('n', 'm', 'M');
                 INSERT INTO index_meta (key, value) VALUES
                   ('watermark.fts_notes', '1'), ('watermark.fts_tasks', '1'),
                   ('data.user_version', '51');",
            )
            .expect("seed index.db");
        index
    }

    #[test]
    fn only_the_damaged_table_is_recreated() {
        let index = index_with_rows();
        damage_notes(&index);

        assert_eq!(repair(&index).expect("repair"), ["fts_notes"]);
        assert_eq!(count(&index, "SELECT count(*) FROM fts_notes"), 0);
        assert_eq!(count(&index, "SELECT count(*) FROM fts_tasks"), 1);
        assert_eq!(count(&index, "SELECT count(*) FROM note_links"), 1);
        let meta: Vec<String> = index
            .prepare("SELECT key FROM index_meta ORDER BY key")
            .and_then(|mut rows| rows.query_map([], |row| row.get(0))?.collect())
            .expect("index_meta");
        assert_eq!(meta, ["watermark.fts_tasks"]);
        assert!(repair(&index).expect("a second check").is_empty());
    }

    #[test]
    fn a_rebuilt_fts_tasks_keeps_its_id_index() {
        let index = index_with_rows();
        index
            .execute_batch("UPDATE fts_tasks_data SET block = x'ffffffffffffffffffffffffffffffff';")
            .expect("damage fts_tasks_data");

        assert_eq!(repair(&index).expect("repair"), ["fts_tasks"]);
        assert_eq!(
            count(
                &index,
                "SELECT count(*) FROM sqlite_master
                 WHERE type = 'index' AND name = 'idx_fts_tasks_content_id'",
            ),
            1
        );
    }

    #[test]
    fn rebuilt_fts_notes_and_fts_inbox_keep_their_id_indexes() {
        let index = index_with_rows();
        index
            .execute_batch(
                "INSERT INTO fts_inbox (id, title, content, transcription, source_title)
                   VALUES ('i1', 'Cap', '', '', '');
                 UPDATE fts_notes_data SET block = x'ffffffffffffffffffffffffffffffff';
                 UPDATE fts_inbox_data SET block = x'ffffffffffffffffffffffffffffffff';",
            )
            .expect("damage fts_notes and fts_inbox");

        assert_eq!(repair(&index).expect("repair"), ["fts_notes", "fts_inbox"]);
        for name in ["idx_fts_notes_content_id", "idx_fts_inbox_content_id"] {
            assert_eq!(
                count(
                    &index,
                    &format!(
                        "SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = '{name}'"
                    ),
                ),
                1,
                "{name} recreated after repair"
            );
        }
    }

    #[test]
    fn a_locked_index_is_no_verdict_and_rebuilds_nothing() {
        let dir = tempfile::Builder::new()
            .prefix("fts-repair-lock")
            .tempdir()
            .expect("tempdir");
        let path = dir.path().join("index.db");
        let mut index = Connection::open(&path).expect("index.db");
        migrations::run(&mut index, INDEX_MIGRATIONS).expect("index migrations");
        // rusqlite waits 5 s on a lock by default; the lock is the point here.
        index.busy_timeout(Duration::ZERO).expect("no busy wait");
        index
            .execute_batch(
                "INSERT INTO fts_notes (id, title, content, tags) VALUES ('n', 'Alpha', '', '');",
            )
            .expect("seed");
        let holder = Connection::open(&path).expect("second connection");
        let held = nested_tx::begin(&holder).expect("hold the write lock");

        let error = repair(&index).expect_err("the check cannot take the lock");
        assert!(!error.is_corrupt(), "{error:?}");
        drop(held);
        assert_eq!(count(&index, "SELECT count(*) FROM fts_notes"), 1);
    }
}
