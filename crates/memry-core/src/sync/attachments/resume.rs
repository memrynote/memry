//! The download resume sidecar, Electron's `DownloadResumeState`
//! (`apps/desktop/src/main/sync/attachments.ts:109-118`, `:341-345`,
//! `:1409-1460`) plus version 2 for parallel out-of-order chunk downloads.
//!
//! Shipped format compatibility:
//! - Version 1 (Electron and earlier Rust builds) tracks a contiguous prefix
//!   `0..chunksDone` with `partial.len() == bytesWritten`. Always accepted on
//!   load, and written for single-chunk contiguous partials; multi-chunk
//!   downloads always write version 2 so concurrent chunk writes never
//!   invalidate a completed chunk's byte-length check on crash.
//! - Version 2 tracks a sorted set `completedChunks` written at fixed byte
//!   offsets in `.<id>.<dest name>.mrypart`, so an interrupted parallel
//!   download resumes only its missing chunks.
//!
//! The sidecar holds progress only: no key, no file name, no content.

use std::collections::BTreeSet;
use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

use crate::crypto::sodium;
use crate::protocol::attachment_manifest::{AttachmentChunkRef, AttachmentManifest};

use super::transfer::SanitizeName;

/// Electron's v1 sidecar, field for field and in Electron's key order, so the
/// bytes equal `JSON.stringify(state)`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeStateV1 {
    pub version: u32,
    pub attachment_id: String,
    /// The manifest's whole-file checksum: a changed manifest voids the resume.
    pub checksum: String,
    pub chunk_count: u64,
    /// Chunks `0..chunks_done` are decrypted, verified and on disk.
    pub chunks_done: u64,
    pub bytes_written: u64,
}

/// Parallel v2 sidecar for non-contiguous completed chunks written at fixed
/// chunk offsets.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResumeStateV2 {
    pub version: u32,
    pub attachment_id: String,
    pub checksum: String,
    pub chunk_count: u64,
    /// Sorted unique chunk ordinals (into `ordered_chunks(manifest)`) on disk.
    pub completed_chunks: Vec<u32>,
    pub bytes_written: u64,
}

/// Either sidecar format written to `<partial>.json`.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(untagged)]
pub enum ResumeState {
    V1(ResumeStateV1),
    V2(ResumeStateV2),
}

/// What a partial on disk already holds.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct ResumePoint {
    /// Ordinals into `ordered_chunks(manifest)` already verified on disk.
    pub completed: BTreeSet<u32>,
    pub bytes_written: u64,
}

/// The partial file and its sidecar for `dest`. Keyed by the destination and
/// not only the id, because one attachment can land at two paths at once and
/// one transfer's cleanup must never delete the other's bytes.
pub fn partial_paths(
    dest: &Path,
    attachment_id: &str,
    sanitize: SanitizeName,
) -> (PathBuf, PathBuf) {
    let name = dest
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default();
    let partial = dest.with_file_name(format!(
        ".{}.{}.mrypart",
        sanitize(attachment_id),
        sanitize(&name)
    ));
    let mut state = partial.clone().into_os_string();
    state.push(".json");
    (partial, PathBuf::from(state))
}

/// The manifest's chunks in index order.
pub fn ordered_chunks(manifest: &AttachmentManifest) -> Vec<AttachmentChunkRef> {
    let mut chunks = manifest.chunks.clone();
    chunks.sort_by_key(|chunk| chunk.index);
    chunks
}

/// Fixed byte offset of each chunk in `chunks` (as returned by [`ordered_chunks`]).
pub fn chunk_offsets(chunks: &[AttachmentChunkRef]) -> Vec<u64> {
    let mut offsets = Vec::with_capacity(chunks.len());
    let mut cursor = 0u64;
    for chunk in chunks {
        offsets.push(cursor);
        cursor = cursor.saturating_add(chunk.size);
    }
    offsets
}

/// Builds a v1 sidecar for single-chunk contiguous partials, and a v2 sidecar
/// for all multi-chunk downloads so concurrent chunk writes never invalidate a
/// completed chunk's byte-length check on crash.
pub fn build_state(
    manifest: &AttachmentManifest,
    chunks: &[AttachmentChunkRef],
    completed: &BTreeSet<u32>,
    bytes_written: u64,
    partial_len: Option<u64>,
) -> ResumeState {
    let count = completed.len() as u64;
    let is_contiguous = completed
        .iter()
        .enumerate()
        .all(|(pos, &idx)| idx as usize == pos);
    if chunks.len() <= 1 && is_contiguous && partial_len == Some(bytes_written) {
        ResumeState::V1(ResumeStateV1 {
            version: 1,
            attachment_id: manifest.id.clone(),
            checksum: manifest.checksum.clone(),
            chunk_count: chunks.len() as u64,
            chunks_done: count,
            bytes_written,
        })
    } else {
        ResumeState::V2(ResumeStateV2 {
            version: 2,
            attachment_id: manifest.id.clone(),
            checksum: manifest.checksum.clone(),
            chunk_count: chunks.len() as u64,
            completed_chunks: completed.iter().copied().collect(),
            bytes_written,
        })
    }
}

/// `loadResumableState`: resumes only when the sidecar (v1 or v2) and the
/// partial agree with THIS manifest (id, checksum, chunk count, and byte
/// bounds). Anything else removes both and starts clean.
pub fn load(partial: &Path, state_path: &Path, manifest: &AttachmentManifest) -> ResumePoint {
    let raw = match fs::read(state_path) {
        Ok(bytes) => bytes,
        Err(_) => {
            discard(partial, state_path);
            return ResumePoint::default();
        }
    };
    let value: serde_json::Value = match serde_json::from_slice(&raw) {
        Ok(value) => value,
        Err(_) => {
            discard(partial, state_path);
            return ResumePoint::default();
        }
    };
    let chunks = ordered_chunks(manifest);
    let chunk_count = chunks.len() as u64;
    let on_disk = fs::metadata(partial).map(|meta| meta.len()).ok();
    let version = value.get("version").and_then(serde_json::Value::as_u64);

    let loaded = match version {
        Some(1) => load_v1(&raw, manifest, &chunks, chunk_count, on_disk),
        Some(2) => load_v2(&raw, manifest, &chunks, chunk_count, on_disk),
        _ => None,
    };
    match loaded {
        Some(point) => point,
        None => {
            discard(partial, state_path);
            ResumePoint::default()
        }
    }
}

fn load_v1(
    raw: &[u8],
    manifest: &AttachmentManifest,
    chunks: &[AttachmentChunkRef],
    chunk_count: u64,
    on_disk: Option<u64>,
) -> Option<ResumePoint> {
    let state: ResumeStateV1 = serde_json::from_slice(raw).ok()?;
    let done = usize::try_from(state.chunks_done).ok()?;
    let expected: u64 = chunks.iter().take(done).map(|chunk| chunk.size).sum();
    let valid = state.version == 1
        && state.attachment_id == manifest.id
        && state.checksum == manifest.checksum
        && state.chunk_count == chunk_count
        && state.chunks_done > 0
        && state.chunks_done <= chunk_count
        && on_disk == Some(expected)
        && state.bytes_written == expected;
    if !valid {
        return None;
    }
    Some(ResumePoint {
        completed: (0..done as u32).collect(),
        bytes_written: state.bytes_written,
    })
}

fn load_v2(
    raw: &[u8],
    manifest: &AttachmentManifest,
    chunks: &[AttachmentChunkRef],
    chunk_count: u64,
    on_disk: Option<u64>,
) -> Option<ResumePoint> {
    let state: ResumeStateV2 = serde_json::from_slice(raw).ok()?;
    if state.version != 2
        || state.attachment_id != manifest.id
        || state.checksum != manifest.checksum
        || state.chunk_count != chunk_count
        || state.completed_chunks.is_empty()
    {
        return None;
    }
    let offsets = chunk_offsets(chunks);
    let mut completed = BTreeSet::new();
    let mut expected_bytes = 0u64;
    let mut max_end = 0u64;
    let mut prev: Option<u32> = None;
    for &idx in &state.completed_chunks {
        if prev.is_some_and(|p| idx <= p) {
            return None;
        }
        prev = Some(idx);
        let chunk = chunks.get(idx as usize)?;
        let end = offsets[idx as usize].checked_add(chunk.size)?;
        expected_bytes = expected_bytes.checked_add(chunk.size)?;
        max_end = max_end.max(end);
        completed.insert(idx);
    }
    let on_disk = on_disk?;
    if state.bytes_written != expected_bytes || on_disk < max_end || on_disk > manifest.size {
        return None;
    }
    Some(ResumePoint {
        completed,
        bytes_written: state.bytes_written,
    })
}

/// Durable sidecar persist: temp file, fsync, rename (called on error after
/// the partial itself has been fsynced).
pub fn persist(state_path: &Path, state: &ResumeState) -> io::Result<()> {
    persist_inner(state_path, state, true)
}

/// Lightweight atomic sidecar persist without `sync_all` (called between chunks
/// during an active parallel download; whole-file SHA-256 on resume/completion
/// guards against power-loss page-cache skew).
pub fn persist_fast(state_path: &Path, state: &ResumeState) -> io::Result<()> {
    persist_inner(state_path, state, false)
}

fn persist_inner(state_path: &Path, state: &ResumeState, sync: bool) -> io::Result<()> {
    let mut tmp = state_path.as_os_str().to_owned();
    tmp.push(format!(".{}.tmp", hex::encode(sodium::random_bytes(8))));
    let tmp = PathBuf::from(tmp);
    let written = write_state(&tmp, state, sync).and_then(|()| fs::rename(&tmp, state_path));
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

fn write_state(path: &Path, state: &ResumeState, sync: bool) -> io::Result<()> {
    let mut file = private_file(path, false)?;
    file.write_all(&serde_json::to_vec(state).map_err(io::Error::other)?)?;
    if sync {
        file.sync_all()?;
    }
    Ok(())
}

/// Removes the partial and its sidecar. A file that will not go stays
/// harmless: the next [`load`] finds it inconsistent and removes it again.
pub fn discard(partial: &Path, state_path: &Path) {
    let _ = fs::remove_file(partial);
    let _ = fs::remove_file(state_path);
}

/// Opens `path` for writing, readable by this user only (Electron's `0o600`),
/// appending when `append` and truncating otherwise.
pub fn private_file(path: &Path, append: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create(true).write(true);
    if append {
        options.append(true);
    } else {
        options.truncate(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// Opens `path` for random-access read/write (`0o600` on Unix), preserving
/// existing bytes when `preserve` is true and truncating otherwise.
pub fn private_random_access_file(path: &Path, preserve: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.create(true).read(true).write(true);
    if !preserve {
        options.truncate(true);
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

/// Writes `buf` at fixed byte `offset` in `file`. On Unix `write_at` leaves
/// the file offset untouched; on Windows `seek_write` updates the file cursor,
/// which is safe because chunks write disjoint byte ranges at explicit offsets
/// and callers seek to 0 only after all writes drain.
pub fn write_all_at(file: &File, mut buf: &[u8], mut offset: u64) -> io::Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::FileExt;
        while !buf.is_empty() {
            match file.write_at(buf, offset) {
                Ok(0) => {
                    return Err(io::Error::new(
                        ErrorKind::WriteZero,
                        "failed to write chunk bytes at offset",
                    ));
                }
                Ok(n) => {
                    buf = &buf[n..];
                    offset += n as u64;
                }
                Err(err) if err.kind() == ErrorKind::Interrupted => {}
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::FileExt;
        while !buf.is_empty() {
            match file.seek_write(buf, offset) {
                Ok(0) => {
                    return Err(io::Error::new(
                        ErrorKind::WriteZero,
                        "failed to write chunk bytes at offset",
                    ));
                }
                Ok(n) => {
                    buf = &buf[n..];
                    offset += n as u64;
                }
                Err(err) if err.kind() == ErrorKind::Interrupted => {}
                Err(err) => return Err(err),
            }
        }
        Ok(())
    }
}
