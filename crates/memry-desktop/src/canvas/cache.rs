//! In-memory per-canvas cache held by [`super::service::CanvasService`] so
//! consecutive saves skip re-parsing unchanged on-disk files and unchanged
//! `sync_items.payload` blobs.

use std::collections::HashMap;
use std::sync::Mutex;

use memry_core::domain::canvas::RecordStamp;

use super::file_hash::FileFingerprint;

#[derive(Default)]
struct Entry {
    /// `(file_sha256, read_token)` for skipping on-disk JSON re-parse on clean saves.
    token: Option<(String, String)>,
    /// `(file_path, file_sha256, fingerprint)` for racy-clean stat checks.
    file: Option<(String, String, FileFingerprint)>,
    /// `(record_stamp, record_sha256)` for skipping old-payload reads in `settle_in`.
    record: Option<(RecordStamp, String)>,
}

#[derive(Default)]
pub(super) struct SaveCache {
    entries: Mutex<HashMap<String, Entry>>,
}

impl SaveCache {
    pub(super) fn token(&self, canvas_id: &str, file_sha256: &str) -> Option<String> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(canvas_id)
            .and_then(|c| c.token.as_ref())
            .filter(|(sha, _)| sha == file_sha256)
            .map(|(_, token)| token.clone())
    }

    pub(super) fn set_token(&self, canvas_id: &str, file_sha256: &str, token: &str) {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.entry(canvas_id.to_owned()).or_default().token =
            Some((file_sha256.to_owned(), token.to_owned()));
    }

    pub(super) fn file_fp(
        &self,
        canvas_id: &str,
        path: &str,
        file_sha256: &str,
    ) -> Option<FileFingerprint> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(canvas_id)
            .and_then(|c| c.file.as_ref())
            .filter(|(p, sha, _)| p == path && sha == file_sha256)
            .map(|(_, _, fp)| *fp)
    }

    pub(super) fn record_sha(&self, canvas_id: &str, stamp: &RecordStamp) -> Option<String> {
        let guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard
            .get(canvas_id)
            .and_then(|c| c.record.as_ref())
            .filter(|(s, _)| s == stamp)
            .map(|(_, sha)| sha.clone())
    }

    pub(super) fn update(
        &self,
        canvas_id: &str,
        file: Option<(&str, &str, Option<FileFingerprint>)>,
        token: Option<(&str, &str)>,
        record: Option<(RecordStamp, &str)>,
    ) {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        let entry = guard.entry(canvas_id.to_owned()).or_default();
        if let Some((sha, tok)) = token {
            entry.token = Some((sha.to_owned(), tok.to_owned()));
        }
        if let Some((path, sha, fp)) = file {
            entry.file = fp.map(|fp| (path.to_owned(), sha.to_owned(), fp));
        }
        if let Some((stamp, sha)) = record {
            entry.record = Some((stamp, sha.to_owned()));
        }
    }

    pub(super) fn invalidate(&self, canvas_id: &str) {
        let mut guard = self.entries.lock().unwrap_or_else(|e| e.into_inner());
        guard.remove(canvas_id);
    }
}
