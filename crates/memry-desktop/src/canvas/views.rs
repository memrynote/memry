//! Canvas IPC views and inputs, split from `service.rs` for the module line ceiling.

use serde::{Deserialize, Serialize};

use crate::templates::present;

/// `CanvasSummary`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasSummaryView {
    pub id: String,
    pub title: Option<String>,
    pub folder: Option<String>,
    pub icon: Option<String>,
    pub icon_color: Option<String>,
    pub owner_note_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

/// `Canvas`: the summary and the scene without the file's sidecar. `unreadable` when the
/// document links outside the vault; its scene is then empty and never saved over.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasView {
    #[serde(flatten)]
    pub summary: CanvasSummaryView,
    pub scene: String,
    /// The sha256 of the document's scene this reader got ([`super::files::read_token`]), `null`
    /// when it got none. The reader sends it back as `expectedSha256`, so its save never replaces
    /// a scene it did not see.
    pub sha256: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub unreadable: Option<bool>,
}

/// `CanvasCreateSchema`.
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasCreateInput {
    #[serde(default)]
    #[specta(optional)]
    pub title: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub scene: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub folder: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub icon: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub icon_color: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub owner_note_id: Option<String>,
}

/// `CanvasUpdateSchema`. Absent leaves a field; `null` clears it (the root, for `folder`).
/// `entityRefs` is not read: the refs are derived from the scene.
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasUpdateInput {
    pub id: String,
    #[serde(default, deserialize_with = "present")]
    #[specta(optional, type = Option<String>)]
    pub title: Option<Option<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub scene: Option<String>,
    #[serde(default, deserialize_with = "present")]
    #[specta(optional, type = Option<String>)]
    pub folder: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[specta(optional, type = Option<String>)]
    pub icon: Option<Option<String>>,
    #[serde(default, deserialize_with = "present")]
    #[specta(optional, type = Option<String>)]
    pub icon_color: Option<Option<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub expected_updated_at: Option<i64>,
    /// The `sha256` of the [`CanvasView`] the scene was drawn over; absent or `null` when the
    /// reader got no document. A scene saved over another one first keeps it as a copy.
    #[serde(default)]
    #[specta(optional)]
    pub expected_sha256: Option<String>,
}

/// A canvas written: `too_large` is its scene's byte count when it is saved here and held back
/// from sync.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Written {
    pub canvas: CanvasView,
    pub too_large: Option<usize>,
}

/// The outcome of [`super::service::CanvasService::update`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Update {
    Saved {
        summary: Box<CanvasSummaryView>,
        /// As [`Written::too_large`].
        too_large: Option<usize>,
        /// The [`super::files::read_token`] of the document now on disk, the saver's next
        /// `expected_sha256`.
        sha256: Option<String>,
        /// The drawing found edited on disk, filed as a new canvas before the save.
        conflict_copy: Option<Box<Written>>,
    },
    NotFound,
    /// `expected_updated_at` no longer matches; nothing was written.
    Conflict,
}
