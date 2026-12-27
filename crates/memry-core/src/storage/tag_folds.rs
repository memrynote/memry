//! Settlement of non-ASCII tag folds for migration 0061's companion tag tables.
//!
//! SQLite triggers maintain `note_tag_index`, `task_tags`, and
//! `inbox_item_tags_folded` with pure SQL (`lower(tag)` for ASCII, where
//! `length(tag) = octet_length(tag)` is 100% identical to
//! [`crate::domain::tags::fold`]). Non-ASCII tags are appended to
//! `tag_folds_owed` by the trigger; Rust writers settle them immediately in the
//! same transaction via [`settle_one`], and [`settle`] settles any remaining
//! rows on database open (from migration backfill or an older build's writes).

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::tags;
use crate::storage::migrations::{self, DATA_MIGRATIONS, INDEX_MIGRATIONS};
use crate::storage::nested_tx;

pub(crate) const SOURCE_NOTE: &str = "note";
pub(crate) const SOURCE_BODY: &str = "body";
pub(crate) const SOURCE_TASK: &str = "task";
pub(crate) const SOURCE_INBOX: &str = "inbox";

/// Whether any non-ASCII tag still awaits Unicode folding. O(1) when empty.
pub(crate) fn has_owed(conn: &Connection) -> Result<bool, StorageError> {
    conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM tag_folds_owed)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)
}

/// Whether any tag carries leading or trailing whitespace (`tag != tag.trim()`),
/// where `tags::tag_key` differs from `tags::fold`. O(1) when empty.
pub(crate) fn has_padded(conn: &Connection) -> Result<bool, StorageError> {
    conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM tag_padded_rows)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)
}

/// Settles one non-ASCII tag in the caller's connection/transaction.
/// No-op for ASCII tags (already folded identically by the SQLite trigger).
pub(crate) fn settle_one(
    conn: &Connection,
    source: &str,
    owner_id: &str,
    tag: &str,
) -> Result<(), StorageError> {
    if tag.is_ascii() {
        return Ok(());
    }
    rewrite_one(conn, source, owner_id, tag)?;
    conn.prepare_cached(
        "DELETE FROM tag_folds_owed
          WHERE source = ?1 AND owner_id = ?2 AND tag COLLATE BINARY = ?3",
    )
    .and_then(|mut s| s.execute(params![source, owner_id, tag]))
    .map_err(failed)?;
    Ok(())
}

/// Settles every row currently queued in `tag_folds_owed`, in one transaction.
/// Runs during [`migrations::run_data`]; O(1) no-op on already-settled vaults.
pub(crate) fn settle(conn: &Connection) -> Result<usize, StorageError> {
    let newer = migrations::user_version(conn)? > migrations::latest_version(DATA_MIGRATIONS);
    if newer || !has_owed(conn)? {
        return Ok(0);
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let owed: Vec<(String, String, String)> = {
        let mut stmt = tx
            .prepare_cached("SELECT DISTINCT source, owner_id, tag FROM tag_folds_owed")
            .map_err(failed)?;
        let mapped = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(failed)?;
        mapped.collect::<Result<_, _>>().map_err(failed)?
    };
    for (source, owner_id, tag) in &owed {
        rewrite_one(&tx, source, owner_id, tag)?;
    }
    tx.execute("DELETE FROM tag_folds_owed", [])
        .map_err(failed)?;
    tx.commit().map_err(failed)?;
    Ok(owed.len())
}

fn rewrite_one(
    conn: &Connection,
    source: &str,
    owner_id: &str,
    tag: &str,
) -> Result<(), StorageError> {
    let folded = tags::fold(tag);
    let update_sql = match source {
        SOURCE_NOTE => {
            "UPDATE note_tag_index SET tag_folded = ?1
              WHERE note_id = ?2 AND source = 0 AND tag COLLATE BINARY = ?3 AND tag_folded <> ?1"
        }
        SOURCE_BODY => {
            "UPDATE note_tag_index SET tag_folded = ?1
              WHERE note_id = ?2 AND source = 1 AND tag COLLATE BINARY = ?3 AND tag_folded <> ?1"
        }
        SOURCE_TASK => {
            "UPDATE task_tags SET tag_folded = ?1
              WHERE task_id = ?2 AND tag COLLATE BINARY = ?3 AND tag_folded <> ?1"
        }
        SOURCE_INBOX => {
            "UPDATE inbox_item_tags_folded SET tag_folded = ?1
              WHERE item_id = ?2 AND tag COLLATE BINARY = ?3 AND tag_folded <> ?1"
        }
        _ => return Ok(()),
    };
    conn.prepare_cached(update_sql)
        .and_then(|mut s| s.execute(params![folded, owner_id, tag]))
        .map_err(failed)?;
    // SQLite's `trim()` only strips ASCII whitespace; record Unicode-padded
    // tags (e.g. NBSP) while settling non-ASCII rows if the row is still live.
    if tag.trim() != tag {
        let exists_sql = match source {
            SOURCE_NOTE => {
                "SELECT EXISTS(SELECT 1 FROM note_tag_index
                  WHERE note_id = ?1 AND source = 0 AND tag COLLATE BINARY = ?2)"
            }
            SOURCE_BODY => {
                "SELECT EXISTS(SELECT 1 FROM note_tag_index
                  WHERE note_id = ?1 AND source = 1 AND tag COLLATE BINARY = ?2)"
            }
            SOURCE_TASK => {
                "SELECT EXISTS(SELECT 1 FROM task_tags
                  WHERE task_id = ?1 AND tag COLLATE BINARY = ?2)"
            }
            SOURCE_INBOX => {
                "SELECT EXISTS(SELECT 1 FROM inbox_item_tags_folded
                  WHERE item_id = ?1 AND tag COLLATE BINARY = ?2)"
            }
            _ => return Ok(()),
        };
        let live: bool = conn
            .prepare_cached(exists_sql)
            .and_then(|mut s| s.query_row(params![owner_id, tag], |row| row.get(0)))
            .map_err(failed)?;
        if live {
            conn.prepare_cached(
                "DELETE FROM tag_padded_rows WHERE source = ?1 AND owner_id = ?2 AND tag = ?3",
            )
            .and_then(|mut s| s.execute(params![source, owner_id, tag]))
            .map_err(failed)?;
            conn.prepare_cached(
                "INSERT INTO tag_padded_rows (source, owner_id, tag) VALUES (?1, ?2, ?3)",
            )
            .and_then(|mut s| s.execute(params![source, owner_id, tag]))
            .map_err(failed)?;
        }
    }
    Ok(())
}

/// Whether any `index.db` `note_stats.header_tags` row still awaits exact
/// Unicode `tags::tag_key` settlement in `note_header_tags`. O(1) when empty.
pub(crate) fn has_index_header_owed(conn: &Connection) -> Result<bool, StorageError> {
    conn.prepare_cached("SELECT EXISTS(SELECT 1 FROM index_header_tag_folds_owed)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)
}

/// Settles every row queued in `index_header_tag_folds_owed`, in one
/// transaction. Runs on `index.db` open; O(1) no-op on ASCII-only or
/// already-settled vaults.
pub(crate) fn settle_index_header_tags(conn: &Connection) -> Result<usize, StorageError> {
    let latest = migrations::latest_version(INDEX_MIGRATIONS);
    if migrations::user_version(conn)? != latest || !has_index_header_owed(conn)? {
        return Ok(0);
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let owed: Vec<(String, String, bool)> = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT s.note_id, s.header_tags, s.date IS NULL
                   FROM index_header_tag_folds_owed o
                   JOIN note_stats s ON s.note_id = o.note_id",
            )
            .map_err(failed)?;
        let mapped = stmt
            .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
            .map_err(failed)?;
        mapped.collect::<Result<_, _>>().map_err(failed)?
    };
    {
        let mut del = tx
            .prepare_cached("DELETE FROM note_header_tags WHERE note_id = ?1")
            .map_err(failed)?;
        let mut ins = tx
            .prepare_cached(
                "INSERT OR IGNORE INTO note_header_tags (tag_folded, note_id, pos, undated)
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .map_err(failed)?;
        for (note_id, raw_tags, undated) in &owed {
            del.execute(params![note_id]).map_err(failed)?;
            if let Ok(parsed) = serde_json::from_str::<Vec<String>>(raw_tags) {
                let undated_i = i64::from(*undated);
                for (pos, raw) in parsed.iter().enumerate() {
                    let folded = tags::tag_key(raw);
                    ins.execute(params![folded, note_id, pos as i64, undated_i])
                        .map_err(failed)?;
                }
            }
        }
    }
    tx.execute("DELETE FROM index_header_tag_folds_owed", [])
        .map_err(failed)?;
    tx.commit().map_err(failed)?;
    Ok(owed.len())
}

/// Settles `note_header_tags` in the caller's transaction for notes written via
/// `note_stats::write` that carry any non-ASCII header tag.
#[cfg(feature = "markdown")]
pub(crate) fn settle_index_header_tags_for(
    conn: &Connection,
    notes: &[(&str, &[String], bool)],
) -> Result<(), StorageError> {
    if notes.is_empty() {
        return Ok(());
    }
    let mut del_tags = conn
        .prepare_cached("DELETE FROM note_header_tags WHERE note_id = ?1")
        .map_err(failed)?;
    let mut ins = conn
        .prepare_cached(
            "INSERT OR IGNORE INTO note_header_tags (tag_folded, note_id, pos, undated)
             VALUES (?1, ?2, ?3, ?4)",
        )
        .map_err(failed)?;
    let mut del_owed = conn
        .prepare_cached("DELETE FROM index_header_tag_folds_owed WHERE note_id = ?1")
        .map_err(failed)?;
    for &(note_id, header_tags, undated) in notes {
        del_tags.execute(params![note_id]).map_err(failed)?;
        let undated_i = i64::from(undated);
        for (pos, raw) in header_tags.iter().enumerate() {
            let folded = tags::tag_key(raw);
            ins.execute(params![folded, note_id, pos as i64, undated_i])
                .map_err(failed)?;
        }
        del_owed.execute(params![note_id]).map_err(failed)?;
    }
    Ok(())
}
