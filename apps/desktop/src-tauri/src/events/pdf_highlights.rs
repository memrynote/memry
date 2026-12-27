//! Typed events for canonical PDF highlights (`pdf-highlights:changed`, #1726, #6322).

use memry_desktop::pdf_highlights::PdfHighlightSourceKindView;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PdfHighlightChangeReason {
    Created,
    Recolored,
    CommentUpdated,
    Deleted,
    Restored,
    Relocated,
    PrivacyChanged,
    Synced,
    Reconciled,
}

/// Broadcast after any canonical PDF highlight write or inbound sync batch commits.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct PdfHighlightChangedEvent {
    pub reason: PdfHighlightChangeReason,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub highlight_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_kind: Option<PdfHighlightSourceKindView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub source_id: Option<String>,
}
