//! Canonical `pdf_highlight` domain operations (#1726, #8040).
//!
//! One canonical record per annotation, stored verbatim in `sync_items` and
//! projected into `pdf_highlights` (migration `0060`). PDF bytes are never
//! modified by any operation here.

pub mod anchor;
pub mod merge;
pub mod privacy;
pub mod rebind;
mod rows;
pub mod sidecar;
pub mod types;

use std::path::Path;

use rusqlite::{Connection, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::api::excluded_paths::ExcludedPaths;
use crate::domain::notes::{failed, tombstone_local};
use crate::domain::task_merge::{next_field_clocks, stored_clock};
use crate::domain::tasks::new_task_id;
use crate::storage::nested_tx;
use crate::storage::repositories::projectors::{ItemContext, pdf_highlights as projector};
use crate::storage::repositories::{Change, StoredPayload, sync_items};
use crate::sync::clock;
use crate::sync::field_merge::init_all_field_clocks;
use crate::sync::outbox::{self, Durable};

pub use anchor::{
    PdfAnchorCandidate, PdfAnchorMatchResult, PdfAnchorQuery, PdfPageTextInput, PdfPageTextSpan,
    PdfPointRect, match_anchor, normalize_anchor_text, normalize_pdf_rect,
};
pub use merge::PDF_HIGHLIGHT_SYNCABLE_FIELDS;
pub use privacy::{
    HighlightReference, PdfSourceLocalOnlyResult, PdfSourcePrivacy, PdfSyncScopeSummary,
    cancel_pending_for_note, enqueue_active_for_note, is_highlight_local_only, resolve_reference,
    resolve_source_privacy, set_source_local_only, sync_enable_scope_summary,
};
pub use rebind::rebind_orphaned_file_note_by_hash;
pub(crate) use rows::{load_row_raw, row_to_highlight};
pub use sidecar::{
    PdfSidecarReconcileReport, reconcile_sidecars, resolve_sidecar_dir, source_key,
    write_source_sidecar,
};
pub use types::{
    AnchorState, HighlightColor, HighlightKind, ITEM_TYPE, NewHighlight, NormalizedRect,
    PdfHighlight, RelocateTarget, SourceKind, URI_PREFIX, extract_highlight_ids_from_text,
    highlight_uri, parse_highlight_uri,
};

/// Creates a new canonical PDF highlight. Enqueues to `outbox` only when the
/// source is `Syncable` (never when `LocalOnly` or `Excluded`), and mirrors to
/// the vault sidecar when `sidecar_dir` is provided.
pub fn create(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    input: &NewHighlight,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    if input.source_id.trim().is_empty() {
        return Err(StorageError::Invalid {
            what: "pdf highlight source_id cannot be empty".to_owned(),
        });
    }
    if input.page == 0 {
        return Err(StorageError::Invalid {
            what: "pdf highlight page must be >= 1".to_owned(),
        });
    }
    for rect in &input.rects {
        rect.validate()?;
    }

    let id = input
        .id
        .clone()
        .filter(|id| !id.trim().is_empty())
        .unwrap_or_else(new_task_id);
    let quote = match input.kind {
        HighlightKind::Area => None,
        HighlightKind::Text => input.quote.clone(),
    };
    let comment = input
        .comment
        .as_deref()
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    let comment_updated_at = comment.as_ref().map(|_| now_ms);

    let owner_note_id = match input.source_kind {
        SourceKind::FileNote => None,
        SourceKind::Attachment => privacy::resolve_attachment_owner(
            conn,
            &input.source_id,
            input.owner_note_id.as_deref(),
        )?,
    };

    let privacy_state = resolve_source_privacy(
        conn,
        excluded,
        input.source_kind,
        &input.source_id,
        owner_note_id.as_deref(),
    )?;

    let doc_clock = clock::increment(&clock::VectorClock::new(), device_id);
    let field_clocks = init_all_field_clocks(&doc_clock, PDF_HIGHLIGHT_SYNCABLE_FIELDS);
    let payload = rows::build_create_payload(
        input,
        owner_note_id.as_deref(),
        quote.as_deref(),
        comment.as_deref(),
        comment_updated_at,
        &doc_clock,
        &field_clocks,
        now_ms,
    )?;

    let payload_json = Value::Object(payload.clone()).to_string();
    let clock_json = rows::to_json_value(&doc_clock)?.to_string();
    let field_clocks_json = rows::to_json_value(&field_clocks)?.to_string();

    let tx = nested_tx::begin(conn).map_err(failed)?;
    tx.execute(
        "INSERT INTO sync_items (
             item_type, item_id, payload, payload_state, clock, field_clocks,
             updated_at, deleted_at, corrupt_reason, corrupt_at
         ) VALUES (?1, ?2, ?3, 'full', ?4, ?5, ?6, NULL, NULL, NULL)
         ON CONFLICT(item_type, item_id) DO UPDATE SET
             payload = excluded.payload,
             payload_state = 'full',
             clock = excluded.clock,
             field_clocks = excluded.field_clocks,
             updated_at = excluded.updated_at,
             deleted_at = NULL,
             corrupt_reason = NULL,
             corrupt_at = NULL",
        params![
            ITEM_TYPE,
            id,
            payload_json,
            clock_json,
            field_clocks_json,
            now_ms
        ],
    )
    .map_err(failed)?;
    let view = projector::read_pdf_highlight(&payload).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    projector::project_pdf_highlight(
        &tx,
        ItemContext {
            item_id: &id,
            synced_at: now_ms,
            deleted_at: None,
        },
        &view,
    )?;
    if privacy_state == PdfSourcePrivacy::Syncable {
        outbox::enqueue(&tx, &outbox::Change::create(ITEM_TYPE, &id), now_ms)?;
    }
    tx.commit().map_err(failed)?;

    if let Some(dir) = sidecar_dir {
        write_source_sidecar(conn, dir, input.source_kind, &input.source_id)?;
    }

    get(conn, &id)?.ok_or(StorageError::NotFound { what: id })
}

/// Returns one active (non-deleted, non-soft-deleted) highlight by id.
pub fn get(conn: &Connection, id: &str) -> Result<Option<PdfHighlight>, StorageError> {
    let Some((raw, sync_deleted)) = load_row_raw(conn, id)? else {
        return Ok(None);
    };
    if sync_deleted.is_some() || raw.soft_deleted_at.is_some() {
        return Ok(None);
    }
    row_to_highlight(raw).map(Some)
}

/// Returns one highlight by id even if soft-deleted (returns `None` if hard-tombstoned).
pub fn get_including_soft_deleted(
    conn: &Connection,
    id: &str,
) -> Result<Option<PdfHighlight>, StorageError> {
    let Some((raw, sync_deleted)) = load_row_raw(conn, id)? else {
        return Ok(None);
    };
    if sync_deleted.is_some() {
        return Ok(None);
    }
    row_to_highlight(raw).map(Some)
}

/// Lists all active highlights for one PDF source in page order.
pub fn list_for_source(
    conn: &Connection,
    source_kind: SourceKind,
    source_id: &str,
) -> Result<Vec<PdfHighlight>, StorageError> {
    let mut statement = conn
        .prepare(&format!(
            "SELECT {} FROM pdf_highlights
             WHERE source_kind = ?1 AND source_id = ?2
               AND deleted_at IS NULL AND soft_deleted_at IS NULL
             ORDER BY page ASC, created_at ASC, id ASC",
            rows::SELECT_COLUMNS
        ))
        .map_err(failed)?;
    let mapped = statement
        .query_map(params![source_kind.as_str(), source_id], rows::map_raw)
        .map_err(failed)?;
    let mut result = Vec::new();
    for row in mapped {
        result.push(row_to_highlight(row.map_err(failed)?)?);
    }
    Ok(result)
}

/// Recolors the canonical highlight (Paper `H2`). Leaves quote, comment, and
/// note/canvas references untouched.
pub fn recolor(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    id: &str,
    color: HighlightColor,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    edit_fields(
        conn,
        excluded,
        sidecar_dir,
        id,
        &[(
            "color",
            Change::Set(Value::String(color.as_str().to_owned())),
        )],
        &["color"],
        false,
        device_id,
        now_ms,
    )
}

/// Sets or clears the highlight's comment (Paper `H3`). Setting `None` or
/// whitespace deletes only the comment, leaving quote, anchor, and references
/// intact.
pub fn set_comment(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    id: &str,
    comment: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    let cleaned = comment
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(str::to_owned);
    let comment_val = cleaned.clone().map_or(Value::Null, Value::String);
    let updated_val = cleaned
        .as_ref()
        .map_or(Value::Null, |_| Value::String(rows::iso_string(now_ms)));
    edit_fields(
        conn,
        excluded,
        sidecar_dir,
        id,
        &[
            ("comment", Change::Set(comment_val)),
            ("commentUpdatedAt", Change::Set(updated_val)),
        ],
        &["comment", "commentUpdatedAt"],
        false,
        device_id,
        now_ms,
    )
}

/// Soft-deletes a highlight for single-step undo (Paper `E2`/`E3`).
pub fn soft_delete(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    edit_fields(
        conn,
        excluded,
        sidecar_dir,
        id,
        &[(
            "deletedAt",
            Change::Set(Value::String(rows::iso_string(now_ms))),
        )],
        &["deletedAt"],
        true,
        device_id,
        now_ms,
    )
}

/// Restores a soft-deleted highlight in one step (Paper `E3`), keeping its
/// quote, comment, and note/canvas references live.
pub fn undo_delete(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    edit_fields(
        conn,
        excluded,
        sidecar_dir,
        id,
        &[("deletedAt", Change::Set(Value::Null))],
        &["deletedAt"],
        true,
        device_id,
        now_ms,
    )
}

/// Hard-deletes a highlight with a sync tombstone (permanent purge / pending deletes).
pub fn hard_delete(
    conn: &Connection,
    id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Durable<()>, StorageError> {
    outbox::commit(conn, &outbox::Change::delete(ITEM_TYPE, id), now_ms, |tx| {
        tombstone_local(tx, ITEM_TYPE, id, device_id, now_ms)
    })
}

/// Relocates a highlight to a moved/updated PDF or confirmed candidate match
/// (Paper `E4`/`E5`, `H4`). Preserves quote, comment, color, and references.
pub fn relocate(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    id: &str,
    target: &RelocateTarget,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    if target.page == 0 {
        return Err(StorageError::Invalid {
            what: "relocate target page must be >= 1".to_owned(),
        });
    }
    for rect in &target.rects {
        rect.validate()?;
    }

    let previous = get_including_soft_deleted(conn, id)?.ok_or_else(|| StorageError::NotFound {
        what: id.to_owned(),
    })?;

    let mut changes: Vec<(&str, Change)> = Vec::new();
    let mut changed_fields: Vec<&str> = Vec::new();

    if let Some(kind) = target.source_kind {
        changes.push((
            "sourceKind",
            Change::Set(Value::String(kind.as_str().to_owned())),
        ));
        changed_fields.push("sourceKind");
    }
    if let Some(source_id) = &target.source_id {
        if source_id.trim().is_empty() {
            return Err(StorageError::Invalid {
                what: "relocate source_id cannot be empty".to_owned(),
            });
        }
        changes.push(("sourceId", Change::Set(Value::String(source_id.clone()))));
        changed_fields.push("sourceId");
    }
    if let Some(owner_note_id) = &target.owner_note_id {
        changes.push((
            "ownerNoteId",
            Change::Set(owner_note_id.clone().map_or(Value::Null, Value::String)),
        ));
        changed_fields.push("ownerNoteId");
    }
    if let Some(source_hash) = &target.source_hash {
        changes.push((
            "sourceHash",
            Change::Set(source_hash.clone().map_or(Value::Null, Value::String)),
        ));
        changed_fields.push("sourceHash");
    }
    if let Some(filename) = &target.source_filename {
        changes.push((
            "sourceFilename",
            Change::Set(Value::String(filename.clone())),
        ));
        changed_fields.push("sourceFilename");
    }
    changes.push(("page", Change::Set(Value::from(target.page))));
    changed_fields.push("page");
    changes.push((
        "rects",
        Change::Set(
            serde_json::to_value(&target.rects).map_err(|error| StorageError::Failed {
                what: error.to_string(),
            })?,
        ),
    ));
    changed_fields.push("rects");
    changes.push((
        "anchorState",
        Change::Set(Value::String(target.anchor_state.as_str().to_owned())),
    ));
    changed_fields.push("anchorState");

    let updated = edit_fields(
        conn,
        excluded,
        sidecar_dir,
        id,
        &changes,
        &changed_fields,
        false,
        device_id,
        now_ms,
    )?;

    if let Some(dir) = sidecar_dir
        && (previous.source_kind != updated.source_kind || previous.source_id != updated.source_id)
    {
        write_source_sidecar(conn, dir, previous.source_kind, &previous.source_id)?;
    }
    Ok(updated)
}

#[allow(clippy::too_many_arguments)]
fn edit_fields(
    conn: &Connection,
    excluded: &ExcludedPaths,
    sidecar_dir: Option<&Path>,
    id: &str,
    field_changes: &[(&str, Change)],
    clocked_fields: &[&str],
    allow_soft_deleted: bool,
    device_id: &str,
    now_ms: i64,
) -> Result<PdfHighlight, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let Some((raw, sync_deleted)) = load_row_raw(&tx, id)? else {
        return Err(StorageError::NotFound {
            what: id.to_owned(),
        });
    };
    if sync_deleted.is_some() || (!allow_soft_deleted && raw.soft_deleted_at.is_some()) {
        return Err(StorageError::NotFound {
            what: id.to_owned(),
        });
    }
    let stored_row =
        sync_items::load(&tx, ITEM_TYPE, id)?.ok_or_else(|| StorageError::NotFound {
            what: id.to_owned(),
        })?;
    let payload_text = stored_row.payload.ok_or_else(|| StorageError::NotFound {
        what: id.to_owned(),
    })?;
    let stored = StoredPayload::parse(&payload_text).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    let new_clock = clock::increment(
        &stored_clock(stored.object())?.unwrap_or_default(),
        device_id,
    );
    let new_field_clocks = next_field_clocks(
        stored.object(),
        PDF_HIGHLIGHT_SYNCABLE_FIELDS,
        clocked_fields,
        device_id,
    )?;

    let mut all_changes: Vec<(&str, Change)> = field_changes.to_vec();
    all_changes.push(("clock", Change::Set(rows::to_json_value(&new_clock)?)));
    all_changes.push(("fieldClocks", Change::Set(new_field_clocks)));
    all_changes.push((
        "modifiedAt",
        Change::Set(Value::String(rows::iso_string(now_ms))),
    ));

    sync_items::apply_local_edit_with_stored_in(
        &tx,
        ITEM_TYPE,
        id,
        stored,
        stored_row.deleted_at,
        &all_changes,
        now_ms,
    )?;

    let (updated_raw, _) = load_row_raw(&tx, id)?.ok_or_else(|| StorageError::NotFound {
        what: id.to_owned(),
    })?;
    let updated = row_to_highlight(updated_raw)?;
    let privacy_state = resolve_source_privacy(
        &tx,
        excluded,
        updated.source_kind,
        &updated.source_id,
        updated.owner_note_id.as_deref(),
    )?;
    if privacy_state == PdfSourcePrivacy::Syncable {
        outbox::enqueue(&tx, &outbox::Change::upsert(ITEM_TYPE, id), now_ms)?;
    }
    tx.commit().map_err(failed)?;

    if let Some(dir) = sidecar_dir {
        write_source_sidecar(conn, dir, updated.source_kind, &updated.source_id)?;
    }
    Ok(updated)
}
