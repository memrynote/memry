//! Single-pass framing storage for attachment uploads.
//!
//! `initiate` requires every chunk's ciphertext hash before the first PUT,
//! while a 500 MiB upload must keep process memory under 64 MiB
//! (`tests/attachment_upload_memory.rs`). To avoid reading, hashing, and
//! encrypting the entire file twice:
//!
//! - Files up to `MAX_IN_MEMORY_CHUNKS` (4 chunks = 32 MiB) retain each
//!   in-place-encrypted chunk directly in memory — the same peak footprint
//!   `put_chunks` already holds on the wire.
//! - Larger files stream through one reused 8 MiB buffer and write only the
//!   framed ciphertext (`nonce ‖ ciphertext ‖ tag`, identical to what goes on
//!   the wire — zero plaintext, zero keys) to a `0o600` temp file that is
//!   removed on drop. If the temp directory is full or unwritable, framing
//!   falls back transparently to re-framing from the source file.

use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Read, Seek, SeekFrom, Write};
#[cfg(not(unix))]
use std::path::PathBuf;

use sha2::{Digest, Sha256};

use super::super::transfer::TransferError;
use super::{MAX_ATTACHMENT_SIZE, NONCE_LEN, Step, TransferPhase};
use crate::crypto::sodium;
use crate::protocol::attachment_manifest::AttachmentChunkRef;
use crate::protocol::attachment_stream::{FramerSummary, frame_in_place};
use crate::protocol::attachment_upload::{
    CHUNK_TAG_LEN, DEFAULT_CHUNK_SIZE, MAX_CHUNKS_PER_SESSION,
};
use crate::protocol::attachments::AttachmentError;

/// Maximum chunks kept in RAM from pass 1 (`4 * 8 MiB = 32 MiB`).
const MAX_IN_MEMORY_CHUNKS: usize = 4;

/// Framed ciphertext chunks captured during pass 1, ready for `put_chunks`.
#[derive(Default)]
pub(super) enum FramedStore {
    /// Small/medium upload (`<= 32 MiB`): chunks live directly in RAM.
    Memory(Vec<Option<Vec<u8>>>),
    /// Large upload (`> 32 MiB`): ciphertext spooled to a private temp file.
    Spool(CiphertextSpool),
    /// Resume or low-disk fallback: `put_chunks` frames from the source file.
    #[default]
    None,
}

impl FramedStore {
    /// Takes or reads chunk `index`'s pre-framed `nonce ‖ ciphertext ‖ tag`.
    /// Returns `None` if unavailable (caller falls back to `FileChunks::frame`).
    pub(super) fn take_chunk(&mut self, index: u32) -> Option<Vec<u8>> {
        match self {
            Self::Memory(chunks) => chunks.get_mut(index as usize).and_then(Option::take),
            Self::Spool(spool) => spool.read_chunk(index).ok(),
            Self::None => None,
        }
    }
}

/// Private `0o600` temp file holding framed ciphertext chunks for one upload.
/// Unlinked immediately on Unix so even `SIGKILL` reclaims disk space; closed
/// before unlink in `Drop` on Windows.
pub(super) struct CiphertextSpool {
    file: Option<File>,
    #[cfg(not(unix))]
    path: PathBuf,
    ranges: Vec<(u64, usize)>,
    next_offset: u64,
}

impl CiphertextSpool {
    fn create() -> io::Result<Self> {
        let name = format!(
            ".memry-up-{}.mryspool",
            hex::encode(sodium::random_bytes(12))
        );
        let path = std::env::temp_dir().join(name);
        let mut opts = OpenOptions::new();
        opts.create_new(true).read(true).write(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        let file = opts.open(&path)?;
        #[cfg(unix)]
        {
            // Keep only the open fd so even SIGKILL leaves zero orphan files.
            let _ = fs::remove_file(&path);
        }
        Ok(Self {
            file: Some(file),
            #[cfg(not(unix))]
            path,
            ranges: Vec::new(),
            next_offset: 0,
        })
    }

    fn push(&mut self, framed: &[u8]) -> io::Result<()> {
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| io::Error::other("spool closed"))?;
        file.write_all(framed)?;
        self.ranges.push((self.next_offset, framed.len()));
        self.next_offset += framed.len() as u64;
        Ok(())
    }

    fn read_chunk(&mut self, index: u32) -> io::Result<Vec<u8>> {
        let &(offset, len) = self
            .ranges
            .get(index as usize)
            .ok_or_else(|| io::Error::new(ErrorKind::InvalidInput, "spool index out of range"))?;
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| io::Error::other("spool closed"))?;
        file.seek(SeekFrom::Start(offset))?;
        let mut buf = vec![0u8; len];
        file.read_exact(&mut buf)?;
        Ok(buf)
    }
}

impl Drop for CiphertextSpool {
    fn drop(&mut self) {
        // Close the file handle before unlinking (required on Windows).
        drop(self.file.take());
        #[cfg(not(unix))]
        {
            let _ = fs::remove_file(&self.path);
        }
    }
}

/// Frames the entire file in one pass, keeping chunks in memory (`<= 32 MiB`)
/// or in a private ciphertext spool (`> 32 MiB`) so pass 2 never re-encrypts.
pub(super) fn single_pass_frame(
    file: &File,
    file_key: &[u8],
    step: &Step,
) -> Result<(FramerSummary, Vec<Vec<u8>>, FramedStore), TransferError> {
    let mut reader = file;
    reader.rewind()?;
    let mut limited = reader.take(MAX_ATTACHMENT_SIZE + 1);

    let use_memory = step.total_chunks as usize <= MAX_IN_MEMORY_CHUNKS;
    let mut mem_chunks: Vec<Option<Vec<u8>>> = Vec::new();
    let mut spool: Option<CiphertextSpool> = if use_memory {
        None
    } else {
        CiphertextSpool::create().ok()
    };
    let mut reuse_buf: Option<Vec<u8>> =
        (!use_memory).then(|| Vec::with_capacity(NONCE_LEN + DEFAULT_CHUNK_SIZE + CHUNK_TAG_LEN));

    let mut whole = Sha256::new();
    let mut nonces = Vec::new();
    let mut refs: Vec<AttachmentChunkRef> = Vec::new();
    let mut total_size: u64 = 0;
    let mut encrypted_size: u64 = 0;

    loop {
        let index = refs.len();
        let framed_idx = index as u32;
        if framed_idx < step.total_chunks {
            step.tell(TransferPhase::Hashing, framed_idx, 0);
        }

        let mut buf = reuse_buf.take().unwrap_or_else(|| {
            let cap = if use_memory {
                let remaining = step.total_bytes.saturating_sub(total_size) as usize;
                let chunk_est = remaining.min(DEFAULT_CHUNK_SIZE);
                NONCE_LEN + chunk_est + CHUNK_TAG_LEN
            } else {
                NONCE_LEN + DEFAULT_CHUNK_SIZE + CHUNK_TAG_LEN
            };
            Vec::with_capacity(cap)
        });
        buf.clear();
        let nonce = sodium::random_bytes(NONCE_LEN);
        buf.extend_from_slice(&nonce);

        let read = fill_chunk(&mut limited, &mut buf, DEFAULT_CHUNK_SIZE)?;
        if read == 0 && !refs.is_empty() {
            break;
        }
        if index >= MAX_CHUNKS_PER_SESSION {
            return Err(AttachmentError::TooManyChunks {
                chunks: index + 1,
                cap: MAX_CHUNKS_PER_SESSION,
            }
            .into());
        }

        whole.update(&buf[NONCE_LEN..NONCE_LEN + read]);
        let chunk = frame_in_place(framed_idx, buf, NONCE_LEN, file_key)?;
        total_size += read as u64;
        encrypted_size += chunk.framed.len() as u64;
        nonces.push(nonce);
        refs.push(chunk.reference);
        step.tell(TransferPhase::Encrypting, framed_idx + 1, 0);

        if use_memory && mem_chunks.len() < MAX_IN_MEMORY_CHUNKS {
            mem_chunks.push(Some(chunk.framed));
        } else {
            if use_memory && !mem_chunks.is_empty() {
                // File grew past 4 chunks while reading: spill already-kept chunks.
                if let Ok(mut sp) = CiphertextSpool::create() {
                    let mut ok = true;
                    for prev in mem_chunks.drain(..) {
                        if let Some(bytes) = prev
                            && sp.push(&bytes).is_err()
                        {
                            ok = false;
                            break;
                        }
                    }
                    if ok {
                        spool = Some(sp);
                    }
                } else {
                    mem_chunks.clear();
                }
            }
            if let Some(sp) = spool.as_mut()
                && sp.push(&chunk.framed).is_err()
            {
                spool = None;
            }
            reuse_buf = Some(chunk.framed);
        }

        if read < DEFAULT_CHUNK_SIZE {
            break;
        }
    }

    if total_size > MAX_ATTACHMENT_SIZE {
        return Err(TransferError::TooLarge {
            size: total_size,
            limit: MAX_ATTACHMENT_SIZE,
        });
    }
    if total_size == 0 {
        return Err(TransferError::EmptyFile);
    }

    let summary = FramerSummary {
        size: total_size,
        checksum: hex::encode(whole.finalize()),
        chunks: refs,
        chunk_size: DEFAULT_CHUNK_SIZE as u64,
        encrypted_size,
    };
    let store = if !mem_chunks.is_empty() {
        FramedStore::Memory(mem_chunks)
    } else if let Some(sp) = spool {
        FramedStore::Spool(sp)
    } else {
        FramedStore::None
    };
    Ok((summary, nonces, store))
}

/// Reads up to `max_bytes` from `reader`, appending directly onto `buf`.
fn fill_chunk<R: Read>(reader: &mut R, buf: &mut Vec<u8>, max_bytes: usize) -> io::Result<usize> {
    let start = buf.len();
    buf.resize(start + max_bytes, 0);
    let mut filled = 0;
    while filled < max_bytes {
        match reader.read(&mut buf[start + filled..start + max_bytes]) {
            Ok(0) => break,
            Ok(n) => filled += n,
            Err(err) if err.kind() == ErrorKind::Interrupted => {}
            Err(err) => {
                buf.truncate(start + filled);
                return Err(err);
            }
        }
    }
    buf.truncate(start + filled);
    Ok(filled)
}
