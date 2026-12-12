//! The inbox capture and read commands of `ipc/inbox-handlers.ts` and `inbox-query-handlers.ts`
//! (`inbox:captureText`, `inbox:list`, `inbox:get`; the other reads are in `queries.rs`), over the core's `Inbox`. The rows are the
//! core's; this module checks desktop's request schemas (`CaptureTextSchema`, `InboxListSchema`)
//! and shapes each row as desktop's `toInboxItem` / `toListItem` (`inbox/domain.ts`).

use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

use chrono::{DateTime, SecondsFormat};
use memry_core::api::auth::LocalDevice;
use memry_core::api::errors::{AuthError, StorageError};
use memry_core::api::inbox::Inbox;
use memry_core::api::inbox_records::InboxItemRecord;
use memry_core::api::inbox_write::InboxCaptureOutcome;
use memry_core::api::search::Search;
use memry_core::domain::app_settings::AppSettings;
use memry_core::seams::secure_store::SecureStore;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::session::OpenVault;
use crate::vault::embeds::memry_file_url;

/// `inbox.staleThresholdDays` (`inbox/stats.ts`), a device-local setting as on Electron, read on
/// every row as desktop's `isStale`.
pub const STALE_THRESHOLD_KEY: &str = "inbox.staleThresholdDays";
/// `DEFAULT_STALE_DAYS`.
pub const DEFAULT_STALE_DAYS: i64 = 7;
const DAY_MS: i64 = 24 * 60 * 60 * 1000;

/// `CaptureSource`.
const CAPTURE_SOURCES: [&str; 5] = [
    "quick-capture",
    "inline",
    "browser-extension",
    "api",
    "reminder",
];
/// `InboxListSchema.type`.
const LIST_TYPES: [&str; 8] = [
    "link", "note", "image", "voice", "clip", "pdf", "social", "reminder",
];

/// `CaptureTextSchema`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptureTextInput {
    pub content: String,
    #[serde(default)]
    #[specta(optional)]
    pub title: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    #[specta(optional)]
    pub force: Option<bool>,
    #[serde(default)]
    #[specta(optional)]
    pub source: Option<String>,
}

/// `InboxListSchema`; an absent field takes desktop's default.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxListInput {
    #[serde(default, rename = "type")]
    #[specta(optional)]
    pub item_type: Option<String>,
    #[serde(default)]
    #[specta(optional)]
    pub include_snoozed: Option<bool>,
    /// `created` (default), `modified` or `title`.
    #[serde(default)]
    #[specta(optional)]
    pub sort_by: Option<String>,
    /// `desc` (default) or `asc`.
    #[serde(default)]
    #[specta(optional)]
    pub sort_order: Option<String>,
    /// 1..=200, default 50.
    #[serde(default)]
    #[specta(optional)]
    pub limit: Option<u32>,
    #[serde(default)]
    #[specta(optional)]
    pub offset: Option<u32>,
}

/// Desktop's `InboxItem`. Dates are ISO 8601 in UTC.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxItemView {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub title: String,
    pub content: Option<String>,
    pub created_at: String,
    pub modified_at: String,
    pub filed_at: Option<String>,
    pub filed_to: Option<String>,
    pub filed_action: Option<String>,
    pub snoozed_until: Option<String>,
    pub snooze_reason: Option<String>,
    pub viewed_at: Option<String>,
    pub archived_at: Option<String>,
    pub processing_status: String,
    /// Why the last metadata or transcription job failed.
    pub processing_error: Option<String>,
    pub metadata: Option<Value>,
    pub attachment_path: Option<String>,
    pub attachment_url: Option<String>,
    pub thumbnail_path: Option<String>,
    pub thumbnail_url: Option<String>,
    pub transcription: Option<String>,
    pub transcription_status: Option<String>,
    pub source_url: Option<String>,
    pub source_title: Option<String>,
    pub capture_source: Option<String>,
    pub tags: Vec<String>,
    pub is_stale: bool,
}

/// Desktop's `InboxItemListItem`: the optional fields are absent when the row has none.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxListItemView {
    pub id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub title: String,
    pub content: Option<String>,
    pub created_at: String,
    pub thumbnail_url: Option<String>,
    pub source_url: Option<String>,
    pub tags: Vec<String>,
    pub is_stale: bool,
    pub processing_status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duration: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub excerpt: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub page_count: Option<f64>,
    pub transcription: Option<String>,
    pub transcription_status: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub snoozed_until: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub snooze_reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub viewed_at: Option<String>,
    pub capture_source: Option<String>,
    /// A reminder's `ReminderMetadata`; absent for every other type.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub metadata: Option<Value>,
}

/// `DuplicateMatch`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateMatchView {
    pub id: String,
    pub title: String,
    pub created_at: String,
}

/// `CaptureResponse`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CaptureResponse {
    pub success: bool,
    pub item: Option<InboxItemView>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub duplicate: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub existing_item: Option<DuplicateMatchView>,
}

/// `InboxListResponse`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InboxListResponse {
    pub items: Vec<InboxListItemView>,
    pub total: u32,
    pub has_more: bool,
}

/// How rows are shaped: the vault their files resolve under, the clock and the stale threshold.
pub struct ItemShape<'a> {
    pub vault: &'a Path,
    pub now_ms: i64,
    pub stale_days: i64,
}

pub(crate) fn iso(ms: i64) -> String {
    DateTime::from_timestamp_millis(ms)
        .map(|at| at.to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_default()
}

/// `resolveAttachmentUrl`: the URL of a vault-relative file that exists. The path is synced
/// from peers, so one that leaves the vault (`..`, absolute) has no URL.
pub fn file_url(vault: &Path, relative: &str) -> Option<String> {
    let relative = Path::new(relative);
    let inside = relative
        .components()
        .all(|part| matches!(part, Component::Normal(_) | Component::CurDir));
    let path = vault.join(relative);
    (inside && path.exists()).then(|| memry_file_url(&path, cfg!(windows)))
}

fn status(status: Option<String>) -> String {
    status
        .filter(|status| !status.is_empty())
        .unwrap_or_else(|| "complete".to_owned())
}

fn metadata(record: &InboxItemRecord) -> Option<Value> {
    record
        .metadata_json
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
}

impl ItemShape<'_> {
    /// `isStale`: older than the threshold, in whole and fractional days.
    fn is_stale(&self, created_at_ms: i64) -> bool {
        (self.now_ms - created_at_ms) as f64 / DAY_MS as f64 > self.stale_days as f64
    }

    fn url(&self, path: Option<&str>) -> Option<String> {
        path.and_then(|path| file_url(self.vault, path))
    }

    /// `toInboxItem`.
    pub fn item(&self, record: InboxItemRecord) -> InboxItemView {
        InboxItemView {
            metadata: metadata(&record),
            attachment_url: self.url(record.attachment_path.as_deref()),
            thumbnail_url: self.url(record.thumbnail_path.as_deref()),
            is_stale: self.is_stale(record.created_at_ms),
            created_at: iso(record.created_at_ms),
            modified_at: iso(record.modified_at_ms.unwrap_or(record.created_at_ms)),
            filed_at: record.filed_at_ms.map(iso),
            snoozed_until: record.snoozed_until_ms.map(iso),
            viewed_at: record.viewed_at_ms.map(iso),
            archived_at: record.archived_at_ms.map(iso),
            processing_status: status(record.processing_status),
            id: record.id,
            item_type: record.item_type,
            title: record.title,
            content: record.content,
            filed_to: record.filed_to,
            filed_action: record.filed_action,
            snooze_reason: record.snooze_reason,
            attachment_path: record.attachment_path,
            thumbnail_path: record.thumbnail_path,
            transcription: record.transcription,
            transcription_status: record.transcription_status,
            processing_error: record.processing_error,
            source_url: record.source_url,
            source_title: record.source_title,
            capture_source: record.capture_source,
            tags: record.tags,
        }
    }

    /// `toListItem`.
    pub fn list_item(&self, record: InboxItemRecord) -> InboxListItemView {
        let metadata = metadata(&record);
        let meta = |key: &str| metadata.as_ref().and_then(|value| value.get(key));
        InboxListItemView {
            thumbnail_url: self.url(record.thumbnail_path.as_deref()),
            is_stale: self.is_stale(record.created_at_ms),
            created_at: iso(record.created_at_ms),
            processing_status: status(record.processing_status),
            duration: meta("duration").and_then(Value::as_f64),
            excerpt: meta("excerpt").and_then(Value::as_str).map(str::to_owned),
            page_count: meta("pageCount").and_then(Value::as_f64),
            snoozed_until: record.snoozed_until_ms.map(iso),
            viewed_at: record.viewed_at_ms.map(iso),
            metadata: if record.item_type == "reminder" {
                metadata.clone()
            } else {
                None
            },
            id: record.id,
            item_type: record.item_type,
            title: record.title,
            content: record.content,
            source_url: record.source_url,
            tags: record.tags,
            transcription: record.transcription,
            transcription_status: record.transcription_status,
            snooze_reason: record.snooze_reason,
            capture_source: record.capture_source,
        }
    }
}

fn invalid(what: impl Into<String>) -> StorageError {
    StorageError::Invalid { what: what.into() }
}

/// A length as zod counts it: UTF-16 code units.
pub(crate) fn units(text: &str) -> usize {
    text.encode_utf16().count()
}

/// `CaptureTextSchema.parse`: a refusal rejects the call, as zod's throw does.
pub fn check_capture_text(input: &CaptureTextInput) -> Result<(), StorageError> {
    if !(1..=50_000).contains(&units(&input.content)) {
        return Err(invalid("content must be 1 to 50000 characters"));
    }
    if let Some(title) = &input.title
        && !(1..=200).contains(&units(title))
    {
        return Err(invalid("title must be 1 to 200 characters"));
    }
    if let Some(tags) = &input.tags {
        if tags.len() > 20 {
            return Err(invalid("at most 20 tags"));
        }
        if tags.iter().any(|tag| units(tag) > 50) {
            return Err(invalid("a tag is at most 50 characters"));
        }
    }
    if let Some(source) = &input.source
        && !CAPTURE_SOURCES.contains(&source.as_str())
    {
        return Err(invalid(format!("`{source}` is not a capture source")));
    }
    Ok(())
}

/// `captureText` after the schema check: the new capture, or the live one it duplicates
/// (`success: true`, `item: null`). A write the core refuses is `success: false` with its
/// message, as `captureTextItem`'s catch answers.
fn capture_text(inbox: &Inbox, shape: &ItemShape<'_>, input: CaptureTextInput) -> CaptureResponse {
    let outcome = inbox.capture_text_tagged(
        input.content,
        input.title,
        input.source,
        input.tags.unwrap_or_default(),
        input.force.unwrap_or(false),
    );
    respond(shape, outcome, "text capture refused")
}

/// A capture's answer: the new item, the live one it duplicates, or the core's refusal.
fn respond(
    shape: &ItemShape<'_>,
    outcome: Result<InboxCaptureOutcome, StorageError>,
    refused: &str,
) -> CaptureResponse {
    match outcome {
        Ok(outcome) if outcome.duplicate => CaptureResponse {
            success: true,
            item: None,
            error: None,
            duplicate: Some(true),
            existing_item: Some(DuplicateMatchView {
                created_at: iso(outcome.item.created_at_ms),
                id: outcome.item.id,
                title: outcome.item.title,
            }),
        },
        Ok(outcome) => CaptureResponse {
            success: true,
            item: Some(shape.item(outcome.item)),
            error: None,
            duplicate: None,
            existing_item: None,
        },
        Err(error) => {
            tracing::warn!(scope = "Inbox", %error, "{refused}");
            CaptureResponse::refused(error.to_string())
        }
    }
}

impl CaptureResponse {
    /// `{ success: false, item: null, error }`.
    pub fn refused(error: String) -> Self {
        Self {
            success: false,
            item: None,
            error: Some(error),
            duplicate: None,
            existing_item: None,
        }
    }
}

/// `handleList`: the live list, filtered, sorted and paged as desktop's query does.
fn list(
    inbox: &Inbox,
    shape: &ItemShape<'_>,
    input: InboxListInput,
) -> Result<InboxListResponse, StorageError> {
    if let Some(item_type) = &input.item_type
        && !LIST_TYPES.contains(&item_type.as_str())
    {
        return Err(invalid(format!("`{item_type}` is not an inbox type")));
    }
    let sort_by = input.sort_by.as_deref().unwrap_or("created");
    if !["created", "modified", "title"].contains(&sort_by) {
        return Err(invalid(format!("`{sort_by}` is not a sort")));
    }
    let ascending = match input.sort_order.as_deref().unwrap_or("desc") {
        "asc" => true,
        "desc" => false,
        other => return Err(invalid(format!("`{other}` is not a sort order"))),
    };
    let limit = input.limit.unwrap_or(50);
    if !(1..=200).contains(&limit) {
        return Err(invalid("limit must be 1 to 200"));
    }
    let offset = input.offset.unwrap_or(0);

    let mut rows = inbox.list(input.include_snoozed.unwrap_or(false))?;
    if let Some(item_type) = &input.item_type {
        rows.retain(|row| &row.item_type == item_type);
    }
    rows.sort_by(|a, b| {
        let order = match sort_by {
            "modified" => a
                .modified_at_ms
                .unwrap_or(a.created_at_ms)
                .cmp(&b.modified_at_ms.unwrap_or(b.created_at_ms)),
            "title" => a.title.cmp(&b.title),
            _ => a.created_at_ms.cmp(&b.created_at_ms),
        };
        if ascending { order } else { order.reverse() }
    });
    let total = u32::try_from(rows.len()).unwrap_or(u32::MAX);
    let items: Vec<InboxListItemView> = rows
        .into_iter()
        .skip(offset as usize)
        .take(limit as usize)
        .map(|row| shape.list_item(row))
        .collect();
    let shown = u32::try_from(items.len()).unwrap_or(u32::MAX);
    Ok(InboxListResponse {
        has_more: offset.saturating_add(shown) < total,
        items,
        total,
    })
}

/// The open vault's inbox with what shapes its rows: the vault folder and the stale threshold.
pub struct InboxItems {
    inbox: Arc<Inbox>,
    search: Arc<Search>,
    vault: PathBuf,
    local: AppSettings,
    stale_days: i64,
}

impl InboxItems {
    /// Writes go under the device identity in `store`, as every inbox write.
    pub fn open(open: &OpenVault, store: Arc<dyn SecureStore>) -> Result<Self, AuthError> {
        let local = open.vault.app_settings(store.clone())?;
        Ok(Self::over(open, open.vault.inbox(store)?, local))
    }

    /// [`Self::open`] for a process that holds only the public half of the device key (the
    /// command line, #3552): writes go under `device`.
    pub fn open_for(open: &OpenVault, device: &LocalDevice) -> Self {
        Self::over(
            open,
            open.vault.inbox_for(device),
            open.vault.app_settings_for(device),
        )
    }

    fn over(open: &OpenVault, inbox: Arc<Inbox>, local: AppSettings) -> Self {
        Self {
            inbox,
            search: open.search.clone(),
            vault: open.path.clone(),
            stale_days: queries::stale_threshold(&local),
            local,
        }
    }

    fn shape(&self) -> ItemShape<'_> {
        ItemShape {
            vault: &self.vault,
            now_ms: chrono::Utc::now().timestamp_millis(),
            stale_days: self.stale_days,
        }
    }

    /// `captureText` after [`check_capture_text`]. A new capture goes into search at once, as
    /// desktop's `inbox.upserted` projection does; a failed index write is logged, since the
    /// capture landed and the next reindex pass indexes it.
    pub fn capture_text(&self, input: CaptureTextInput) -> CaptureResponse {
        self.indexed(capture_text(&self.inbox, &self.shape(), input))
    }

    /// A new capture goes into search at once; a failed index write is logged.
    fn indexed(&self, response: CaptureResponse) -> CaptureResponse {
        if let Some(item) = &response.item
            && let Err(error) = self.search.refresh_inbox_item(&item.id)
        {
            tracing::warn!(scope = "Inbox", %error, "a capture landed but is not in search yet");
        }
        response
    }

    /// `handleList`.
    pub fn list(&self, input: InboxListInput) -> Result<InboxListResponse, StorageError> {
        list(&self.inbox, &self.shape(), input)
    }

    /// `handleGet`: one live capture, or `null`.
    pub fn get(&self, id: String) -> Result<Option<InboxItemView>, StorageError> {
        Ok(self.inbox.get(id)?.map(|record| self.shape().item(record)))
    }

    /// One live capture as the inbox list shows it (`toListItem`), or `None`.
    pub fn list_item(&self, id: String) -> Result<Option<InboxListItemView>, StorageError> {
        Ok(self
            .inbox
            .get(id)?
            .map(|record| self.shape().list_item(record)))
    }
}

mod batch;
mod capture;
mod convert;
mod crud;
mod embed;
mod filed_note;
mod filing;
mod image;
mod journal;
mod link;
mod link_file;
pub(crate) mod queries;
mod snooze;
mod suggest;
#[cfg(test)]
mod tests;
mod voice;

pub use batch::{
    BulkArchiveInput, BulkItemError, BulkResponse, BulkSnoozeInput, BulkTagInput, BulkWritten,
    bulk_archive_without_vault, bulk_snooze_without_vault, check_bulk_archive, check_bulk_tag,
};
pub use capture::{CaptureLinkInput, LinkPreviewView, check_capture_link, link_preview};
pub use convert::{
    ConvertEventInput, ConvertEventResponse, ConvertNoteOptions, ConvertReminderInput,
    ConvertReminderResponse, ConvertTaskInput, ConvertTaskResponse, Reminded,
};
pub use crud::{InboxActionResponse, InboxUpdateInput, Written, Wrote};
pub use filing::{
    BulkFileDestination, BulkFileInput, DestinationKind, FileResponse, FileTarget, STALE_FOLDER,
    check_bulk_file, check_tags, register_filing_recovery,
};
pub use image::{CaptureImageMeta, check_capture_image};
pub use link::{FilingTarget, ImageMode};
pub use queries::{
    CapturePatternView, FilingHistoryEntryView, FilingHistoryInput, FilingHistoryResponse,
    InboxAgeDistribution, InboxDomainCount, InboxJobListInput, InboxJobView, InboxJobsResponse,
    InboxStatsView, InboxSuccess, InboxTagCount, InboxTypeShare, ListArchivedInput,
};
pub use snooze::{SnoozeInput, SnoozedItemView};
pub use suggest::{
    FilingSuggestionView, FolderSuggestionView, FolderSuggestionsResponse,
    InboxSuggestionsResponse, NoteToMove, SuggestedNoteView, SuggestionDestination,
    TrackSuggestionInput,
};
pub use voice::{CaptureVoiceMeta, check_capture_voice, check_voice_audio};
