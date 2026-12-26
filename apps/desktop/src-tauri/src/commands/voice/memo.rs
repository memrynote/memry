//! A voice memo's transcription: its retry (`inbox:retry-transcription`) and its transcription
//! job ([`transcriber`]), whose outcomes reach the renderer as `transcribeAudio`'s events.

use std::sync::Arc;
use std::time::Instant;

use memry_desktop::i18n::{self, Args};
use memry_desktop::locale::LocaleService;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::inbox_jobs::{Transcribe, TranscribeMemo};
use memry_desktop::services::voice::VoiceSettings;
use memry_desktop::services::voice::service::TranscriptionResult;
use memry_desktop::session::Session;
use memry_desktop::session::projection::{ProjectionEvent, feed};
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::{Voice, progress, voice, voice_settings};
use crate::commands::error::{CommandError, ErrorKind, log_failure, log_soft_failure};
use crate::events::{
    InboxItemChanges, InboxProcessingErrorEvent, InboxTranscriptionCompleteEvent,
    InboxUpdatedEvent, broadcast,
};
use crate::shell::telemetry_hooks;

/// `inbox:retry-transcription`: transcribes a voice memo again and resolves when it is done.
#[tauri::command]
#[specta::specta]
pub async fn inbox_retry_transcription(
    app: AppHandle<Wry>,
    item_id: String,
) -> Result<TranscriptionResult, CommandError> {
    let open = app.state::<Session>().current().ok_or_else(|| {
        let locale = app.state::<Arc<LocaleService>>().get();
        let message = i18n::t(locale, "errors:ipc.noVaultOpen", &Args::new());
        CommandError::new(ErrorKind::Invalid, "no_vault_open", message)
    });
    // Written under this device's identity, as every inbox write.
    let store = app.state::<Arc<DeviceIdentityStore>>().inner().clone();
    let inbox = open.and_then(|open| {
        let inbox = open
            .vault
            .inbox(store)
            .map_err(|error| CommandError::from_core(&error))?;
        Ok((inbox, open.path))
    });
    let (inbox, vault) =
        inbox.inspect_err(|error| log_failure("inbox_retry_transcription", error))?;
    let settings = voice_settings(&app, "inbox_retry_transcription").await?;
    // `retryTranscription`'s refusals (gone, not a memo, no file) write and send nothing.
    let (reading, id) = (inbox.clone(), item_id.clone());
    let memo = tauri::async_runtime::spawn_blocking(move || reading.get(id))
        .await
        .ok()
        .and_then(Result::ok)
        .flatten()
        .is_some_and(|item| item.item_type == "voice" && item.attachment_path.is_some());
    if memo {
        updated(
            &app,
            &item_id,
            InboxItemChanges {
                transcription_status: Some("pending".to_owned()),
                ..InboxItemChanges::default()
            },
        );
    }
    let started = Instant::now();
    let result = voice(&app)
        .service
        .retry_transcription(
            inbox.clone(),
            vault.clone(),
            settings,
            item_id.clone(),
            progress(&app),
        )
        .await;
    let duration_ms = telemetry_hooks::elapsed_ms(started);
    if memo {
        let memo = TranscribeMemo {
            inbox,
            vault,
            item_id,
        };
        announce_outcome(&app, &memo, &result, duration_ms).await;
    }
    Ok(result)
}

/// The transcription job's work (`processTranscriptionJob` -> `transcribeAudio`): the memo is
/// transcribed under the `voiceTranscription` settings and its events sent. `None` when voice is
/// not managed, so transcription jobs wait for a launch that has it.
pub(crate) fn transcriber(app: &AppHandle<Wry>) -> Option<Transcribe> {
    let voice = app.try_state::<Arc<Voice>>()?.inner().clone();
    let app = app.clone();
    Some(Arc::new(move |memo: TranscribeMemo| {
        let (app, voice) = (app.clone(), voice.clone());
        Box::pin(async move {
            let settings = match voice_settings(&app, "inbox_transcription_job").await {
                Ok(settings) => settings,
                // Logged by `blocking`; the defaults transcribe the memo locally.
                Err(_) => VoiceSettings::of_group(&serde_json::Map::new()),
            };
            updated(
                &app,
                &memo.item_id,
                InboxItemChanges {
                    transcription_status: Some("processing".to_owned()),
                    ..InboxItemChanges::default()
                },
            );
            let started = Instant::now();
            let result = voice
                .service
                .on_voice_captured(
                    memo.inbox.clone(),
                    memo.vault.clone(),
                    settings,
                    memo.item_id.clone(),
                    progress(&app),
                )
                .await;
            announce_outcome(&app, &memo, &result, telemetry_hooks::elapsed_ms(started)).await;
            result
        })
    }))
}

fn updated<R: Runtime>(app: &AppHandle<R>, id: &str, changes: InboxItemChanges) {
    broadcast(
        app,
        InboxUpdatedEvent {
            id: id.to_owned(),
            changes,
        },
    );
}

/// `transcribeAudio`'s effects after it wrote the outcome (`transcription.ts:154-179`,
/// `:347-366`): search and peers get the memo, then `inbox:updated` and either
/// `inbox:transcription-complete` or `inbox:processing-error`.
async fn announce_outcome<R: Runtime>(
    app: &AppHandle<R>,
    memo: &TranscribeMemo,
    result: &TranscriptionResult,
    duration_ms: f64,
) {
    let item_id = memo.item_id.as_str();
    if let Some(session) = app.try_state::<Session>() {
        feed::publish(
            session.inner(),
            ProjectionEvent::InboxUpserted {
                item_id: item_id.to_owned(),
            },
        );
    }
    if result.success {
        telemetry_hooks::track_transcription_completed(app, "voice_memo", Some(duration_ms), None);
        let transcription = result.transcription.clone().unwrap_or_default();
        // The memo name `complete_transcription` gave it.
        let (reading, id) = (memo.inbox.clone(), item_id.to_owned());
        let title = tauri::async_runtime::spawn_blocking(move || reading.get(id))
            .await
            .ok()
            .and_then(Result::ok)
            .flatten()
            .map(|item| item.title);
        updated(
            app,
            item_id,
            InboxItemChanges {
                transcription: Some(transcription.clone()),
                transcription_status: Some("complete".to_owned()),
                title,
                ..InboxItemChanges::default()
            },
        );
        broadcast(
            app,
            InboxTranscriptionCompleteEvent {
                id: item_id.to_owned(),
                transcription,
            },
        );
    } else {
        let error = result
            .error
            .clone()
            .unwrap_or_else(|| "Unknown transcription error".to_owned());
        log_soft_failure(
            "inbox_transcription_job",
            ErrorKind::Internal,
            "transcription_failed",
            &error,
        );
        telemetry_hooks::track_transcription_completed(
            app,
            "voice_memo",
            Some(duration_ms),
            Some("transcription_failed"),
        );
        updated(
            app,
            item_id,
            InboxItemChanges {
                transcription_status: Some("failed".to_owned()),
                processing_error: Some(error.clone()),
                ..InboxItemChanges::default()
            },
        );
        broadcast(
            app,
            InboxProcessingErrorEvent {
                id: item_id.to_owned(),
                operation: "transcription".to_owned(),
                error,
            },
        );
    }
}
