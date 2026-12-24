//! Inbox events: open an item, the review nudge, returned snoozes and the job runner's events
//! (`inbox:updated`, `inbox:metadata-complete` and `inbox:processing-error` of `jobs.ts`), from
//! `memry_desktop::services::inbox_jobs`.

use memry_desktop::services::inbox_items::InboxListItemView;
use memry_desktop::services::inbox_jobs::ItemChanges;
use memry_desktop::shell::inbox_review::SnoozeDueItem;
use serde::Serialize;

/// A capture was written (`inbox:captured`): the item as the inbox list shows it.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
pub struct InboxCapturedEvent {
    pub item: InboxListItemView,
}

/// Open an inbox item (`inbox-open-item-event`): `memry://open?item=<id>` and, with Step 27
/// (#3544), a clicked inbox notification.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct InboxOpenItemEvent {
    pub item_id: String,
}

/// The daily inbox review nudge fired (`inbox:review-due`): the renderer shows its toast.
/// `count` is the number of captures to review.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct InboxReviewDueEvent {
    pub count: i64,
}

/// The inbox review notification was clicked (`inbox:review-open`): the renderer opens the inbox.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
pub struct InboxReviewOpenEvent {}

/// Snoozed captures came back (`inbox:snooze-due`): the renderer refreshes the inbox list and
/// shows its banner and toast. `count` is the number of `items`, as Electron sends it.
#[derive(Debug, Clone, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct InboxSnoozeDueEvent {
    pub count: i64,
    pub items: Vec<SnoozeDueItem>,
}

/// The capture fields a job or an edit wrote (`Partial<InboxItem>`). A field the write did not
/// touch is absent; Electron sent `processingError: null` and `thumbnailPath: null` on a job's
/// success. A field an edit cleared (unarchive, undo file) is `null`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxItemChanges {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub processing_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub processing_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub thumbnail_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub content: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub title: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub modified_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub viewed_at: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub archived_at: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub filed_at: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub filed_to: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub filed_action: Option<Option<String>>,
    /// The tags a bulk tag edit asked for, as sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub tags: Option<Vec<String>>,
    /// A voice memo's transcript and its status, as a transcription run wrote them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transcription: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub transcription_status: Option<String>,
}

impl From<ItemChanges> for InboxItemChanges {
    fn from(changes: ItemChanges) -> Self {
        Self {
            processing_status: changes.processing_status,
            processing_error: changes.processing_error,
            thumbnail_path: changes.thumbnail_path,
            content: changes.content,
            title: changes.title,
            modified_at: changes.modified_at,
            viewed_at: changes.viewed_at,
            archived_at: changes.archived_at,
            filed_at: changes.filed_at,
            filed_to: changes.filed_to,
            filed_action: changes.filed_action,
            tags: None,
            transcription: None,
            transcription_status: None,
        }
    }
}

/// `InboxArchivedEvent`: capture `id` was archived (`inbox:archived`).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event,
)]
pub struct InboxArchivedEvent {
    pub id: String,
}

/// `InboxSnoozedEvent`: capture `id` was snoozed until `snoozeUntil` (`inbox:snoozed`).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event,
)]
#[serde(rename_all = "camelCase")]
pub struct InboxSnoozedEvent {
    pub id: String,
    pub snooze_until: String,
}

/// A capture was filed (`inbox:filed`): where to and how (`folder`, `note`).
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event,
)]
#[serde(rename_all = "camelCase")]
pub struct InboxFiledEvent {
    pub id: String,
    pub filed_to: String,
    pub filed_action: String,
}

/// `InboxUpdatedEvent`: a job wrote these fields of capture `id`.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event,
)]
#[serde(rename_all = "camelCase")]
pub struct InboxUpdatedEvent {
    pub id: String,
    pub changes: InboxItemChanges,
}

/// The link preview `inbox:metadata-complete` carries.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxLinkPreview {
    pub title: Option<String>,
    pub description: Option<String>,
    pub image: Option<String>,
    pub thumbnail_path: Option<String>,
}

/// `InboxMetadataCompleteEvent`: the link preview of capture `id` is stored.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event,
)]
#[serde(rename_all = "camelCase")]
pub struct InboxMetadataCompleteEvent {
    pub id: String,
    pub metadata: InboxLinkPreview,
}

/// `InboxProcessingErrorEvent`: a job's last attempt failed. `operation` is one of
/// `transcription`, `metadata`, `pdf` and `ocr`; the runner sends `metadata`.
#[derive(
    Debug, Clone, PartialEq, Eq, Serialize, serde::Deserialize, specta::Type, tauri_specta::Event,
)]
#[serde(rename_all = "camelCase")]
pub struct InboxProcessingErrorEvent {
    pub id: String,
    pub operation: String,
    pub error: String,
}
