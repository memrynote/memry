//! The sync events of `ipc-events.ts:8-32` the renderer listens to. Ids and small hints only:
//! a listener reads anything bigger through its command.

use std::sync::Arc;

use memry_desktop::bookmarks;
use memry_desktop::i18n::{self, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::session::projection::{ProjectionEvent, feed};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::sync::error_category::SyncErrorCategory;
use memry_desktop::sync::events::{
    AttachmentDirection, InitialSyncPhase as Phase, ItemOperation, PulledItem, SyncEvent,
    TransferPhase, TransferStep,
};
use memry_desktop::sync::status::SyncStatus;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

use super::{
    BookmarkCreatedEvent, BookmarkDeletedEvent, BookmarksReorderedEvent, HomePageCreatedEvent,
    HomePageDeletedEvent, HomePageUpdatedEvent, InboxArchivedEvent, InboxCapturedEvent,
    InboxItemChanges, InboxUpdatedEvent, PdfHighlightChangeReason, PdfHighlightChangedEvent,
    StickyDraftsChangedEvent, TaskActivityCreatedEvent, broadcast,
};
use crate::commands::inbox::opened;
use crate::commands::inbox_crud::calendar_effects;

/// Sends the typed event of one supervisor event.
pub fn broadcast_sync_event<R: Runtime>(app: &AppHandle<R>, event: &SyncEvent) {
    match event {
        SyncEvent::Pulled(items) => {
            broadcast(
                app,
                SyncItemSyncedEvent {
                    operation: SyncDirection::Pull,
                    items: items
                        .iter()
                        .map(|item| SyncedItem {
                            item_id: item.item_id.clone(),
                            item_type: item.item_type.clone(),
                            item_operation: match item.operation {
                                ItemOperation::Create => SyncItemOperation::Create,
                                ItemOperation::Update => SyncItemOperation::Update,
                                ItemOperation::Delete => SyncItemOperation::Delete,
                            },
                        })
                        .collect(),
                },
            );
            broadcast_inbox(app, items);
            broadcast_home_pages(app, items);
            broadcast_bookmarks(app, items);
            broadcast_pdf_highlights(app, items);
            if pulls_sticky_drafts(event) {
                broadcast(app, StickyDraftsChangedEvent);
            }
        }
        SyncEvent::TaskActivityCreated(task_ids) => {
            for task_id in task_ids {
                broadcast(
                    app,
                    TaskActivityCreatedEvent {
                        task_id: task_id.clone(),
                    },
                );
            }
        }
        SyncEvent::QueueCleared {
            item_count,
            duration_ms,
        } => broadcast(
            app,
            SyncQueueClearedEvent {
                item_count: *item_count,
                duration: *duration_ms,
            },
        ),
        SyncEvent::ClockSkew {
            local_s,
            server_s,
            skew_s,
        } => broadcast(
            app,
            SyncClockSkewWarningEvent {
                local_time: *local_s,
                server_time: *server_s,
                skew_seconds: *skew_s,
            },
        ),
        SyncEvent::SecurityWarning(warning) => broadcast(
            app,
            SyncSecurityWarningEvent {
                item_id: warning.item_id.clone(),
                item_type: warning.item_type.clone(),
                signer_device_id: warning.signer_device_id.clone(),
                reason: SecurityWarningReason::SignatureVerificationFailed,
                attempt_count: warning.attempt_count,
                permanent: warning.permanent,
            },
        ),
        SyncEvent::Corrupt {
            item_type,
            item_id,
            reason,
        } => broadcast(
            app,
            SyncItemCorruptEvent {
                item_id: item_id.clone(),
                item_type: item_type.clone(),
                error: reason.clone(),
            },
        ),
        SyncEvent::Recovered { item_type, item_id } => broadcast(
            app,
            SyncItemRecoveredEvent {
                item_id: item_id.clone(),
                item_type: item_type.clone(),
            },
        ),
        SyncEvent::InitialSyncProgress(progress) => broadcast(
            app,
            SyncInitialSyncProgressEvent {
                phase: match progress.phase {
                    Phase::Packs => InitialSyncPhase::Packs,
                    Phase::Notes => InitialSyncPhase::Notes,
                    Phase::Tasks => InitialSyncPhase::Tasks,
                    Phase::Complete => InitialSyncPhase::Complete,
                },
                total_items: u32::try_from(progress.total_items).unwrap_or(u32::MAX),
                processed_items: u32::try_from(progress.processed_items).unwrap_or(u32::MAX),
                current_item_type: None,
            },
        ),
        SyncEvent::AttachmentMaterialized { note_id } => broadcast(
            app,
            SyncAttachmentMaterializedEvent {
                note_id: note_id.clone(),
            },
        ),
        SyncEvent::AttachmentFailed {
            note_id,
            disk_path,
            error,
            direction,
            category,
            reason,
        } => broadcast(
            app,
            SyncAttachmentUploadFailedEvent {
                note_id: note_id.clone(),
                disk_path: disk_path.clone(),
                error: error.clone(),
                direction: *direction,
                error_category: *category,
                reason: reason.as_deref().map(|key| {
                    let locale = app
                        .try_state::<Arc<LocaleService>>()
                        .map_or(i18n::FALLBACK, |service| service.get());
                    i18n::t(locale, key, &Args::new())
                }),
            },
        ),
        SyncEvent::UploadProgress(step) => broadcast(
            app,
            SyncUploadProgressEvent {
                attachment_id: step.attachment_id.clone(),
                disk_path: step.disk_path.clone(),
                session_id: String::new(),
                progress: step.progress.into(),
                status: transfer_status(step),
            },
        ),
        SyncEvent::DownloadProgress(step) => broadcast(
            app,
            SyncDownloadProgressEvent {
                attachment_id: step.attachment_id.clone(),
                disk_path: step.disk_path.clone(),
                progress: step.progress.into(),
                status: transfer_status(step),
            },
        ),
        SyncEvent::InboxAttachments {
            uploaded,
            downloaded,
        } => {
            // Each upload is a local edit naming it: `syncInboxUpdate` pushes it (its outbox row
            // asks) and tells the calendar, then `inbox:updated` (`inbox/attachment-sync.ts:153-154`).
            if !uploaded.is_empty() {
                calendar_effects(app, uploaded);
            }
            for id in uploaded.iter().chain(downloaded) {
                broadcast(
                    app,
                    InboxUpdatedEvent {
                        id: id.clone(),
                        changes: InboxItemChanges::default(),
                    },
                );
            }
        }
    }
}

fn transfer_status(step: &TransferStep) -> AttachmentTransferStatus {
    match step.status {
        TransferPhase::Hashing => AttachmentTransferStatus::Hashing,
        TransferPhase::Encrypting => AttachmentTransferStatus::Encrypting,
        TransferPhase::Uploading => AttachmentTransferStatus::Uploading,
        TransferPhase::Decrypting => AttachmentTransferStatus::Decrypting,
        TransferPhase::Completed => AttachmentTransferStatus::Completed,
        TransferPhase::Failed => AttachmentTransferStatus::Failed,
    }
}

/// A committed page changed a sticky draft: every window re-reads the list, and the shell
/// refreshes the edge tab (`sticky-draft-handler.ts:94-98`).
pub fn pulls_sticky_drafts(event: &SyncEvent) -> bool {
    matches!(event, SyncEvent::Pulled(items) if items.iter().any(|item| item.item_type == "sticky_draft"))
}

/// Each pulled capture tells an open inbox, one event per record in the page's order, as
/// `inbox-handler.ts` does from its apply: a new capture is `inbox:captured` with the item as the
/// list shows it (:131), an edit `inbox:updated` (:97), a delete `inbox:archived` (:152). A delete
/// also tells the projection lanes (:153), so the voice lane drops the capture's vectors.
fn broadcast_inbox<R: Runtime>(app: &AppHandle<R>, items: &[PulledItem]) {
    let mut inbox = None;
    for item in items.iter().filter(|item| item.item_type == "inbox") {
        let id = item.item_id.clone();
        match item.operation {
            ItemOperation::Create => {
                let found = match inbox.get_or_insert_with(|| opened(app)) {
                    Ok(inbox) => inbox.list_item(id).map_err(|error| error.to_string()),
                    Err(error) => Err(error.to_string()),
                };
                match found {
                    Ok(Some(item)) => broadcast(app, InboxCapturedEvent { item }),
                    // Deleted again since its page committed: that delete is told as archived.
                    Ok(None) => {}
                    Err(error) => tracing::warn!(
                        scope = "Inbox",
                        %error,
                        "a pulled capture landed but its event was not sent"
                    ),
                }
            }
            ItemOperation::Update => broadcast(
                app,
                InboxUpdatedEvent {
                    id,
                    changes: InboxItemChanges::default(),
                },
            ),
            ItemOperation::Delete => {
                if let Some(session) = app.try_state::<Session>() {
                    feed::publish(
                        &session,
                        ProjectionEvent::InboxDeleted {
                            item_id: id.clone(),
                        },
                    );
                }
                broadcast(app, InboxArchivedEvent { id });
            }
        }
    }
}

/// Each pulled Home board tells every window, one event per record in the page's order.
fn broadcast_home_pages<R: Runtime>(app: &AppHandle<R>, items: &[PulledItem]) {
    for item in items.iter().filter(|item| item.item_type == "home_page") {
        let id = item.item_id.clone();
        match item.operation {
            ItemOperation::Create => broadcast(app, HomePageCreatedEvent { id }),
            ItemOperation::Update => broadcast(app, HomePageUpdatedEvent { id }),
            ItemOperation::Delete => broadcast(app, HomePageDeletedEvent { id }),
        }
    }
}

/// Any pulled `pdf_highlight` notifies open viewers and embedded PDF blocks to refresh.
fn broadcast_pdf_highlights<R: Runtime>(app: &AppHandle<R>, items: &[PulledItem]) {
    if items.iter().any(|item| item.item_type == "pdf_highlight") {
        broadcast(
            app,
            PdfHighlightChangedEvent {
                reason: PdfHighlightChangeReason::Synced,
                highlight_id: None,
                source_kind: None,
                source_id: None,
            },
        );
    }
}

fn open_vault<R: Runtime>(app: &AppHandle<R>) -> Result<OpenVault, &'static str> {
    app.try_state::<Session>()
        .and_then(|session| session.current())
        .ok_or("no vault open")
}

/// Each pulled bookmark tells every window: a create emits the live row, a delete emits its id,
/// and any number of updates in the page coalesce into one reorder event in DB position order.
fn broadcast_bookmarks<R: Runtime>(app: &AppHandle<R>, items: &[PulledItem]) {
    let mut vault = None;
    let mut reordered = false;
    for item in items.iter().filter(|item| item.item_type == "bookmark") {
        let id = item.item_id.clone();
        match item.operation {
            ItemOperation::Create => {
                let found = match vault.get_or_insert_with(|| open_vault(app)) {
                    Ok(open) => bookmarks::get(open, id).map_err(|error| error.to_string()),
                    Err(error) => Err((*error).to_owned()),
                };
                match found {
                    Ok(Some(bookmark)) => broadcast(app, BookmarkCreatedEvent { bookmark }),
                    // Deleted again since its page committed: that delete is told as deleted.
                    Ok(None) => {}
                    Err(error) => tracing::warn!(
                        scope = "Bookmarks",
                        %error,
                        "a pulled bookmark landed but its event was not sent"
                    ),
                }
            }
            ItemOperation::Update => {
                reordered = true;
            }
            ItemOperation::Delete => broadcast(
                app,
                BookmarkDeletedEvent {
                    id,
                    item_type: String::new(),
                    item_id: String::new(),
                },
            ),
        }
    }
    if reordered {
        let ids = match vault.get_or_insert_with(|| open_vault(app)) {
            Ok(open) => bookmarks::ordered_ids(open).map_err(|error| error.to_string()),
            Err(error) => Err((*error).to_owned()),
        };
        match ids {
            Ok(bookmark_ids) => broadcast(app, BookmarksReorderedEvent { bookmark_ids }),
            Err(error) => tracing::warn!(
                scope = "Bookmarks",
                %error,
                "a pulled bookmark reorder landed but its event was not sent"
            ),
        }
    }
}

/// `sync:status-changed`, the shape of `SyncStatusChangedEvent` (and of `sync_get_status`).
/// At most one per 100 ms, the latest winning (the supervisor's throttle).
#[derive(Debug, Clone, Serialize, specta::Type, tauri_specta::Event)]
pub struct SyncStatusChangedEvent(pub SyncStatus);

/// `ItemSyncedEvent.operation`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum SyncDirection {
    Push,
    Pull,
}

/// `ItemSyncedEvent.itemOperation`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum SyncItemOperation {
    Create,
    Update,
    Delete,
}

/// One record of a [`SyncItemSyncedEvent`].
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncedItem {
    pub item_id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub item_operation: SyncItemOperation,
}

/// `sync:item-synced`, once per committed pull page: every record the page changed, each once
/// with its last operation. Notes and journals come from the vault tier's events instead.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncItemSyncedEvent {
    pub operation: SyncDirection,
    pub items: Vec<SyncedItem>,
}

/// `sync:attachment-materialized`: a download of the note's attachment landed.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncAttachmentMaterializedEvent {
    pub note_id: String,
}

/// `sync:attachment-upload-failed`: an attachment of the note failed to download, or will not
/// upload. `errorCategory` is sent only for a file over the plan's limit (`file_too_large`);
/// `reason`, the localized sentence of why a file will never upload, only for a media file that
/// holds text (`reportRefusedUpload`, `sync-activity.ts:56-66`).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncAttachmentUploadFailedEvent {
    pub note_id: String,
    pub disk_path: String,
    pub error: String,
    /// `download` for a file that did not land here, so the renderer does not say the upload
    /// sentence; Electron sends no direction.
    pub direction: AttachmentDirection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = SyncErrorCategory)]
    pub error_category: Option<SyncErrorCategory>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = String)]
    pub reason: Option<String>,
}

/// `TransferProgress.phase`, the `status` of the two progress events. The core's retries tell no
/// `waiting_network`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum AttachmentTransferStatus {
    Hashing,
    Encrypting,
    Uploading,
    Decrypting,
    Completed,
    Failed,
}

/// `sync:upload-progress`: an attachment upload moved on, once per phase and whole percent of
/// its chunks. `sessionId` is empty, as Electron's broadcaster sends it. `diskPath` (additive,
/// optional; Electron sends none) is the vault-relative file the transfer moves, which a file
/// block matches its own file against.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncUploadProgressEvent {
    pub attachment_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = String)]
    pub disk_path: Option<String>,
    pub session_id: String,
    pub progress: u32,
    pub status: AttachmentTransferStatus,
}

/// `sync:download-progress`: a download a user waits on moved on, as [`SyncUploadProgressEvent`].
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncDownloadProgressEvent {
    pub attachment_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[specta(optional, type = String)]
    pub disk_path: Option<String>,
    pub progress: u32,
    pub status: AttachmentTransferStatus,
}

/// `sync:queue-cleared`: a push emptied the queue.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncQueueClearedEvent {
    pub item_count: u32,
    /// Milliseconds the push took.
    pub duration: i64,
}

/// `InitialSyncPhase`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum InitialSyncPhase {
    Manifest,
    Packs,
    Notes,
    Tasks,
    Attachments,
    Complete,
}

/// `sync:initial-sync-progress`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncInitialSyncProgressEvent {
    pub phase: InitialSyncPhase,
    pub total_items: u32,
    pub processed_items: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub current_item_type: Option<String>,
}

/// `sync:clock-skew-warning`: the local clock is off from the server's; sync paused.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncClockSkewWarningEvent {
    pub local_time: i64,
    pub server_time: i64,
    pub skew_seconds: i64,
}

/// `sync:item-corrupt`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncItemCorruptEvent {
    pub item_id: String,
    #[serde(rename = "type")]
    pub item_type: String,
    pub error: String,
}

/// `sync:item-recovered`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncItemRecoveredEvent {
    pub item_id: String,
    #[serde(rename = "type")]
    pub item_type: String,
}

/// `SecurityWarningEvent.reason`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SecurityWarningReason {
    SignatureVerificationFailed,
}

/// `sync:security-warning`: a pulled item failed its signature check and was quarantined.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncSecurityWarningEvent {
    pub item_id: String,
    pub item_type: String,
    pub signer_device_id: String,
    pub reason: SecurityWarningReason,
    pub attempt_count: i64,
    pub permanent: bool,
}

/// `sync:certificate-pin-failed`: the sync host's certificate matches none of its pins.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct SyncCertificatePinFailedEvent {
    pub hostname: String,
    pub actual_hash: String,
    pub expected_hashes: Vec<String>,
}
