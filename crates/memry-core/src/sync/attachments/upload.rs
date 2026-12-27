//! Streaming upload of one vault file (§14.2-§14.5), Electron's
//! `uploadAttachment` (`apps/desktop/src/main/sync/attachments.ts:404-640`).
//!
//! `initiate` needs every chunk's ciphertext hash before the first PUT, and
//! a desktop attachment can be 500 MiB. Pass 1 frames each chunk in place once:
//! files up to 4 chunks (`<= 32 MiB`) keep those framed chunks in memory (the
//! same peak memory `put_chunks` holds on the wire), while larger files spool
//! only `nonce ‖ ciphertext ‖ tag` to a private `0o600` temp file that drops
//! with the upload ([`spool`]), keeping process memory under 64 MiB
//! (`tests/attachment_upload_memory.rs`, #3535) without encrypting twice.
//!
//! Fresh `initiate` sessions have `uploadedChunks: []`, so `status()` is only
//! queried when resuming an interrupted upload. On a transient network error,
//! the session state is persisted (in memory, and encrypted under `vault_key`
//! on disk when a resume directory is configured) instead of calling `cancel`,
//! so retry uploads only the missing chunks. Permanent errors (`FileChanged`,
//! 4xx) still cancel the server session and clear any saved state.

use std::collections::HashSet;
use std::fs::File;
use std::sync::Arc;

use zeroize::Zeroizing;

use super::download::blocking;
use super::store::files;
use super::transfer::{AttachmentTransfer, TransferError, now_ms};
use crate::api::errors::ApiError;
use crate::crypto::sodium;
use crate::protocol::attachment_manifest::{self, AttachmentManifest};
use crate::protocol::attachment_stream::{
    FramerSummary, build_manifest_from, complete_with_manifest,
};
use crate::protocol::attachment_upload::{
    DEFAULT_CHUNK_SIZE, DirectChunk, UploadSession, cancel, initiate, status,
};
use crate::protocol::attachments::{AttachmentError, fetch_manifest};
use crate::protocol::http::RetryPolicy;
use file_chunk::file_changed;
pub(crate) use progress::Progress;
pub use progress::{OnProgress, TransferPhase, TransferProgress};
use progress::{Step, mime_type};
use put::put_chunks;
pub(crate) use resume::UploadResumeStore;
use resume::{ResumableUpload, merge_direct_chunks, now_secs, slot_key, verify_landed_chunks};
use spool::{FramedStore, single_pass_frame};

mod file_chunk;
mod progress;
mod put;
mod resume;
mod spool;
pub(crate) mod text_in_media;

/// `MAX_ATTACHMENT_SIZE`.
pub const MAX_ATTACHMENT_SIZE: u64 = 500 * 1024 * 1024;
const NONCE_LEN: usize = 24;

/// An upload that finished.
#[derive(Debug, Clone)]
pub struct Uploaded {
    pub attachment_id: String,
    /// The server already held these bytes under one of the candidate ids,
    /// so nothing was uploaded.
    pub reused: bool,
    pub manifest: AttachmentManifest,
}

/// Everything prepared for `put_chunks` + `complete`, either resumed or fresh.
struct PreparedUpload {
    attachment_id: String,
    file_key: Zeroizing<Vec<u8>>,
    nonces: Vec<Vec<u8>>,
    summary: FramerSummary,
    session: UploadSession,
    landed: HashSet<u32>,
    prior_direct: Vec<DirectChunk>,
    store: FramedStore,
    step: Step,
}

enum FreshOutcome {
    Reused(Uploaded),
    Ready(Box<PreparedUpload>),
}

impl AttachmentTransfer {
    /// Uploads `file`, which the shell opened through its vault-root check
    /// (`openUploadFile`), so it is read only through this handle.
    ///
    /// `reusable` lists attachments that may already hold these bytes
    /// (`getReusableAttachmentIds`): a candidate whose manifest has the same
    /// size and checksum is returned instead of a new id.
    ///
    /// `on_progress` hears each chunk hashed, encrypted and sent, then the end
    /// (`uploadAttachment`'s `emit`).
    pub async fn upload_file(
        &self,
        file: File,
        filename: &str,
        reusable: &[String],
        on_progress: Option<OnProgress>,
    ) -> Result<Uploaded, TransferError> {
        let progress = Progress::new(on_progress);
        let uploaded = self.upload(file, filename, reusable, &progress).await;
        progress.end(&uploaded);
        uploaded
    }

    async fn upload(
        &self,
        file: File,
        filename: &str,
        reusable: &[String],
        progress: &Progress,
    ) -> Result<Uploaded, TransferError> {
        let metadata = file.metadata()?;
        let size = metadata.len();
        if size > MAX_ATTACHMENT_SIZE {
            return Err(TransferError::TooLarge {
                size,
                limit: MAX_ATTACHMENT_SIZE,
            });
        }
        if size == 0 {
            return Err(TransferError::EmptyFile);
        }
        let initial_stamp = files::stamp(&metadata);
        let resume_key = slot_key(&self.vault_id, filename, &metadata);
        let file = Arc::new(file);
        let holds_text = blocking({
            let (file, filename) = (Arc::clone(&file), filename.to_owned());
            move || Ok(text_in_media::holds_text(&file, &filename, size)?)
        });
        if holds_text.await? {
            return Err(TransferError::TextInMediaFile);
        }

        let prepared = match self
            .try_resume(
                Arc::clone(&file),
                &resume_key,
                size,
                initial_stamp.as_deref(),
                progress,
            )
            .await?
        {
            Some(resumed) => resumed,
            None => {
                match self
                    .prepare_fresh(
                        Arc::clone(&file),
                        filename,
                        reusable,
                        size,
                        initial_stamp.as_deref(),
                        progress,
                    )
                    .await?
                {
                    FreshOutcome::Reused(uploaded) => return Ok(uploaded),
                    FreshOutcome::Ready(prepared) => *prepared,
                }
            }
        };

        let PreparedUpload {
            attachment_id,
            file_key,
            nonces,
            summary,
            session,
            landed,
            prior_direct,
            store,
            step,
        } = prepared;

        let all_direct = match put_chunks(
            &self.http,
            &self.vault_id,
            file,
            (file_key.clone(), nonces.clone()),
            &summary,
            &session,
            landed,
            initial_stamp.clone(),
            store,
            &step,
        )
        .await
        {
            Ok(direct) => merge_direct_chunks(&prior_direct, direct),
            Err((error, partial_direct)) => {
                let merged = merge_direct_chunks(&prior_direct, partial_direct);
                self.handle_upload_error(
                    &error,
                    &resume_key,
                    filename,
                    initial_stamp,
                    &session,
                    &attachment_id,
                    &file_key,
                    &nonces,
                    &summary,
                    merged,
                )
                .await;
                return Err(error);
            }
        };

        let manifest = build_manifest_from(
            &summary,
            &attachment_id,
            filename,
            mime_type(filename),
            now_ms(),
        );
        let envelope = attachment_manifest::encrypt(
            &manifest,
            &file_key,
            &self.vault_key,
            &sodium::random_bytes(NONCE_LEN),
            &sodium::random_bytes(NONCE_LEN),
            self.signer.secret_key(),
            self.signer.device_id(),
        )
        .map_err(AttachmentError::from)?;
        if let Err(error) = complete_with_manifest(
            &self.http,
            &self.vault_id,
            &session.session_id,
            &envelope,
            &all_direct,
        )
        .await
        {
            let error = TransferError::from(error);
            self.handle_upload_error(
                &error,
                &resume_key,
                filename,
                initial_stamp,
                &session,
                &attachment_id,
                &file_key,
                &nonces,
                &summary,
                all_direct,
            )
            .await;
            return Err(error);
        }
        self.upload_resume.remove(&resume_key);
        Ok(Uploaded {
            attachment_id,
            reused: false,
            manifest,
        })
    }

    async fn try_resume(
        &self,
        file: Arc<File>,
        resume_key: &str,
        size: u64,
        initial_stamp: Option<&str>,
        progress: &Progress,
    ) -> Result<Option<PreparedUpload>, TransferError> {
        let Some(saved) = self.upload_resume.load(resume_key, &self.vault_key) else {
            return Ok(None);
        };
        if saved.vault_id != self.vault_id || saved.is_expired(now_secs()) {
            self.upload_resume.remove(resume_key);
            return Ok(None);
        }
        let stamp_matches = initial_stamp.is_some() && saved.file_stamp.as_deref() == initial_stamp;
        let Some(keys) = saved.decode_keys() else {
            self.upload_resume.remove(resume_key);
            return Ok(None);
        };
        let (file_key, nonces) = (keys.file_key, keys.nonces);
        if saved.file_size != size || !stamp_matches {
            // File changed on disk since the interrupted try: cancel the stale
            // server session to free quota and start a fresh upload.
            self.upload_resume.remove(resume_key);
            let _ = cancel(&self.http, &self.vault_id, &saved.session_id).await;
            return Ok(None);
        }

        let server_status = match status(&self.http, &self.vault_id, &saved.session_id).await {
            Ok(st) => st,
            Err(AttachmentError::Api(ApiError::Status {
                status: 400 | 404 | 410,
                ..
            })) => {
                // Session expired, cancelled, or rejected by server: discard and start fresh.
                self.upload_resume.remove(resume_key);
                return Ok(None);
            }
            Err(error) => {
                // Network error, 429, 5xx, 401/403, or DeviceRevoked: preserve the
                // valid sidecar and propagate immediately without re-framing.
                return Err(error.into());
            }
        };
        if server_status.attachment_id != saved.attachment_id
            || server_status.chunk_count as usize != saved.summary.chunks.len()
            || now_secs() >= server_status.expires_at.saturating_sub(30)
        {
            self.upload_resume.remove(resume_key);
            return Ok(None);
        }

        let mut landed: HashSet<u32> = server_status.uploaded_chunks.into_iter().collect();
        for direct in &saved.direct_chunks {
            landed.insert(direct.i);
        }
        // Verify already-uploaded chunks on disk without re-encrypting so even
        // a same-tick overwrite invalidates the stale session.
        let valid_on_disk = blocking({
            let (file, summary, landed) = (file, saved.summary.clone(), landed.clone());
            move || verify_landed_chunks(&file, &summary, &landed)
        })
        .await?;
        if !valid_on_disk {
            self.upload_resume.remove(resume_key);
            let _ = cancel(&self.http, &self.vault_id, &saved.session_id).await;
            return Ok(None);
        }

        let step = Step {
            progress: progress.clone(),
            attachment_id: saved.attachment_id.clone(),
            total_chunks: saved.summary.chunks.len() as u32,
            total_bytes: saved.summary.size,
        };
        let session = UploadSession {
            session_id: saved.session_id.clone(),
            expires_at: server_status.expires_at,
            chunk_urls: saved.chunk_urls.clone(),
        };
        Ok(Some(PreparedUpload {
            attachment_id: saved.attachment_id.clone(),
            file_key,
            nonces,
            summary: saved.summary.clone(),
            session,
            landed,
            prior_direct: saved.direct_chunks.clone(),
            store: FramedStore::None,
            step,
        }))
    }

    async fn prepare_fresh(
        &self,
        file: Arc<File>,
        filename: &str,
        reusable: &[String],
        size: u64,
        initial_stamp: Option<&str>,
        progress: &Progress,
    ) -> Result<FreshOutcome, TransferError> {
        let file_key = Zeroizing::new(sodium::random_bytes(32));
        let attachment_id = hex::encode(sodium::random_bytes(16));
        let step = Step {
            progress: progress.clone(),
            attachment_id: attachment_id.clone(),
            total_chunks: u32::try_from(size.div_ceil(DEFAULT_CHUNK_SIZE as u64))
                .unwrap_or(u32::MAX),
            total_bytes: size,
        };
        let (summary, nonces, mut store) = blocking({
            let (file, key, step) = (Arc::clone(&file), file_key.clone(), step.clone());
            move || single_pass_frame(&file, &key, &step)
        })
        .await?;

        if let Some(found) = self.find_uploaded_copy(reusable, &summary).await? {
            return Ok(FreshOutcome::Reused(Uploaded {
                attachment_id: found.id.clone(),
                reused: true,
                manifest: found,
            }));
        }

        let session = initiate(
            &self.http,
            &self.vault_id,
            &attachment_id,
            filename,
            summary.size,
            &summary.chunks,
            RetryPolicy::polled(),
        )
        .await?;
        // Without a reliable file identity stamp, do not serve cached frames:
        // re-framing checks every chunk against pass 1.
        if initial_stamp.is_none() {
            store = FramedStore::None;
        }
        if file_changed(&file, summary.size, initial_stamp)? {
            let _ = cancel(&self.http, &self.vault_id, &session.session_id).await;
            return Err(TransferError::FileChanged);
        }

        Ok(FreshOutcome::Ready(Box::new(PreparedUpload {
            attachment_id,
            file_key,
            nonces,
            summary,
            session,
            landed: HashSet::new(),
            prior_direct: Vec::new(),
            store,
            step,
        })))
    }

    #[allow(clippy::too_many_arguments)]
    async fn handle_upload_error(
        &self,
        error: &TransferError,
        resume_key: &str,
        filename: &str,
        file_stamp: Option<String>,
        session: &UploadSession,
        attachment_id: &str,
        file_key: &[u8],
        nonces: &[Vec<u8>],
        summary: &FramerSummary,
        direct_chunks: Vec<DirectChunk>,
    ) {
        if error.is_resumable() {
            let entry = ResumableUpload::new(
                self.vault_id.clone(),
                filename.to_owned(),
                file_stamp,
                session.session_id.clone(),
                attachment_id.to_owned(),
                session.expires_at,
                file_key,
                nonces,
                summary.clone(),
                session.chunk_urls.clone(),
                direct_chunks,
            );
            self.upload_resume
                .save(resume_key.to_owned(), entry, &self.vault_key);
        } else {
            self.upload_resume.remove(resume_key);
            // Permanent abort (e.g. `FileChanged`, 4xx): free server quota now.
            let _ = cancel(&self.http, &self.vault_id, &session.session_id).await;
        }
    }

    /// `findUploadedCopy`: the first candidate holding exactly these bytes. A
    /// candidate the server no longer has, or one this device cannot verify,
    /// is no match; a transport failure fails the upload, so it is retried
    /// rather than made a second time.
    async fn find_uploaded_copy(
        &self,
        candidates: &[String],
        summary: &FramerSummary,
    ) -> Result<Option<AttachmentManifest>, TransferError> {
        for candidate in candidates {
            match fetch_manifest(
                &self.http,
                &self.vault_id,
                candidate,
                &self.vault_key,
                self.signers.as_ref(),
            )
            .await
            {
                Ok((manifest, key)) => {
                    drop(Zeroizing::new(key));
                    if manifest.size == summary.size && manifest.checksum == summary.checksum {
                        return Ok(Some(manifest));
                    }
                }
                Err(error) => {
                    let error = TransferError::from(error);
                    if error.is_resumable() {
                        return Err(error);
                    }
                }
            }
        }
        Ok(None)
    }
}
