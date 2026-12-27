//! A streamed upload's chunks, framed from the file when a PUT needs them
//! (#3535 "Memory"). Each chunk on the wire is the only copy of it: a retry,
//! or the Worker after a failed presigned PUT, frames it again from the file
//! with the first pass's key and nonce, so the bytes are the same ciphertext,
//! and nothing keeps a chunk beside its PUT.

use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::sync::{Arc, Mutex, PoisonError};

use zeroize::Zeroizing;

use super::super::download::blocking;
use super::super::store::files;
use super::super::transfer::TransferError;
use crate::api::errors::ApiError;
use crate::protocol::attachment_stream::{FramerSummary, frame_in_place};
use crate::protocol::attachment_upload::{
    CHUNK_TAG_LEN, ChunkBody, DEFAULT_CHUNK_SIZE, FramedChunk,
};
use crate::protocol::http::RequestBody;

/// The file and what the first pass learned of it.
pub(super) struct FileChunks {
    pub(super) file: Arc<File>,
    pub(super) file_key: Zeroizing<Vec<u8>>,
    pub(super) nonces: Vec<Vec<u8>>,
    pub(super) expected: FramerSummary,
    pub(super) initial_stamp: Option<String>,
    /// One chunk is read and framed at a time: the reads share the file's
    /// position, and one plaintext chunk is held at a time.
    pub(super) framing: Mutex<()>,
}

/// Checks via `fstat` whether `file` changed length or identity since pass 1.
pub(super) fn file_changed(
    file: &File,
    expected_size: u64,
    initial_stamp: Option<&str>,
) -> Result<bool, TransferError> {
    let meta = file.metadata()?;
    if meta.len() != expected_size {
        return Ok(true);
    }
    if let Some(expected_stamp) = initial_stamp {
        return Ok(files::stamp(&meta).as_deref() != Some(expected_stamp));
    }
    Ok(false)
}

impl FileChunks {
    /// Frames chunk `index` again. `FileChanged` when its bytes are not the
    /// ones the first pass framed, so a nonce never goes out on other bytes;
    /// for the last chunk that includes any byte after it.
    pub(super) fn frame(&self, index: u32) -> Result<FramedChunk, TransferError> {
        let at = index as usize;
        let (Some(first), Some(nonce)) = (self.expected.chunks.get(at), self.nonces.get(at)) else {
            return Err(TransferError::FileChanged);
        };
        let last = at + 1 == self.expected.chunks.len();
        let wanted = first.size + u64::from(last);
        let _one = self.framing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut reader = &*self.file;
        reader.seek(SeekFrom::Start(
            u64::from(index) * DEFAULT_CHUNK_SIZE as u64,
        ))?;
        // The chunk is read into its PUT body behind the nonce and encrypted
        // there; the tag's room holds the last chunk's extra byte.
        let mut framed = Vec::with_capacity(nonce.len() + first.size as usize + CHUNK_TAG_LEN);
        framed.extend_from_slice(nonce);
        reader.take(wanted).read_to_end(&mut framed)?;
        if (framed.len() - nonce.len()) as u64 != first.size {
            return Err(TransferError::FileChanged);
        }
        let chunk = frame_in_place(index, framed, nonce.len(), &self.file_key)
            .map_err(TransferError::from)?;
        if chunk.reference.encrypted_hash != first.encrypted_hash {
            return Err(TransferError::FileChanged);
        }
        Ok(chunk)
    }
}

/// One chunk's PUT body: the bytes the in-order pass framed, then the chunk
/// framed again for each later attempt.
pub(super) struct FileChunk {
    chunks: Arc<FileChunks>,
    index: u32,
    framed: Mutex<Option<Vec<u8>>>,
    /// Why framing it again failed; the request ends with a stand-in error.
    failure: Mutex<Option<TransferError>>,
}

impl FileChunk {
    pub(super) fn new_bytes(chunks: Arc<FileChunks>, index: u32, framed: Vec<u8>) -> Self {
        Self {
            chunks,
            index,
            framed: Mutex::new(Some(framed)),
            failure: Mutex::default(),
        }
    }

    /// The reason framing failed, when it did.
    pub(super) fn failure(&self) -> Option<TransferError> {
        self.failure
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take()
    }
}

#[async_trait::async_trait]
impl RequestBody for FileChunk {
    async fn bytes(&self) -> Result<Vec<u8>, ApiError> {
        let framed = self
            .framed
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        if let Some(framed) = framed {
            return Ok(framed);
        }
        let (chunks, index) = (Arc::clone(&self.chunks), self.index);
        match blocking(move || chunks.frame(index)).await {
            Ok(chunk) => Ok(chunk.framed),
            Err(error) => {
                let what = format!("framing chunk {index} again: {error}");
                *self.failure.lock().unwrap_or_else(PoisonError::into_inner) = Some(error);
                Err(ApiError::Storage { what })
            }
        }
    }
}

impl ChunkBody for FileChunk {
    fn index(&self) -> u32 {
        self.index
    }
}
