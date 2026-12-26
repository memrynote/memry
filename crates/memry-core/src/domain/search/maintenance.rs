//! Keeping `index.db` in step with `data.db` (T131, FR-053, data-model §A.5).
//!
//! The query half is [`super`]; this half is everything that writes a row of
//! `fts_notes` or `fts_tasks`, and the watermarks in `index_meta` that let it
//! do so without re-reading the whole vault.
//!
//! ## Incremental maintenance
//!
//! §A.5 gives `index_meta` a per-table watermark "so an incremental reindex is
//! possible and a full rebuild is only needed when the watermark is missing".
//! The watermark is an epoch-millisecond stamp and the columns compared against
//! it are all written by **this device's** clock at apply time — the projection
//! rows' `synced_at`, the update log's `created_at` and `compacted_at`.
//! `sync_items.updated_at` is *not* used: it carries the server's instant for a
//! pulled record, so it is not monotone in local time and a pull of an older
//! record would land below the watermark and never be indexed.
//!
//! The comparison is `>=`, not `>`, and the stored watermark is the largest
//! stamp the pass saw. A row written in the same millisecond the pass read is
//! therefore re-indexed next time rather than missed; re-indexing is a delete
//! and an insert of the same bytes, so the safe direction costs nothing.
//!
//! A missing watermark, or an `index_meta` `data.user_version` that does not
//! match `data.db`, forces a full rebuild: every live row is re-indexed, and
//! the rows of anything else are dropped ([`super::reindex_pass`]). `fts_inbox` is [`super::inbox`]'s, called
//! from here with its own watermark.

use std::collections::BTreeSet;

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::blocks::extract_blocks;
use crate::crdt::update_log::LOCAL_NAMESPACE_PREFIX;
use crate::domain::body_tags;
use crate::domain::file_text::{self, FileTextOwner};
use crate::domain::note_previews;
use crate::domain::wiki_target::WikiNames;
use crate::storage::nested_tx;
use crate::storage::repositories::projectors::{strings, text};
use crate::sync::attachments::queue::VaultFiles;

use super::body_cache::{body_document, body_text, crdt_failed};
use super::failed;
use super::links::{self, LinkChanges};
use super::source::{NoteRow, note_row, read_payload};

/// `index_meta` key: the `data.db` `user_version` the index was built against.
pub const DATA_VERSION_KEY: &str = "data.user_version";
/// `index_meta` key: the `fts_notes` watermark.
pub const NOTES_WATERMARK_KEY: &str = "watermark.fts_notes";
/// `index_meta` key: the `fts_tasks` watermark.
pub const TASKS_WATERMARK_KEY: &str = "watermark.fts_tasks";
/// `index_meta` key: the stamp rules the index was built under. Pulled body
/// updates used to be stamped with the server's `createdAt`, which sat below
/// the epoch-ms watermark, so an install that pulled bodies before the fix
/// holds rows no incremental pass will ever see. A missing or older value
/// forces one full rebuild.
pub const STAMPS_KEY: &str = "stamps.version";
/// The current [`STAMPS_KEY`]. `1`: body updates stamped at apply time. `2`
/// (#4315): the body cache keyed by a version a snapshot moves, so the bodies
/// cached empty under `1` are read again. `3` (#5716): body `#tags` read in
/// every script, so `note_body_tags` gains the ones `2` read as prose.
/// `4` (#6317): rebuild the preview cache for existing vaults.
/// `5`: preserve date-only preview nodes and rebuild oversized projections.
/// `6`: retain bounded link labels without an oversized destination.
pub(super) const STAMPS_VERSION: i64 = 6;

/// What one [`super::reindex`] pass did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Reindexed {
    /// Every row was re-indexed: the watermark was missing or `data.db` moved to
    /// a schema version this index was not built against.
    pub full: bool,
    pub notes_indexed: usize,
    pub notes_removed: usize,
    pub tasks_indexed: usize,
    pub tasks_removed: usize,
    pub inbox_indexed: usize,
    pub inbox_removed: usize,
    /// Rows the apply path had already flagged corrupt. Not an error here.
    pub corrupt_skipped: usize,
    /// The links the pass changed, in rows it committed.
    pub links: LinkChanges,
}

/// Every note or journal whose record, body log or body snapshot moved at or
/// after `from`, and the largest stamp seen.
pub(super) fn note_candidates(
    data: &Connection,
    from: i64,
) -> Result<(BTreeSet<String>, Option<i64>), StorageError> {
    // A `synced_at` this device never wrote is read as "changed" rather than
    // as "older than the watermark": a NULL compares false against every
    // bound, so the null-tolerant reading is the only one that cannot lose a
    // row. It costs a re-index per pass and never a missing note.
    let sql = "
        SELECT id AS doc_id, synced_at AS stamp FROM notes
          WHERE synced_at IS NULL OR synced_at >= ?1
        UNION ALL
        SELECT id, synced_at FROM journal_entries
          WHERE synced_at IS NULL OR synced_at >= ?1
        UNION ALL
        SELECT CASE WHEN doc_id LIKE ?2 THEN substr(doc_id, ?3) ELSE doc_id END, created_at
          FROM yjs_updates WHERE created_at >= ?1
        UNION ALL
        SELECT CASE WHEN doc_id LIKE ?2 THEN substr(doc_id, ?3) ELSE doc_id END, compacted_at
          FROM yjs_snapshots WHERE compacted_at >= ?1";
    let local = format!("{LOCAL_NAMESPACE_PREFIX}%");
    let skip = LOCAL_NAMESPACE_PREFIX.len() as i64 + 1;
    candidates(data, sql, params![from, local, skip])
}

/// Every task whose projection row moved at or after `from`.
pub(super) fn task_candidates(
    data: &Connection,
    from: i64,
) -> Result<(BTreeSet<String>, Option<i64>), StorageError> {
    candidates(
        data,
        "SELECT id AS doc_id, synced_at AS stamp FROM tasks
           WHERE synced_at IS NULL OR synced_at >= ?1",
        params![from],
    )
}

pub(super) fn candidates(
    data: &Connection,
    sql: &str,
    bound: &[&dyn rusqlite::ToSql],
) -> Result<(BTreeSet<String>, Option<i64>), StorageError> {
    let mut statement = data.prepare(sql).map_err(failed)?;
    let rows = statement
        .query_map(bound, |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<i64>>(1)?))
        })
        .map_err(failed)?;
    let mut ids = BTreeSet::new();
    let mut high: Option<i64> = None;
    for row in rows {
        let (id, stamp) = row.map_err(failed)?;
        ids.insert(id);
        high = high.max(stamp);
    }
    Ok((ids, high))
}

/// Re-indexes one note or journal, and notes what that did to its links.
/// `files` reads the note's file while the app has not fed it ([`note_content`]).
pub(super) fn index_note(
    data: &Connection,
    names: &WikiNames,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
    done: &mut Reindexed,
) -> Result<(), StorageError> {
    let before = links::rows(index, id)?;
    #[cfg(feature = "markdown")]
    let refs_before = super::block_refs::usage_rows(index, id)?;
    body_tags::replaced_as_one(data, || {
        index_note_rows(data, names, index, files, id, now_ms, done)
    })?;
    done.links.note(id, &before, &links::rows(index, id)?);
    #[cfg(feature = "markdown")]
    {
        let refs_after = super::block_refs::usage_rows(index, id)?;
        let changed = super::block_refs::usage_targets(names, &refs_before, &refs_after);
        done.links.usage.extend(changed);
    }
    Ok(())
}

/// Inserts the note's row if it still earns one. The caller deleted its old
/// rows by rowid: `id` is UNINDEXED, so a delete by it scans the table
/// ([`super::reindex_pass`]).
fn index_note_rows(
    data: &Connection,
    names: &WikiNames,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
    done: &mut Reindexed,
) -> Result<(), StorageError> {
    // The note's outgoing links go with it. Deleting first means a note that
    // stopped linking somewhere really stops: an insert-only pass would leave
    // a backlink the source no longer makes.
    index
        .execute("DELETE FROM note_links WHERE source_id = ?1", params![id])
        .map_err(failed)?;
    super::pdf_highlights::clear_refs(index, "note", id)?;
    #[cfg(feature = "markdown")]
    super::block_refs::clear(index, id)?;
    body_tags::clear(data, id)?;
    note_previews::clear(data, id)?;

    let (title, tags) = match note_row(data, id)? {
        NoteRow::Absent => {
            done.notes_removed += 1;
            return Ok(());
        }
        NoteRow::Corrupt => {
            done.corrupt_skipped += 1;
            return Ok(());
        }
        // The fill bumps `synced_at`, so it comes back as a candidate.
        NoteRow::NotPulled => return Ok(()),
        NoteRow::Live { title, tags } => (title, tags),
    };
    index
        .execute(
            "INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, ?4)",
            params![
                id,
                title,
                note_content(data, index, files, id, now_ms)?,
                tags.join(" "),
            ],
        )
        .map_err(failed)?;
    index_links(data, names, index, id)?;
    done.notes_indexed += 1;
    Ok(())
}

/// Joins an item's own body text with any extracted attachment text.
pub(super) fn join_content(body: String, extracted: String) -> String {
    match (body.is_empty(), extracted.is_empty()) {
        (_, true) => body,
        (true, false) => extracted,
        (false, false) => format!("{body}\n\n{extracted}"),
    }
}

/// A note's searchable `content`: its body, then the text read out of its files
/// (`extracted_text`). A filed PDF or image has no body, so its content is the
/// text alone, as Electron's `withAttachmentText` and `syncExtractedTextEntry`
/// write it (`search-projector.ts:64-77`).
///
/// The body is the document's text, or the note's file, read through the
/// shell's `files`, while the file fills an empty document the app has not fed
/// yet ([`super::unfed_file`], #7697). With no `files` the file is not read.
fn note_content(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    let body = body_text(data, id, now_ms)?;
    #[cfg(feature = "markdown")]
    let body = match (body.is_empty(), files) {
        (true, Some(files)) => super::unfed_file::unfed_file_text(data, files, id)?.unwrap_or(body),
        _ => body,
    };
    // Only the markdown build reads a note's file.
    #[cfg(not(feature = "markdown"))]
    let _ = files;
    let owner = FileTextOwner::note(id);
    let extracted = if file_text::validate_owner(&owner).is_ok() {
        file_text::extracted_text_for(index, &owner)?
    } else {
        String::new()
    };
    Ok(join_content(body, extracted))
}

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
    // One lookup by the UNINDEXED `id`, then the write by rowid.
    let rowid: Option<i64> = index
        .query_row(
            "SELECT rowid FROM fts_notes WHERE id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    let Some(rowid) = rowid else {
        return Ok(false);
    };
    index
        .execute(
            "UPDATE fts_notes SET content = ?2 WHERE rowid = ?1",
            params![rowid, note_content(data, index, files, id, now_ms)?],
        )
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
    tx.execute("DELETE FROM fts_notes WHERE id = ?1", params![id])
        .map_err(failed)?;
    if let NoteRow::Live { title, tags } = note_row(data, id)? {
        let content = note_content(data, &tx, files, id, now_ms)?;
        tx.execute(
            "INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, ?4)",
            params![id, title, content, tags.join(" ")],
        )
        .map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

/// Projects one note's outgoing wiki links into `note_links` (N800).
///
/// **The table existed and nothing wrote a row into it**, which is why
/// backlinks could not be answered: a query over it would have returned
/// nothing, forever, and looked like a note with no backlinks.
///
/// Journal sources are projected the same way: their body is a document keyed
/// by the record id, and [`index_note`] reaches this for both types.
///
/// The rows themselves are [`super::links::write`]'s.
fn index_links(
    data: &Connection,
    names: &WikiNames,
    index: &Connection,
    id: &str,
) -> Result<(), StorageError> {
    let document = body_document(data, id)?;
    let Some(document) = document else {
        super::pdf_highlights::index_note_payload_refs(data, index, id)?;
        return Ok(());
    };
    let blocks = extract_blocks(&document).map_err(|error| crdt_failed(id, error))?;
    body_tags::write(data, id, &body_tags::extract(&blocks))?;
    note_previews::write(data, id, &note_previews::extract(&blocks))?;
    #[cfg(feature = "markdown")]
    super::block_refs::write(index, id, &blocks)?;
    super::pdf_highlights::index_note_blocks(index, id, &blocks)?;
    #[cfg(feature = "markdown")]
    let embeds = super::embed_links::targets(data, id, &blocks)?;
    #[cfg(not(feature = "markdown"))]
    let embeds = Vec::new();

    super::links::write(names, index, id, &blocks, embeds)
}

/// Re-indexes one task; the caller deleted its old rows. A task has no body
/// document, so `description` is the whole of its second column.
pub(super) fn index_task(
    data: &Connection,
    index: &Connection,
    id: &str,
    done: &mut Reindexed,
) -> Result<(), StorageError> {
    let Some(row) = task_row(data, id, done)? else {
        return Ok(());
    };
    index
        .execute(
            "INSERT INTO fts_tasks (id, title, description, tags) VALUES (?1, ?2, ?3, ?4)",
            params![id, row.title, row.description, row.tags],
        )
        .map_err(failed)?;
    done.tasks_indexed += 1;
    Ok(())
}

/// The `fts_tasks` columns of one task.
#[derive(PartialEq)]
struct TaskRow {
    title: String,
    description: String,
    tags: String,
}

/// The row a live task indexes as; `None` for a task that is gone, deleted,
/// corrupt or has no payload, each counted in `done`.
fn task_row(
    data: &Connection,
    id: &str,
    done: &mut Reindexed,
) -> Result<Option<TaskRow>, StorageError> {
    let row = data
        .query_row(
            "SELECT payload, deleted_at, corrupt_reason FROM sync_items
             WHERE item_type = 'task' AND item_id = ?1",
            params![id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<i64>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .optional()
        .map_err(failed)?;

    let Some((payload, deleted_at, corrupt)) = row else {
        done.tasks_removed += 1;
        return Ok(None);
    };
    if deleted_at.is_some() {
        done.tasks_removed += 1;
        return Ok(None);
    }
    if corrupt.is_some() {
        done.corrupt_skipped += 1;
        return Ok(None);
    }
    let Some(payload) = payload else {
        return Ok(None);
    };

    let view = read_payload("task", id, &payload)?;
    Ok(Some(TaskRow {
        title: text(&view, "title").unwrap_or_default(),
        description: text(&view, "description").unwrap_or_default(),
        tags: strings(&view, "tags").join(" "),
    }))
}

/// Re-indexes `ids` after a write, as Electron's search projector does on
/// `task.upserted` and `task.deleted` (`search-projector.ts:104-118,587-591`):
/// a live task's row is written, any other task's rows dropped, in one
/// transaction. Leaves the watermark alone, so the next reindex reads them
/// again and writes the same bytes.
///
/// Each id's rows are found through [`task_rows`], so a refresh costs the same
/// in a vault of any size. A row is rewritten in place, keeping its rowid: a
/// reindex pass planned before this write replaces that rowid, where a delete
/// and insert would leave it a second row beside the one it writes. A row that
/// already holds the task's text is left alone, so a write that changes no
/// indexed field (a reorder, a status) writes nothing to `index.db`: a 200-task
/// reorder rewrote 200 FTS5 rows per drag (#3538).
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
/// FTS5 content table through its id index (index migration 0014); a lookup through
/// `fts_tasks` itself scans every indexed task (#3538).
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

/// The title `fts_notes` holds for a note or journal day. A journal's title is
/// not projected anywhere, so it is read from the payload like every other field
/// here, and falls back to its calendar date.
fn indexed_title(view: &crate::storage::repositories::schema::Object) -> String {
    text(view, "title")
        .filter(|title| !title.is_empty())
        .or_else(|| text(view, "date"))
        .unwrap_or_default()
}

/// The title [`indexed_title`] gives a live journal day, read from `data.db`;
/// `None` while its payload is not pulled or is recorded corrupt.
pub(super) fn journal_title(data: &Connection, id: &str) -> Result<Option<String>, StorageError> {
    let payload = data
        .query_row(
            "SELECT payload FROM sync_items WHERE item_type = 'journal' AND item_id = ?1
               AND deleted_at IS NULL AND corrupt_reason IS NULL",
            params![id],
            |row| row.get::<_, Option<String>>(0),
        )
        .optional()
        .map_err(failed)?
        .flatten();
    payload
        .map(|payload| read_payload("journal", id, &payload).map(|view| indexed_title(&view)))
        .transpose()
}

pub(super) fn meta_number(index: &Connection, key: &str) -> Result<Option<i64>, StorageError> {
    let raw: Option<Option<String>> = index
        .query_row(
            "SELECT value FROM index_meta WHERE key = ?1",
            params![key],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    match raw.flatten() {
        None => Ok(None),
        // A watermark that will not parse is not read as "start from zero"
        // silently; it is read as missing, which forces the full rebuild that
        // is the documented recovery for a watermark that cannot be trusted.
        Some(value) => Ok(value.parse::<i64>().ok()),
    }
}

pub(super) fn meta_set(index: &Connection, key: &str, value: &str) -> Result<(), StorageError> {
    index
        .execute(
            "INSERT INTO index_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![key, value],
        )
        .map_err(failed)?;
    Ok(())
}
