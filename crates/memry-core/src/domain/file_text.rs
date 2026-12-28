//! Text read out of files and the jobs that read it, in `index.db`'s `extracted_text` and
//! `file_text_jobs` (index migration 0004). The port of Electron's
//! `apps/desktop/src/main/database/queries/extracted-text.ts`, column for column. iOS writes
//! these rows through the FFI (`api/file_text.rs`), desktop's file text runner through
//! `api/search/file_text.rs`; this module is the only one that reads or writes the tables.
//!
//! Rows are device-local and derived, never synced, and an index rebuild drops them. `note_id`
//! stores `<id>` for notes and journal days and `inbox:<id>` for inbox captures through the
//! typed [`FileTextOwner`], so callers never hand-build prefixes. A PDF stores one part per
//! page (1-based), an image or an HTML file one part. This index has no `note_cache`, so
//! Electron's foreign keys to it are left out and callers prune the rows of items that are gone
//! ([`prune_orphans`], [`delete_notes`]).

use std::collections::{BTreeSet, HashSet};

use rusqlite::{Connection, OptionalExtension as _, Row, params};

use crate::api::errors::StorageError;
use crate::domain::journal_rules::is_js_whitespace;
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::storage::repositories::instants::to_iso8601;

/// The `source` of a filed PDF or image note's own file.
pub const OWN_FILE: &str = "";

/// Storage prefix in `extracted_text.note_id` and `file_text_jobs.note_id`
/// distinguishing inbox captures from notes and journal days.
pub const INBOX_OWNER_PREFIX: &str = "inbox:";

/// Maximum UTF-8 byte length accepted for a single extracted page or part.
pub const MAX_PART_TEXT_BYTES: usize = 4 * 1024 * 1024;

/// Which item owns an extracted text source.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, uniffi::Enum)]
pub enum FileTextOwner {
    /// A note or journal day, keyed by its record id (`<id>`).
    Note { id: String },
    /// An inbox capture, namespaced as `inbox:<id>` in `index.db`.
    Inbox { id: String },
}

impl FileTextOwner {
    pub fn note(id: impl Into<String>) -> Self {
        Self::Note { id: id.into() }
    }

    pub fn inbox(id: impl Into<String>) -> Self {
        Self::Inbox { id: id.into() }
    }

    pub fn id(&self) -> &str {
        match self {
            Self::Note { id } | Self::Inbox { id } => id,
        }
    }

    pub fn storage_key(&self) -> String {
        match self {
            Self::Note { id } => id.clone(),
            Self::Inbox { id } => format!("{INBOX_OWNER_PREFIX}{id}"),
        }
    }

    pub fn from_storage_key(key: &str) -> Self {
        match key.strip_prefix(INBOX_OWNER_PREFIX) {
            Some(id) => Self::Inbox { id: id.to_owned() },
            None => Self::Note { id: key.to_owned() },
        }
    }
}

/// One file whose extracted text belongs to `owner`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct TextSource {
    pub owner: FileTextOwner,
    pub source: String,
}

impl TextSource {
    pub fn new(owner: FileTextOwner, source: impl Into<String>) -> Self {
        Self {
            owner,
            source: source.into(),
        }
    }
}

/// How a part's text was read. `Unreadable` reserves the part's slot so a
/// resumed job skips a page that already failed without indexing placeholder
/// text.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum ExtractedTextMethod {
    PdfText,
    Ocr,
    Html,
    Unreadable,
}

impl ExtractedTextMethod {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::PdfText => "pdf-text",
            Self::Ocr => "ocr",
            Self::Html => "html",
            Self::Unreadable => "unreadable",
        }
    }

    fn parse(text: &str) -> Self {
        match text {
            "pdf-text" => Self::PdfText,
            "ocr" => Self::Ocr,
            "html" => Self::Html,
            _ => Self::Unreadable,
        }
    }
}

/// Lifecycle state of a `file_text_jobs` row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum FileTextJobStatus {
    Pending,
    Done,
    Failed,
}

impl FileTextJobStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pending => "pending",
            Self::Done => "done",
            Self::Failed => "failed",
        }
    }

    /// Unknown statuses written by a newer build read as `Pending` so a
    /// downgraded build re-scans rather than failing on the row.
    fn parse(text: &str) -> Self {
        match text {
            "done" => Self::Done,
            "failed" => Self::Failed,
            _ => Self::Pending,
        }
    }
}

/// One `file_text_jobs` row. `signature` is the size and mtime of the bytes the parts came
/// from; `app_version` the build that last worked on it; `ocr_languages` the Tesseract
/// language string (`eng+deu`) its OCR parts were read with, `None` meaning English only.
/// Swift reads it as `FileTextJobRecord`, the name main's bindings shipped with.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
#[uniffi(name = "FileTextJobRecord")]
pub struct FileTextJob {
    pub owner: FileTextOwner,
    pub source: String,
    pub signature: String,
    pub status: FileTextJobStatus,
    pub page_count: Option<u32>,
    pub error: Option<String>,
    pub app_version: String,
    pub updated_at: String,
    pub ocr_languages: Option<String>,
}

/// One `extracted_text` row (a 1-based page or single image/HTML part).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileTextPart {
    pub owner: FileTextOwner,
    pub source: String,
    pub part: u32,
    pub method: ExtractedTextMethod,
    pub text: String,
}

/// Collapse layout whitespace while preserving line and paragraph breaks.
///
/// Exact single-pass equivalent of desktop's `normalizeExtractedText`
/// (`apps/desktop/src/main/database/queries/extracted-text.ts:49-55`):
/// runs of JS whitespace other than `\n` collapse to a single space, spaces
/// beside `\n` are stripped, 3+ newlines collapse to 2, and ends are trimmed.
pub fn normalize_extracted_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut space = false;
    let mut breaks = 0usize;
    for ch in text.chars() {
        if ch == '\n' {
            space = false;
            breaks += 1;
        } else if is_js_whitespace(ch) {
            space |= breaks == 0;
        } else {
            if !out.is_empty() {
                if breaks > 0 {
                    out.push_str(if breaks == 1 { "\n" } else { "\n\n" });
                } else if space {
                    out.push(' ');
                }
            }
            space = false;
            breaks = 0;
            out.push(ch);
        }
    }
    out
}

const JOB_COLUMNS: &str = "note_id, source, signature, status, page_count, error, app_version, \
                           updated_at, ocr_languages";

pub(crate) fn validate_owner(owner: &FileTextOwner) -> Result<(), StorageError> {
    if owner.id().is_empty() {
        return Err(StorageError::Invalid {
            what: "file_text owner id must not be empty".to_owned(),
        });
    }
    if matches!(owner, FileTextOwner::Note { id } if id.starts_with(INBOX_OWNER_PREFIX)) {
        return Err(StorageError::Invalid {
            what: "note owner id must not start with inbox: prefix".to_owned(),
        });
    }
    Ok(())
}

fn iso(now_ms: i64) -> Result<String, StorageError> {
    to_iso8601(now_ms).ok_or_else(|| StorageError::Failed {
        what: format!("clock out of range: {now_ms}"),
    })
}

fn job_row(row: &Row<'_>) -> rusqlite::Result<FileTextJob> {
    let key: String = row.get(0)?;
    let status: String = row.get(3)?;
    Ok(FileTextJob {
        owner: FileTextOwner::from_storage_key(&key),
        source: row.get(1)?,
        signature: row.get(2)?,
        status: FileTextJobStatus::parse(&status),
        page_count: row.get(4)?,
        error: row.get(5)?,
        app_version: row.get(6)?,
        updated_at: row.get(7)?,
        ocr_languages: row.get(8)?,
    })
}

fn part_row(row: &Row<'_>) -> rusqlite::Result<FileTextPart> {
    let key: String = row.get(0)?;
    let method: String = row.get(3)?;
    Ok(FileTextPart {
        owner: FileTextOwner::from_storage_key(&key),
        source: row.get(1)?,
        part: row.get(2)?,
        method: ExtractedTextMethod::parse(&method),
        text: row.get(4)?,
    })
}

/// What a reader stores for a part it read: text over [`MAX_PART_TEXT_BYTES`] becomes an
/// unreadable part, because [`save_part`] refuses it and a refused part would stop the job at
/// that part on every pass. iOS's `AttachmentOCRPass.fitting` applies the same rule.
pub fn fit_part(method: ExtractedTextMethod, text: String) -> (ExtractedTextMethod, String) {
    if text.len() > MAX_PART_TEXT_BYTES {
        (ExtractedTextMethod::Unreadable, String::new())
    } else {
        (method, text)
    }
}

/// Upserts normalized text for a 1-based page/part.
///
/// `ExtractedTextMethod::Unreadable` always stores an empty string so an
/// unreadable slot never contributes text to search.
pub fn save_part(
    conn: &Connection,
    of: &TextSource,
    part: u32,
    method: ExtractedTextMethod,
    text: &str,
) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    if part == 0 {
        return Err(StorageError::Invalid {
            what: "extracted_text part numbers are 1-based".to_owned(),
        });
    }
    if text.len() > MAX_PART_TEXT_BYTES {
        return Err(StorageError::Invalid {
            what: format!(
                "extracted_text part exceeds {} byte limit",
                MAX_PART_TEXT_BYTES
            ),
        });
    }
    let stored = match method {
        ExtractedTextMethod::Unreadable => String::new(),
        _ => normalize_extracted_text(text),
    };
    conn.execute(
        "INSERT INTO extracted_text (note_id, source, part, method, text)
         VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (note_id, source, part) DO UPDATE
           SET method = excluded.method, text = excluded.text",
        params![
            of.owner.storage_key(),
            of.source,
            part,
            method.as_str(),
            stored
        ],
    )
    .map(drop)
    .map_err(failed)
}

/// Clears stale parts for `(owner, source)` and queues a `pending` job for
/// `signature` in one transaction, so a crash never leaves old-byte text under
/// a new signature. Preserves `ocr_languages` on conflict, matching desktop.
pub fn reset_file(
    conn: &Connection,
    of: &TextSource,
    signature: &str,
    app_version: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    if signature.is_empty() {
        return Err(StorageError::Invalid {
            what: "file_text signature must not be empty".to_owned(),
        });
    }
    let key = of.owner.storage_key();
    let now = iso(now_ms)?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    tx.execute(
        "DELETE FROM extracted_text WHERE note_id = ?1 AND source = ?2",
        params![key, of.source],
    )
    .map_err(failed)?;
    tx.execute(
        "INSERT INTO file_text_jobs
           (note_id, source, signature, status, page_count, error, app_version, updated_at)
         VALUES (?1, ?2, ?3, 'pending', NULL, NULL, ?4, ?5)
         ON CONFLICT (note_id, source) DO UPDATE SET
           signature = excluded.signature,
           status = 'pending',
           page_count = NULL,
           error = NULL,
           app_version = excluded.app_version,
           updated_at = excluded.updated_at",
        params![key, of.source, signature, app_version, now],
    )
    .map_err(failed)?;
    tx.commit().map_err(failed)
}

/// Queues a failed job, or a done one with unreadable parts, again under the
/// same signature: its unreadable parts go and the text it did read stays, so a
/// resumed job reads only the parts it has no row for. Matches desktop's
/// `retryFileTextJob`. Updates an existing row without inserting a new one.
pub fn retry(
    conn: &Connection,
    of: &TextSource,
    app_version: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    let key = of.owner.storage_key();
    let now = iso(now_ms)?;
    let tx = nested_tx::begin(conn).map_err(failed)?;
    tx.execute(
        "DELETE FROM extracted_text WHERE note_id = ?1 AND source = ?2 AND method = ?3",
        params![key, of.source, ExtractedTextMethod::Unreadable.as_str()],
    )
    .map_err(failed)?;
    tx.execute(
        "UPDATE file_text_jobs
            SET status = 'pending', error = NULL, app_version = ?3, updated_at = ?4
          WHERE note_id = ?1 AND source = ?2",
        params![key, of.source, app_version, now],
    )
    .map_err(failed)?;
    tx.commit().map_err(failed)
}

/// Marks a job `done` or `failed`. Updates an existing row without inserting a
/// new one, so a concurrent delete/prune is never resurrected. A `page_count` of
/// `None` keeps the count the job recorded ([`set_page_count`]), as desktop's runner
/// records it when the first page is read.
pub fn finish(
    conn: &Connection,
    of: &TextSource,
    status: FileTextJobStatus,
    page_count: Option<u32>,
    error: Option<&str>,
    ocr_languages: Option<&str>,
    now_ms: i64,
) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    if status == FileTextJobStatus::Pending {
        return Err(StorageError::Invalid {
            what: "finish requires Done or Failed status".to_owned(),
        });
    }
    let stored_error = match status {
        FileTextJobStatus::Done => None,
        FileTextJobStatus::Failed => error,
        FileTextJobStatus::Pending => unreachable!(),
    };
    conn.execute(
        "UPDATE file_text_jobs
            SET status = ?3,
                page_count = COALESCE(?4, page_count),
                error = ?5,
                ocr_languages = ?6,
                updated_at = ?7
          WHERE note_id = ?1 AND source = ?2",
        params![
            of.owner.storage_key(),
            of.source,
            status.as_str(),
            page_count,
            stored_error,
            ocr_languages,
            iso(now_ms)?,
        ],
    )
    .map(drop)
    .map_err(failed)
}

/// Reads the job row for `(owner, source)`, if one exists.
pub fn job(conn: &Connection, of: &TextSource) -> Result<Option<FileTextJob>, StorageError> {
    validate_owner(&of.owner)?;
    conn.query_row(
        &format!("SELECT {JOB_COLUMNS} FROM file_text_jobs WHERE note_id = ?1 AND source = ?2"),
        params![of.owner.storage_key(), of.source],
        job_row,
    )
    .optional()
    .map_err(failed)
}

/// Reads all stored parts for `(owner, source)` ordered by `part`.
pub fn parts(conn: &Connection, of: &TextSource) -> Result<Vec<FileTextPart>, StorageError> {
    validate_owner(&of.owner)?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT note_id, source, part, method, text
               FROM extracted_text
              WHERE note_id = ?1 AND source = ?2
              ORDER BY part",
        )
        .map_err(failed)?;
    stmt.query_map(params![of.owner.storage_key(), of.source], part_row)
        .and_then(|rows| rows.collect())
        .map_err(failed)
}

/// The 1-based part numbers already stored for `(owner, source)`, optionally
/// filtered to `method`, so a resumed job skips pages already processed.
pub fn stored_parts(
    conn: &Connection,
    of: &TextSource,
    method: Option<ExtractedTextMethod>,
) -> Result<BTreeSet<u32>, StorageError> {
    validate_owner(&of.owner)?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT part FROM extracted_text
              WHERE note_id = ?1 AND source = ?2
                AND (?3 IS NULL OR method = ?3)",
        )
        .map_err(failed)?;
    stmt.query_map(
        params![
            of.owner.storage_key(),
            of.source,
            method.map(ExtractedTextMethod::as_str),
        ],
        |row| row.get(0),
    )
    .and_then(|rows| rows.collect())
    .map_err(failed)
}

/// Whether `(owner, source)` has any part read as `method`. Matches desktop's
/// `hasPartsReadAs`.
pub fn has_parts_read_as(
    conn: &Connection,
    of: &TextSource,
    method: ExtractedTextMethod,
) -> Result<bool, StorageError> {
    validate_owner(&of.owner)?;
    conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM extracted_text
                         WHERE note_id = ?1 AND source = ?2 AND method = ?3)",
        params![of.owner.storage_key(), of.source, method.as_str()],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// Joins all non-unreadable, non-empty parts for `owner` ordered by
/// `(source, part)` separated by `\n\n`.
pub fn extracted_text_for(
    conn: &Connection,
    owner: &FileTextOwner,
) -> Result<String, StorageError> {
    validate_owner(owner)?;
    let mut stmt = conn
        .prepare_cached(
            "SELECT text FROM extracted_text
              WHERE note_id = ?1 AND method <> 'unreadable' AND text <> ''
              ORDER BY source, part",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([owner.storage_key()], |row| row.get::<_, String>(0))
        .and_then(|rows| rows.collect::<Result<Vec<_>, _>>())
        .map_err(failed)?;
    Ok(rows.join("\n\n"))
}

/// Deletes both extracted parts and the job row for one `(owner, source)` in
/// one transaction.
pub fn delete_source(conn: &Connection, of: &TextSource) -> Result<(), StorageError> {
    validate_owner(&of.owner)?;
    let key = of.owner.storage_key();
    let tx = nested_tx::begin(conn).map_err(failed)?;
    for table in ["extracted_text", "file_text_jobs"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE note_id = ?1 AND source = ?2"),
            params![key, of.source],
        )
        .map_err(failed)?;
    }
    tx.commit().map_err(failed)
}

/// Removes `extracted_text` and `file_text_jobs` rows whose owner is no longer
/// in `live_note_ids` (notes and journal days) or `live_inbox_ids`. Returns the
/// number of orphaned owner keys removed.
pub fn prune_orphans(
    conn: &Connection,
    live_note_ids: &HashSet<String>,
    live_inbox_ids: &HashSet<String>,
) -> Result<usize, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let keys: Vec<String> = {
        let mut stmt = tx
            .prepare_cached(
                "SELECT note_id FROM file_text_jobs
                 UNION
                 SELECT note_id FROM extracted_text",
            )
            .map_err(failed)?;
        stmt.query_map([], |row| row.get(0))
            .and_then(|rows| rows.collect())
            .map_err(failed)?
    };

    let orphaned: Vec<String> = keys
        .into_iter()
        .filter(|key| match FileTextOwner::from_storage_key(key) {
            FileTextOwner::Note { id } => !live_note_ids.contains(&id),
            FileTextOwner::Inbox { id } => !live_inbox_ids.contains(&id),
        })
        .collect();

    if orphaned.is_empty() {
        tx.commit().map_err(failed)?;
        return Ok(0);
    }

    let encoded = serde_json::to_string(&orphaned).map_err(|err| StorageError::Failed {
        what: err.to_string(),
    })?;
    for table in ["extracted_text", "file_text_jobs"] {
        tx.execute(
            &format!("DELETE FROM {table} WHERE note_id IN (SELECT value FROM json_each(?1))"),
            [&encoded],
        )
        .map_err(failed)?;
    }
    tx.commit().map_err(failed)?;
    Ok(orphaned.len())
}

#[path = "file_text_queue.rs"]
mod queue;
pub use queue::{
    attachment_jobs, delete_notes, jobs_for, jobs_with_status, load_attachment_scan_cache,
    next_pending, note_ids, requeue, save_attachment_scan_cache, set_page_count,
    sources_with_method,
};

#[cfg(test)]
#[path = "file_text_tests.rs"]
mod tests;
