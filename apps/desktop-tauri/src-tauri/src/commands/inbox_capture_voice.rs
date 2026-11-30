//! `inbox:capture-voice` (`ipc/inbox-handlers.ts:128-132`), a binary command: the recording is
//! the raw body and `CaptureVoiceSchema`'s other fields the metadata (`binary.rs`).
//!
//! The memo's file and row are written before anything is transcribed. A `pending` memo's
//! transcription job is queued after the commit; a job that is not queued is logged and leaves
//! the memo `pending` with its file. A transcription that fails or is cut off by a quit never
//! touches the file (`inbox_jobs::transcription`).

use std::sync::Arc;

use memry_desktop::services::inbox_items::{self, CaptureResponse, CaptureVoiceMeta};
use memry_desktop::services::inbox_jobs::{InboxJobType, InboxJobs};
use memry_desktop::session::OpenVault;
use tauri::ipc::Request;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::error::{CommandError, log_failure};
use super::inbox::{announce, opened, track};
use super::notes::open_vault;
use super::voice::capture_readiness;
use crate::binary;

/// `queueInboxTranscriptionJob`.
fn queue_transcription<R: Runtime>(app: &AppHandle<R>, open: &OpenVault, id: &str) {
    let Some(jobs) = app.try_state::<Arc<InboxJobs>>() else {
        tracing::warn!(
            scope = "Inbox",
            "no job runner: the voice memo stays pending"
        );
        return;
    };
    if let Err(error) = jobs.enqueue(open, id, InboxJobType::Transcription) {
        tracing::warn!(scope = "Inbox", %error, "a voice memo's transcription job was not queued");
    }
}

/// `inbox:capture-voice`: a schema refusal rejects; empty audio or a file or row that cannot be
/// written answers `success: false`.
#[tauri::command]
pub async fn inbox_capture_voice<R: Runtime>(
    app: AppHandle<R>,
    request: Request<'_>,
) -> Result<CaptureResponse, CommandError> {
    let meta: CaptureVoiceMeta = binary::meta(&request)?;
    inbox_items::check_capture_voice(&meta).map_err(|error| {
        let error = CommandError::from_core(&error);
        log_failure("inbox_capture_voice", &error);
        error
    })?;
    let audio = binary::raw_body(&request)?.to_vec();
    blocking("inbox_capture_voice", move || {
        let open = open_vault(&app)?;
        let items = opened(&app)?;
        let response = items.capture_voice(meta, &audio, || capture_readiness(&app));
        track(&app, "voice", response.success);
        if let Some(item) = &response.item {
            announce(&app, &items, &item.id);
            if item.transcription_status.as_deref() == Some("pending") {
                queue_transcription(&app, &open, &item.id);
            }
        }
        Ok(response)
    })
    .await
}
