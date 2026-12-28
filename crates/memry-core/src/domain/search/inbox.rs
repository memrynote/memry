//! Inbox captures in search (#4320): `fts_inbox`. [`super::search`] queries
//! it as the inbox group.
//!
//! Desktop indexes every capture in `fts_inbox` (`fts-inbox.ts`) and ranks it
//! with `bm25(fts_inbox, 0.0, 3.0, 1.0, 1.0, 0.5)`. This does the same over
//! the `inbox_view` projection: the title, the text content, the voice memo's
//! `transcription` (read from the verbatim payload) and the link's source
//! title. Every live capture is indexed, filed, archived and snoozed ones
//! included, because a capture that left the list is still one the user may
//! look for.
//!
//! The table keeps its own watermark, read the way [`super::maintenance`]
//! reads the others: `inbox_items.synced_at` is this device's apply stamp, and
//! a missing watermark empties the table and fills it from every capture.
//! [`upsert`], [`delete`] and [`clear`] change one row or all of them between
//! passes, as desktop's capture paths do.

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::file_text::{self, FileTextOwner};
use crate::storage::nested_tx;

use super::failed;
use super::maintenance::{Reindexed, join_content, meta_number, meta_raw, meta_set};
use super::watermarks::{CandidateSet, INBOX_TIE_KEY, inbox_candidates_since};

/// `index_meta` key: the `fts_inbox` watermark.
pub const INBOX_WATERMARK_KEY: &str = "watermark.fts_inbox";
/// The `fts_inbox` ranking expression, desktop's weights.
pub const INBOX_RANK: &str = "bm25(fts_inbox, 0.0, 3.0, 1.0, 1.0, 0.5)";

/// Brings `fts_inbox` up to date. `full` empties it first, as does a missing
/// watermark. When `preplanned` is `Some`, uses those O(changed) candidates
/// instead of scanning `inbox_items`.
pub(super) fn reindex(
    data: &Connection,
    index: &Connection,
    full: bool,
    preplanned: Option<&CandidateSet>,
    done: &mut Reindexed,
) -> Result<(), StorageError> {
    let existing = meta_number(index, INBOX_WATERMARK_KEY)?;
    let (from, emptied) = match existing {
        Some(from) if !full => (from, false),
        _ => {
            index
                .execute_batch("DELETE FROM fts_inbox;")
                .map_err(failed)?;
            (0, true)
        }
    };
    let scanned;
    let candidates = match preplanned {
        Some(planned) if !emptied => planned,
        _ => {
            let stored_tie = (!emptied)
                .then(|| meta_raw(index, INBOX_TIE_KEY))
                .transpose()?
                .flatten();
            scanned = inbox_candidates_since(data, from, stored_tie.as_deref(), emptied)?;
            &scanned
        }
    };
    for id in &candidates.ids {
        index_item(data, index, id, !emptied, done)?;
    }
    let next_watermark = candidates.high.max(from);
    if emptied || existing != Some(next_watermark) {
        meta_set(index, INBOX_WATERMARK_KEY, &next_watermark.to_string())?;
    }
    candidates.tie.apply(index, INBOX_TIE_KEY)
}

/// Re-indexes one capture from `data.db` (`insertFtsInboxItem`, `fts-inbox.ts:47-66`):
/// its row is deleted, then written again if the capture is live, in one
/// transaction. The capture shell calls it on capture, edit and transcription, so a
/// capture is findable before the next [`super::reindex`]. Leaves the watermark alone.
pub fn upsert(data: &Connection, index: &Connection, id: &str) -> Result<(), StorageError> {
    let transaction = nested_tx::begin(index).map_err(failed)?;
    index_item(data, &transaction, id, true, &mut Reindexed::default())?;
    transaction.commit().map_err(failed)
}

/// Drops one capture's row (`deleteFtsInboxItem`, `fts-inbox.ts:75-77`).
pub fn delete(index: &Connection, id: &str) -> Result<(), StorageError> {
    delete_by_id(index, id)
}

/// Empties the table (`clearFtsInboxTable`, `fts-inbox.ts:79-81`) and forgets its
/// watermark, so the next [`super::reindex`] refills it from every capture rather
/// than only those changed since.
pub fn clear(index: &Connection) -> Result<(), StorageError> {
    let transaction = nested_tx::begin(index).map_err(failed)?;
    transaction
        .execute_batch("DELETE FROM fts_inbox;")
        .map_err(failed)?;
    transaction
        .execute(
            "DELETE FROM index_meta WHERE key IN (?1, ?2)",
            params![INBOX_WATERMARK_KEY, INBOX_TIE_KEY],
        )
        .map_err(failed)?;
    transaction.commit().map_err(failed)
}

/// Deletes every `fts_inbox` row for `id` by rowid, seeking `c0` via
/// `idx_fts_inbox_content_id` (index migration 0016) instead of scanning `fts_inbox`.
fn delete_by_id(index: &Connection, id: &str) -> Result<(), StorageError> {
    let rowids: Vec<i64> = index
        .prepare_cached("SELECT id FROM fts_inbox_content WHERE c0 = ?1 ORDER BY id")
        .and_then(|mut stmt| {
            stmt.query_map(params![id], |row| row.get(0))?
                .collect::<Result<Vec<_>, _>>()
        })
        .map_err(failed)?;
    if rowids.is_empty() {
        return Ok(());
    }
    let mut del = index
        .prepare_cached("DELETE FROM fts_inbox WHERE rowid = ?1")
        .map_err(failed)?;
    for rowid in rowids {
        del.execute(params![rowid]).map_err(failed)?;
    }
    Ok(())
}

/// Re-indexes one capture: delete first when `indexed` (the table may hold its
/// row), then insert if it is still live. A refill of the emptied table skips the
/// delete.
fn index_item(
    data: &Connection,
    index: &Connection,
    id: &str,
    indexed: bool,
    done: &mut Reindexed,
) -> Result<(), StorageError> {
    if indexed {
        delete_by_id(index, id)?;
    }

    let record = data
        .query_row(
            "SELECT deleted_at, corrupt_reason FROM sync_items
             WHERE item_type = 'inbox' AND item_id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, Option<i64>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()
        .map_err(failed)?;
    match record {
        None | Some((Some(_), _)) => {
            done.inbox_removed += 1;
            return Ok(());
        }
        Some((None, Some(_))) => {
            done.corrupt_skipped += 1;
            return Ok(());
        }
        Some((None, None)) => {}
    }

    // `inbox_view` joins the verbatim payload, so a record whose payload has
    // not been pulled yet has no row here. The fill bumps `synced_at`, so it
    // comes back as a candidate.
    let Some((title, content, transcription, source_title)) = data
        .query_row(
            "SELECT title, content, transcription, source_title FROM inbox_view
             WHERE id = ?1 AND deleted_at IS NULL",
            params![id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .optional()
        .map_err(failed)?
    else {
        return Ok(());
    };
    let owner = FileTextOwner::inbox(id);
    let extracted = if file_text::validate_owner(&owner).is_ok() {
        file_text::extracted_text_for(index, &owner)?
    } else {
        String::new()
    };
    let body = join_content(content.unwrap_or_default(), extracted);
    index
        .execute(
            "INSERT INTO fts_inbox (id, title, content, transcription, source_title)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                id,
                title.unwrap_or_default(),
                body,
                transcription.unwrap_or_default(),
                source_title.unwrap_or_default(),
            ],
        )
        .map_err(failed)?;
    done.inbox_indexed += 1;
    Ok(())
}
