//! Effective privacy boundaries (`local_only` and `ExcludedPaths`) for
//! `pdf_highlight` records (#1726, #8040; Paper `E6`, `H6`).

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::api::excluded_paths::ExcludedPaths;
use crate::domain::note_files;
use crate::domain::notes::failed;
use crate::sync::outbox;

use super::types::{ITEM_TYPE, PdfHighlight, SourceKind};
use super::{load_row_raw, row_to_highlight};

/// Effective sync/visibility boundary of a PDF highlight source.
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum PdfSourcePrivacy {
    Syncable,
    LocalOnly,
    Excluded,
}

/// Scope summary shown before re-enabling sync on a local-only PDF source (Paper `H6` State 3).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct PdfSyncScopeSummary {
    pub source_filename: String,
    pub pdf_size_bytes: u64,
    pub highlight_count: u32,
    pub comment_count: u32,
}

/// Outcome of toggling `local_only` on a PDF highlight source (Paper `H6` State 1/3).
#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Record)]
pub struct PdfSourceLocalOnlyResult {
    pub changed: bool,
    pub local_only: bool,
    pub cancelled_highlight_count: u32,
    pub cancelled_total_count: u32,
    pub queued_highlight_count: u32,
}

/// Redaction-safe lookup result for `memry://pdf-highlight/<id>` references (Paper `H4`, `H6`).
#[derive(Debug, Clone, PartialEq)]
pub enum HighlightReference {
    Active {
        highlight: Box<PdfHighlight>,
        privacy: PdfSourcePrivacy,
    },
    /// Highlight was deleted; carries only the page number for "Open page N",
    /// never reconstructing deleted quote/comment content.
    Deleted {
        page: u32,
    },
    /// Source is covered by `ExcludedPaths`; carries zero title, quote, or comment.
    Excluded,
    NotFound,
}

/// Resolves the owning note id for an attachment source when `owner_note_id`
/// was not supplied explicitly.
pub fn resolve_attachment_owner(
    conn: &Connection,
    attachment_id: &str,
    owner_note_id: Option<&str>,
) -> Result<Option<String>, StorageError> {
    if let Some(owner) = owner_note_id.filter(|id| !id.is_empty()) {
        return Ok(Some(owner.to_owned()));
    }
    conn.query_row(
        "SELECT note_id FROM attachment_files WHERE attachment_id = ?1 LIMIT 1",
        params![attachment_id],
        |row| row.get::<_, String>(0),
    )
    .optional()
    .map_err(failed)
}

/// Resolves effective privacy (`Excluded` > `LocalOnly` > `Syncable`) for
/// either a vault PDF file-note or a managed `/pdf` attachment (inheriting
/// owner note privacy).
pub fn resolve_source_privacy(
    conn: &Connection,
    excluded: &ExcludedPaths,
    source_kind: SourceKind,
    source_id: &str,
    owner_note_id: Option<&str>,
) -> Result<PdfSourcePrivacy, StorageError> {
    match source_kind {
        SourceKind::FileNote => {
            if let Some(file) = note_files::by_id(conn, source_id)? {
                if excluded.covers(&file.path) {
                    return Ok(PdfSourcePrivacy::Excluded);
                }
                if file.local_only {
                    return Ok(PdfSourcePrivacy::LocalOnly);
                }
            }
            Ok(PdfSourcePrivacy::Syncable)
        }
        SourceKind::Attachment => {
            let att_paths = attachment_paths(conn, source_id, owner_note_id)?;
            if att_paths.iter().any(|path| excluded.covers(path)) {
                return Ok(PdfSourcePrivacy::Excluded);
            }
            let owner = resolve_attachment_owner(conn, source_id, owner_note_id)?;
            if let Some(owner_id) = owner
                && let Some(owner_file) = note_files::by_id(conn, &owner_id)?
            {
                if excluded.covers(&owner_file.path) {
                    return Ok(PdfSourcePrivacy::Excluded);
                }
                if owner_file.local_only {
                    return Ok(PdfSourcePrivacy::LocalOnly);
                }
            }
            Ok(PdfSourcePrivacy::Syncable)
        }
    }
}

/// Fast DB-only check called inside [`crate::sync::outbox::enqueue`] to ensure
/// highlights of a `local_only` file-note or `local_only` owner note never
/// enter the sync outbox.
pub fn is_highlight_local_only(
    conn: &Connection,
    highlight_id: &str,
) -> Result<bool, StorageError> {
    let row: Option<(String, String, Option<String>)> = conn
        .query_row(
            "SELECT source_kind, source_id, owner_note_id
             FROM pdf_highlights WHERE id = ?1",
            params![highlight_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )
        .optional()
        .map_err(failed)?;
    let Some((source_kind, source_id, owner_note_id)) = row else {
        return Ok(false);
    };
    match source_kind.as_str() {
        "file_note" => note_files::is_local_only(conn, &source_id),
        "attachment" => {
            let owner = resolve_attachment_owner(conn, &source_id, owner_note_id.as_deref())?;
            match owner {
                Some(owner_id) => note_files::is_local_only(conn, &owner_id),
                None => Ok(false),
            }
        }
        _ => Ok(false),
    }
}

/// Atomically cancels all unsent `pdf_highlight` outbox rows belonging to
/// `note_id` (either as a vault PDF file-note or as the owner of managed `/pdf`
/// attachments). Must run inside the caller's transaction.
pub fn cancel_pending_for_note(tx: &Connection, note_id: &str) -> Result<usize, StorageError> {
    if tx.is_autocommit() {
        return Err(StorageError::Failed {
            what: "cancel_pending_for_note must run inside an active transaction".to_owned(),
        });
    }
    tx.execute(
        "DELETE FROM outbox
         WHERE item_type = ?1
           AND item_id IN (
             SELECT id FROM pdf_highlights
             WHERE (source_kind = 'file_note' AND source_id = ?2)
                OR (source_kind = 'attachment' AND (
                      owner_note_id = ?2
                      OR source_id IN (
                        SELECT attachment_id FROM attachment_files
                        WHERE note_id = ?2 AND attachment_id IS NOT NULL
                      )
                   ))
           )",
        params![ITEM_TYPE, note_id],
    )
    .map_err(failed)
}

/// Re-enqueues live `pdf_highlight` records owned by `note_id` when sync is
/// re-enabled (`local_only` transitions from `true` to `false`). Must run
/// inside the caller's transaction after `local_only` is cleared.
pub fn enqueue_active_for_note(
    tx: &Connection,
    note_id: &str,
    now_ms: i64,
) -> Result<usize, StorageError> {
    let mut statement = tx
        .prepare(
            "SELECT h.id
             FROM pdf_highlights h
             JOIN sync_items s ON s.item_type = ?1 AND s.item_id = h.id
             WHERE s.payload IS NOT NULL AND s.deleted_at IS NULL AND h.deleted_at IS NULL
               AND (
                 (h.source_kind = 'file_note' AND h.source_id = ?2)
                 OR (h.source_kind = 'attachment' AND (
                       h.owner_note_id = ?2
                       OR h.source_id IN (
                         SELECT attachment_id FROM attachment_files
                         WHERE note_id = ?2 AND attachment_id IS NOT NULL
                       )
                    ))
               )
             ORDER BY h.id",
        )
        .map_err(failed)?;
    let ids: Vec<String> = statement
        .query_map(params![ITEM_TYPE, note_id], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)?;
    let mut queued = 0usize;
    for id in ids {
        if outbox::enqueue(tx, &outbox::Change::upsert(ITEM_TYPE, &id), now_ms)?.is_some() {
            queued += 1;
        }
    }
    Ok(queued)
}

/// Computes the sync-enable confirmation summary (Paper `H6` State 3): PDF
/// byte size, active highlight count, and active comment count.
pub fn sync_enable_scope_summary(
    conn: &Connection,
    source_kind: SourceKind,
    source_id: &str,
    owner_note_id: Option<&str>,
) -> Result<PdfSyncScopeSummary, StorageError> {
    let (highlight_count, comment_count, stored_filename): (i64, i64, Option<String>) = conn
        .query_row(
            "SELECT
                COUNT(*),
                SUM(CASE WHEN comment IS NOT NULL AND trim(comment) != '' THEN 1 ELSE 0 END),
                MAX(source_filename)
             FROM pdf_highlights
             WHERE source_kind = ?1 AND source_id = ?2
               AND deleted_at IS NULL AND soft_deleted_at IS NULL",
            params![source_kind.as_str(), source_id],
            |row| {
                Ok((
                    row.get::<_, i64>(0)?,
                    row.get::<_, Option<i64>>(1)?.unwrap_or(0),
                    row.get::<_, Option<String>>(2)?,
                ))
            },
        )
        .map_err(failed)?;

    let (pdf_size_bytes, fallback_name) = match source_kind {
        SourceKind::FileNote => match note_files::by_id(conn, source_id)? {
            Some(file) => (
                file.file_size.unwrap_or(0).max(0) as u64,
                file.path
                    .rsplit('/')
                    .next()
                    .unwrap_or(&file.path)
                    .to_owned(),
            ),
            None => (0, String::new()),
        },
        SourceKind::Attachment => {
            let path = attachment_paths(conn, source_id, owner_note_id)?
                .into_iter()
                .next();
            let fallback = path
                .as_deref()
                .and_then(|p| p.rsplit('/').next())
                .unwrap_or("")
                .to_owned();
            // Managed attachment byte size is stored on disk or supplied by shell if
            // not present in `note_files`; read `note_files.file_size` if a path row exists.
            let size = match path.as_deref() {
                Some(p) => note_files::by_path(conn, p)?
                    .and_then(|f| f.file_size)
                    .unwrap_or(0)
                    .max(0) as u64,
                None => 0,
            };
            (size, fallback)
        }
    };

    let source_filename = stored_filename
        .filter(|name| !name.is_empty())
        .unwrap_or(fallback_name);

    Ok(PdfSyncScopeSummary {
        source_filename,
        pdf_size_bytes,
        highlight_count: highlight_count.max(0) as u32,
        comment_count: comment_count.max(0) as u32,
    })
}

/// Resolves a `memry://pdf-highlight/<id>` reference while enforcing exclusion
/// redaction (zero title/quote/comment leaks for excluded sources).
pub fn resolve_reference(
    conn: &Connection,
    excluded: &ExcludedPaths,
    highlight_id: &str,
) -> Result<HighlightReference, StorageError> {
    let Some((raw, sync_deleted_at)) = load_row_raw(conn, highlight_id)? else {
        return Ok(HighlightReference::NotFound);
    };
    let source_kind = SourceKind::parse(&raw.source_kind)?;
    let privacy = resolve_source_privacy(
        conn,
        excluded,
        source_kind,
        &raw.source_id,
        raw.owner_note_id.as_deref(),
    )?;
    if privacy == PdfSourcePrivacy::Excluded {
        return Ok(HighlightReference::Excluded);
    }
    if sync_deleted_at.is_some() || raw.soft_deleted_at.is_some() {
        return Ok(HighlightReference::Deleted {
            page: raw.page.max(1) as u32,
        });
    }
    let highlight = row_to_highlight(raw)?;
    Ok(HighlightReference::Active {
        highlight: Box::new(highlight),
        privacy,
    })
}

/// Toggles `local_only` for the owning note of a PDF source, atomically
/// cancelling unsent `pdf_highlight` outbox entries when transitioning to
/// `local_only = true` (or queueing them when transitioning to `false`).
pub fn set_source_local_only(
    conn: &Connection,
    excluded: &ExcludedPaths,
    source_kind: SourceKind,
    source_id: &str,
    owner_note_id: Option<&str>,
    local_only: bool,
    now_ms: i64,
) -> Result<PdfSourceLocalOnlyResult, StorageError> {
    let target_note_id = match source_kind {
        SourceKind::FileNote => source_id.to_owned(),
        SourceKind::Attachment => resolve_attachment_owner(conn, source_id, owner_note_id)?
            .ok_or_else(|| StorageError::NotFound {
                what: format!("owner note for attachment `{source_id}`"),
            })?,
    };
    if !local_only
        && let Some(file) = note_files::by_id(conn, &target_note_id)?
        && excluded.covers(&file.path)
    {
        return Err(StorageError::Invalid {
            what: "cannot enable sync for an excluded path".to_owned(),
        });
    }
    let outcome = crate::domain::notes::local_only::set_with_highlights(
        conn,
        &target_note_id,
        local_only,
        now_ms,
    )?;
    Ok(PdfSourceLocalOnlyResult {
        changed: outcome.changed,
        local_only,
        cancelled_highlight_count: outcome.cancelled_highlights as u32,
        cancelled_total_count: outcome.cancelled_total as u32,
        queued_highlight_count: outcome.queued_highlights as u32,
    })
}

fn attachment_paths(
    conn: &Connection,
    attachment_id: &str,
    owner_note_id: Option<&str>,
) -> Result<Vec<String>, StorageError> {
    let mut paths = Vec::new();
    let mut statement = conn
        .prepare_cached(
            "SELECT path FROM attachment_files
             WHERE attachment_id = ?1
                OR (?2 IS NOT NULL AND note_id = ?2 AND path LIKE '%' || ?1 || '%')",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![attachment_id, owner_note_id], |row| {
            row.get::<_, String>(0)
        })
        .map_err(failed)?;
    for row in rows {
        paths.push(row.map_err(failed)?);
    }
    Ok(paths)
}
