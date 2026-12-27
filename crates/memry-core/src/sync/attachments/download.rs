//! Streaming download of one attachment into a vault file (§14.7's chain),
//! Electron's `downloadAttachment` (`apps/desktop/src/main/sync/attachments.ts:740-960`).
//!
//! The manifest's signature is checked before its key is unwrapped
//! (`fetch_manifest`, §14.4.1), and a manifest naming another attachment is
//! refused there before any chunk is requested (§14.7). Missing chunks are
//! fetched up to four at a time, decrypted and verified against each chunk's
//! plaintext hash, and written at their fixed byte offsets in the partial file
//! without holding the whole file in memory. The partial is fsynced once at
//! completion (or once on resumable failure before the sidecar is persisted)
//! and its whole-file SHA-256 is read back from disk before renaming into
//! place (#7137/#7138): a partial or tampered download never replaces a good
//! local file.
//!
//! A transport failure, a 429, a 5xx or a full disk keeps the partial; any
//! other failure (a bad chunk, a 4xx) discards it so the next try starts clean.
//! A rename that fails (the destination open in another process on Windows)
//! keeps the fully verified partial too: the retry then only renames.
//!
//! One download runs per destination at a time in the process ([`hold`]),
//! across transfers: a second one for the same file waits for it, then finds
//! the file in place (a `Dir` target) or lands it again (a `Path` target).

use std::collections::BTreeSet;
use std::fs::{self, File};
use std::future::Future;
use std::io::{self, Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::pin::pin;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

use sha2::{Digest, Sha256};
use tokio::sync::Notify;
use tokio::task::JoinSet;
use zeroize::Zeroizing;

use super::presign::UrlWindow;
use super::resume::{self, ResumePoint};
use super::transfer::{AttachmentTransfer, TransferError, is_disk_full, now_ms};
use super::upload::{OnProgress, Progress, TransferPhase, TransferProgress};
use crate::protocol::attachment_manifest::{AttachmentChunkRef, AttachmentManifest};
use crate::protocol::attachments::{AttachmentError, decode_chunk, fetch_manifest};
use fetch::fetch_chunk_shared;
use writers::{WriteTracker, persist_completed_sidecar};

mod fetch;
mod writers;

/// Concurrent chunk downloads per file (matches upload's `MAX_CONCURRENT_CHUNKS`).
const MAX_CONCURRENT_CHUNKS: usize = 4;

/// Where a download lands.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DownloadTarget {
    /// This exact file (a file note's linked path).
    Path(PathBuf),
    /// This directory, under the manifest's file name made safe
    /// (`attachments/<ownerId>/` for an inline image).
    Dir(PathBuf),
}

/// What a download's landing hook decided right before its bytes appear.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LandingDecision {
    /// The bytes land.
    Land,
    /// The owner names another attachment now (`SupersededDownloadError`).
    Superseded,
    /// The destination holds a change made since the download was decided,
    /// or one waiting to upload: it stays.
    KeepLocal,
}

/// A download that landed.
#[derive(Debug, Clone)]
pub struct Downloaded {
    pub path: PathBuf,
    pub manifest: AttachmentManifest,
    /// The file was already there at the manifest's size (a `Dir` target
    /// only), so nothing was fetched.
    pub already_present: bool,
}

/// Destinations with a download running in this process. One download per
/// destination (`DownloadQueue.keyOf`, `download-queue.ts:199-215`): two would
/// share the partial, its sidecar and the final rename. Not per transfer
/// (#7137): a sync restart builds a new transfer while the stopped one's
/// download still runs.
static LANDING: Mutex<BTreeSet<PathBuf>> = Mutex::new(BTreeSet::new());
/// Wakes the downloads waiting for a destination to free up.
static LANDED: Notify = Notify::const_new();

/// The partial file being written, and what it holds so far.
struct Landing {
    file: Arc<File>,
    point: ResumePoint,
}

/// This transfer's presigned urls (`DirectDownloadState`): one refresh after a
/// rejected url, then the Worker for the rest of the file.
#[derive(Default)]
pub(super) struct Direct {
    pub(super) window: Option<UrlWindow>,
    pub(super) refresh_used: bool,
    pub(super) proxied: bool,
}

impl AttachmentTransfer {
    /// Downloads `attachment_id` to `target` and returns where it landed.
    pub async fn download_to_file(
        &self,
        attachment_id: &str,
        target: DownloadTarget,
    ) -> Result<Downloaded, TransferError> {
        self.download_landing(
            attachment_id,
            target,
            || async { Ok(LandingDecision::Land) },
            None,
        )
        .await
    }

    /// [`Self::download_to_file`], asking `lands` once the bytes are verified
    /// and right before they appear at the destination (Electron's
    /// `beforeFileLands`, `attachments.ts:1020-1031`). Anything but
    /// [`LandingDecision::Land`] discards them and fails [`TransferError::Superseded`]
    /// or [`TransferError::LocalChangeKept`]; an error (the destination could
    /// not be read, or a storage failure) keeps the verified partial and fails
    /// with it, as a failed rename does.
    ///
    /// `on_progress` hears each chunk written, then the end (`downloadAttachment`'s
    /// `emit`); a file already in place tells nothing.
    pub async fn download_landing<F, Fut>(
        &self,
        attachment_id: &str,
        target: DownloadTarget,
        lands: F,
        on_progress: Option<OnProgress>,
    ) -> Result<Downloaded, TransferError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<LandingDecision, TransferError>>,
    {
        let progress = Progress::new(on_progress);
        let downloaded = self.download(attachment_id, target, lands, &progress).await;
        progress.end(&downloaded);
        downloaded
    }

    async fn download<F, Fut>(
        &self,
        attachment_id: &str,
        target: DownloadTarget,
        lands: F,
        progress: &Progress,
    ) -> Result<Downloaded, TransferError>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<LandingDecision, TransferError>>,
    {
        let (manifest, file_key) = fetch_manifest(
            &self.http,
            &self.vault_id,
            attachment_id,
            &self.vault_key,
            self.signers.as_ref(),
        )
        .await?;
        let file_key = Arc::new(Zeroizing::new(file_key));
        let dest = match &target {
            DownloadTarget::Path(path) => path.clone(),
            // A crafted manifest cannot leave the directory: base name, then
            // the vault's file-name rules.
            DownloadTarget::Dir(dir) => dir.join((self.sanitize)(base_name(&manifest.filename))),
        };
        let _held = hold(&dest).await;
        if matches!(target, DownloadTarget::Dir(_))
            && fs::metadata(&dest).is_ok_and(|meta| meta.is_file() && meta.len() == manifest.size)
        {
            return Ok(Downloaded {
                path: dest,
                manifest,
                already_present: true,
            });
        }

        let (partial, state_path) = resume::partial_paths(&dest, attachment_id, self.sanitize);
        let checksum = match self
            .land(&manifest, file_key, &dest, &partial, &state_path, progress)
            .await
        {
            Ok(checksum) => checksum,
            Err(error) => {
                if !(error.is_resumable() || matches!(error, TransferError::DiskFull(_))) {
                    resume::discard(&partial, &state_path);
                }
                return Err(error);
            }
        };
        if checksum != manifest.checksum {
            resume::discard(&partial, &state_path);
            return Err(AttachmentError::ChecksumMismatch.into());
        }
        let decision = match lands().await {
            Ok(decision) => decision,
            Err(error) => {
                persist_completed_sidecar(&manifest, &partial, &state_path).await;
                return Err(error);
            }
        };
        let kept = match decision {
            LandingDecision::Land => None,
            LandingDecision::Superseded => Some(TransferError::Superseded),
            LandingDecision::KeepLocal => Some(TransferError::LocalChangeKept),
        };
        if let Some(kept) = kept {
            resume::discard(&partial, &state_path);
            return Err(kept);
        }
        if let Err(error) = fs::rename(&partial, &dest).map_err(io_error) {
            persist_completed_sidecar(&manifest, &partial, &state_path).await;
            return Err(error);
        }
        let _ = fs::remove_file(&state_path);
        Ok(Downloaded {
            path: dest,
            manifest,
            already_present: false,
        })
    }

    /// Fetches, decrypts and writes up to four missing chunks concurrently at
    /// fixed offsets, then fsyncs once and returns the whole-file SHA-256 read
    /// back from disk.
    async fn land(
        &self,
        manifest: &AttachmentManifest,
        file_key: Arc<Zeroizing<Vec<u8>>>,
        dest: &Path,
        partial: &Path,
        state_path: &Path,
        progress: &Progress,
    ) -> Result<String, TransferError> {
        let Landing { file, point } = blocking({
            let (dir, partial, state_path, manifest) = (
                dest.parent().map(Path::to_path_buf),
                partial.to_path_buf(),
                state_path.to_path_buf(),
                manifest.clone(),
            );
            move || open_landing(dir, partial, state_path, &manifest)
        })
        .await?;

        let chunks = resume::ordered_chunks(manifest);
        let offsets = resume::chunk_offsets(&chunks);
        let total_chunks = u32::try_from(chunks.len()).unwrap_or(u32::MAX);
        let mut completed = point.completed;
        let mut bytes_written = point.bytes_written;

        let missing: Vec<(u32, AttachmentChunkRef, u64)> = chunks
            .iter()
            .enumerate()
            .filter(|(at, _)| !completed.contains(&(*at as u32)))
            .map(|(at, chunk)| (at as u32, chunk.clone(), offsets[at]))
            .collect();

        if !missing.is_empty() {
            let missing_hashes: Arc<Vec<String>> = Arc::new(
                missing
                    .iter()
                    .map(|(_, chunk, _)| chunk.encrypted_hash.clone())
                    .collect(),
            );
            let mut initial_direct = Direct::default();
            let now = now_ms();
            if self.presign.available(now) {
                initial_direct.window = self
                    .presign
                    .window(&self.http, &self.vault_id, &missing_hashes, now)
                    .await;
                if initial_direct.window.is_none() {
                    // Presign unavailable or transiently failing for this batch:
                    // proxy all chunks of this transfer instead of re-probing per chunk.
                    initial_direct.proxied = true;
                }
            }
            let direct = Arc::new(tokio::sync::Mutex::new(initial_direct));
            let writes = Arc::new(WriteTracker::default());
            let mut tasks: JoinSet<Result<(u32, u64), TransferError>> = JoinSet::new();
            let mut first_error: Option<TransferError> = None;

            for (ordinal, chunk, offset) in missing {
                while tasks.len() >= MAX_CONCURRENT_CHUNKS {
                    match joined_chunk(tasks.join_next().await) {
                        Ok(Some((done_idx, size))) => {
                            if let Err(error) = record_chunk(
                                &mut completed,
                                &mut bytes_written,
                                done_idx,
                                size,
                                manifest,
                                &chunks,
                                dest,
                                state_path,
                                total_chunks,
                                progress,
                            )
                            .await
                            {
                                first_error = Some(error);
                                break;
                            }
                        }
                        Ok(None) => break,
                        Err(error) => {
                            first_error = Some(error);
                            break;
                        }
                    }
                }
                if first_error.is_some() {
                    break;
                }
                let http = Arc::clone(&self.http);
                let vault_id = self.vault_id.clone();
                let presign = Arc::clone(&self.presign);
                let hashes = Arc::clone(&missing_hashes);
                let direct = Arc::clone(&direct);
                let file = Arc::clone(&file);
                let key = Arc::clone(&file_key);
                let writes = Arc::clone(&writes);
                tasks.spawn(async move {
                    let framed =
                        fetch_chunk_shared(&http, &vault_id, &presign, &chunk, &hashes, &direct)
                            .await?;
                    let size = chunk.size;
                    let guard = writes.enter();
                    blocking(move || {
                        // Bind `file` strictly after `_guard` so `Arc<File>` always drops
                        // before `WriteGuard` wakes `wait_drained()` on return or unwind.
                        let _guard = guard;
                        let file = file;
                        decode_and_write(&file, &framed, &key, &chunk, offset)
                    })
                    .await?;
                    Ok((ordinal, size))
                });
            }

            if first_error.is_none() {
                while let Some(next) = tasks.join_next().await {
                    match joined_chunk(Some(next)) {
                        Ok(Some((done_idx, size))) => {
                            if let Err(error) = record_chunk(
                                &mut completed,
                                &mut bytes_written,
                                done_idx,
                                size,
                                manifest,
                                &chunks,
                                dest,
                                state_path,
                                total_chunks,
                                progress,
                            )
                            .await
                            {
                                first_error = Some(error);
                                break;
                            }
                        }
                        Ok(None) => {}
                        Err(error) => {
                            first_error = Some(error);
                            break;
                        }
                    }
                }
            }

            if let Some(error) = first_error {
                tasks.abort_all();
                while let Some(next) = tasks.join_next().await {
                    if let Ok(Ok((done_idx, size))) = next {
                        completed.insert(done_idx);
                        bytes_written += size;
                    }
                }
                // Wait for any already-started `spawn_blocking(decode_and_write)`
                // thread to finish writing and release its `Arc<File>` before
                // `sync_all`/`persist`, `discard`, or dropping `_held`.
                writes.wait_drained().await;
                if (error.is_resumable() || matches!(error, TransferError::DiskFull(_)))
                    && !completed.is_empty()
                {
                    let state_path = state_path.to_path_buf();
                    let manifest = manifest.clone();
                    let _ = blocking(move || {
                        file.sync_all().map_err(io_error)?;
                        let len = file.metadata().map(|m| m.len()).ok();
                        let state =
                            resume::build_state(&manifest, &chunks, &completed, bytes_written, len);
                        resume::persist(&state_path, &state).map_err(io_error)
                    })
                    .await;
                }
                return Err(error);
            }
        }

        // Single sync_all at completion + full on-disk SHA-256 verification (#7137/#7138).
        // `file` is owned by the closure so the handle drops before `fs::rename` (Windows).
        blocking(move || sync_and_checksum(&file)).await
    }
}

#[allow(clippy::too_many_arguments)]
async fn record_chunk(
    completed: &mut BTreeSet<u32>,
    bytes_written: &mut u64,
    done_idx: u32,
    size: u64,
    manifest: &AttachmentManifest,
    chunks: &[AttachmentChunkRef],
    dest: &Path,
    state_path: &Path,
    total_chunks: u32,
    progress: &Progress,
) -> Result<(), TransferError> {
    completed.insert(done_idx);
    *bytes_written += size;
    progress.tell(TransferProgress {
        attachment_id: manifest.id.clone(),
        path: Some(dest.to_path_buf()),
        phase: TransferPhase::Decrypting,
        chunks_completed: u32::try_from(completed.len()).unwrap_or(u32::MAX),
        total_chunks,
        bytes_transferred: *bytes_written,
        total_bytes: manifest.size,
    });
    if completed.len() < chunks.len() {
        let state_path = state_path.to_path_buf();
        let partial_path = state_path.with_extension("");
        let manifest = manifest.clone();
        let chunks = chunks.to_vec();
        let completed_snapshot = completed.clone();
        let written = *bytes_written;
        blocking(move || {
            let len = fs::metadata(&partial_path).map(|m| m.len()).ok();
            let state = resume::build_state(&manifest, &chunks, &completed_snapshot, written, len);
            resume::persist_fast(&state_path, &state).map_err(io_error)
        })
        .await?;
    }
    Ok(())
}

type LandedChunk = (u32, u64);
type JoinedChunk = Result<Result<LandedChunk, TransferError>, tokio::task::JoinError>;

fn joined_chunk(next: Option<JoinedChunk>) -> Result<Option<LandedChunk>, TransferError> {
    match next {
        Some(result) => result
            .map_err(|error| TransferError::Io(io::Error::other(error.to_string())))?
            .map(Some),
        None => Ok(None),
    }
}

/// Waits until no other download in the process lands at `dest`, then holds it
/// until the returned guard drops.
async fn hold(dest: &Path) -> Held {
    loop {
        let mut released = pin!(LANDED.notified());
        released.as_mut().enable();
        if in_flight().insert(dest.to_path_buf()) {
            return Held(dest.to_path_buf());
        }
        released.await;
    }
}

fn in_flight() -> MutexGuard<'static, BTreeSet<PathBuf>> {
    LANDING.lock().unwrap_or_else(PoisonError::into_inner)
}

/// A destination held by one download; dropping it lets the next one in.
struct Held(PathBuf);

impl Drop for Held {
    fn drop(&mut self) {
        in_flight().remove(&self.0);
        LANDED.notify_waiters();
    }
}

/// Flushes the completed partial once, then hashes every byte on disk from
/// offset 0 before rename (#7137/#7138).
fn sync_and_checksum(file: &File) -> Result<String, TransferError> {
    file.sync_all().map_err(io_error)?;
    let mut reader = file;
    reader.seek(SeekFrom::Start(0)).map_err(io_error)?;
    let mut whole = Sha256::new();
    let mut buffer = vec![0; 1 << 20];
    loop {
        match reader.read(&mut buffer).map_err(io_error)? {
            0 => return Ok(hex::encode(whole.finalize())),
            read => whole.update(&buffer[..read]),
        }
    }
}

/// Creates the directory, loads the resume point and opens the partial for
/// random-access chunk writes.
fn open_landing(
    dir: Option<PathBuf>,
    partial: PathBuf,
    state_path: PathBuf,
    manifest: &AttachmentManifest,
) -> Result<Landing, TransferError> {
    if let Some(dir) = dir {
        fs::create_dir_all(&dir).map_err(io_error)?;
    }
    let point = resume::load(&partial, &state_path, manifest);
    let file = resume::private_random_access_file(&partial, !point.completed.is_empty())
        .map_err(io_error)?;
    Ok(Landing {
        file: Arc::new(file),
        point,
    })
}

/// Decrypts and checks one chunk, then writes it at its fixed byte offset.
fn decode_and_write(
    file: &File,
    framed: &[u8],
    file_key: &[u8],
    chunk: &AttachmentChunkRef,
    offset: u64,
) -> Result<(), TransferError> {
    let plaintext = Zeroizing::new(decode_chunk(
        framed,
        file_key,
        chunk.index,
        &chunk.hash,
        chunk.size,
    )?);
    resume::write_all_at(file, &plaintext, offset).map_err(io_error)
}

/// `path.basename` over either separator.
fn base_name(name: &str) -> &str {
    name.rsplit(['/', '\\']).next().unwrap_or(name)
}

fn io_error(error: io::Error) -> TransferError {
    if is_disk_full(&error) {
        TransferError::DiskFull(error)
    } else {
        TransferError::Io(error)
    }
}

/// Runs disk work off the async runtime.
pub(super) async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, TransferError> + Send + 'static,
) -> Result<T, TransferError> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| TransferError::Io(io::Error::other(error.to_string())))?
}
