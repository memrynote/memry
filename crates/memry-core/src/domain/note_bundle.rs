//! Single-pass note read bundle and resident-backed body reads.
//!
//! Opening or reloading a note on iOS previously ran separate FFI calls for
//! `read`, `file`, `blocks`, `table` (x T), `comments`, `metadata`,
//! `attachment_for_block` (x A), and `task` (x K), replaying the note's entire
//! Yjs CRDT update log from SQLite on every body call.
//!
//! [`open`] runs inside one consistent read snapshot, resolves the Yjs
//! `Document` at most once (reusing [`crate::crdt::resident::read_document`]
//! when the durable log matches), and extracts every view of that document in
//! one crossing.

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::crdt::blocks::{
    Block, InlineRun, TableContent, extract_block, extract_blocks, extract_table,
};
use crate::crdt::comments::{ReviewComment, extract_comments};
use crate::crdt::errors::CrdtError;
use crate::crdt::resident;
use crate::crdt::text_extract::extract_text;
use crate::domain::attachments::{self, BlockAttachment};
use crate::domain::note_file::{self, NoteFile};
use crate::domain::note_meta::{self, NoteMetadata};
use crate::domain::reads::{
    self, NoteBody, NoteDetail, NoteSummary, TaskCard, document_exists, read_summary,
};
use crate::storage::nested_tx;

/// Everything a note screen needs to render one note, read in one snapshot and
/// at most one CRDT log replay.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct NoteReadBundle {
    pub detail: NoteDetail,
    pub file: Option<NoteFile>,
    pub blocks: Vec<Block>,
    pub tables: HashMap<String, TableContent>,
    pub comments: Vec<ReviewComment>,
    pub metadata: Option<NoteMetadata>,
    pub attachments: HashMap<String, BlockAttachment>,
    pub task_cards: HashMap<String, TaskCard>,
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn load_summary(conn: &Connection, id: &str) -> Result<Option<NoteSummary>, StorageError> {
    conn.query_row(
        "SELECT n.id, n.title, n.folder_path, n.emoji, ic.icon_color, n.created_at, n.modified_at, n.aliases \
         FROM notes n \
         LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id \
         WHERE n.id = ?1 AND n.deleted_at IS NULL",
        params![id],
        read_summary,
    )
    .optional()
    .map_err(failed)
}

/// Reads a live note's complete render bundle in one read snapshot and at most
/// one CRDT replay, or `Ok(None)` when no live note exists for `id`.
pub fn open(
    conn: &Connection,
    cache_id: Option<usize>,
    id: &str,
) -> Result<Option<NoteReadBundle>, CrdtError> {
    let snapshot = if conn.is_autocommit() {
        Some(nested_tx::begin_read(conn).map_err(failed)?)
    } else {
        None
    };

    let Some(summary) = load_summary(conn, id)? else {
        drop(snapshot);
        return Ok(None);
    };
    let file = match note_file::for_note(conn, id) {
        Ok(file) => file,
        Err(error) => {
            tracing::warn!(%error, "note_bundle: failed to read note file; omitting");
            None
        }
    };
    let metadata = match note_meta::metadata(conn, id) {
        Ok(metadata) => metadata,
        Err(error) => {
            tracing::warn!(%error, "note_bundle: failed to read note metadata; omitting");
            None
        }
    };

    let (body, blocks, tables, comments, attachments, task_cards) = match resident::read_document(
        conn, cache_id, id,
    )? {
        None => (
            NoteBody {
                text: String::new(),
                present: false,
            },
            Vec::new(),
            HashMap::new(),
            Vec::new(),
            HashMap::new(),
            HashMap::new(),
        ),
        Some(document) => {
            let text = extract_text(document.as_ref())?;
            let blocks = match extract_blocks(document.as_ref()) {
                Ok(blocks) => blocks,
                Err(error) => {
                    tracing::warn!(%error, "note_bundle: failed to extract blocks; falling back to preview");
                    Vec::new()
                }
            };
            let mut tables = HashMap::new();
            for block in &blocks {
                if block.kind == "table"
                    && let Some(block_id) = block.id.as_deref()
                {
                    match extract_table(document.as_ref(), block_id) {
                        Ok(Some(table)) => {
                            tables.insert(block_id.to_owned(), table);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            tracing::warn!(%error, "note_bundle: failed to extract table; omitting");
                        }
                    }
                }
            }
            let comments = match extract_comments(document.as_ref()) {
                Ok(comments) => comments,
                Err(error) => {
                    tracing::warn!(%error, "note_bundle: failed to extract review comments; omitting");
                    Vec::new()
                }
            };
            let mut attachments = HashMap::new();
            for url in attachment_urls(&blocks) {
                match attachments::resolve_for_block(conn, id, &url) {
                    Ok(binding) => {
                        attachments.insert(url, binding);
                    }
                    Err(error) => {
                        tracing::warn!(%error, "note_bundle: failed to resolve block attachment; omitting");
                    }
                }
            }
            let mut task_cards = HashMap::new();
            let mut seen_tasks = HashSet::new();
            for block in &blocks {
                if block.kind == "taskBlock"
                    && let Some(task_id) = block
                        .props
                        .iter()
                        .find(|prop| prop.name == "taskId")
                        .map(|prop| prop.value.as_str())
                    && !task_id.is_empty()
                    && seen_tasks.insert(task_id)
                {
                    match reads::task_card(conn, task_id) {
                        Ok(Some(card)) => {
                            task_cards.insert(task_id.to_owned(), card);
                        }
                        Ok(None) => {}
                        Err(error) => {
                            tracing::warn!(%error, "note_bundle: failed to read linked task card; omitting");
                        }
                    }
                }
            }
            (
                NoteBody {
                    text,
                    present: true,
                },
                blocks,
                tables,
                comments,
                attachments,
                task_cards,
            )
        }
    };

    drop(snapshot);
    Ok(Some(NoteReadBundle {
        detail: NoteDetail { summary, body },
        file,
        blocks,
        tables,
        comments,
        metadata,
        attachments,
        task_cards,
    }))
}

/// Resident-cached equivalent of [`reads::note`].
pub fn note(
    conn: &Connection,
    cache_id: Option<usize>,
    id: &str,
) -> Result<Option<NoteDetail>, CrdtError> {
    let snapshot = if conn.is_autocommit() {
        Some(nested_tx::begin_read(conn).map_err(failed)?)
    } else {
        None
    };
    let Some(summary) = load_summary(conn, id)? else {
        drop(snapshot);
        return Ok(None);
    };
    let body = match resident::read_document(conn, cache_id, id)? {
        None => NoteBody {
            text: String::new(),
            present: false,
        },
        Some(document) => NoteBody {
            text: extract_text(document.as_ref())?,
            present: true,
        },
    };
    drop(snapshot);
    Ok(Some(NoteDetail { summary, body }))
}

/// Resident-cached equivalent of [`reads::note_blocks`].
pub fn note_blocks(
    conn: &Connection,
    cache_id: Option<usize>,
    id: &str,
) -> Result<Option<Vec<Block>>, CrdtError> {
    let snapshot = if conn.is_autocommit() {
        Some(nested_tx::begin_read(conn).map_err(failed)?)
    } else {
        None
    };
    if !document_exists(conn, id) {
        drop(snapshot);
        return Ok(None);
    }
    let blocks = match resident::read_document(conn, cache_id, id)? {
        None => Vec::new(),
        Some(document) => extract_blocks(document.as_ref())?,
    };
    drop(snapshot);
    Ok(Some(blocks))
}

/// Extracts one block's inline runs without allocating the rest of the body,
/// reusing the resident decoded document when fresh.
pub fn block_inline(
    conn: &Connection,
    cache_id: Option<usize>,
    id: &str,
    block_id: &str,
) -> Result<Option<Vec<InlineRun>>, CrdtError> {
    let snapshot = if conn.is_autocommit() {
        Some(nested_tx::begin_read(conn).map_err(failed)?)
    } else {
        None
    };
    if !document_exists(conn, id) {
        drop(snapshot);
        return Ok(None);
    }
    let inline = match resident::read_document(conn, cache_id, id)? {
        None => None,
        Some(document) => extract_block(document.as_ref(), block_id)?.map(|b| b.inline),
    };
    drop(snapshot);
    Ok(inline)
}

/// Resident-cached equivalent of [`reads::note_table`].
pub fn note_table(
    conn: &Connection,
    cache_id: Option<usize>,
    id: &str,
    block_id: &str,
) -> Result<Option<TableContent>, CrdtError> {
    let snapshot = if conn.is_autocommit() {
        Some(nested_tx::begin_read(conn).map_err(failed)?)
    } else {
        None
    };
    if !document_exists(conn, id) {
        drop(snapshot);
        return Ok(None);
    }
    let table = match resident::read_document(conn, cache_id, id)? {
        None => None,
        Some(document) => extract_table(document.as_ref(), block_id)?,
    };
    drop(snapshot);
    Ok(table)
}

/// Resident-cached equivalent of [`reads::note_comments`].
pub fn note_comments(
    conn: &Connection,
    cache_id: Option<usize>,
    id: &str,
) -> Result<Vec<ReviewComment>, CrdtError> {
    let snapshot = if conn.is_autocommit() {
        Some(nested_tx::begin_read(conn).map_err(failed)?)
    } else {
        None
    };
    if !document_exists(conn, id) {
        drop(snapshot);
        return Ok(Vec::new());
    }
    let comments = match resident::read_document(conn, cache_id, id)? {
        None => Vec::new(),
        Some(document) => extract_comments(document.as_ref())?,
    };
    drop(snapshot);
    Ok(comments)
}

/// Matches `NoteReadViewModel.attachmentUrls(in:)` on iOS: every distinct
/// non-empty `url` prop on attachment blocks plus inline `inlineImage` runs.
fn attachment_urls(blocks: &[Block]) -> Vec<String> {
    const KINDS: [&str; 5] = ["image", "inlineImage", "file", "audio", "video"];
    let mut seen_set = HashSet::new();
    let mut seen = Vec::new();
    for block in blocks {
        if KINDS.contains(&block.kind.as_str())
            && let Some(url) = block
                .props
                .iter()
                .find(|prop| prop.name == "url")
                .map(|prop| prop.value.as_str())
            && !url.is_empty()
            && seen_set.insert(url.to_owned())
        {
            seen.push(url.to_owned());
        }
    }
    for block in blocks {
        for run in &block.inline {
            if run.marks.iter().any(|mark| mark == "inlineImage")
                && let Some(src) = run
                    .mark_attrs
                    .get("inlineImage.src")
                    .or(run.target.as_ref())
                    .map(String::as_str)
                && !src.is_empty()
                && seen_set.insert(src.to_owned())
            {
                seen.push(src.to_owned());
            }
        }
    }
    seen
}
