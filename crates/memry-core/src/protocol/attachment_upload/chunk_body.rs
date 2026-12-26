//! What a chunk PUT sends (`put_chunk`, `put_chunk_presigned`).

use super::FramedChunk;
use crate::api::errors::ApiError;
use crate::protocol::http::RequestBody;

/// A chunk's `nonce ‖ ciphertext`, made for each attempt of its PUT: a
/// [`FramedChunk`] in memory, or a streamed upload's chunk framed again from
/// the file.
pub trait ChunkBody: RequestBody {
    fn index(&self) -> u32;
}

#[async_trait::async_trait]
impl RequestBody for FramedChunk {
    async fn bytes(&self) -> Result<Vec<u8>, ApiError> {
        Ok(self.framed.clone())
    }
}

impl ChunkBody for FramedChunk {
    fn index(&self) -> u32 {
        self.index
    }
}
