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

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::blocks::extract_blocks;
use crate::domain::body_tags;
use crate::domain::file_text::{self, FileTextOwner};
use crate::domain::note_previews;
use crate::domain::wiki_target::WikiNames;
use crate::storage::repositories::projectors::{strings, text};
use crate::sync::attachments::queue::VaultFiles;

use super::body_cache::{ReplayedDoc, body_document, body_text, body_text_and_doc, crdt_failed};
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

/// Re-indexes one note or journal, and notes what that did to its links.
/// `names` is `Some` for full/bulk passes (reusing the full-vault map) and `None`
/// for small incremental passes, which load only the note's link targets via
/// [`WikiNames::load_for`]. `files` reads the note's file while the app has not
/// fed it ([`note_content`]).
pub(super) fn index_note(
    data: &Connection,
    names: Option<&WikiNames>,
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
        if refs_before != refs_after {
            let owned;
            let resolved = match names {
                Some(names) => names,
                None => {
                    let targets: Vec<&str> = refs_before
                        .symmetric_difference(&refs_after)
                        .filter_map(|(portal, to, ..)| (!*portal).then_some(to.as_str()))
                        .collect();
                    owned = WikiNames::load_for(data, targets)?;
                    &owned
                }
            };
            let changed = super::block_refs::usage_targets(resolved, &refs_before, &refs_after);
            done.links.usage.extend(changed);
        }
    }
    Ok(())
}

/// Inserts the note's row if it still earns one. The caller deleted its old
/// rows by rowid: `id` is UNINDEXED, so a delete by it scans the table
/// ([`super::reindex_pass`]).
fn index_note_rows(
    data: &Connection,
    names: Option<&WikiNames>,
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
        .prepare_cached("DELETE FROM note_links WHERE source_id = ?1")
        .and_then(|mut stmt| stmt.execute(params![id]))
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
    let (content, doc) = note_content_and_doc(data, index, files, id, now_ms)?;
    index
        .prepare_cached("INSERT INTO fts_notes (id, title, content, tags) VALUES (?1, ?2, ?3, ?4)")
        .and_then(|mut stmt| stmt.execute(params![id, title, content, tags.join(" ")]))
        .map_err(failed)?;
    index_links(data, names, index, id, doc)?;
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
pub(super) fn note_content(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    let body = body_text(data, id, now_ms)?;
    finish_note_content(data, index, files, id, body)
}

fn note_content_and_doc(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    now_ms: i64,
) -> Result<(String, ReplayedDoc), StorageError> {
    let (body, doc) = body_text_and_doc(data, id, now_ms)?;
    let content = finish_note_content(data, index, files, id, body)?;
    Ok((content, doc))
}

fn finish_note_content(
    data: &Connection,
    index: &Connection,
    files: Option<&dyn VaultFiles>,
    id: &str,
    body: String,
) -> Result<String, StorageError> {
    #[cfg(feature = "markdown")]
    let body = match (body.is_empty(), files) {
        (true, Some(files)) => super::unfed_file::unfed_file_text(data, files, id)?.unwrap_or(body),
        _ => body,
    };
    // Only the markdown build reads a note's file.
    #[cfg(not(feature = "markdown"))]
    let _ = (data, files);
    let owner = FileTextOwner::note(id);
    let extracted = if file_text::validate_owner(&owner).is_ok() {
        file_text::extracted_text_for(index, &owner)?
    } else {
        String::new()
    };
    Ok(join_content(body, extracted))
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
/// The rows themselves are [`super::links::write_targets`]'s.
fn index_links(
    data: &Connection,
    names: Option<&WikiNames>,
    index: &Connection,
    id: &str,
    cached_doc: ReplayedDoc,
) -> Result<(), StorageError> {
    let document = match cached_doc {
        Some(doc) => doc,
        None => body_document(data, id)?,
    };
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

    let targets = super::links::extract_targets(&blocks, embeds);
    if targets.is_empty() {
        return Ok(());
    }
    let owned;
    let resolved = match names {
        Some(names) => names,
        None => {
            owned = WikiNames::load_for(data, targets.iter().map(String::as_str))?;
            &owned
        }
    };
    super::links::write_targets(resolved, index, id, &targets)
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
pub(super) struct TaskRow {
    pub(super) title: String,
    pub(super) description: String,
    pub(super) tags: String,
}

/// The row a live task indexes as; `None` for a task that is gone, deleted,
/// corrupt or has no payload, each counted in `done`.
pub(super) fn task_row(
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

pub(super) fn meta_raw(index: &Connection, key: &str) -> Result<Option<String>, StorageError> {
    index
        .prepare_cached("SELECT value FROM index_meta WHERE key = ?1")
        .and_then(|mut stmt| {
            stmt.query_row(params![key], |row| row.get::<_, Option<String>>(0))
                .optional()
        })
        .map(Option::flatten)
        .map_err(failed)
}

pub(super) fn meta_number(index: &Connection, key: &str) -> Result<Option<i64>, StorageError> {
    match meta_raw(index, key)? {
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
