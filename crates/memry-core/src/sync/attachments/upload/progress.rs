//! Progress reporting types and MIME guessing for attachment transfers.

use std::path::PathBuf;
use std::sync::{Arc, Mutex, PoisonError};

use super::super::transfer::TransferError;

/// One step of a transfer, Electron's `TransferProgress` (`attachments.ts:160-175`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransferProgress {
    pub attachment_id: String,
    /// The file the transfer reads or lands at, when known: a download's landing path, a queued
    /// upload's vault file (`outbox`). The renderer finds a file block's transfer by it.
    pub path: Option<PathBuf>,
    pub phase: TransferPhase,
    pub chunks_completed: u32,
    pub total_chunks: u32,
    pub bytes_transferred: u64,
    pub total_bytes: u64,
}

/// `TransferProgress.phase`, without `waiting_network`: the core's retries tell nothing.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TransferPhase {
    Hashing,
    Encrypting,
    Uploading,
    Decrypting,
    Completed,
    Failed,
}

/// Told every step of a transfer (Electron's `ProgressCallback`).
pub type OnProgress = Arc<dyn Fn(&TransferProgress) + Send + Sync>;

/// One transfer's steps: the last is kept so the end repeats its counts as `completed` or
/// `failed` (`emitTerminal`). A transfer that ends before its first step tells nothing.
#[derive(Clone, Default)]
pub(crate) struct Progress {
    on_progress: Option<OnProgress>,
    last: Arc<Mutex<Option<TransferProgress>>>,
}

impl Progress {
    pub(crate) fn new(on_progress: Option<OnProgress>) -> Self {
        Self {
            on_progress,
            last: Arc::default(),
        }
    }

    pub(crate) fn tell(&self, step: TransferProgress) {
        if let Some(on_progress) = &self.on_progress {
            on_progress(&step);
            *self.last.lock().unwrap_or_else(PoisonError::into_inner) = Some(step);
        }
    }

    pub(crate) fn end<T>(&self, result: &Result<T, TransferError>) {
        let last = self
            .last
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(last) = last {
            let phase = match result {
                Ok(_) => TransferPhase::Completed,
                Err(_) => TransferPhase::Failed,
            };
            self.tell(TransferProgress { phase, ..last });
        }
    }
}

/// One upload's steps, as `uploadAttachment` counts them.
#[derive(Clone)]
pub(super) struct Step {
    pub(super) progress: Progress,
    pub(super) attachment_id: String,
    pub(super) total_chunks: u32,
    pub(super) total_bytes: u64,
}

impl Step {
    pub(super) fn tell(&self, phase: TransferPhase, chunks_completed: u32, bytes_transferred: u64) {
        self.progress.tell(TransferProgress {
            attachment_id: self.attachment_id.clone(),
            path: None,
            phase,
            chunks_completed,
            total_chunks: self.total_chunks,
            bytes_transferred,
            total_bytes: self.total_bytes,
        });
    }
}

/// `guessMimeType` (`attachments.ts:1558-1579`).
pub(super) fn mime_type(filename: &str) -> &'static str {
    let base = filename.rsplit(['/', '\\']).next().unwrap_or(filename);
    let extension = match base.rfind('.') {
        Some(dot) if dot > 0 => base[dot + 1..].to_ascii_lowercase(),
        _ => String::new(),
    };
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "zip" => "application/zip",
        "txt" => "text/plain",
        "md" => "text/markdown",
        "json" => "application/json",
        "csv" => "text/csv",
        _ => "application/octet-stream",
    }
}
