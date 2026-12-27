//! Specta IPC view and input types for canonical PDF highlights (#1726, #6322).

use memry_core::api::pdf_highlights::{
    CreatePdfHighlightInput, PdfHighlightRecord, PdfHighlightReference, RelocatePdfHighlightInput,
};
use memry_core::domain::pdf_highlights::{
    AnchorState, HighlightColor, HighlightKind, NormalizedRect, PdfSidecarReconcileReport,
    PdfSourceLocalOnlyResult, PdfSourcePrivacy, PdfSyncScopeSummary, SourceKind,
};
use memry_core::domain::search::pdf_highlights::{
    PdfHighlightCanvasRef, PdfHighlightNoteRef, PdfHighlightSearchHit, PdfHighlightUsage,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PdfHighlightKindView {
    Text,
    Area,
}

impl From<HighlightKind> for PdfHighlightKindView {
    fn from(value: HighlightKind) -> Self {
        match value {
            HighlightKind::Text => Self::Text,
            HighlightKind::Area => Self::Area,
        }
    }
}

impl From<PdfHighlightKindView> for HighlightKind {
    fn from(value: PdfHighlightKindView) -> Self {
        match value {
            PdfHighlightKindView::Text => Self::Text,
            PdfHighlightKindView::Area => Self::Area,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PdfHighlightColorView {
    Yellow,
    Green,
    Blue,
    Rose,
    Lavender,
}

impl From<HighlightColor> for PdfHighlightColorView {
    fn from(value: HighlightColor) -> Self {
        match value {
            HighlightColor::Yellow => Self::Yellow,
            HighlightColor::Green => Self::Green,
            HighlightColor::Blue => Self::Blue,
            HighlightColor::Rose => Self::Rose,
            HighlightColor::Lavender => Self::Lavender,
        }
    }
}

impl From<PdfHighlightColorView> for HighlightColor {
    fn from(value: PdfHighlightColorView) -> Self {
        match value {
            PdfHighlightColorView::Yellow => Self::Yellow,
            PdfHighlightColorView::Green => Self::Green,
            PdfHighlightColorView::Blue => Self::Blue,
            PdfHighlightColorView::Rose => Self::Rose,
            PdfHighlightColorView::Lavender => Self::Lavender,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PdfHighlightSourceKindView {
    FileNote,
    Attachment,
}

impl From<SourceKind> for PdfHighlightSourceKindView {
    fn from(value: SourceKind) -> Self {
        match value {
            SourceKind::FileNote => Self::FileNote,
            SourceKind::Attachment => Self::Attachment,
        }
    }
}

impl From<PdfHighlightSourceKindView> for SourceKind {
    fn from(value: PdfHighlightSourceKindView) -> Self {
        match value {
            PdfHighlightSourceKindView::FileNote => Self::FileNote,
            PdfHighlightSourceKindView::Attachment => Self::Attachment,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PdfHighlightAnchorStateView {
    Anchored,
    Ambiguous,
    Unplaced,
}

impl From<AnchorState> for PdfHighlightAnchorStateView {
    fn from(value: AnchorState) -> Self {
        match value {
            AnchorState::Anchored => Self::Anchored,
            AnchorState::Ambiguous => Self::Ambiguous,
            AnchorState::Unplaced => Self::Unplaced,
        }
    }
}

impl From<PdfHighlightAnchorStateView> for AnchorState {
    fn from(value: PdfHighlightAnchorStateView) -> Self {
        match value {
            PdfHighlightAnchorStateView::Anchored => Self::Anchored,
            PdfHighlightAnchorStateView::Ambiguous => Self::Ambiguous,
            PdfHighlightAnchorStateView::Unplaced => Self::Unplaced,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightRectView {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl From<NormalizedRect> for PdfHighlightRectView {
    fn from(rect: NormalizedRect) -> Self {
        Self {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }
    }
}

impl From<PdfHighlightRectView> for NormalizedRect {
    fn from(rect: PdfHighlightRectView) -> Self {
        Self {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PdfHighlightSourcePrivacyView {
    Syncable,
    LocalOnly,
    Excluded,
}

impl From<PdfSourcePrivacy> for PdfHighlightSourcePrivacyView {
    fn from(value: PdfSourcePrivacy) -> Self {
        match value {
            PdfSourcePrivacy::Syncable => Self::Syncable,
            PdfSourcePrivacy::LocalOnly => Self::LocalOnly,
            PdfSourcePrivacy::Excluded => Self::Excluded,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightView {
    pub id: String,
    pub kind: PdfHighlightKindView,
    pub color: PdfHighlightColorView,
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: u32,
    pub quote: Option<String>,
    pub prefix: Option<String>,
    pub suffix: Option<String>,
    pub rects: Vec<PdfHighlightRectView>,
    pub anchor_state: PdfHighlightAnchorStateView,
    pub comment: Option<String>,
    pub comment_updated_at: Option<i64>,
    pub deleted_at: Option<i64>,
    pub created_at: i64,
    pub modified_at: i64,
}

impl From<PdfHighlightRecord> for PdfHighlightView {
    fn from(record: PdfHighlightRecord) -> Self {
        Self {
            id: record.id,
            kind: record.kind.into(),
            color: record.color.into(),
            source_kind: record.source_kind.into(),
            source_id: record.source_id,
            owner_note_id: record.owner_note_id,
            source_hash: record.source_hash,
            source_filename: record.source_filename,
            page: record.page,
            quote: record.quote,
            prefix: record.prefix,
            suffix: record.suffix,
            rects: record.rects.into_iter().map(Into::into).collect(),
            anchor_state: record.anchor_state.into(),
            comment: record.comment,
            comment_updated_at: record.comment_updated_at,
            deleted_at: record.deleted_at,
            created_at: record.created_at,
            modified_at: record.modified_at,
        }
    }
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightCreateInput {
    #[serde(default)]
    #[specta(optional)]
    pub id: Option<String>,
    pub kind: PdfHighlightKindView,
    pub color: PdfHighlightColorView,
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub owner_note_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub page: u32,
    #[serde(default)]
    #[specta(optional)]
    pub quote: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub prefix: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub suffix: Option<String>,
    pub rects: Vec<PdfHighlightRectView>,
    #[serde(default)]
    #[specta(optional)]
    pub anchor_state: Option<PdfHighlightAnchorStateView>,
    #[serde(default)]
    #[specta(optional)]
    pub comment: Option<String>,
}

impl From<PdfHighlightCreateInput> for CreatePdfHighlightInput {
    fn from(input: PdfHighlightCreateInput) -> Self {
        Self {
            id: input.id,
            kind: input.kind.into(),
            color: input.color.into(),
            source_kind: input.source_kind.into(),
            source_id: input.source_id,
            owner_note_id: input.owner_note_id,
            source_hash: input.source_hash,
            source_filename: input.source_filename,
            page: input.page,
            quote: input.quote,
            prefix: input.prefix,
            suffix: input.suffix,
            rects: input.rects.into_iter().map(Into::into).collect(),
            anchor_state: input
                .anchor_state
                .map(Into::into)
                .unwrap_or(AnchorState::Anchored),
            comment: input.comment,
        }
    }
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightListInput {
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightRecolorInput {
    pub id: String,
    pub color: PdfHighlightColorView,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSetCommentInput {
    pub id: String,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightRelocateInput {
    pub id: String,
    #[serde(default)]
    #[specta(optional)]
    pub source_kind: Option<PdfHighlightSourceKindView>,
    #[serde(default)]
    #[specta(optional)]
    pub source_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub owner_note_id: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub clear_owner_note_id: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub source_hash: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub clear_source_hash: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub source_filename: Option<String>,
    pub page: u32,
    pub rects: Vec<PdfHighlightRectView>,
    pub anchor_state: PdfHighlightAnchorStateView,
}

impl From<PdfHighlightRelocateInput> for (String, RelocatePdfHighlightInput) {
    fn from(input: PdfHighlightRelocateInput) -> Self {
        (
            input.id,
            RelocatePdfHighlightInput {
                source_kind: input.source_kind.map(Into::into),
                source_id: input.source_id,
                owner_note_id: input.owner_note_id,
                clear_owner_note_id: input.clear_owner_note_id.unwrap_or(false),
                source_hash: input.source_hash,
                clear_source_hash: input.clear_source_hash.unwrap_or(false),
                source_filename: input.source_filename,
                page: input.page,
                rects: input.rects.into_iter().map(Into::into).collect(),
                anchor_state: input.anchor_state.into(),
            },
        )
    }
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PdfHighlightResolveSourceInput {
    FileNote {
        #[serde(rename = "fileId")]
        file_id: String,
    },
    Attachment {
        #[serde(rename = "noteId")]
        note_id: String,
        url: String,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightResolvedSourceView {
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_hash: Option<String>,
    pub source_filename: String,
    pub privacy: PdfHighlightSourcePrivacyView,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSourceInput {
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub owner_note_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSetLocalOnlyInput {
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
    #[serde(default)]
    #[specta(optional)]
    pub owner_note_id: Option<String>,
    pub local_only: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSyncScopeSummaryView {
    pub source_filename: String,
    pub pdf_size_bytes: i64,
    pub highlight_count: u32,
    pub comment_count: u32,
}

impl From<PdfSyncScopeSummary> for PdfHighlightSyncScopeSummaryView {
    fn from(summary: PdfSyncScopeSummary) -> Self {
        Self {
            source_filename: summary.source_filename,
            pdf_size_bytes: i64::try_from(summary.pdf_size_bytes).unwrap_or(i64::MAX),
            highlight_count: summary.highlight_count,
            comment_count: summary.comment_count,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSourceLocalOnlyResultView {
    pub changed: bool,
    pub local_only: bool,
    pub cancelled_highlight_count: u32,
    pub cancelled_total_count: u32,
    pub queued_highlight_count: u32,
}

impl From<PdfSourceLocalOnlyResult> for PdfHighlightSourceLocalOnlyResultView {
    fn from(result: PdfSourceLocalOnlyResult) -> Self {
        Self {
            changed: result.changed,
            local_only: result.local_only,
            cancelled_highlight_count: result.cancelled_highlight_count,
            cancelled_total_count: result.cancelled_total_count,
            queued_highlight_count: result.queued_highlight_count,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(tag = "status", rename_all = "camelCase")]
#[allow(clippy::large_enum_variant)]
pub enum PdfHighlightReferenceView {
    Active {
        highlight: PdfHighlightView,
        privacy: PdfHighlightSourcePrivacyView,
    },
    Deleted {
        page: u32,
    },
    Excluded,
    NotFound,
}

impl From<PdfHighlightReference> for PdfHighlightReferenceView {
    fn from(value: PdfHighlightReference) -> Self {
        match value {
            PdfHighlightReference::Active { highlight, privacy } => Self::Active {
                highlight: highlight.into(),
                privacy: privacy.into(),
            },
            PdfHighlightReference::Deleted { page } => Self::Deleted { page },
            PdfHighlightReference::Excluded => Self::Excluded,
            PdfHighlightReference::NotFound => Self::NotFound,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSearchHitView {
    pub id: String,
    pub source_kind: PdfHighlightSourceKindView,
    pub source_id: String,
    pub owner_note_id: Option<String>,
    pub source_filename: String,
    pub page: u32,
    pub kind: PdfHighlightKindView,
    pub color: PdfHighlightColorView,
    pub quote: Option<String>,
    pub comment: Option<String>,
    pub score: f64,
}

impl From<PdfHighlightSearchHit> for PdfHighlightSearchHitView {
    fn from(hit: PdfHighlightSearchHit) -> Self {
        Self {
            id: hit.id,
            source_kind: hit.source_kind.into(),
            source_id: hit.source_id,
            owner_note_id: hit.owner_note_id,
            source_filename: hit.source_filename,
            page: hit.page,
            kind: hit.kind.into(),
            color: hit.color.into(),
            quote: hit.quote,
            comment: hit.comment,
            score: hit.score,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightNoteRefView {
    pub note_id: String,
    pub title: String,
}

impl From<PdfHighlightNoteRef> for PdfHighlightNoteRefView {
    fn from(item: PdfHighlightNoteRef) -> Self {
        Self {
            note_id: item.note_id,
            title: item.title,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightCanvasRefView {
    pub canvas_id: String,
    pub title: Option<String>,
}

impl From<PdfHighlightCanvasRef> for PdfHighlightCanvasRefView {
    fn from(item: PdfHighlightCanvasRef) -> Self {
        Self {
            canvas_id: item.canvas_id,
            title: item.title,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightUsageView {
    pub notes: Vec<PdfHighlightNoteRefView>,
    pub canvases: Vec<PdfHighlightCanvasRefView>,
    pub total_count: u32,
    pub redacted: bool,
}

impl From<PdfHighlightUsage> for PdfHighlightUsageView {
    fn from(usage: PdfHighlightUsage) -> Self {
        Self {
            notes: usage.notes.into_iter().map(Into::into).collect(),
            canvases: usage.canvases.into_iter().map(Into::into).collect(),
            total_count: usage.total_count,
            redacted: usage.redacted,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightSidecarReportView {
    pub files_scanned: u32,
    pub highlights_applied: u32,
    pub highlights_skipped: u32,
    pub files_rejected: u32,
}

impl From<PdfSidecarReconcileReport> for PdfHighlightSidecarReportView {
    fn from(report: PdfSidecarReconcileReport) -> Self {
        Self {
            files_scanned: report.files_scanned,
            highlights_applied: report.highlights_applied,
            highlights_skipped: report.highlights_skipped,
            files_rejected: report.files_rejected,
        }
    }
}
