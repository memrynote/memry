//! UniFFI surface for canonical PDF highlights (#1726, #8040).
//!
//! Exposes highlight CRUD, cross-engine anchor matching, geometry
//! normalization, privacy boundaries (`local_only`, `ExcludedPaths`, scope
//! summary), search, `used_in` backlinks, relocation, and vault sidecar
//! reconciliation so desktop (pdf.js) and iOS (PDFKit) share one owner.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::api::auth::LocalDevice;
use crate::api::errors::{AuthError, StorageError};
use crate::api::excluded_paths::ExcludedPaths;
use crate::domain::pdf_highlights::{
    self, AnchorState, HighlightColor, HighlightKind, HighlightReference, NewHighlight,
    NormalizedRect, PdfAnchorMatchResult, PdfAnchorQuery, PdfHighlight, PdfPageTextInput,
    PdfPointRect, PdfSidecarReconcileReport, PdfSourceLocalOnlyResult, PdfSourcePrivacy,
    PdfSyncScopeSummary, RelocateTarget, SourceKind,
};
use crate::domain::search::pdf_highlights::{
    self as highlight_search, PdfHighlightSearchHit, PdfHighlightUsage,
};
use crate::seams::secure_store::SecureStore;
use crate::storage::{Db, open_index};

/// UniFFI record mirroring [`PdfHighlight`].
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct PdfHighlightRecord {
    pub id: String,
    pub kind: HighlightKind,
    pub color: HighlightColor,
    pub source_kind: SourceKind,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: u32,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
    pub comment: Option<String>,
    pub comment_updated_at: Option<i64>,
    pub deleted_at: Option<i64>,
    pub created_at: i64,
    pub modified_at: i64,
}

impl From<PdfHighlight> for PdfHighlightRecord {
    fn from(hl: PdfHighlight) -> Self {
        Self {
            id: hl.id,
            kind: hl.kind,
            color: hl.color,
            source_kind: hl.source_kind,
            source_id: hl.source_id,
            owner_note_id: hl.owner_note_id,
            source_hash: hl.source_hash,
            source_filename: hl.source_filename,
            page: hl.page,
            quote: hl.quote,
            prefix: hl.prefix,
            suffix: hl.suffix,
            rects: hl.rects,
            anchor_state: hl.anchor_state,
            comment: hl.comment,
            comment_updated_at: hl.comment_updated_at,
            deleted_at: hl.deleted_at,
            created_at: hl.created_at,
            modified_at: hl.modified_at,
        }
    }
}

/// Input record for creating a canonical PDF highlight across FFI.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct CreatePdfHighlightInput {
    #[uniffi(default = None)]
    pub id: Option<String>,
    pub kind: HighlightKind,
    pub color: HighlightColor,
    pub source_kind: SourceKind,
    pub source_id: String,
    #[uniffi(default = None)]
    pub owner_note_id: Option<String>,
    #[uniffi(default = None)]
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: u32,
    #[uniffi(default = None)]
    pub quote: Option<String>,
    #[uniffi(default = None)]
    pub prefix: Option<String>,
    #[uniffi(default = None)]
    pub suffix: Option<String>,
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
    #[uniffi(default = None)]
    pub comment: Option<String>,
}

/// Input record for relocating a highlight to a moved/updated PDF or confirmed candidate.
#[derive(Debug, Clone, PartialEq, uniffi::Record)]
pub struct RelocatePdfHighlightInput {
    #[uniffi(default = None)]
    pub source_kind: Option<SourceKind>,
    #[uniffi(default = None)]
    pub source_id: Option<String>,
    #[uniffi(default = None)]
    pub owner_note_id: Option<String>,
    #[uniffi(default = false)]
    pub clear_owner_note_id: bool,
    #[uniffi(default = None)]
    pub source_hash: Option<String>,
    #[uniffi(default = false)]
    pub clear_source_hash: bool,
    #[uniffi(default = None)]
    pub source_filename: Option<String>,
    pub page: u32,
    pub rects: Vec<NormalizedRect>,
    pub anchor_state: AnchorState,
}

/// Redaction-safe lookup outcome for a `memry://pdf-highlight/<id>` reference.
#[derive(Debug, Clone, PartialEq, uniffi::Enum)]
#[allow(clippy::large_enum_variant)]
pub enum PdfHighlightReference {
    Active {
        highlight: PdfHighlightRecord,
        privacy: PdfSourcePrivacy,
    },
    Deleted {
        page: u32,
    },
    Excluded,
    NotFound,
}

impl From<HighlightReference> for PdfHighlightReference {
    fn from(value: HighlightReference) -> Self {
        match value {
            HighlightReference::Active { highlight, privacy } => Self::Active {
                highlight: (*highlight).into(),
                privacy,
            },
            HighlightReference::Deleted { page } => Self::Deleted { page },
            HighlightReference::Excluded => Self::Excluded,
            HighlightReference::NotFound => Self::NotFound,
        }
    }
}

/// Stateless cross-engine anchor matcher exported directly over UniFFI.
#[uniffi::export]
pub fn match_pdf_highlight_anchor(
    query: PdfAnchorQuery,
    pages: Vec<PdfPageTextInput>,
) -> PdfAnchorMatchResult {
    pdf_highlights::match_anchor(&query, &pages)
}

/// Stateless PDF coordinate normalizer (CropBox + Rotate -> normalized `[0, 1]`).
#[uniffi::export]
pub fn normalize_pdf_highlight_rect(
    rect: PdfPointRect,
    crop_box: PdfPointRect,
    rotation_deg: i32,
) -> NormalizedRect {
    pdf_highlights::normalize_pdf_rect(rect, crop_box, rotation_deg)
}

/// Canonical PDF highlight store bound to one opened vault.
#[derive(uniffi::Object)]
pub struct PdfHighlights {
    db: Db,
    directory: String,
    excluded: ExcludedPaths,
    device_id: String,
}

impl PdfHighlights {
    pub(crate) fn over(
        db: Db,
        directory: String,
        excluded: ExcludedPaths,
        store: &Arc<dyn SecureStore>,
    ) -> Result<Self, AuthError> {
        Ok(Self::for_device(
            db,
            directory,
            excluded,
            &LocalDevice::from_store(store.as_ref())?,
        ))
    }

    pub(crate) fn for_device(
        db: Db,
        directory: String,
        excluded: ExcludedPaths,
        device: &LocalDevice,
    ) -> Self {
        Self {
            db,
            directory,
            excluded,
            device_id: device.device_id().to_owned(),
        }
    }

    fn sidecar_dir(&self) -> PathBuf {
        pdf_highlights::resolve_sidecar_dir(Path::new(&self.directory))
    }

    /// Rebinds sidecar-restored orphaned `file_note` highlights matching
    /// `source_hash` to the freshly indexed `new_file_id` (desktop-only, not on
    /// the UniFFI surface).
    pub fn rebind_orphaned_file_note_by_hash(
        &self,
        source_hash: &str,
        new_file_id: &str,
    ) -> Result<u32, StorageError> {
        let sidecar_dir = self.sidecar_dir();
        let hash = source_hash.to_owned();
        let file_id = new_file_id.to_owned();
        self.db.call_blocking(move |conn| {
            pdf_highlights::rebind_orphaned_file_note_by_hash(
                conn,
                Some(&sidecar_dir),
                &hash,
                &file_id,
                now_ms(),
            )
        })
    }

    fn refresh_fts_if_index_present(&self, id: &str) {
        let index_path = Path::new(&self.directory).join("index.db");
        if !index_path.is_file() {
            return;
        }
        let opened = match open_index(&index_path) {
            Ok(opened) => opened,
            Err(error) => {
                tracing::warn!(%error, highlight_id = id, "failed to open index.db for pdf highlight FTS refresh");
                return;
            }
        };
        let id_owned = id.to_owned();
        if let Err(error) = self.db.read_blocking(|data| {
            opened
                .db
                .call_blocking(|index| highlight_search::upsert(data, index, &id_owned))
        }) {
            tracing::warn!(%error, highlight_id = id, "failed to refresh pdf highlight FTS row");
        }
    }
}

#[uniffi::export]
impl PdfHighlights {
    pub fn create(
        &self,
        input: CreatePdfHighlightInput,
    ) -> Result<PdfHighlightRecord, StorageError> {
        let excluded = self.excluded.clone();
        let sidecar_dir = self.sidecar_dir();
        let device_id = self.device_id.clone();
        let new_hl = NewHighlight {
            id: input.id,
            kind: input.kind,
            color: input.color,
            source_kind: input.source_kind,
            source_id: input.source_id,
            owner_note_id: input.owner_note_id,
            source_hash: input.source_hash,
            source_filename: input.source_filename,
            page: input.page,
            quote: input.quote,
            prefix: input.prefix,
            suffix: input.suffix,
            rects: input.rects,
            anchor_state: input.anchor_state,
            comment: input.comment,
        };
        let created = self.db.call_blocking(move |conn| {
            pdf_highlights::create(
                conn,
                &excluded,
                Some(&sidecar_dir),
                &new_hl,
                &device_id,
                now_ms(),
            )
        })?;
        self.refresh_fts_if_index_present(&created.id);
        Ok(created.into())
    }

    pub fn get(&self, id: String) -> Result<Option<PdfHighlightRecord>, StorageError> {
        let excluded = self.excluded.clone();
        self.db.read_blocking(move |conn| {
            match pdf_highlights::resolve_reference(conn, &excluded, &id)? {
                HighlightReference::Active { highlight, .. } => Ok(Some((*highlight).into())),
                HighlightReference::Deleted { .. }
                | HighlightReference::Excluded
                | HighlightReference::NotFound => Ok(None),
            }
        })
    }

    pub fn resolve_reference(&self, id: String) -> Result<PdfHighlightReference, StorageError> {
        let excluded = self.excluded.clone();
        self.db.read_blocking(move |conn| {
            Ok(pdf_highlights::resolve_reference(conn, &excluded, &id)?.into())
        })
    }

    pub fn list_for_source(
        &self,
        source_kind: SourceKind,
        source_id: String,
    ) -> Result<Vec<PdfHighlightRecord>, StorageError> {
        let excluded = self.excluded.clone();
        self.db.read_blocking(move |conn| {
            let privacy = pdf_highlights::resolve_source_privacy(
                conn,
                &excluded,
                source_kind,
                &source_id,
                None,
            )?;
            if privacy == PdfSourcePrivacy::Excluded {
                return Ok(Vec::new());
            }
            let mut visible = Vec::new();
            for hl in pdf_highlights::list_for_source(conn, source_kind, &source_id)? {
                let row_privacy = pdf_highlights::resolve_source_privacy(
                    conn,
                    &excluded,
                    hl.source_kind,
                    &hl.source_id,
                    hl.owner_note_id.as_deref(),
                )?;
                if row_privacy != PdfSourcePrivacy::Excluded {
                    visible.push(PdfHighlightRecord::from(hl));
                }
            }
            Ok(visible)
        })
    }

    pub fn recolor(
        &self,
        id: String,
        color: HighlightColor,
    ) -> Result<PdfHighlightRecord, StorageError> {
        let excluded = self.excluded.clone();
        let sidecar_dir = self.sidecar_dir();
        let device_id = self.device_id.clone();
        let updated = self.db.call_blocking(move |conn| {
            pdf_highlights::recolor(
                conn,
                &excluded,
                Some(&sidecar_dir),
                &id,
                color,
                &device_id,
                now_ms(),
            )
        })?;
        Ok(updated.into())
    }

    pub fn set_comment(
        &self,
        id: String,
        comment: Option<String>,
    ) -> Result<PdfHighlightRecord, StorageError> {
        let excluded = self.excluded.clone();
        let sidecar_dir = self.sidecar_dir();
        let device_id = self.device_id.clone();
        let updated = self.db.call_blocking(move |conn| {
            pdf_highlights::set_comment(
                conn,
                &excluded,
                Some(&sidecar_dir),
                &id,
                comment.as_deref(),
                &device_id,
                now_ms(),
            )
        })?;
        self.refresh_fts_if_index_present(&updated.id);
        Ok(updated.into())
    }

    pub fn soft_delete(&self, id: String) -> Result<PdfHighlightRecord, StorageError> {
        let excluded = self.excluded.clone();
        let sidecar_dir = self.sidecar_dir();
        let device_id = self.device_id.clone();
        let deleted = self.db.call_blocking(move |conn| {
            pdf_highlights::soft_delete(
                conn,
                &excluded,
                Some(&sidecar_dir),
                &id,
                &device_id,
                now_ms(),
            )
        })?;
        self.refresh_fts_if_index_present(&deleted.id);
        Ok(deleted.into())
    }

    pub fn undo_delete(&self, id: String) -> Result<PdfHighlightRecord, StorageError> {
        let excluded = self.excluded.clone();
        let sidecar_dir = self.sidecar_dir();
        let device_id = self.device_id.clone();
        let restored = self.db.call_blocking(move |conn| {
            pdf_highlights::undo_delete(
                conn,
                &excluded,
                Some(&sidecar_dir),
                &id,
                &device_id,
                now_ms(),
            )
        })?;
        self.refresh_fts_if_index_present(&restored.id);
        Ok(restored.into())
    }

    pub fn relocate(
        &self,
        id: String,
        target: RelocatePdfHighlightInput,
    ) -> Result<PdfHighlightRecord, StorageError> {
        let excluded = self.excluded.clone();
        let sidecar_dir = self.sidecar_dir();
        let device_id = self.device_id.clone();
        let domain_target = RelocateTarget {
            source_kind: target.source_kind,
            source_id: target.source_id,
            owner_note_id: if target.clear_owner_note_id {
                Some(None)
            } else {
                target.owner_note_id.map(Some)
            },
            source_hash: if target.clear_source_hash {
                Some(None)
            } else {
                target.source_hash.map(Some)
            },
            source_filename: target.source_filename,
            page: target.page,
            rects: target.rects,
            anchor_state: target.anchor_state,
        };
        let updated = self.db.call_blocking(move |conn| {
            pdf_highlights::relocate(
                conn,
                &excluded,
                Some(&sidecar_dir),
                &id,
                &domain_target,
                &device_id,
                now_ms(),
            )
        })?;
        self.refresh_fts_if_index_present(&updated.id);
        Ok(updated.into())
    }

    pub fn source_privacy(
        &self,
        source_kind: SourceKind,
        source_id: String,
        owner_note_id: Option<String>,
    ) -> Result<PdfSourcePrivacy, StorageError> {
        let excluded = self.excluded.clone();
        self.db.read_blocking(move |conn| {
            pdf_highlights::resolve_source_privacy(
                conn,
                &excluded,
                source_kind,
                &source_id,
                owner_note_id.as_deref(),
            )
        })
    }

    pub fn sync_enable_scope_summary(
        &self,
        source_kind: SourceKind,
        source_id: String,
        owner_note_id: Option<String>,
    ) -> Result<PdfSyncScopeSummary, StorageError> {
        self.db.read_blocking(move |conn| {
            pdf_highlights::sync_enable_scope_summary(
                conn,
                source_kind,
                &source_id,
                owner_note_id.as_deref(),
            )
        })
    }

    pub fn set_source_local_only(
        &self,
        source_kind: SourceKind,
        source_id: String,
        owner_note_id: Option<String>,
        local_only: bool,
    ) -> Result<PdfSourceLocalOnlyResult, StorageError> {
        let excluded = self.excluded.clone();
        self.db.call_blocking(move |conn| {
            pdf_highlights::set_source_local_only(
                conn,
                &excluded,
                source_kind,
                &source_id,
                owner_note_id.as_deref(),
                local_only,
                now_ms(),
            )
        })
    }

    pub fn search(
        &self,
        query: String,
        limit: u32,
    ) -> Result<Vec<PdfHighlightSearchHit>, StorageError> {
        let opened = open_index(&Path::new(&self.directory).join("index.db"))?;
        let excluded = self.excluded.clone();
        self.db.read_blocking(move |data| {
            opened.db.call_blocking(|index| {
                highlight_search::reindex(data, index, false)?;
                highlight_search::search(data, index, &excluded, &query, limit as usize)
            })
        })
    }

    pub fn used_in(&self, highlight_id: String) -> Result<PdfHighlightUsage, StorageError> {
        let opened = open_index(&Path::new(&self.directory).join("index.db"))?;
        let excluded = self.excluded.clone();
        self.db.read_blocking(move |data| {
            opened.db.read_blocking(|index| {
                highlight_search::used_in(data, index, &excluded, &highlight_id)
            })
        })
    }

    pub fn reconcile_sidecars(
        &self,
        vault_dir: Option<String>,
    ) -> Result<PdfSidecarReconcileReport, StorageError> {
        let dir = match vault_dir {
            Some(path) => pdf_highlights::resolve_sidecar_dir(Path::new(&path)),
            None => self.sidecar_dir(),
        };
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            pdf_highlights::reconcile_sidecars(conn, &dir, Some(&device_id), now_ms())
        })
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}
