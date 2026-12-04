//! `inbox:capture-image` (`ipc/inbox-handlers.ts:123-127`), a binary command: the pasted or
//! dropped file is the raw body and `CaptureImageSchema`'s other fields the metadata
//! (`binary.rs`). The file and its row are written in one blocking task; an image is read for
//! its size, format and thumbnail on the image pool in between (`processInboxImageAttachment`).

use std::path::PathBuf;
use std::sync::LazyLock;

use memry_desktop::services::capture::ingest::check_attachment;
use memry_desktop::services::image_processing::{ImageService, InboxImage};
use memry_desktop::services::inbox_items::{self, CaptureImageMeta, CaptureResponse};
use tauri::ipc::Request;
use tauri::{AppHandle, Runtime};

use super::blocking;
use super::error::{CommandError, log_failure};
use super::inbox::{announce_and_sync, opened, track};
use crate::binary;

/// The inbox's image worker (`image-processing/bridge.ts`), started at the first capture.
static IMAGES: LazyLock<ImageService> = LazyLock::new(ImageService::new);

/// `processInboxImageAttachment`; a file it cannot read is logged, as Electron's catch does.
fn inspect(path: PathBuf) -> Option<InboxImage> {
    tauri::async_runtime::block_on(IMAGES.inbox_image(path))
        .inspect_err(
            |error| tracing::warn!(scope = "Inbox", %error, "Failed to read image metadata"),
        )
        .ok()
}

/// `inbox:capture-image`: a schema refusal rejects; an empty, oversized or unwritable file
/// answers `success: false` with Electron's text. The type and size are checked on the borrowed
/// body, so an oversized paste is refused before it is copied (Electron checks after its IPC
/// clone).
#[tauri::command]
pub async fn inbox_capture_image<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> Result<CaptureResponse, CommandError> {
    let meta: CaptureImageMeta = binary::meta(&request)?;
    inbox_items::check_capture_image(&meta).map_err(|error| {
        let error = CommandError::from_core(&error);
        log_failure("inbox_capture_image", &error);
        error
    })?;
    let body = binary::raw_body(&request)?;
    if let Err(error) = check_attachment(&meta.mime_type, body.len()) {
        tracing::warn!(scope = "Inbox", mime = %meta.mime_type, bytes = body.len(), %error, "file capture refused");
        track(&app, "image", false);
        return Ok(CaptureResponse::refused(error));
    }
    let data = body.to_vec();
    blocking("inbox_capture_image", move || {
        let items = opened(&app)?;
        let response = items.capture_image(meta, &data, inspect);
        track(&app, "image", response.success);
        if let Some(item) = &response.item {
            announce_and_sync(&app, &items, &item.id);
        }
        Ok(response)
    })
    .await
}
