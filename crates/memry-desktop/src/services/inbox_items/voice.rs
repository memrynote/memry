//! `inbox:capture-voice` (`ipc/inbox-handlers.ts:128-132`): `CaptureVoiceSchema`, then
//! `captureVoiceItem` (`inbox/domain.ts:389-407`) and `captureVoice` (`inbox/capture.ts:194-345`).
//!
//! The recording is written under `attachments/inbox/<id>/` before the row, so a row never names
//! a file that is not there. The row lands `pending` when the selected engine is ready, else
//! `failed` with the reason (the file is kept, so a retry can transcribe it once the engine is
//! ready), or with no status when the user turned transcription off. The caller queues the
//! `pending` memo's transcription job.

use memry_core::api::errors::StorageError;
use serde::Deserialize;

use super::{CAPTURE_SOURCES, CaptureResponse, InboxItems, invalid, units};
use crate::services::capture::ingest::{check_attachment, store_attachment};

/// `CaptureVoiceSchema` without `data`, which arrives as the raw body.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureVoiceMeta {
    pub duration: f64,
    pub format: String,
    #[serde(default = "transcribe_by_default")]
    pub transcribe: bool,
    #[serde(default)]
    pub tags: Option<Vec<String>>,
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub waveform: Option<Vec<f64>>,
}

fn transcribe_by_default() -> bool {
    true
}

/// `CaptureVoiceSchema.parse`: a refusal rejects the call, as zod's throw does.
pub fn check_capture_voice(meta: &CaptureVoiceMeta) -> Result<(), StorageError> {
    if !(0.0..=300.0).contains(&meta.duration) {
        return Err(invalid("duration must be between 0 and 300 seconds"));
    }
    if !matches!(meta.format.as_str(), "webm" | "mp3" | "wav") {
        return Err(invalid(format!(
            "`{}` is not a voice memo format",
            meta.format
        )));
    }
    if let Some(tags) = &meta.tags {
        if tags.len() > 20 {
            return Err(invalid("at most 20 tags"));
        }
        if tags.iter().any(|tag| units(tag) > 50) {
            return Err(invalid("a tag is at most 50 characters"));
        }
    }
    if let Some(source) = &meta.source
        && !CAPTURE_SOURCES.contains(&source.as_str())
    {
        return Err(invalid(format!("`{source}` is not a capture source")));
    }
    if let Some(waveform) = &meta.waveform
        && (waveform.len() > 120 || waveform.iter().any(|level| !(0.0..=1.0).contains(level)))
    {
        return Err(invalid("a waveform is at most 120 levels between 0 and 1"));
    }
    Ok(())
}

/// The checks `capture_voice` makes on the recording before it writes, on a length alone, so the
/// shell refuses a body it has only borrowed before copying it.
pub fn check_voice_audio(meta: &CaptureVoiceMeta, len: usize) -> Result<(), String> {
    if len == 0 {
        return Err("Empty audio data".to_owned());
    }
    check_attachment(mime(&meta.format), len)
}

/// `getAudioMimeType`.
fn mime(format: &str) -> &'static str {
    match format {
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        _ => "audio/webm",
    }
}

fn refused(error: impl Into<String>) -> CaptureResponse {
    CaptureResponse {
        success: false,
        item: None,
        error: Some(error.into()),
        duplicate: None,
        existing_item: None,
    }
}

impl InboxItems {
    /// `captureVoice` after [`check_capture_voice`]. `ready` is `getVoiceRecordingReadiness`,
    /// asked only when `meta.transcribe`: `Err` holds the reason the memo is not transcribed.
    /// The answer's item is `pending` when its transcription job is due.
    pub fn capture_voice(
        &self,
        meta: CaptureVoiceMeta,
        audio: &[u8],
        ready: impl FnOnce() -> Result<(), String>,
    ) -> CaptureResponse {
        if let Err(error) = check_voice_audio(&meta, audio.len()) {
            return refused(error);
        }
        let not_ready = meta.transcribe.then(ready).and_then(Result::err);
        let status = match (&not_ready, meta.transcribe) {
            (_, false) => None,
            (None, true) => Some("pending".to_owned()),
            (Some(_), true) => Some("failed".to_owned()),
        };
        let id = self.inbox.new_id();
        let path = match store_attachment(
            &self.vault,
            &id,
            audio,
            &format!("voice-memo.{}", meta.format),
            mime(&meta.format),
        ) {
            Ok(path) => path,
            Err(error) => return refused(error),
        };
        // `captureVoiceItem` passes no waveform on to `captureVoice` (domain.ts:399-406).
        let captured = self.inbox.capture_voice(
            id.clone(),
            meta.duration,
            meta.format,
            audio.len() as u64,
            path,
            Vec::new(),
            status,
            meta.source,
        );
        if let Err(error) = captured {
            return refused(error.to_string());
        }
        // The memo is stored: a reason or tag that is not written is logged, never a refusal.
        if let Some(reason) = not_ready
            && let Err(error) = self.inbox.fail_transcription(id.clone(), reason)
        {
            tracing::warn!(scope = "Inbox", %error, "a voice memo's not-ready reason was not stored");
        }
        for tag in meta.tags.unwrap_or_default() {
            if let Err(error) = self.inbox.add_tag(id.clone(), tag) {
                tracing::warn!(scope = "Inbox", %error, "a voice memo's tag was not stored");
            }
        }
        let response = match self.inbox.get(id) {
            Ok(Some(record)) => CaptureResponse {
                success: true,
                item: Some(self.shape().item(record)),
                error: None,
                duplicate: None,
                existing_item: None,
            },
            Ok(None) => refused("Failed to create item"),
            Err(error) => refused(error.to_string()),
        };
        self.indexed(response)
    }
}
