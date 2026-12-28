//! Single-item FTS refreshes (`refresh_note_text`, `refresh_note_fts`, `refresh_tasks`)
//! that update one row by its `c0` content-table index without moving watermarks.

use std::collections::BTreeSet;

#[cfg(feature = "markdown")]
use rusqlite::OptionalExtension as _;
use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::domain::file_text::{self, FileTextOwner};
use crate::storage::nested_tx;
use crate::sync::attachments::queue::VaultFiles;

use super::failed;
use super::maintenance::{Reindexed, TaskRow, note_content, task_row};
use super::source::{NoteRow, note_row};

/// Rewrites the `content` of one note's `fts_notes` row after the text read out
/// of its files changed, which moves no `data.db` stamp and so no watermark
/// (Electron's `note.text-extracted`, `search-projector.ts:576-585`). Title,
/// tags and links stay as the last reindex wrote them, and a note the index has
/// no row for is left to the reindex that writes it. `true` when a row changed.
/// A note that is gone or corrupt in `data.db` is an error: the caller named a
/// note the index must not hold.
#[cfg(feature = "markdown")]
pub fn refresh_note_text(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let row = data
        .query_row(
            "SELECT item_type, deleted_at, corrupt_reason FROM sync_items
             WHERE item_id = ?1 AND item_type IN ('note', 'journal')
             ORDER BY item_type LIMIT 1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(failed)?;
    match row {
        None | Some((_, Some(_), _)) => {
            return Err(StorageError::NotFound {
                what: format!("note {id} to refresh its file text"),
            });
        }
        Some((item_type, None, Some(reason))) => {
            return Err(StorageError::Failed {
                what: format!("{item_type}/{id} is corrupt, its file text not refreshed: {reason}"),
            });
        }
        Some((_, None, None)) => {}
    }
    // Seek `c0` via `idx_fts_notes_content_id` (index migration 0016), then update by rowid.
    let rowid: Option<i64> = index
        .prepare_cached("SELECT id FROM fts_notes_content WHERE c0 = ?1 ORDER BY id LIMIT 1")
        .and_then(|mut stmt| stmt.query_row(params![id], |row| row.get(0)).optional())
        .map_err(failed)?;
    let Some(rowid) = rowid else {
        return Ok(false);
    };
    let content = note_content(data, index, files, id, now_ms)?;
    index
        .prepare_cached("UPDATE fts_notes SET content = ?2 WHERE rowid = ?1")
        .and_then(|mut stmt| stmt.execute(params![rowid, content]))
        .map_err(failed)?;
    Ok(true)
}

/// Refreshes one note or journal day's `fts_notes` row in place without
/// moving `index_meta` watermarks, so newly extracted attachment text becomes
/// searchable immediately without waiting for a full vault reindex.
pub fn refresh_note_fts(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    file_text::validate_owner(&FileTextOwner::note(id))?;
    let tx = nested_tx::begin(index).map_err(failed)?;
    // Seek `c0` via `idx_fts_notes_content_id` (index migration 0016); never scan `fts_notes`.
    let mut existing = note_fts_rows(&tx, id)?.into_iter();
    let kept = existing.next();
    for (rowid, _) in existing {
        tx.prepare_cached("DELETE FROM fts_notes WHERE rowid = ?1")
            .and_then(|mut stmt| stmt.execute(params![rowid]))
            .map_err(failed)?;
    }
    match (note_row(data, id)?, kept) {
        (NoteRow::Live { title, tags }, kept) => {
            let content = note_content(data, &tx, files, id, now_ms)?;
            let tags_joined = tags.join(" ");
            match kept {
                Some((_, Some((held_title, held_content, held_tags))))
                    if held_title == title
                        && held_content == content
                        && held_tags == tags_joined =>
                {
                    Ok(0)
                }
                Some((rowid, _)) => tx
                    .prepare_cached(
                        "UPDATE fts_notes SET title = ?2, content = ?3, tags = ?4 WHERE rowid = ?1",
                    )
                    .and_then(|mut stmt| stmt.execute(params![rowid, title, content, tags_joined])),
                None => tx
                    .prepare_cached(
                        "INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, ?4)",
                    )
                    .and_then(|mut stmt| stmt.execute(params![id, title, content, tags_joined])),
            }
        }
        (_, Some((rowid, _))) => tx
            .prepare_cached("DELETE FROM fts_notes WHERE rowid = ?1")
            .and_then(|mut stmt| stmt.execute(params![rowid])),
        (_, None) => Ok(0),
    }
    .map_err(failed)?;
    tx.commit().map_err(failed)
}

type HeldNoteRow = (String, String, String);

fn note_fts_rows(
    index: &Connection,
    id: &str,
) -> Result<Vec<(i64, Option<HeldNoteRow>)>, StorageError> {
    let mut statement = index
        .prepare_cached("SELECT id, c1, c2, c3 FROM fts_notes_content WHERE c0 = ?1 ORDER BY id")
        .map_err(failed)?;
    let rows = statement
        .query_map(params![id], |row| {
            let held = match (row.get(1)?, row.get(2)?, row.get(3)?) {
                (Some(title), Some(content), Some(tags)) => Some((title, content, tags)),
                _ => None,
            };
            Ok((row.get(0)?, held))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// Re-indexes `ids` after a write, as Electron's search projector does on
/// `task.upserted` and `task.deleted` (`search-projector.ts:104-118,587-591`):
/// a live task's row is written, any other task's rows dropped, in one
/// transaction. Leaves the watermark alone, so the next reindex reads them
/// again and writes the same bytes.
pub fn refresh_tasks(
    data: &Connection,
    index: &Connection,
    ids: &[String],
) -> Result<(), StorageError> {
    let wanted: BTreeSet<&str> = ids.iter().map(String::as_str).collect();
    let tx = nested_tx::begin(index).map_err(failed)?;
    let mut done = Reindexed::default();
    for id in wanted {
        let mut rows = task_rows(&tx, id)?.into_iter();
        let kept = rows.next();
        for (rowid, _) in rows {
            tx.execute("DELETE FROM fts_tasks WHERE rowid = ?1", params![rowid])
                .map_err(failed)?;
        }
        match (task_row(data, id, &mut done)?, kept) {
            (Some(row), Some((_, Some(indexed)))) if indexed == row => Ok(0),
            (Some(row), Some((rowid, _))) => tx.execute(
                "UPDATE fts_tasks SET title = ?2, description = ?3, tags = ?4 WHERE rowid = ?1",
                params![rowid, row.title, row.description, row.tags],
            ),
            (Some(row), None) => tx.execute(
                "INSERT INTO fts_tasks (id, title, description, tags) VALUES (?1, ?2, ?3, ?4)",
                params![id, row.title, row.description, row.tags],
            ),
            (None, Some((rowid, _))) => {
                tx.execute("DELETE FROM fts_tasks WHERE rowid = ?1", params![rowid])
            }
            (None, None) => Ok(0),
        }
        .map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

/// The `fts_tasks` rows of one task, lowest rowid first, each with the text it holds
/// (`None` when a column is NULL). `fts_tasks.id` is UNINDEXED, so the lookup reads the
/// FTS5 content table through its id index (index migration 0014) (#3538).
fn task_rows(index: &Connection, id: &str) -> Result<Vec<(i64, Option<TaskRow>)>, StorageError> {
    let mut statement = index
        .prepare_cached("SELECT id, c1, c2, c3 FROM fts_tasks_content WHERE c0 = ?1 ORDER BY id")
        .map_err(failed)?;
    let rows = statement
        .query_map(params![id], |row| {
            let held = match (row.get(1)?, row.get(2)?, row.get(3)?) {
                (Some(title), Some(description), Some(tags)) => Some(TaskRow {
                    title,
                    description,
                    tags,
                }),
                _ => None,
            };
            Ok((row.get(0)?, held))
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
