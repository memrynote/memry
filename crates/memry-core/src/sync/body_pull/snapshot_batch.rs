//! Batched snapshot download (`POST /sync/crdt/snapshots/batch`) with:
//! - 404 fallback latch to `GET /sync/crdt/snapshot/:id` for older servers;
//! - 8 MiB response truncation re-queue + zero-progress single-GET fallback
//!   (so an oversized single snapshot > 8 MiB never loops infinitely);
//! - parallel Ed25519 verify + XChaCha20 decrypt on `spawn_blocking`;
//! - per-document corrupt snapshot isolation (one corrupt snapshot never fails
//!   its batch mates).

use std::collections::{HashMap, HashSet};
use std::sync::Arc;
use std::sync::atomic::Ordering;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value as Json, json};

use crate::api::errors::ApiError;
use crate::protocol::http::RetryPolicy;
use crate::seams::diagnostics::UnopenedCause;
use crate::sync::crypto_batch;

use super::{BodyPull, BodyPullError, PackedUpdate, SharedRateLimit};

/// Maximum `noteIds` accepted by `POST /sync/crdt/snapshots/batch`.
pub(in crate::sync) const SNAPSHOT_BATCH_LIMIT: usize = 50;

/// What a snapshot fetch produced for one document.
pub(in crate::sync) enum FetchedSnapshot {
    Opened {
        snapshot: Vec<u8>,
        sequence_num: i64,
        revision: Option<String>,
    },
    /// Server explicitly answered `null` (no snapshot exists).
    None,
    /// Server returned a snapshot that failed base64/signature/decrypt (§7.11.1).
    Corrupt(UnopenedCause),
}

struct RawSnapshot {
    doc_id: String,
    encoded: String,
    sequence_num: i64,
    signer: Option<String>,
    revision: Option<String>,
}

impl BodyPull {
    /// Fetches and opens server snapshots for `doc_ids`, using
    /// `POST /sync/crdt/snapshots/batch` (up to [`SNAPSHOT_BATCH_LIMIT`] per
    /// request) when `doc_ids.len() >= 2` and the server supports it.
    ///
    /// Stops early if `request_budget` runs out, returning whatever has been
    /// fetched so far (unused doc IDs stay absent from the returned map).
    pub(in crate::sync) async fn fetch_snapshots_batch(
        &self,
        doc_ids: &[String],
        requests: &mut usize,
        rate_limit: &SharedRateLimit,
        request_budget: Option<usize>,
    ) -> Result<HashMap<String, FetchedSnapshot>, BodyPullError> {
        let mut unique = Vec::with_capacity(doc_ids.len());
        let mut seen = HashSet::with_capacity(doc_ids.len());
        for id in doc_ids {
            if seen.insert(id.as_str()) {
                unique.push(id.clone());
            }
        }
        let mut out = HashMap::with_capacity(unique.len());
        if unique.is_empty() {
            return Ok(out);
        }

        if unique.len() == 1 || self.snapshot_batch_unsupported.load(Ordering::Relaxed) {
            self.fetch_snapshots_single(&unique, &mut out, requests, rate_limit, request_budget)
                .await?;
            return Ok(out);
        }

        for chunk in unique.chunks(SNAPSHOT_BATCH_LIMIT) {
            let mut remaining: Vec<String> = chunk.to_vec();
            while !remaining.is_empty() {
                if request_budget.is_some_and(|cap| *requests >= cap) {
                    return Ok(out);
                }
                if remaining.len() == 1 || self.snapshot_batch_unsupported.load(Ordering::Relaxed) {
                    self.fetch_snapshots_single(
                        &remaining,
                        &mut out,
                        requests,
                        rate_limit,
                        request_budget,
                    )
                    .await?;
                    break;
                }

                rate_limit.wait_if_paused().await;
                *requests += 1;
                let req = self
                    .request("POST", "/sync/crdt/snapshots/batch")
                    .json(&json!({ "noteIds": remaining }))
                    .retry(RetryPolicy::polled());

                let body: Json = match self.http.send_json(req).await {
                    Ok(body) => {
                        rate_limit.answered();
                        body
                    }
                    Err(ApiError::Status { status: 404, .. }) => {
                        // Older server without `/sync/crdt/snapshots/batch`:
                        // latch fallback and fetch this chunk via single GETs.
                        self.snapshot_batch_unsupported
                            .store(true, Ordering::Relaxed);
                        self.fetch_snapshots_single(
                            &remaining,
                            &mut out,
                            requests,
                            rate_limit,
                            request_budget,
                        )
                        .await?;
                        break;
                    }
                    Err(error) if rate_limit.record_429(&error) => continue,
                    Err(error) => return Err(BodyPullError::Api { source: error }),
                };

                let Some(map) = body.get("snapshots").and_then(Json::as_object) else {
                    // Unexpected shape (proxy / legacy route): fall back cleanly.
                    self.fetch_snapshots_single(
                        &remaining,
                        &mut out,
                        requests,
                        rate_limit,
                        request_budget,
                    )
                    .await?;
                    break;
                };

                let mut raw_batch = Vec::new();
                let mut next_remaining = Vec::new();
                for doc_id in &remaining {
                    match map.get(doc_id) {
                        None => next_remaining.push(doc_id.clone()),
                        Some(Json::Null) => {
                            out.insert(doc_id.clone(), FetchedSnapshot::None);
                        }
                        Some(entry) => {
                            let Some(encoded) = entry.get("snapshot").and_then(Json::as_str) else {
                                out.insert(doc_id.clone(), FetchedSnapshot::None);
                                continue;
                            };
                            raw_batch.push(RawSnapshot {
                                doc_id: doc_id.clone(),
                                encoded: encoded.to_owned(),
                                sequence_num: entry
                                    .get("sequenceNum")
                                    .and_then(Json::as_i64)
                                    .unwrap_or_default(),
                                signer: entry
                                    .get("signerDeviceId")
                                    .and_then(Json::as_str)
                                    .map(str::to_owned),
                                revision: entry
                                    .get("revision")
                                    .and_then(Json::as_str)
                                    .map(str::to_owned),
                            });
                        }
                    }
                }

                if !raw_batch.is_empty() {
                    let opened = self.open_snapshot_batch(raw_batch).await?;
                    out.extend(opened);
                }

                let answered = remaining.len() - next_remaining.len();
                if next_remaining.is_empty() {
                    break;
                }
                if answered == 0 {
                    // Every remaining snapshot exceeded the server's 8 MiB batch
                    // budget (or had an unavailable R2 blob): fall back to
                    // individual GETs so we never loop infinitely.
                    self.fetch_snapshots_single(
                        &next_remaining,
                        &mut out,
                        requests,
                        rate_limit,
                        request_budget,
                    )
                    .await?;
                    break;
                }
                remaining = next_remaining;
            }
        }

        Ok(out)
    }

    async fn fetch_snapshots_single(
        &self,
        doc_ids: &[String],
        out: &mut HashMap<String, FetchedSnapshot>,
        requests: &mut usize,
        rate_limit: &SharedRateLimit,
        request_budget: Option<usize>,
    ) -> Result<(), BodyPullError> {
        let mut raw_batch = Vec::with_capacity(doc_ids.len());
        for doc_id in doc_ids {
            if request_budget.is_some_and(|cap| *requests >= cap) {
                break;
            }
            let body: Json = loop {
                rate_limit.wait_if_paused().await;
                *requests += 1;
                let req = self
                    .request("GET", &format!("/sync/crdt/snapshot/{doc_id}"))
                    .retry(RetryPolicy::polled());
                match self.http.send_json(req).await {
                    Ok(body) => {
                        rate_limit.answered();
                        break body;
                    }
                    Err(error) if rate_limit.record_429(&error) => continue,
                    Err(error) => return Err(BodyPullError::Api { source: error }),
                }
            };

            let Some(encoded) = body.get("snapshot").and_then(Json::as_str) else {
                out.insert(doc_id.clone(), FetchedSnapshot::None);
                continue;
            };
            raw_batch.push(RawSnapshot {
                doc_id: doc_id.clone(),
                encoded: encoded.to_owned(),
                sequence_num: body
                    .get("sequenceNum")
                    .and_then(Json::as_i64)
                    .unwrap_or_default(),
                signer: body
                    .get("signerDeviceId")
                    .and_then(Json::as_str)
                    .map(str::to_owned),
                revision: body
                    .get("revision")
                    .and_then(Json::as_str)
                    .map(str::to_owned),
            });
        }
        if !raw_batch.is_empty() {
            let opened = self.open_snapshot_batch(raw_batch).await?;
            out.extend(opened);
        }
        Ok(())
    }

    async fn open_snapshot_batch(
        &self,
        raw: Vec<RawSnapshot>,
    ) -> Result<Vec<(String, FetchedSnapshot)>, BodyPullError> {
        let count = raw.len();
        let cipher = Arc::clone(&self.cipher);
        Ok(
            crypto_batch::map_parallel("opening a body snapshot batch", raw, count, move |chunk| {
                chunk
                    .into_iter()
                    .map(|item| {
                        let fetched = match BASE64.decode(&item.encoded) {
                            Err(_) => FetchedSnapshot::Corrupt(UnopenedCause::InvalidBase64),
                            Ok(packed) => {
                                let signer = item.signer.as_deref();
                                match cipher.open(&PackedUpdate {
                                    doc_id: &item.doc_id,
                                    signer_device_id: signer,
                                    packed: &packed,
                                }) {
                                    Ok(snapshot) => FetchedSnapshot::Opened {
                                        snapshot,
                                        sequence_num: item.sequence_num,
                                        revision: item.revision,
                                    },
                                    Err(error) => {
                                        FetchedSnapshot::Corrupt(UnopenedCause::body(error, signer))
                                    }
                                }
                            }
                        };
                        (item.doc_id, fetched)
                    })
                    .collect()
            })
            .await?,
        )
    }
}
