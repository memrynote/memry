//! Concurrent chunk PUT pipeline for attachment uploads.

use std::collections::HashSet;
use std::fs::File;
use std::sync::{Arc, Mutex};

use tokio::task::JoinSet;
use zeroize::Zeroizing;

use super::super::transfer::TransferError;
use super::file_chunk::{FileChunk, FileChunks, file_changed};
use super::progress::{Step, TransferPhase};
use super::spool::FramedStore;
use crate::protocol::attachment_stream::FramerSummary;
use crate::protocol::attachment_upload::{
    DirectChunk, UploadSession, put_chunk, put_chunk_presigned,
};
use crate::protocol::http::HttpClient;

/// `MAX_CONCURRENT_CHUNKS`.
const MAX_CONCURRENT_CHUNKS: usize = 4;

/// Uploads every chunk the session does not hold, four at a time, serving
/// pre-framed chunks from `store` when available or framing missing chunks on
/// demand. Returns the chunks that went straight to R2, including any that
/// completed before an error so a resumed session keeps them.
#[allow(clippy::too_many_arguments)]
pub(super) async fn put_chunks(
    http: &Arc<HttpClient>,
    vault_id: &str,
    file: Arc<File>,
    (file_key, nonces): (Zeroizing<Vec<u8>>, Vec<Vec<u8>>),
    summary: &FramerSummary,
    session: &UploadSession,
    landed: HashSet<u32>,
    initial_stamp: Option<String>,
    mut store: FramedStore,
    step: &Step,
) -> Result<Vec<DirectChunk>, (TransferError, Vec<DirectChunk>)> {
    let mut sent = (
        landed.len() as u32,
        summary
            .chunks
            .iter()
            .filter(|chunk| landed.contains(&chunk.index))
            .map(|chunk| chunk.size)
            .sum::<u64>(),
    );
    let mut put = |(direct, size): (Option<DirectChunk>, u64)| {
        sent = (sent.0 + 1, sent.1 + size);
        step.tell(TransferPhase::Uploading, sent.0, sent.1);
        direct
    };
    let chunks = Arc::new(FileChunks {
        file,
        file_key,
        nonces,
        expected: summary.clone(),
        initial_stamp,
        framing: Mutex::default(),
    });
    // One thread serves or frames every chunk of the pass, keeping memory
    // bounded to one arena and four in-flight PUTs (#3535).
    let (ask, asked) = std::sync::mpsc::channel::<u32>();
    let (give, mut framed) = tokio::sync::mpsc::channel(1);
    tokio::task::spawn_blocking({
        let chunks = Arc::clone(&chunks);
        move || {
            for index in asked {
                let result = (|| {
                    if file_changed(
                        &chunks.file,
                        chunks.expected.size,
                        chunks.initial_stamp.as_deref(),
                    )? {
                        return Err(TransferError::FileChanged);
                    }
                    if let Some(bytes) = store.take_chunk(index) {
                        return Ok(bytes);
                    }
                    chunks.frame(index).map(|chunk| chunk.framed)
                })();
                if give.blocking_send(result).is_err() {
                    return;
                }
            }
        }
    });
    let framer_stopped = || TransferError::Io(std::io::Error::other("the chunk framer stopped"));
    let mut puts = JoinSet::new();
    let mut direct = Vec::new();
    let mut first_error: Option<TransferError> = None;

    for reference in &summary.chunks {
        let index = reference.index;
        if landed.contains(&index) {
            continue;
        }
        while puts.len() >= MAX_CONCURRENT_CHUNKS {
            match joined(puts.join_next().await) {
                Ok(Some(res)) => direct.extend(put(res)),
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
        if ask.send(index).is_err() {
            first_error = Some(framer_stopped());
            break;
        }
        let framed_bytes = match framed.recv().await {
            Some(Ok(bytes)) => bytes,
            Some(Err(error)) => {
                first_error = Some(error);
                break;
            }
            None => {
                first_error = Some(framer_stopped());
                break;
            }
        };
        let url = session.chunk_urls.get(&reference.encrypted_hash).cloned();
        let size = reference.size;
        let one = put_one(
            Arc::clone(http),
            vault_id.to_owned(),
            session.session_id.clone(),
            url,
            FileChunk::new_bytes(Arc::clone(&chunks), index, framed_bytes),
            DirectChunk::framed(reference),
        );
        puts.spawn(async move { Ok::<Put, TransferError>((one.await?, size)) });
    }

    if let Some(error) = first_error {
        puts.abort_all();
        while let Some(next) = puts.join_next().await {
            if let Ok(Ok(res)) = next {
                direct.extend(put(res));
            }
        }
        return Err((error, direct));
    }

    while let Some(next) = puts.join_next().await {
        match joined(Some(next)) {
            Ok(Some(res)) => direct.extend(put(res)),
            Ok(None) => {}
            Err(error) => {
                puts.abort_all();
                while let Some(rem) = puts.join_next().await {
                    if let Ok(Ok(res)) = rem {
                        direct.extend(put(res));
                    }
                }
                return Err((error, direct));
            }
        }
    }
    Ok(direct)
}

/// `putChunkToPresignedUrl` once, then the Worker (`uploadChunk`).
async fn put_one(
    http: Arc<HttpClient>,
    vault_id: String,
    session_id: String,
    url: Option<String>,
    chunk: FileChunk,
    direct: DirectChunk,
) -> Result<Option<DirectChunk>, TransferError> {
    if let Some(url) = url
        && put_chunk_presigned(&http, &url, &chunk).await.is_ok()
    {
        return Ok(Some(direct));
    }
    // A chunk that could not be framed again fails as itself, `FileChanged`
    // above all, not as the request's stand-in error.
    put_chunk(&http, &vault_id, &session_id, &chunk)
        .await
        .map_err(|error| chunk.failure().unwrap_or_else(|| error.into()))?;
    Ok(None)
}

/// A finished PUT: the chunk if it went straight to R2, and its plaintext size.
type Put = (Option<DirectChunk>, u64);

fn joined(
    next: Option<Result<Result<Put, TransferError>, tokio::task::JoinError>>,
) -> Result<Option<Put>, TransferError> {
    match next {
        Some(result) => result.map_err(join_failed)?.map(Some),
        None => Ok(None),
    }
}

fn join_failed(error: tokio::task::JoinError) -> TransferError {
    TransferError::Io(std::io::Error::other(error.to_string()))
}
