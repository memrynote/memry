//! Presigned-first chunk fetch shared across concurrent download workers.

use super::Direct;
use crate::api::errors::ApiError;
use crate::protocol::attachment_manifest::AttachmentChunkRef;
use crate::protocol::attachments::{AttachmentError, fetch_chunk_presigned, fetch_chunk_proxied};
use crate::protocol::http::HttpClient;
use crate::sync::attachments::presign::Presigner;
use crate::sync::attachments::transfer::now_ms;

/// One chunk's framed bytes, presigned first (`downloadChunkDirectOrProxied`).
/// The `direct` mutex serializes single-flight presign window refreshes so
/// concurrent workers do not stampede `/presign-batch`, and is never held
/// across chunk GET transfers.
pub(super) async fn fetch_chunk_shared(
    http: &HttpClient,
    vault_id: &str,
    presign: &Presigner,
    chunk: &AttachmentChunkRef,
    pending: &[String],
    direct: &tokio::sync::Mutex<Direct>,
) -> Result<Vec<u8>, AttachmentError> {
    let hash = &chunk.encrypted_hash;
    let Some(url) = presigned_url_shared(http, vault_id, presign, hash, pending, direct).await
    else {
        return fetch_chunk_proxied(http, vault_id, hash).await;
    };
    match fetch_chunk_presigned(http, &url).await {
        Ok(framed) => return Ok(framed),
        Err(AttachmentError::Api(ApiError::Status { status: 403, .. })) => {
            let refreshed = {
                let mut guard = direct.lock().await;
                if !guard.refresh_used {
                    guard.refresh_used = true;
                    guard.window = presign.window(http, vault_id, pending, now_ms()).await;
                    guard
                        .window
                        .as_ref()
                        .and_then(|w| w.urls.get(hash))
                        .cloned()
                } else {
                    guard
                        .window
                        .as_ref()
                        .filter(|w| now_ms() < w.expires_at_ms)
                        .and_then(|w| w.urls.get(hash))
                        .filter(|new_url| **new_url != url)
                        .cloned()
                }
            };
            if let Some(retry_url) = refreshed
                && let Ok(framed) = fetch_chunk_presigned(http, &retry_url).await
            {
                return Ok(framed);
            }
        }
        Err(_) => {}
    }
    direct.lock().await.proxied = true;
    fetch_chunk_proxied(http, vault_id, hash).await
}

async fn presigned_url_shared(
    http: &HttpClient,
    vault_id: &str,
    presign: &Presigner,
    hash: &str,
    pending: &[String],
    direct: &tokio::sync::Mutex<Direct>,
) -> Option<String> {
    let now = now_ms();
    if !presign.available(now) {
        return None;
    }
    let mut guard = direct.lock().await;
    if guard.proxied {
        return None;
    }
    if let Some(window) = &guard.window
        && now < window.expires_at_ms
    {
        return window.urls.get(hash).cloned();
    }
    guard.window = presign.window(http, vault_id, pending, now).await;
    guard.window.as_ref()?.urls.get(hash).cloned()
}
