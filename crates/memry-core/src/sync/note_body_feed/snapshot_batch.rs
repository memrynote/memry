//! Batched snapshot ref download for `note_body_feed::fetch` (`S3B`): when a
//! `/sync/changes` page delivers >= 2 snapshot refs, fetches up to 50 in ONE
//! `POST /sync/crdt/snapshots/batch` request (falling back cleanly to single
//! GETs on 404 from an older server) and decrypts/parses them in parallel.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value as Json, json};
use yrs::Update;
use yrs::updates::decoder::Decode as _;

use crate::api::errors::ApiError;
use crate::protocol::http::RetryPolicy;
use crate::sync::body_pull::{PackedUpdate, SNAPSHOT_BATCH_LIMIT};
use crate::sync::crypto_batch;

use super::{FeedClient, Fetched, HeldBodies, Landing, PageFetches, failed_fetch, open};

/// A snapshot entry is always a ref: `GET /sync/crdt/snapshot/:id`, which may
/// answer a newer snapshot than the entry names (§7.17.1).
pub(super) async fn fetch_snapshot(client: &FeedClient<'_>, doc_id: &str) -> Fetched {
    let request = (client.request)("GET", &format!("/sync/crdt/snapshot/{doc_id}"))
        .retry(RetryPolicy::never());
    let body: Json = match client.http.send_json(request).await {
        Ok(body) => body,
        Err(error) => return failed_fetch(&error),
    };
    let (Some(encoded), Some(sequence_num)) = (
        body.get("snapshot").and_then(Json::as_str),
        body.get("sequenceNum").and_then(Json::as_i64),
    ) else {
        return Fetched::Owed;
    };
    let signer = body
        .get("signerDeviceId")
        .and_then(Json::as_str)
        .map(str::to_owned);
    let Some(snapshot) = open(client, doc_id, signer, encoded.to_owned()).await else {
        return Fetched::Owed;
    };
    Fetched::Landed(Landing::Snapshot {
        doc_id: doc_id.to_owned(),
        sequence_num,
        revision: body
            .get("revision")
            .and_then(Json::as_str)
            .map(str::to_owned),
        snapshot,
    })
}

/// Result of pre-fetching snapshot refs for a page.
pub(super) enum BatchPrefetch {
    /// Server supports `POST /sync/crdt/snapshots/batch` (or < 2 refs needed
    /// prefetching). Entries in `resolved` are ready to splice into the page
    /// loop in entry order; absent ids were truncated or skipped and stay owed.
    Resolved(HashMap<String, BatchEntry>),
    /// Server returned 404 (older server): fall back to single-note GETs.
    Unsupported,
}

pub(super) enum BatchEntry {
    Landed {
        sequence_num: i64,
        revision: Option<String>,
        snapshot: Vec<u8>,
    },
    Owed,
}

impl BatchEntry {
    pub(super) fn into_fetched(self, doc_id: &str) -> Fetched {
        match self {
            Self::Landed {
                sequence_num,
                revision,
                snapshot,
            } => Fetched::Landed(Landing::Snapshot {
                doc_id: doc_id.to_owned(),
                sequence_num,
                revision,
                snapshot,
            }),
            Self::Owed => Fetched::Owed,
        }
    }
}

struct RawFeedSnapshot {
    doc_id: String,
    encoded: String,
    sequence_num: i64,
    signer: Option<String>,
    revision: Option<String>,
}

/// Collects every distinct snapshot ref on `entries` that needs a network fetch,
/// and when `>= 2` are due, downloads them in batches of 50 via
/// `POST /sync/crdt/snapshots/batch`.
pub(super) async fn prefetch_snapshots(
    client: &FeedClient<'_>,
    entries: &[Json],
    dropped: &[String],
    held: &HeldBodies,
    fetches: &mut PageFetches,
) -> BatchPrefetch {
    let mut due_ids: Vec<String> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::new();
    for entry in entries {
        if entry.get("op").and_then(Json::as_str) != Some("snapshot") {
            continue;
        }
        let Some(doc_id) = entry.get("noteId").and_then(Json::as_str) else {
            continue;
        };
        if dropped.iter().any(|id| id == doc_id) || !held.known.contains(doc_id) {
            continue;
        }
        let revision = entry.get("revision").and_then(Json::as_str);
        if revision.is_some() && revision == held.revisions.get(doc_id).map(String::as_str) {
            continue;
        }
        if seen.insert(doc_id) {
            due_ids.push(doc_id.to_owned());
        }
    }

    if due_ids.len() < 2 {
        return BatchPrefetch::Unsupported;
    }

    let mut resolved: HashMap<String, BatchEntry> = HashMap::with_capacity(due_ids.len());
    for chunk in due_ids.chunks(SNAPSHOT_BATCH_LIMIT) {
        if !fetches.spend() {
            for id in chunk {
                resolved.insert(id.clone(), BatchEntry::Owed);
            }
            continue;
        }
        let request = (client.request)("POST", "/sync/crdt/snapshots/batch")
            .json(&json!({ "noteIds": chunk }))
            .retry(RetryPolicy::never());
        let body: Json = match client.http.send_json(request).await {
            Ok(body) => body,
            Err(ApiError::Status { status: 404, .. }) if resolved.is_empty() => {
                // Refund the budget token spent on the unsupported probe and let
                // the caller run the legacy per-note GET loop.
                fetches.left += 1;
                return BatchPrefetch::Unsupported;
            }
            Err(error) => {
                if matches!(failed_fetch(&error), Fetched::Stopped) {
                    fetches.stopped = true;
                }
                for id in chunk {
                    resolved.insert(id.clone(), BatchEntry::Owed);
                }
                continue;
            }
        };

        let Some(map) = body.get("snapshots").and_then(Json::as_object) else {
            for id in chunk {
                resolved.insert(id.clone(), BatchEntry::Owed);
            }
            continue;
        };

        let mut raw_batch = Vec::new();
        for doc_id in chunk {
            let Some(entry) = map.get(doc_id).filter(|v| !v.is_null()) else {
                resolved.insert(doc_id.clone(), BatchEntry::Owed);
                continue;
            };
            let (Some(encoded), Some(sequence_num)) = (
                entry.get("snapshot").and_then(Json::as_str),
                entry.get("sequenceNum").and_then(Json::as_i64),
            ) else {
                resolved.insert(doc_id.clone(), BatchEntry::Owed);
                continue;
            };
            raw_batch.push(RawFeedSnapshot {
                doc_id: doc_id.clone(),
                encoded: encoded.to_owned(),
                sequence_num,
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

        if raw_batch.is_empty() {
            continue;
        }
        let count = raw_batch.len();
        let cipher = Arc::clone(&client.cipher);
        let opened = crypto_batch::map_parallel(
            "opening feed snapshot batch",
            raw_batch,
            count,
            move |part| {
                part.into_iter()
                    .map(|item| {
                        let parsed = BASE64
                            .decode(&item.encoded)
                            .ok()
                            .and_then(|packed| {
                                cipher
                                    .open(&PackedUpdate {
                                        doc_id: &item.doc_id,
                                        signer_device_id: item.signer.as_deref(),
                                        packed: &packed,
                                    })
                                    .ok()
                            })
                            .and_then(|bytes| {
                                Update::decode_v1(&bytes).ok()?;
                                Some(bytes)
                            });
                        let outcome = match parsed {
                            Some(snapshot) => BatchEntry::Landed {
                                sequence_num: item.sequence_num,
                                revision: item.revision,
                                snapshot,
                            },
                            None => BatchEntry::Owed,
                        };
                        (item.doc_id, outcome)
                    })
                    .collect()
            },
        )
        .await;

        match opened {
            Ok(items) => {
                for (doc_id, entry) in items {
                    resolved.insert(doc_id, entry);
                }
            }
            Err(error) => {
                eprintln!("memry-core: {error}; the feed snapshot batch stays owed");
                for id in chunk {
                    resolved.entry(id.clone()).or_insert(BatchEntry::Owed);
                }
            }
        }
    }

    BatchPrefetch::Resolved(resolved)
}
