//! The open vault's sync (`ipc/sync-core-handlers.ts`): status, Sync Now, pause, history, the
//! queue, the quarantine and note lists, the synced settings, and the account's server storage.
//! Each command is one call of `memry_desktop::sync::ops`, the storage one of `AccountService`;
//! device, binding, wipe and key-repair commands are Step 19.

use std::sync::Arc;

use memry_desktop::account::{AccountService, StorageBreakdown};
use memry_desktop::error::CoreError;
use memry_desktop::session::Session;
use memry_desktop::settings::SettingsService;
use memry_desktop::sync::attachments::{
    AttachmentSync, DownloadNoteFilesResult, download_note_files,
};
use memry_desktop::sync::ops::{
    self, GetHistoryInput, GetHistoryResult, GetQueueSizeResult, LargeNotesResult, NoteSyncState,
    PauseSyncResult, QuarantinedItemInfo, ResumeSyncResult, SyncControlSurface, UnsentNotesResult,
    UpdateSyncedSettingResult,
};
use memry_desktop::sync::result::TriggerSyncResult;
use memry_desktop::sync::status::SyncStatus;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::{CommandError, ErrorKind, log_failure, log_soft_failure};
use crate::shell::services;

fn storage<E: CoreError>(command: &'static str) -> impl Fn(E) -> CommandError {
    move |error| {
        let mapped = CommandError::from_core(&error);
        log_failure(command, &mapped);
        mapped
    }
}

fn session<R: Runtime>(app: &AppHandle<R>) -> Session {
    app.state::<Session>().inner().clone()
}

/// `sync:get-status`. A revoked device answers `device_revoked` until sign-out or a new sign-in.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_status<R: Runtime>(app: AppHandle<R>) -> SyncStatus {
    let revoked = app
        .try_state::<Arc<AccountService>>()
        .is_some_and(|account| account.revoked());
    ops::status(&session(&app), revoked).await
}

/// `sync:trigger-sync` (Sync Now).
#[tauri::command]
#[specta::specta]
pub async fn sync_trigger<R: Runtime>(app: AppHandle<R>) -> TriggerSyncResult {
    let result = ops::trigger(&session(&app)).await;
    if !result.success {
        use memry_desktop::sync::result::SyncNowBlockedReason as Reason;
        let (kind, code) = match result.reason {
            Some(Reason::Offline) => (ErrorKind::Transport, "sync_offline"),
            Some(Reason::SignedOut) => (ErrorKind::Invalid, "sync_signed_out"),
            Some(Reason::Busy) => (ErrorKind::Invalid, "sync_busy"),
            Some(Reason::Paused) => (ErrorKind::Invalid, "sync_paused"),
            Some(Reason::Failed) => (ErrorKind::Sync, "sync_failed"),
            Some(Reason::Unavailable) => (ErrorKind::Sync, "sync_unavailable"),
            None => (ErrorKind::Sync, "sync_trigger_failed"),
        };
        log_soft_failure(
            "sync_trigger",
            kind,
            code,
            result.error.as_deref().unwrap_or("sync trigger failed"),
        );
    }
    result
}

/// `sync:pause`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncControlInput {
    pub surface: SyncControlSurface,
}

/// `sync:pause`.
#[tauri::command]
#[specta::specta]
pub async fn sync_pause<R: Runtime>(
    app: AppHandle<R>,
    input: SyncControlInput,
) -> Result<PauseSyncResult, CommandError> {
    let telemetry = services::telemetry(&app);
    ops::pause(&session(&app), input.surface, telemetry.as_deref())
        .await
        .map_err(storage("sync_pause"))
}

/// `sync:resume`.
#[tauri::command]
#[specta::specta]
pub async fn sync_resume<R: Runtime>(
    app: AppHandle<R>,
    input: SyncControlInput,
) -> Result<ResumeSyncResult, CommandError> {
    let telemetry = services::telemetry(&app);
    ops::resume(&session(&app), input.surface, telemetry.as_deref())
        .await
        .map_err(storage("sync_resume"))
}

/// `sync:get-history`.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_history<R: Runtime>(
    app: AppHandle<R>,
    input: GetHistoryInput,
) -> Result<GetHistoryResult, CommandError> {
    blocking("sync_get_history", move || {
        ops::history(session(&app).current().as_ref(), input)
            .map_err(|error| CommandError::from_core(&error))?
            .map_err(|_| {
                CommandError::new(
                    ErrorKind::Invalid,
                    "invalid_input",
                    "limit must be between 1 and 1000",
                )
            })
    })
    .await
}

/// `sync:get-queue-size`.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_queue_size<R: Runtime>(
    app: AppHandle<R>,
) -> Result<GetQueueSizeResult, CommandError> {
    blocking("sync_get_queue_size", move || {
        ops::queue_size(session(&app).current().as_ref())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `sync:get-quarantined-items`.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_quarantined_items<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Vec<QuarantinedItemInfo>, CommandError> {
    blocking("sync_get_quarantined_items", move || {
        let now = i64::try_from(memry_desktop::telemetry::time::now_ms()).unwrap_or(i64::MAX);
        ops::quarantined(session(&app).current().as_ref(), now)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `sync:get-unsent-notes`.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_unsent_notes<R: Runtime>(
    app: AppHandle<R>,
) -> Result<UnsentNotesResult, CommandError> {
    blocking("sync_get_unsent_notes", move || {
        let session = session(&app);
        ops::unsent_notes(session.current().as_ref(), ops::sync_eligible(&session))
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `sync:get-large-notes`.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_large_notes<R: Runtime>(
    app: AppHandle<R>,
) -> Result<LargeNotesResult, CommandError> {
    blocking("sync_get_large_notes", move || {
        ops::large_notes(session(&app).current().as_ref())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `sync:get-storage-breakdown`: `null` for a plan known to be unpaid or with no access token.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_storage_breakdown<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<StorageBreakdown>, CommandError> {
    let account = app.state::<Arc<AccountService>>().inner().clone();
    account
        .storage_breakdown()
        .await
        .map_err(storage("sync_get_storage_breakdown"))
}

/// `sync:get-note-sync-state` input.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GetNoteSyncStateInput {
    pub note_id: String,
}

/// `sync:get-note-sync-state`: `null` for an unknown note.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_note_sync_state<R: Runtime>(
    app: AppHandle<R>,
    input: GetNoteSyncStateInput,
) -> Result<Option<NoteSyncState>, CommandError> {
    if input.note_id.is_empty() {
        let error = CommandError::new(ErrorKind::Invalid, "invalid_input", "noteId is required");
        log_failure("sync_get_note_sync_state", &error);
        return Err(error);
    }
    blocking("sync_get_note_sync_state", move || {
        let session = session(&app);
        let eligible = ops::sync_eligible(&session);
        ops::note_sync_state(session.current().as_ref(), input.note_id, eligible)
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `sync:get-synced-settings`: `null` with no vault open.
#[tauri::command]
#[specta::specta]
pub async fn sync_get_synced_settings<R: Runtime>(
    app: AppHandle<R>,
) -> Result<Option<Map<String, Value>>, CommandError> {
    blocking("sync_get_synced_settings", move || {
        ops::synced_settings(session(&app).current().as_ref())
            .map_err(|error| CommandError::from_core(&error))
    })
    .await
}

/// `sync:update-synced-setting` input.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSyncedSettingInput {
    pub field_path: String,
    pub value: Value,
}

/// `sync:update-synced-setting`: written through the settings owner and announced as
/// `settings-changed`. The Wry-only follow-ups of a settings write (tray, login item, menu) are
/// not run: no renderer path sends a field they read through this channel.
#[tauri::command]
#[specta::specta]
pub async fn sync_update_synced_setting<R: Runtime>(
    app: AppHandle<R>,
    input: UpdateSyncedSettingInput,
) -> Result<UpdateSyncedSettingResult, CommandError> {
    if input.field_path.is_empty() {
        let error = CommandError::new(ErrorKind::Invalid, "invalid_input", "fieldPath is required");
        log_failure("sync_update_synced_setting", &error);
        return Err(error);
    }
    let settings = app.state::<SettingsService>().inner().clone();
    let session = session(&app);
    let change = blocking("sync_update_synced_setting", move || {
        ops::update_synced_setting(&session, &settings, &input.field_path, input.value)
            .map_err(super::settings::map_error)
    })
    .await?;
    let Some(change) = change else {
        log_soft_failure(
            "sync_update_synced_setting",
            ErrorKind::Invalid,
            "settings_not_initialized",
            "errors:sync.settingsNotInitialized",
        );
        return Ok(UpdateSyncedSettingResult {
            success: false,
            error: Some("errors:sync.settingsNotInitialized".to_owned()),
        });
    };
    super::settings::notify(&app, &change.group, change.fields);
    Ok(UpdateSyncedSettingResult {
        success: true,
        error: None,
    })
}

/// `sync:download-note-files` input.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DownloadNoteFilesInput {
    pub note_id: String,
}

/// `sync:download-note-files`: the files an opened note misses on this device, downloaded ahead
/// of the background ones; resolves once each landed or failed. Does work only while
/// `sync.attachmentAutoDownload` is off, besides reporting a file the server lost. Success with
/// no vault open.
#[tauri::command]
#[specta::specta]
pub async fn sync_download_note_files<R: Runtime>(
    app: AppHandle<R>,
    input: DownloadNoteFilesInput,
) -> Result<DownloadNoteFilesResult, CommandError> {
    if input.note_id.is_empty() {
        let error = CommandError::new(ErrorKind::Invalid, "invalid_input", "noteId is required");
        log_failure("sync_download_note_files", &error);
        return Err(error);
    }
    let Some(open) = session(&app).current() else {
        return Ok(DownloadNoteFilesResult {
            success: true,
            error: None,
            retry: None,
        });
    };
    let settings = app.state::<SettingsService>().inner().clone();
    let vault = open.clone();
    // As the background downloads read it: an unreadable setting keeps its default, on.
    let auto_download = blocking("sync_download_note_files", move || {
        Ok(
            match settings.get_path(&vault, "sync.attachmentAutoDownload") {
                Ok(Some(Value::Bool(on))) => on,
                Ok(_) => true,
                Err(error) => {
                    tracing::warn!(%error, "could not read sync.attachmentAutoDownload; downloading");
                    true
                }
            },
        )
    })
    .await?;
    let sync = AttachmentSync::of_vault(&open.path);
    let result = download_note_files(
        &open.vault.db_handle(),
        &open.path,
        &input.note_id,
        auto_download,
        sync.as_ref(),
    )
    .await;
    if !result.success {
        log_soft_failure(
            "sync_download_note_files",
            ErrorKind::Sync,
            "download_note_files_failed",
            result
                .error
                .as_deref()
                .unwrap_or("attachment download failed"),
        );
    }
    Ok(result)
}
