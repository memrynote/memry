//! Inbox reads: the list, archived, snoozed, filing history, duplicates and
//! the few counts the chrome shows (`apps/desktop/src/main/inbox/queries.ts`,
//! `snooze.ts`, `duplicates.ts`, `stats.ts`).
//!
//! Every read skips tombstoned rows (`deleted_at`), which is what desktop's
//! hard delete looks like from here.

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

use super::{InboxItem, RAW_COLUMNS, select_items_raw};

/// `handleList`: unfiled, unarchived and (unless `include_snoozed`) not
/// snoozed, newest first.
pub fn list_active(
    conn: &Connection,
    include_snoozed: bool,
) -> Result<Vec<InboxItem>, StorageError> {
    let snooze = if include_snoozed {
        ""
    } else {
        "AND +i.snoozed_until IS NULL"
    };
    select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE +i.deleted_at IS NULL AND +i.filed_at IS NULL AND +i.archived_at IS NULL {snooze}
              ORDER BY i.created_at DESC, i.id"
        ),
        &[],
    )
}

/// The column `handleList` sorts on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ListSort {
    Created,
    /// `modified_at`, or `created_at` when a capture has none.
    Modified,
    Title,
}

/// One page of `handleList`: its filters, order and window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListPage {
    pub item_type: Option<String>,
    pub include_snoozed: bool,
    pub sort: ListSort,
    pub ascending: bool,
    pub limit: u32,
    pub offset: u32,
}

/// `handleList` (`apps/desktop/src/main/inbox/queries.ts:61-117`): one page of [`list_active`]'s
/// rows, of `page.item_type` when given, in `page.sort` order, and how many rows it pages over.
///
/// Equal sort values keep [`list_active`]'s order (`created_at` newest first, then `id`), as the
/// in-memory stable sort this replaced did; Electron's `ORDER BY` has no tie-break.
///
/// The page's ids come from `inbox_items` alone, so SQLite reads only that page's rows through
/// `inbox_view` and its payload. The unary `+` keeps the planner off the `filed_at` and
/// `archived_at` indexes: without it, it reads every unarchived row through
/// `inbox_items_archived` and sorts them all before the LIMIT, where the default sort instead
/// walks `inbox_items_created` and stops after the page (#7586).
pub fn list_page(
    conn: &Connection,
    page: &ListPage,
) -> Result<(Vec<InboxItem>, i64), StorageError> {
    let (rows, count) = list_page_sql(page);
    let items = select_items_raw(conn, &rows, &[&page.item_type, &page.limit, &page.offset])?;
    let total = conn
        .query_row(&count, [&page.item_type], |row| row.get(0))
        .map_err(failed)?;
    Ok((items, total))
}

/// [`list_page`]'s page select (`?1` type, `?2` limit, `?3` offset) and its count (`?1`).
fn list_page_sql(page: &ListPage) -> (String, String) {
    let snooze = if page.include_snoozed {
        ""
    } else {
        "AND +snoozed_until IS NULL"
    };
    // Electron's `handleList` filters (`apps/desktop/src/main/inbox/queries.ts:65-77`) and this
    // schema's tombstone.
    let matching = format!(
        "+deleted_at IS NULL AND +filed_at IS NULL AND +archived_at IS NULL {snooze}
           AND (?1 IS NULL OR +type = ?1)"
    );
    // `inbox_view`'s rows: a capture whose payload is not valid JSON is not listed.
    let listed =
        format!("{matching} AND EXISTS (SELECT 1 FROM inbox_view v WHERE v.id = inbox_items.id)");
    let direction = if page.ascending { "ASC" } else { "DESC" };
    let order = match page.sort {
        ListSort::Created => format!("created_at {direction}, id"),
        ListSort::Modified => {
            format!("COALESCE(modified_at, created_at, 0) {direction}, created_at DESC, id")
        }
        ListSort::Title => format!("title {direction}, created_at DESC, id"),
    };
    let outer_order = match page.sort {
        ListSort::Created => format!("i.created_at {direction}, i.id"),
        ListSort::Modified => {
            format!("COALESCE(i.modified_at, i.created_at, 0) {direction}, i.created_at DESC, i.id")
        }
        ListSort::Title => format!("i.title {direction}, i.created_at DESC, i.id"),
    };
    (
        format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.id IN (SELECT id FROM inbox_items WHERE {listed}
                              ORDER BY {order} LIMIT ?2 OFFSET ?3)
              ORDER BY {outer_order}"
        ),
        // Electron's count (`apps/desktop/src/main/inbox/queries.ts:98-103`): the filtered
        // `inbox_items` rows, without `inbox_view`'s payload check, whose `json_valid` over every
        // active capture cost 6 ms of the page (#7586). A capture with an invalid payload is
        // counted in `total` and `hasMore` but not listed, as Kaan accepted on #7587.
        format!("SELECT count(*) FROM inbox_items WHERE {matching}"),
    )
}

/// Active captures per type (`handleGetStats().itemsByType`), every known
/// type present, zero included, in the filter menu's order; a type a newer
/// build wrote is appended.
pub fn type_counts(conn: &Connection) -> Result<Vec<(String, i64)>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT type, count(*) FROM inbox_items
              WHERE deleted_at IS NULL AND filed_at IS NULL AND snoozed_until IS NULL
                AND archived_at IS NULL
              GROUP BY type",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })
        .map_err(failed)?;
    let found: Vec<(String, i64)> = rows.collect::<Result<_, _>>().map_err(failed)?;
    let mut counts: Vec<(String, i64)> = super::ITEM_TYPES
        .iter()
        .map(|kind| {
            let count = found.iter().find(|(t, _)| t == kind).map_or(0, |(_, n)| *n);
            ((*kind).to_owned(), count)
        })
        .collect();
    for (kind, count) in found {
        if !super::ITEM_TYPES.contains(&kind.as_str()) {
            counts.push((kind, count));
        }
    }
    Ok(counts)
}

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
pub fn archived_count(conn: &Connection, search: Option<&str>) -> Result<i64, StorageError> {
    let pattern = search.map(|s| format!("%{s}%"));
    conn.query_row(
        "SELECT count(*) FROM inbox_view
          WHERE deleted_at IS NULL AND archived_at IS NOT NULL
            AND (?1 IS NULL OR title LIKE ?1 OR content LIKE ?1)",
        [&pattern],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// `getSnoozedItems`: every snoozed, unfiled capture, soonest first. Past-due
/// ones are included, as on desktop (the scheduler surfaces them).
pub fn snoozed(conn: &Connection) -> Result<Vec<InboxItem>, StorageError> {
    select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.snoozed_until IS NOT NULL AND i.filed_at IS NULL
              ORDER BY i.snoozed_until, i.id"
        ),
        &[],
    )
}

/// `getDueSnoozeItems`: snoozed, unfiled captures whose time has come.
pub fn due_snoozed(conn: &Connection, now_ms: i64) -> Result<Vec<InboxItem>, StorageError> {
    select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.snoozed_until IS NOT NULL
                AND i.snoozed_until <= ?1 AND i.filed_at IS NULL
              ORDER BY i.snoozed_until, i.id"
        ),
        &[&now_ms],
    )
}

/// Whether at least one live snoozed capture is due at `now_ms`.
///
/// Uses `idx_inbox_items_snoozed_due` (migration 0060) on the read pool so the
/// 60s snooze tick avoids taking a write transaction when nothing is due.
pub fn has_due_snoozed(conn: &Connection, now_ms: i64) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (
           SELECT 1
             FROM inbox_items i
             CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
            WHERE i.deleted_at IS NULL
              AND i.filed_at IS NULL
              AND i.snoozed_until IS NOT NULL
              AND i.snoozed_until <= ?1
              AND json_valid(s.payload)
         )",
        params![now_ms],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// Ids of active link captures (snoozed included) whose metadata is still
/// `pending` or `processing`, newest first.
///
/// `INDEXED BY idx_sync_items_inbox_pending` (migration 0060) keeps vault open
/// at O(pending) instead of scanning every inbox item.
pub fn unfetched_link_ids(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT i.id
               FROM sync_items s INDEXED BY idx_sync_items_inbox_pending
               CROSS JOIN inbox_items i ON i.id = s.item_id
              WHERE s.item_type = 'inbox'
                AND s.payload IS NOT NULL
                AND json_valid(s.payload)
                AND json_extract(s.payload, '$.processingStatus') IN ('pending', 'processing')
                AND i.deleted_at IS NULL
                AND i.filed_at IS NULL
                AND i.archived_at IS NULL
                AND i.type = 'link'
                AND i.source_url IS NOT NULL
              ORDER BY i.created_at DESC, i.id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// Ids of active voice captures (snoozed included) whose transcription is still
/// `pending` or `processing`, newest first.
///
/// `INDEXED BY idx_sync_items_inbox_pending_transcription` (migration 0060)
/// keeps `fail_stalled_transcriptions` at O(pending) on vault open.
pub fn unfinished_voice_ids(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT i.id
               FROM sync_items s INDEXED BY idx_sync_items_inbox_pending_transcription
               CROSS JOIN inbox_items i ON i.id = s.item_id
              WHERE s.item_type = 'inbox'
                AND s.payload IS NOT NULL
                AND json_valid(s.payload)
                AND json_extract(s.payload, '$.transcriptionStatus') IN ('pending', 'processing')
                AND i.deleted_at IS NULL
                AND i.filed_at IS NULL
                AND i.archived_at IS NULL
                AND i.type = 'voice'
              ORDER BY i.created_at DESC, i.id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    rows.collect::<Result<Vec<_>, _>>().map_err(failed)
}

/// Active `reminder` captures (the reminder panel's Past source).
pub fn reminder_items(conn: &Connection) -> Result<Vec<InboxItem>, StorageError> {
    select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.type = 'reminder'
                AND i.filed_at IS NULL AND i.archived_at IS NULL
              ORDER BY i.created_at DESC, i.id"
        ),
        &[],
    )
}

/// `handleGetFilingHistory`: filed captures, most recently filed first.
pub fn filing_history(conn: &Connection, limit: i64) -> Result<Vec<InboxItem>, StorageError> {
    select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.filed_at IS NOT NULL AND json_valid(s.payload)
              ORDER BY i.filed_at DESC, i.id
              LIMIT ?1"
        ),
        &[&limit],
    )
}

/// `countReviewableInboxItems`: the review nudge's count and the entry badge.
/// Active captures, minus reminder captures already viewed.
pub fn reviewable_count(conn: &Connection) -> Result<i64, StorageError> {
    let has_corrupt: bool = conn
        .prepare_cached("SELECT EXISTS(SELECT 1 FROM sync_items WHERE corrupt_at IS NOT NULL)")
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    if has_corrupt {
        return conn
            .query_row(
                "SELECT count(*)
                   FROM inbox_items i INDEXED BY idx_inbox_items_active_type
                   CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
                  WHERE i.deleted_at IS NULL AND i.filed_at IS NULL
                    AND i.snoozed_until IS NULL AND i.archived_at IS NULL
                    AND json_valid(s.payload)
                    AND (i.type != 'reminder'
                         OR CASE WHEN json_valid(s.payload)
                                 THEN json_extract(s.payload, '$.viewedAt') END IS NULL)",
                [],
                |row| row.get(0),
            )
            .map_err(failed);
    }
    // `project_inbox` and `projectors::delete` keep `sync_items.deleted_at` and
    // `inbox_items.deleted_at` in lockstep, so `sync_items_live` proves row backing.
    let non_reminders: i64 = conn
        .prepare_cached(
            "SELECT count(*)
               FROM inbox_items i INDEXED BY idx_inbox_items_active_type
              WHERE i.deleted_at IS NULL AND i.filed_at IS NULL
                AND i.snoozed_until IS NULL AND i.archived_at IS NULL
                AND i.type != 'reminder'
                AND EXISTS (
                  SELECT 1 FROM sync_items s INDEXED BY sync_items_live
                   WHERE s.item_type = 'inbox' AND s.item_id = i.id
                     AND s.deleted_at IS NULL AND s.payload IS NOT NULL
                )",
        )
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    let unviewed_reminders: i64 = conn
        .prepare_cached(
            "SELECT count(*)
               FROM inbox_items i INDEXED BY idx_inbox_items_active_type
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.filed_at IS NULL
                AND i.snoozed_until IS NULL AND i.archived_at IS NULL
                AND i.type = 'reminder'
                AND s.payload IS NOT NULL AND json_valid(s.payload)
                AND CASE WHEN json_valid(s.payload)
                         THEN json_extract(s.payload, '$.viewedAt') END IS NULL",
        )
        .and_then(|mut s| s.query_row([], |row| row.get(0)))
        .map_err(failed)?;
    Ok(non_reminders + unviewed_reminders)
}

/// Active captures whose link metadata is still being fetched (the list
/// subtitle's "N fetching").
pub fn fetching_count(conn: &Connection) -> Result<i64, StorageError> {
    conn.prepare_cached(
        "SELECT count(*)
           FROM sync_items s INDEXED BY idx_sync_items_inbox_pending
           CROSS JOIN inbox_items i ON i.id = s.item_id
          WHERE s.item_type = 'inbox'
            AND s.payload IS NOT NULL
            AND json_valid(s.payload)
            AND json_extract(s.payload, '$.processingStatus') IN ('pending', 'processing')
            AND i.deleted_at IS NULL
            AND i.filed_at IS NULL
            AND i.archived_at IS NULL",
    )
    .and_then(|mut s| s.query_row([], |row| row.get(0)))
    .map_err(failed)
}

/// Folders captures were recently filed to, most recent first, deduplicated:
/// the parent of each `folder`- or `note`-filed `filedTo` path (both are a
/// note's `folder/Title.md`), `""` for the vault root.
///
/// Desktop's suggestion fallback reads its local `filing_history` table
/// (`getRecentFilingDestinations`), which never syncs; the filed rows that
/// do sync carry the same destinations.
pub fn recent_folders(conn: &Connection, limit: usize) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT filed_to FROM inbox_items
              WHERE deleted_at IS NULL AND filed_action IN ('folder', 'note') AND filed_to IS NOT NULL
              ORDER BY filed_at DESC",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    let mut folders: Vec<String> = Vec::new();
    for row in rows {
        let path = row.map_err(failed)?;
        let folder = path.rsplit_once('/').map_or("", |(dir, _)| dir).to_owned();
        if !folders.contains(&folder) {
            folders.push(folder);
            if folders.len() == limit {
                break;
            }
        }
    }
    Ok(folders)
}

/// A capture that already holds this URL (`findDuplicateByUrl`): an exact
/// `sourceUrl` match among unfiled, unarchived captures.
pub fn duplicate_by_url(conn: &Connection, url: &str) -> Result<Option<InboxItem>, StorageError> {
    Ok(select_items_raw(
        conn,
        &format!(
            "SELECT {RAW_COLUMNS} FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.source_url = ?1
                AND i.filed_at IS NULL AND i.archived_at IS NULL AND json_valid(s.payload)
              ORDER BY i.created_at, i.id LIMIT 1"
        ),
        &[&url],
    )?
    .into_iter()
    .next())
}

/// Desktop's content fingerprint compares the first 500 characters; comparing
/// the slice directly matches `sha256(head)` without hashing or allocating per
/// candidate row.
fn content_head(content: &str) -> &str {
    let end = content
        .char_indices()
        .nth(CONTENT_HASH_LENGTH)
        .map_or(content.len(), |(idx, _)| idx);
    &content[..end]
}

/// `CONTENT_HASH_LENGTH` in `duplicates.ts`. JavaScript's `slice(0, 500)`
/// counts UTF-16 units; this counts scalar values, which differs only past
/// the 500th unit of text holding astral characters.
const CONTENT_HASH_LENGTH: usize = 500;

/// A text capture with the same opening (`findDuplicateByContent`): only for
/// content of 20 characters or more, among unfiled, unarchived `note` captures.
pub fn duplicate_by_content(
    conn: &Connection,
    content: &str,
) -> Result<Option<InboxItem>, StorageError> {
    if content.encode_utf16().count() < 20 {
        return Ok(None);
    }
    let target = content_head(content);
    let mut statement = conn
        .prepare_cached(
            "SELECT id, content FROM inbox_items
              WHERE deleted_at IS NULL AND type = 'note'
                AND filed_at IS NULL AND archived_at IS NULL
                AND content IS NOT NULL AND content <> ''
              ORDER BY created_at, id",
        )
        .map_err(failed)?;
    let mut rows = statement.query([]).map_err(failed)?;
    while let Some(row) = rows.next().map_err(failed)? {
        let rusqlite::types::ValueRef::Text(bytes) = row.get_ref(1).map_err(failed)? else {
            continue;
        };
        let Ok(text) = std::str::from_utf8(bytes) else {
            continue;
        };
        if content_head(text) == target {
            let id: String = row.get(0).map_err(failed)?;
            if let Some(item) = super::get(conn, &id)? {
                return Ok(Some(item));
            }
        }
    }
    Ok(None)
}

/// Ids of live captures, for callers that re-read after a bulk write.
pub fn exists(conn: &Connection, item_id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT count(*) FROM inbox_items WHERE id = ?1 AND deleted_at IS NULL",
        params![item_id],
        |row| row.get::<_, i64>(0),
    )
    .map(|n| n > 0)
    .map_err(failed)
}

/// Whether `device_id` is the only device that ever wrote the live capture `item_id`: its entry
/// is the one on the capture's clock. Clock entries are never dropped, so once false it stays false.
pub fn written_only_by(
    conn: &Connection,
    item_id: &str,
    device_id: &str,
) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS (
           SELECT 1 FROM sync_items s,
                  json_each(CASE WHEN json_valid(s.payload) THEN s.payload ELSE '{}' END, '$.clock') c
            WHERE s.item_type = 'inbox' AND s.item_id = ?1 AND s.deleted_at IS NULL
            GROUP BY s.item_id
           HAVING count(*) > 0 AND count(*) = sum(c.key = ?2))",
        params![item_id, device_id],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// The voice capture last filed to a vault file (`getFileById`): its transcription and the
/// transcription's status, as desktop stored them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct FiledVoice {
    pub transcription: Option<String>,
    pub status: Option<String>,
}

/// The live voice capture last filed to the vault file at `path`, when one was.
pub fn filed_voice(conn: &Connection, path: &str) -> Result<Option<FiledVoice>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT json_extract(s.payload, '$.transcription'),
                    json_extract(s.payload, '$.transcriptionStatus')
               FROM inbox_items i
               CROSS JOIN sync_items s ON s.item_type = 'inbox' AND s.item_id = i.id
              WHERE i.deleted_at IS NULL AND i.type = 'voice' AND i.filed_to = ?1
                AND json_valid(s.payload)
              ORDER BY i.filed_at DESC LIMIT 1",
        )
        .map_err(failed)?;
    let mut rows = statement
        .query_map(params![path], |row| {
            Ok(FiledVoice {
                transcription: row.get(0)?,
                status: row.get(1)?,
            })
        })
        .map_err(failed)?;
    rows.next().transpose().map_err(failed)
}

#[cfg(test)]
#[path = "queries_tests.rs"]
mod tests;
