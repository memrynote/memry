//! Desktop service layer over `memry_core::api::pdf_highlights::PdfHighlights` (#1726, #6322).
//!
//! Resolves vault PDF file-notes and managed `/pdf` attachments into canonical
//! highlight sources without ever modifying PDF bytes on disk, then delegates all
//! persistence, sync outbox enqueueing, privacy boundaries, FTS search, backlinks,
//! and vault sidecars to `memry-core`.

pub mod types;

use std::fs::File;
use std::io::{BufReader, Read as _};
use std::path::Path;
use std::sync::Arc;

use memry_core::api::auth::ensure_device_identity;
use memry_core::api::errors::{AuthError, StorageError};
use memry_core::api::pdf_highlights::{PdfHighlightRecord, PdfHighlightReference, PdfHighlights};
use memry_core::domain::pdf_highlights::SourceKind;
use memry_core::seams::secure_store::SecureStore;
use sha2::{Digest as _, Sha256};

use crate::attachments;
use crate::session::OpenVault;

pub use types::{
    PdfHighlightAnchorStateView, PdfHighlightCanvasRefView, PdfHighlightColorView,
    PdfHighlightCreateInput, PdfHighlightKindView, PdfHighlightListInput, PdfHighlightNoteRefView,
    PdfHighlightRecolorInput, PdfHighlightRectView, PdfHighlightReferenceView,
    PdfHighlightRelocateInput, PdfHighlightResolveSourceInput, PdfHighlightResolvedSourceView,
    PdfHighlightSearchHitView, PdfHighlightSetCommentInput, PdfHighlightSetLocalOnlyInput,
    PdfHighlightSidecarReportView, PdfHighlightSourceInput, PdfHighlightSourceKindView,
    PdfHighlightSourceLocalOnlyResultView, PdfHighlightSourcePrivacyView,
    PdfHighlightSyncScopeSummaryView, PdfHighlightUsageView, PdfHighlightView,
};

#[derive(Debug, thiserror::Error)]
pub enum PdfHighlightServiceError {
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error("{0}")]
    Invalid(String),
}

fn open_handle(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
) -> Result<Arc<PdfHighlights>, PdfHighlightServiceError> {
    ensure_device_identity(store.clone())?;
    Ok(open.vault.pdf_highlights(store)?)
}

fn sha256_file_if_present(path: &Path) -> Option<String> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = reader.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("sha256:{}", hex::encode(hasher.finalize())))
}

fn filename_of(rel: &str) -> String {
    rel.rsplit('/').next().unwrap_or(rel).to_owned()
}

fn rebind_orphaned_file_note_for_record(
    open: &OpenVault,
    handle: &PdfHighlights,
    record: &PdfHighlightRecord,
) -> Result<bool, PdfHighlightServiceError> {
    if record.source_kind != SourceKind::FileNote {
        return Ok(false);
    }
    let Some(expected_hash) = record.source_hash.as_deref() else {
        return Ok(false);
    };
    if open.vault.note_files().by_id(&record.source_id)?.is_some() {
        return Ok(false);
    }
    let mut pdf_candidates: Vec<(bool, String, String)> = open
        .vault
        .note_files()
        .list_paths()?
        .into_iter()
        .filter(|(_, path)| {
            Path::new(path)
                .extension()
                .and_then(|ext| ext.to_str())
                .is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        })
        .map(|(note_id, path)| {
            let exact_name = filename_of(&path) == record.source_filename;
            (exact_name, note_id, path)
        })
        .collect();
    // Check filename-matching PDFs first so the common case hashes at most one file.
    pdf_candidates.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.2.cmp(&b.2)));
    for (_, note_id, rel_path) in pdf_candidates {
        let disk_path = open.path.join(&rel_path);
        if sha256_file_if_present(&disk_path).as_deref() == Some(expected_hash) {
            let rebound = handle.rebind_orphaned_file_note_by_hash(expected_hash, &note_id)?;
            // Another reader may have rebound the row while we hashed the PDF.
            return Ok(rebound > 0 || record.source_id != note_id);
        }
    }
    Ok(false)
}

/// Resolves either a standalone vault PDF (`FileNote`) or an embedded `/pdf` block
/// (`Attachment`) into its canonical highlight source identifier, read-only SHA-256
/// content hash, and effective privacy boundary.
pub fn resolve_source(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightResolveSourceInput,
) -> Result<PdfHighlightResolvedSourceView, PdfHighlightServiceError> {
    let handle = open_handle(open, store)?;
    match input {
        PdfHighlightResolveSourceInput::FileNote { file_id } => {
            let row =
                open.vault
                    .note_files()
                    .by_id(&file_id)?
                    .ok_or_else(|| StorageError::NotFound {
                        what: format!("pdf file `{file_id}`"),
                    })?;
            let disk_path = open.path.join(&row.path);
            let source_hash = sha256_file_if_present(&disk_path);
            if let Some(hash) = source_hash.as_deref() {
                handle.rebind_orphaned_file_note_by_hash(hash, &file_id)?;
            }
            let privacy = handle.source_privacy(SourceKind::FileNote, file_id.clone(), None)?;
            Ok(PdfHighlightResolvedSourceView {
                source_kind: PdfHighlightSourceKindView::FileNote,
                source_id: file_id,
                owner_note_id: None,
                source_hash,
                source_filename: filename_of(&row.path),
                privacy: privacy.into(),
            })
        }
        PdfHighlightResolveSourceInput::Attachment { note_id, url } => {
            let note_path = open
                .vault
                .note_files()
                .by_id(&note_id)?
                .map(|row| row.path)
                .ok_or_else(|| StorageError::NotFound {
                    what: format!("owner note `{note_id}`"),
                })?;
            let resolved = attachments::resolve(&open.path, &note_id, &note_path, &url)
                .map_err(|error| PdfHighlightServiceError::Invalid(error.to_string()))?;
            let source_hash = resolved.path.as_deref().and_then(sha256_file_if_present);

            // If the embedded URL points to an indexed vault PDF file-note, share that
            // canonical `file_note` identity with the standalone PDF viewer.
            if let Some(file_row) = open.vault.note_files().by_path(&resolved.rel)?
                && file_row.file_type == "pdf"
            {
                if let Some(hash) = source_hash.as_deref() {
                    handle.rebind_orphaned_file_note_by_hash(hash, &file_row.note_id)?;
                }
                let privacy =
                    handle.source_privacy(SourceKind::FileNote, file_row.note_id.clone(), None)?;
                return Ok(PdfHighlightResolvedSourceView {
                    source_kind: PdfHighlightSourceKindView::FileNote,
                    source_id: file_row.note_id,
                    owner_note_id: None,
                    source_hash,
                    source_filename: filename_of(&resolved.rel),
                    privacy: privacy.into(),
                });
            }

            let source_id = resolved.rel;
            let privacy = handle.source_privacy(
                SourceKind::Attachment,
                source_id.clone(),
                Some(note_id.clone()),
            )?;
            Ok(PdfHighlightResolvedSourceView {
                source_kind: PdfHighlightSourceKindView::Attachment,
                source_id: source_id.clone(),
                owner_note_id: Some(note_id),
                source_hash,
                source_filename: filename_of(&source_id),
                privacy: privacy.into(),
            })
        }
    }
}

pub fn list(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightListInput,
) -> Result<Vec<PdfHighlightView>, PdfHighlightServiceError> {
    let rows =
        open_handle(open, store)?.list_for_source(input.source_kind.into(), input.source_id)?;
    Ok(rows.into_iter().map(Into::into).collect())
}

pub fn get(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    id: String,
) -> Result<Option<PdfHighlightView>, PdfHighlightServiceError> {
    let handle = open_handle(open, store)?;
    let Some(record) = handle.get(id.clone())? else {
        return Ok(None);
    };
    if rebind_orphaned_file_note_for_record(open, &handle, &record)? {
        return Ok(handle.get(id)?.map(Into::into));
    }
    Ok(Some(record.into()))
}

pub fn resolve_reference(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    id: String,
) -> Result<PdfHighlightReferenceView, PdfHighlightServiceError> {
    let handle = open_handle(open, store)?;
    let resolved = handle.resolve_reference(id.clone())?;
    if let PdfHighlightReference::Active { ref highlight, .. } = resolved
        && rebind_orphaned_file_note_for_record(open, &handle, highlight)?
    {
        return Ok(handle.resolve_reference(id)?.into());
    }
    Ok(resolved.into())
}

pub fn create(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightCreateInput,
) -> Result<PdfHighlightView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?.create(input.into())?.into())
}

pub fn recolor(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightRecolorInput,
) -> Result<PdfHighlightView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?
        .recolor(input.id, input.color.into())?
        .into())
}

pub fn set_comment(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightSetCommentInput,
) -> Result<PdfHighlightView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?
        .set_comment(input.id, input.comment)?
        .into())
}

pub fn soft_delete(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    id: String,
) -> Result<PdfHighlightView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?.soft_delete(id)?.into())
}

pub fn undo_delete(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    id: String,
) -> Result<PdfHighlightView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?.undo_delete(id)?.into())
}

pub fn relocate(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightRelocateInput,
) -> Result<PdfHighlightView, PdfHighlightServiceError> {
    let (id, target) = input.into();
    Ok(open_handle(open, store)?.relocate(id, target)?.into())
}

pub fn source_privacy(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightSourceInput,
) -> Result<PdfHighlightSourcePrivacyView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?
        .source_privacy(
            input.source_kind.into(),
            input.source_id,
            input.owner_note_id,
        )?
        .into())
}

pub fn sync_enable_scope(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightSourceInput,
) -> Result<PdfHighlightSyncScopeSummaryView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?
        .sync_enable_scope_summary(
            input.source_kind.into(),
            input.source_id,
            input.owner_note_id,
        )?
        .into())
}

pub fn set_source_local_only(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    input: PdfHighlightSetLocalOnlyInput,
) -> Result<PdfHighlightSourceLocalOnlyResultView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?
        .set_source_local_only(
            input.source_kind.into(),
            input.source_id,
            input.owner_note_id,
            input.local_only,
        )?
        .into())
}

pub fn search(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    query: String,
    limit: Option<u32>,
) -> Result<Vec<PdfHighlightSearchHitView>, PdfHighlightServiceError> {
    let hits = open_handle(open, store)?.search(query, limit.unwrap_or(50))?;
    Ok(hits.into_iter().map(Into::into).collect())
}

pub fn used_in(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
    id: String,
) -> Result<PdfHighlightUsageView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?.used_in(id)?.into())
}

pub fn reconcile_sidecars(
    open: &OpenVault,
    store: Arc<dyn SecureStore>,
) -> Result<PdfHighlightSidecarReportView, PdfHighlightServiceError> {
    Ok(open_handle(open, store)?.reconcile_sidecars(None)?.into())
}
