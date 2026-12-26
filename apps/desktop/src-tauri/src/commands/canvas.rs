//! The canvas commands (`canvas:*` of `ipc/canvas-handlers.ts`), each one call of
//! `memry_desktop::canvas::service`, `canvas::assets` or `canvas::live`. Every write announces itself with
//! Electron's payloads: [`CanvasCreatedEvent`], [`crate::events::CanvasUpdatedEvent`] (coalesced
//! per canvas), [`crate::events::CanvasDeletedEvent`], and [`CanvasTooLargeEvent`] for a canvas
//! saved here and held back from sync.

use std::sync::Arc;

use memry_desktop::canvas::asset_sync;
use memry_desktop::canvas::assets::{
    AssetError, CanvasUploadAssetInput, MemryAssetDescriptor, UploadedAsset,
};
use memry_desktop::canvas::folders::FolderError;
use memry_desktop::canvas::library::{read_canvas_library, write_canvas_library};
use memry_desktop::canvas::live::LiveCanvases;
use memry_desktop::canvas::note_owned;
use memry_desktop::canvas::service::{
    CanvasCreateInput, CanvasError, CanvasService, CanvasSummaryView, CanvasUpdateInput,
    CanvasView, Update, Written,
};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::Session;
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::events::Metrics;
use memry_desktop::vault::consumer::VaultTier;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime, Window, Wry};

use super::blocking;
use super::error::{CommandError, ErrorKind};
use super::notes::open_vault;
use crate::events::{
    CanvasCreatedEvent, CanvasTooLargeEvent, announce_canvas_deleted, announce_canvas_updated,
    broadcast,
};
use crate::shell::{external, telemetry_hooks};

pub(crate) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_millis() as i64)
}

/// The open vault's canvases, written under this device's identity.
pub(crate) fn canvases<R: Runtime>(app: &AppHandle<R>) -> Result<CanvasService, CommandError> {
    let open = open_vault(app)?;
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    CanvasService::open(&open, store).map_err(|error| CommandError::from_core(&error))
}

/// A folder refusal fails as the folder commands do (`CANVAS_FOLDER_*`, `errors:canvasFolder.*`);
/// any other refusal is `canvas_write_refused`, which the renderer shows as Electron's
/// `canvas.actionFailed`. The English message stays for the logs.
fn failed(error: CanvasError) -> CommandError {
    match error {
        CanvasError::Storage(storage) => CommandError::from_core(&storage),
        CanvasError::Folder(refused) => match FolderError::Refused(refused).refusal() {
            Some((code, key)) => CommandError::new(ErrorKind::Invalid, code, key),
            None => CommandError::new(
                ErrorKind::Invalid,
                "canvas_write_refused",
                refused.to_string(),
            ),
        },
        other => CommandError::new(
            ErrorKind::Invalid,
            "canvas_write_refused",
            other.to_string(),
        ),
    }
}

/// Announces a created canvas, and that it is held back from sync when it is.
pub(crate) fn announce_created<R: Runtime>(app: &AppHandle<R>, written: &Written) {
    broadcast(
        app,
        CanvasCreatedEvent {
            canvas: written.canvas.summary.clone(),
        },
    );
    if let Some(bytes) = written.too_large {
        announce_too_large(app, &written.canvas.summary.id, bytes);
    }
}

/// A canvas saved here and held back from sync: `canvas:too-large` for the renderer and
/// `reportTooLarge`'s `canvas_too_large` event (`sync-bridge.ts:52-63`), which the telemetry
/// service drops while the user has opted out.
fn announce_too_large<R: Runtime>(app: &AppHandle<R>, id: &str, bytes: usize) {
    tracing::warn!(scope = "CanvasSync", %id, bytes, "canvas too large to sync; skipping push");
    broadcast(app, CanvasTooLargeEvent { id: id.to_owned() });
    let Some(telemetry) = app.try_state::<Arc<Service>>() else {
        return;
    };
    let mut event = Service::event("canvas_too_large", "sync", "push_blocked");
    event.object_type = Some("canvas".to_owned());
    event.result = Some("skipped".to_owned());
    event.metrics = Some(Metrics {
        byte_count: Some(bytes as f64),
        ..Metrics::default()
    });
    telemetry.track_main_event(event);
}

/// `CanvasUpdateResponse`.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasUpdateResponse {
    #[serde(flatten)]
    pub summary: CanvasSummaryView,
    pub too_large: bool,
    /// The sha256 of the document's scene after the save: the saver's next `expectedSha256`.
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasDeleteResponse {
    pub success: bool,
}

#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasListResponse {
    pub canvases: Vec<CanvasSummaryView>,
}

/// `CanvasLibraryListResponse`.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLibraryListResponse {
    pub library_items: Vec<Value>,
}

/// `CanvasLibrarySaveSchema`: Excalidraw's full item list; absence is how a delete arrives.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasLibrarySaveInput {
    pub library_items: Vec<Value>,
}

/// `CanvasLibrarySaveResponse`: the item count when the file was written, else 0.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasLibrarySaveResponse {
    pub changed: usize,
}

/// `canvas:create`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_create<R: Runtime>(
    app: AppHandle<R>,
    input: CanvasCreateInput,
) -> Result<CanvasView, CommandError> {
    blocking("canvas_create", move || {
        let written = canvases(&app)?.create(&input, now_ms()).map_err(failed)?;
        announce_created(&app, &written);
        telemetry_hooks::track_canvas_lifecycle(&app, "canvas_created", "created");
        Ok(written.canvas)
    })
    .await
}

/// `canvas:get`: `null` for a deleted canvas.
#[tauri::command]
#[specta::specta]
pub async fn canvas_get<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Option<CanvasView>, CommandError> {
    blocking("canvas_get", move || {
        let canvas = canvases(&app)?.get(&id).map_err(failed)?;
        if canvas.is_some() {
            telemetry_hooks::track_canvas_lifecycle(&app, "canvas_opened", "opened");
        }
        Ok(canvas)
    })
    .await
}

/// `canvas:update`. A conflict or a missing canvas fails with Electron's message.
#[tauri::command]
#[specta::specta]
pub async fn canvas_update<R: Runtime>(
    app: AppHandle<R>,
    input: CanvasUpdateInput,
) -> Result<CanvasUpdateResponse, CommandError> {
    blocking("canvas_update", move || {
        let outcome = canvases(&app)?.update(&input, now_ms()).map_err(failed)?;
        let (summary, too_large, sha256, conflict_copy) = match outcome {
            Update::Saved {
                summary,
                too_large,
                sha256,
                conflict_copy,
            } => (*summary, too_large, sha256, conflict_copy),
            Update::Conflict => {
                return Err(CommandError::new(
                    ErrorKind::Invalid,
                    "canvas_conflict",
                    "Canvas was modified by someone else since it was read",
                ));
            }
            Update::NotFound => {
                return Err(CommandError::new(
                    ErrorKind::NotFound,
                    "canvas_not_found",
                    "Canvas not found",
                ));
            }
        };
        if let Some(copy) = &conflict_copy {
            announce_created(&app, copy);
        }
        announce_canvas_updated(&app, summary.clone());
        if let Some(bytes) = too_large {
            announce_too_large(&app, &summary.id, bytes);
        }
        Ok(CanvasUpdateResponse {
            summary,
            too_large: too_large.is_some(),
            sha256,
        })
    })
    .await
}

/// `canvas:delete`: the document goes to the OS trash.
#[tauri::command]
#[specta::specta]
pub async fn canvas_delete<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<CanvasDeleteResponse, CommandError> {
    blocking("canvas_delete", move || {
        let success = canvases(&app)?.delete(&id, now_ms()).map_err(failed)?;
        if success {
            announce_canvas_deleted(&app, id);
            telemetry_hooks::track_canvas_lifecycle(&app, "canvas_deleted", "deleted");
        }
        Ok(CanvasDeleteResponse { success })
    })
    .await
}

/// `canvas:list`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_list<R: Runtime>(
    app: AppHandle<R>,
) -> Result<CanvasListResponse, CommandError> {
    blocking("canvas_list", move || {
        let canvases = canvases(&app)?.list().map_err(failed)?;
        Ok(CanvasListResponse { canvases })
    })
    .await
}

/// Registers vault-open canvas reconcile and the watcher/note canvas hooks on `tier`.
pub(crate) fn register_canvas_hooks(app: &AppHandle<Wry>, session: &Session) {
    let Some(store) = app.try_state::<Arc<DeviceIdentityStore>>() else {
        tracing::error!(
            scope = "CanvasReconcile",
            "no device identity store: vaults open without a canvas reconcile"
        );
        return;
    };
    memry_desktop::canvas::reconcile::register(session, store.inner().clone());
    let Some(tier) = app.try_state::<Arc<VaultTier>>() else {
        tracing::error!(
            scope = "CanvasWatch",
            "no vault tier: a canvas document removed outside the app deletes nothing"
        );
        return;
    };
    let gone_app = app.clone();
    tier.set_canvas_gone(memry_desktop::canvas::watch::gone_hook(
        store.inner().clone(),
        Arc::new(move |id| announce_canvas_deleted(&gone_app, id)),
    ));
    tier.set_note_deleting(note_owned::deleting_hook());
    let deleted_app = app.clone();
    tier.set_note_deleted(note_owned::deleted_hook(
        store.inner().clone(),
        Arc::new(move |id| announce_canvas_deleted(&deleted_app, id)),
    ));
    let put_back_app = app.clone();
    tier.set_note_put_back(note_owned::put_back_hook(
        store.inner().clone(),
        Arc::new(move |written| announce_created(&put_back_app, &written)),
    ));
}

/// `CanvasRestoreDeletedSchema`.
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasRestoreDeletedInput {
    pub canvas_id: String,
    pub note_id: String,
}

/// `canvas:restore-deleted`: brings back a board deleted with its note for the restored note.
#[tauri::command]
#[specta::specta]
pub async fn canvas_restore_deleted<R: Runtime>(
    app: AppHandle<R>,
    input: CanvasRestoreDeletedInput,
) -> Result<Option<CanvasSummaryView>, CommandError> {
    blocking("canvas_restore_deleted", move || {
        if input.canvas_id.is_empty() || input.note_id.is_empty() {
            return Err(CommandError::new(
                ErrorKind::Invalid,
                "invalid_input",
                "canvasId and noteId are required",
            ));
        }
        let restored = canvases(&app)?
            .restore_note_canvas(&input.canvas_id, &input.note_id, now_ms())
            .map_err(failed)?;
        Ok(restored.map(|restored| {
            if let Some(written) = &restored.announce {
                announce_created(&app, written);
            }
            restored.summary
        }))
    })
    .await
}

/// `canvas:duplicate`: `null` when the original is gone or its document cannot be read.
#[tauri::command]
#[specta::specta]
pub async fn canvas_duplicate<R: Runtime>(
    app: AppHandle<R>,
    id: String,
) -> Result<Option<CanvasSummaryView>, CommandError> {
    blocking("canvas_duplicate", move || {
        let copy = canvases(&app)?.duplicate(&id, now_ms()).map_err(failed)?;
        Ok(copy.map(|copy| {
            announce_created(&app, &copy);
            copy.canvas.summary
        }))
    })
    .await
}

/// The document of a live canvas, `None` (logged) when it has none to point at.
fn document(app: &AppHandle<Wry>, id: &str) -> Result<Option<String>, CommandError> {
    let path = canvases(app)?.document_path(id).map_err(failed)?;
    if path.is_none() {
        tracing::warn!(scope = "CanvasIPC", %id, "no canvas document to show");
    }
    Ok(path.map(|path| path.to_string_lossy().into_owned()))
}

/// `canvas:reveal-in-finder`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_reveal_in_finder(app: AppHandle<Wry>, id: String) -> Result<(), CommandError> {
    blocking("canvas_reveal_in_finder", move || {
        match document(&app, &id)? {
            Some(path) => external::reveal_path(&app, &path),
            None => Ok(()),
        }
    })
    .await
}

/// `canvas:open-external`: the document in the OS default app.
#[tauri::command]
#[specta::specta]
pub async fn canvas_open_external(app: AppHandle<Wry>, id: String) -> Result<(), CommandError> {
    blocking("canvas_open_external", move || match document(&app, &id)? {
        Some(path) => external::open_path(&app, &path),
        None => Ok(()),
    })
    .await
}

/// `canvas:library-list`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_library_list<R: Runtime>(
    app: AppHandle<R>,
) -> Result<CanvasLibraryListResponse, CommandError> {
    blocking("canvas_library_list", move || {
        let vault = open_vault(&app)?.path;
        let library_items = read_canvas_library(&vault).map_err(|error| failed(error.into()))?;
        Ok(CanvasLibraryListResponse { library_items })
    })
    .await
}

/// `canvas:library-save`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_library_save<R: Runtime>(
    app: AppHandle<R>,
    input: CanvasLibrarySaveInput,
) -> Result<CanvasLibrarySaveResponse, CommandError> {
    blocking("canvas_library_save", move || {
        // `CanvasLibraryItemSchema`: every item is an object with an id.
        let valid = input.library_items.iter().all(|item| {
            item.get("id")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty())
        });
        if !valid {
            return Err(CommandError::new(
                ErrorKind::Invalid,
                "invalid_input",
                "every canvas library item needs an id",
            ));
        }
        let vault = open_vault(&app)?.path;
        let written = write_canvas_library(&vault, &input.library_items)
            .map_err(|error| failed(error.into()))?;
        let changed = if written {
            input.library_items.len()
        } else {
            0
        };
        Ok(CanvasLibrarySaveResponse { changed })
    })
    .await
}

/// `CanvasCanUploadAssetResponse`.
#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CanvasCanUploadAssetResponse {
    pub can_upload: bool,
}

/// `CanvasGetAssetResponse`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasGetAssetResponse {
    #[serde(rename = "ref")]
    pub reference: Option<String>,
}

/// `CanvasListAssetsResponse`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasListAssetsResponse {
    pub assets: Vec<MemryAssetDescriptor>,
}

/// The `{ ok }` of `canvas:live-opened` and `canvas:live-closed`.
#[derive(Debug, Clone, Serialize, specta::Type)]
pub struct CanvasLiveAck {
    pub ok: bool,
}

fn asset_failed(error: AssetError) -> CommandError {
    match error {
        AssetError::Storage(storage) => CommandError::from_core(&storage),
        AssetError::Write(write) => CommandError::new(
            ErrorKind::Invalid,
            "canvas_write_refused",
            write.to_string(),
        ),
        AssetError::UploadUnavailable => CommandError::new(
            ErrorKind::Invalid,
            "canvas_asset_upload_unavailable",
            error.to_string(),
        ),
        AssetError::Escape => CommandError::new(
            ErrorKind::Invalid,
            "canvas_asset_refused",
            error.to_string(),
        ),
        AssetError::Upload(_) => CommandError::new(
            ErrorKind::Sync,
            "canvas_asset_upload_failed",
            error.to_string(),
        ),
    }
}

/// `canvas:upload-asset`: a dedup hit is served locally; new bytes upload under the canvas.
#[tauri::command]
#[specta::specta]
pub async fn canvas_upload_asset<R: Runtime>(
    app: AppHandle<R>,
    input: CanvasUploadAssetInput,
) -> Result<UploadedAsset, CommandError> {
    let service = Arc::new(canvases(&app)?);
    asset_sync::upload_asset(service, input, now_ms())
        .await
        .map_err(asset_failed)
}

/// `canvas:can-upload-asset`: `true` while the vault's attachment sync runs. With no vault or
/// no sync (signed out) the editor keeps new images inline in the scene, Electron's answer.
#[tauri::command]
#[specta::specta]
pub async fn canvas_can_upload_asset<R: Runtime>(
    app: AppHandle<R>,
) -> Result<CanvasCanUploadAssetResponse, CommandError> {
    let can_upload = canvases(&app).is_ok_and(|service| service.can_upload_assets());
    Ok(CanvasCanUploadAssetResponse { can_upload })
}

/// `canvas:get-asset`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_get_asset<R: Runtime>(
    app: AppHandle<R>,
    canvas_id: String,
    file_id: String,
) -> Result<CanvasGetAssetResponse, CommandError> {
    blocking("canvas_get_asset", move || {
        let reference = canvases(&app)?
            .asset_ref(&canvas_id, &file_id)
            .map_err(|error| CommandError::from_core(&error))?;
        Ok(CanvasGetAssetResponse { reference })
    })
    .await
}

/// `canvas:list-assets`.
#[tauri::command]
#[specta::specta]
pub async fn canvas_list_assets<R: Runtime>(
    app: AppHandle<R>,
    canvas_id: String,
) -> Result<CanvasListAssetsResponse, CommandError> {
    blocking("canvas_list_assets", move || {
        let assets = canvases(&app)?
            .list_assets(&canvas_id)
            .map_err(|error| CommandError::from_core(&error))?;
        Ok(CanvasListAssetsResponse { assets })
    })
    .await
}

pub(crate) fn live<R: Runtime>(app: &AppHandle<R>) -> tauri::State<'_, LiveCanvases> {
    app.manage(LiveCanvases::default());
    app.state::<LiveCanvases>()
}

/// The page of window `label` closed or started a new document: it has no canvas mounted any
/// more (`forgetWindow`). Called from `release_page_resources`, which the window's `Destroyed`
/// reaches; a reloaded editor opens its canvas again.
pub fn release_page<R: Runtime>(app: &AppHandle<R>, label: &str) {
    live(app).forget_window(label);
}

/// `canvas:live-opened`: one more editor of the calling window has the canvas mounted.
#[tauri::command]
#[specta::specta]
pub async fn canvas_live_opened<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    canvas_id: String,
) -> Result<CanvasLiveAck, CommandError> {
    if canvas_id.is_empty() {
        return Ok(CanvasLiveAck { ok: false });
    }
    live(&app).open(&canvas_id, window.label());
    Ok(CanvasLiveAck { ok: true })
}

/// `canvas:live-closed`: one editor of the calling window unmounted the canvas; the canvas
/// stays live while any other editor still has it mounted.
#[tauri::command]
#[specta::specta]
pub async fn canvas_live_closed<R: Runtime>(
    app: AppHandle<R>,
    window: Window<R>,
    canvas_id: String,
) -> Result<CanvasLiveAck, CommandError> {
    if canvas_id.is_empty() {
        return Ok(CanvasLiveAck { ok: false });
    }
    live(&app).close(&canvas_id, window.label());
    Ok(CanvasLiveAck { ok: true })
}
