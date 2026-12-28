//! Archived inbox queries (`handleListArchived`): paged fetch and count.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

use super::{InboxItem, RAW_COLUMNS, select_items_raw};

/// Archived rows, most recently archived first, with desktop's `LIKE %search%`
/// over title and content; a blank `search` matches every row.
pub fn archived(
    conn: &Connection,
    search: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Vec<InboxItem>, StorageError> {
    let search = search.map(str::trim).filter(|s| !s.is_empty());
    archived_matching(conn, search, limit, offset)
}

/// `handleListArchived`'s page: `search` goes into `'%' + search + '%'` as
/// given, untrimmed, as desktop's does; `None` matches every archived row.
pub fn archived_matching(
    conn: &Connection,
    search: Option<&str>,
    limit: i64,
    offset: i64,
) -> Result<Vec<InboxItem>, StorageError> {
    let pattern = search.map(|s| format!("%{s}%"));
    select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.id IN (
                SELECT a.id FROM inbox_items a
                 WHERE a.deleted_at IS NULL AND a.archived_at IS NOT NULL
                   AND (?1 IS NULL OR a.title LIKE ?1 OR a.content LIKE ?1)
                   AND EXISTS (SELECT 1 FROM inbox_view v WHERE v.id = a.id)
                 ORDER BY a.archived_at DESC, a.id
                 LIMIT ?2 OFFSET ?3
              )
              ORDER BY i.archived_at DESC, i.id"
        ),
        &[&pattern, &limit, &offset],
    )
}

/// `handleListArchived`'s `count(*)`: the rows [`archived_matching`] pages over.
///
/// Mirrors `reviewable_count`: when no `sync_items` row is flagged corrupt,
/// `sync_items_live` proves row backing without scanning and parsing every
/// archived payload via `json_valid(s.payload)`.
pub fn archived_count(conn: &Connection, search: Option<&str>) -> Result<i64, StorageError> {
    let pattern = search.map(|s| format!("%{s}%"));
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    if has_corrupt {
        return conn
            .query_row(
                "SELECT count(*) FROM inbox_view
                  WHERE deleted_at IS NULL AND archived_at IS NOT NULL
                    AND (?1 IS NULL OR title LIKE ?1 OR content LIKE ?1)",
                [&pattern],
                |row| row.get(0),
            )
            .map_err(failed);
    }
    conn.prepare_cached(
        "SELECT count(*) FROM inbox_items i INDEXED BY inbox_items_archived
          WHERE i.deleted_at IS NULL AND i.archived_at IS NOT NULL
            AND (?1 IS NULL OR i.title LIKE ?1 OR i.content LIKE ?1)
            AND EXISTS (
              SELECT 1 FROM sync_items s INDEXED BY sync_items_live
               WHERE s.item_type = 'inbox' AND s.item_id = i.id
                 AND s.deleted_at IS NULL AND s.payload IS NOT NULL
            )",
    )
    .and_then(|mut stmt| stmt.query_row([&pattern], |row| row.get(0)))
    .map_err(failed)
}
