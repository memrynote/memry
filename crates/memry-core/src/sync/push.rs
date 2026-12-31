//! The push wave, chapter 05 §5.6 and chapter 07 (T117, data-model §A.2, §C.3).
//!
//! The engine owns *when* to push; this owns *how*. Four rules shape it.
//!
//! **The payload is rebuilt from the live row at send time** — chapter 06
//! §6.5.2's P2, the obligation the chapter calls load-bearing. The outbox
//! carries a `(type, id)` key and no payload, and
//! [`sync_items::push_payload`]'s row is read here, inside the wave, after the
//! wave decided to send it. An outbox that froze the payload at enqueue
//! reintroduces §6.5.1's case-3c divergence *deterministically, not as a
//! race*.
//!
//! **A 5xx halves a batch that can still split; it never resends it** (§5.6).
//! [`RetryPolicy::push`] encodes `retryOn5xx: false` for such a batch, because
//! Cloudflare terminates an oversized `/sync/push` at the edge with an empty
//! 503 before any handler runs: there is no per-item verdict and an identical
//! resend fails identically. A batch of `MIN_PUSH_BATCH_SIZE` has no smaller
//! shape, so only it rides the backoff ladder. `PUSH_BATCH_SIZE` 100 halves
//! down to `MIN_PUSH_BATCH_SIZE` 1, and **the reduced size is held as a
//! ceiling** until clean full-size pushes raise it back ([`ceiling`]).
//!
//! **CRDT rows go first, grouped by document, then record rows**, so a body
//! edit can never land after its own note's delete (§A.2). The ordering is
//! [`outbox::next_batch`]'s; the routing is here, because the two go to
//! different routes with different retry ladders (§5.6 against §7.10).
//!
//! **A blocked policy parks without cost.** A `403`, a `426` or a `402` ends
//! the wave with no `attempt_count` touched and no row removed (§11.9), which
//! is why neither [`outbox::defer`] nor [`outbox::ack`] is reached on those
//! branches.

use std::collections::HashSet;
use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use serde_json::{Value as Json, json};

use crate::api::errors::{ApiError, StorageError};
use crate::crdt::snapshot_batch::MAX_SNAPSHOT_BATCH_ENTRIES;
use crate::crypto::agent_envelope::AtRestKey;
use crate::domain::notes::failed;
use crate::domain::property_admin;
use crate::protocol::envelope::{EnvelopeError, SyncOperation};
use crate::protocol::http::{
    ApiRequest, Auth, HttpClient, RetryPolicy, SYNC_TYPES_HEADER, VAULT_ID_HEADER,
};
use crate::protocol::types::Declaration;
use crate::storage::Db;
use crate::storage::nested_tx;
use crate::storage::repositories::sync_items::SyncItemRow;

mod answer;
mod ceiling;
mod crdt;
mod crdt_batch;
mod crdt_batch_store;
mod crdt_updates_batch;
mod crdt_updates_batch_store;
mod delete_wins;
mod flush;
mod offline;
mod pre_push_hook;
mod preflight;
mod republish;
mod settle;
mod tombstone_intent;
mod wave;

use super::outbox::{self, Batch, Collapsed, OutboxRow};
use super::pull::PullLoop;
use super::self_pushed::SelfPushedCursors;
use super::{crypto_batch::off_runtime, hardening::manifest};
use answer::{is_5xx, rejection_reason, retry_at, string_set};
use ceiling::BatchCeiling;
use crdt::BatchEnd;
pub use crdt::{SnapshotFallback, SnapshotFallbackOutcome};
use delete_wins::take_the_delete;
pub use flush::{
    CrdtFlushPacing, MAX_FLUSH_PAYLOAD_BYTES, MAX_MERGED_UPDATE_BYTES, MAX_ROWS_PER_FLUSH,
};
pub use pre_push_hook::{HoldDecision, MAX_HOLD_DEFERRALS, PrePushHook};

/// Chapter 05 §5.6, `apps/desktop/src/main/sync/engine/sync-context.ts:126-132`.
pub const PUSH_BATCH_SIZE: usize = 100;
pub const MIN_PUSH_BATCH_SIZE: usize = 1;
pub const MAX_PUSH_ITERATIONS: u32 = 50;
/// `apps/desktop/src/main/sync/engine/sync-context.ts:305`.
pub const PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES: u32 = 3;

/// §5.7: a replay is rejected per item and does not fail the batch. The
/// server already holds a row no component of ours exceeds, so the queued row
/// has nothing left to say and is acked rather than retried forever.
pub const REASON_REPLAY_DETECTED: &str = "SYNC_REPLAY_DETECTED";
/// §5.8: delete wins over a concurrent write. Same reasoning; a verified
/// delete applies locally ([`super::delete_wins`], #5406).
pub const REASON_DELETE_WINS: &str = "SYNC_DELETE_WINS";

/// What a push failed with. A per-item rejection is **not** one of these: it
/// is a count in [`PushReport`].
#[derive(Debug, thiserror::Error)]
pub enum PushError {
    #[error("{source}")]
    Api {
        #[from]
        source: ApiError,
    },
    #[error("{source}")]
    Storage {
        #[from]
        source: StorageError,
    },
}

/// One record, read from the live row at send time (§6.5.2 P2).
#[derive(Debug, Clone)]
pub struct PendingRecord {
    pub operation: SyncOperation,
    pub row: SyncItemRow,
}

/// Seals what the wave sends.
///
/// A seam rather than a direct call to [`crate::protocol::envelope::encrypt`]
/// because sealing needs the vault key and this device's Ed25519 signing key,
/// and the key directory is not this task's. The wave's job is to decide
/// *what* to send and *what a failure means*, which is the same thing
/// whatever supplies the keys.
pub trait PushSealer: Send + Sync {
    /// One `PushItem` for `POST /sync/push`, chapter 04 §4.6 and §4.8.
    fn seal_record(&self, item: &PendingRecord) -> Result<Json, EnvelopeError>;

    /// One Yjs update as chapter 04 §4.11's packed envelope, base64.
    fn seal_crdt_update(&self, doc_id: &str, update: &[u8]) -> Result<Vec<u8>, EnvelopeError>;
}

/// What one wave did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct PushReport {
    pub iterations: u32,
    /// Outbox rows the server accepted and this wave deleted.
    pub accepted: usize,
    /// Rows the server rejected per item and this wave left queued.
    pub rejected: usize,
    /// Rows that will never succeed and were acked locally (§A.2).
    pub retired: usize,
    /// Rows left queued because they cannot be built yet: a sealed agent row
    /// that does not open, or a delete whose row is gone and was not pulled.
    pub held: usize,
    pub crdt_updates: usize,
    /// The batch ceiling in force after the wave. Below
    /// [`PUSH_BATCH_SIZE`] iff a 5xx halved it and clean pushes have not
    /// raised it back yet.
    pub batch_ceiling: usize,
    /// The wave stopped because the ladder reached [`MIN_PUSH_BATCH_SIZE`]
    /// and a single item still drew a 5xx.
    pub halvings: u32,
    /// Queued upserts of rows the server holds deleted, deleted here instead
    /// of dropped or sent ([`super::delete_wins`], #5406).
    pub deleted_locally: usize,
}

/// What [`PushCoordinator::without_row`] made of a row with no live tombstoned row.
enum Built {
    Retired(String),
    Held(String),
    /// A kept delete whose row was not tombstoned pulled its id and is now:
    /// the next iteration builds it ([`tombstone_intent`]).
    Refetched,
}

/// The push half of a pass. One per vault.
pub struct PushCoordinator {
    http: Arc<HttpClient>,
    db: Db,
    sealer: Arc<dyn PushSealer>,
    declaration: Declaration,
    vault_id: Option<String>,
    snapshot_fallback: Option<Arc<dyn SnapshotFallback>>,
    /// Paces `/sync/crdt/updates` and asks for snapshots after it (`push/crdt.rs`).
    crdt_pacing: Option<crdt::Pacing>,
    /// Merges and paces each document's flush ([`flush`]).
    crdt_flush: Option<Arc<dyn CrdtFlushPacing>>,
    /// Opens the sealed keys of an agent record before it is sealed for the
    /// wire (chapter 04 §4.17).
    at_rest: AtRestKey,
    /// This device's clock id, which a kept-text inbox copy is minted under
    /// when a delete applies here (§5.8, #3029).
    clock_device: String,
    /// The pull a `SYNC_DELETE_WINS` answer is checked through
    /// ([`super::delete_wins::apply_delete_wins`]).
    pull: Option<Arc<PullLoop>>,
    /// A `SYNC_DELETE_WINS` answer with no pull to check it through is
    /// deferred, not acked ([`Self::deferring_unchecked_delete_wins`]).
    defer_unchecked: bool,
    /// §5.6's ceiling, lowered by a 5xx and raised by clean pushes.
    ceiling: BatchCeiling,
    /// Snapshot-batch ceiling (starts at 50, halves on 5xx/413 down to 1).
    crdt_ceiling: BatchCeiling,
    /// Latched on 404 from `POST /sync/crdt/snapshot/batch`.
    crdt_batch_unsupported: AtomicBool,
    /// Update-batch ceiling (starts at 50, halves on 5xx/413 down to 1).
    crdt_update_ceiling: BatchCeiling,
    /// Latched on 404/405 from `POST /sync/crdt/updates/push-batch`.
    crdt_update_batch_unsupported: AtomicBool,
    /// Contiguous self-authored push cursors shared with `PullLoop`.
    self_pushed: Option<Arc<SelfPushedCursors>>,
    pre_push: pre_push_hook::PrePushHooks,
    /// Told each item parked or retired as too large ([`Self::with_observers`]).
    observers: Option<Arc<super::driver::Observers>>,
}

impl PushCoordinator {
    pub fn new(
        http: Arc<HttpClient>,
        db: Db,
        declaration: Declaration,
        sealer: Arc<dyn PushSealer>,
        clock_device: &str,
    ) -> Self {
        Self {
            http,
            db,
            sealer,
            declaration,
            vault_id: None,
            snapshot_fallback: None,
            crdt_pacing: None,
            crdt_flush: None,
            at_rest: AtRestKey::default(),
            clock_device: clock_device.to_owned(),
            pull: None,
            defer_unchecked: false,
            ceiling: BatchCeiling::default(),
            crdt_ceiling: BatchCeiling::with_max(MAX_SNAPSHOT_BATCH_ENTRIES),
            crdt_batch_unsupported: AtomicBool::new(false),
            crdt_update_ceiling: BatchCeiling::with_max(
                crdt_updates_batch::MAX_CRDT_UPDATE_BATCH_DOCS,
            ),
            crdt_update_batch_unsupported: AtomicBool::new(false),
            self_pushed: None,
            pre_push: Default::default(),
            observers: None,
        }
    }

    /// Shares contiguous self-authored push cursors with [`PullLoop`] so
    /// multi-pass uploads skip re-pulling their own records.
    pub fn with_self_pushed(mut self, self_pushed: Arc<SelfPushedCursors>) -> Self {
        self.self_pushed = Some(self_pushed);
        self
    }

    /// The `X-Memry-Vault-Id` header's value, when a vault is selected (§5.2).
    pub fn with_vault(mut self, vault_id: &str) -> Self {
        self.vault_id = Some(vault_id.to_owned());
        self
    }

    /// The vault key agent records are opened under. Without one a sealed
    /// agent row waits in the outbox instead of retiring.
    pub fn with_at_rest_key(mut self, key: AtRestKey) -> Self {
        self.at_rest = key;
        self
    }

    /// Where an update too large for the incremental route goes (chapter 07
    /// §7.4.2). Without one such rows are deferred, never retired.
    pub fn with_snapshot_fallback(mut self, fallback: Arc<dyn SnapshotFallback>) -> Self {
        self.snapshot_fallback = Some(fallback);
        self
    }

    /// Pulls the id of a `SYNC_DELETE_WINS` answer with its markers, so a
    /// signed delete or an attested marker can apply. Without it a
    /// delete-wins item is acked, as before #5406, and only
    /// `take_the_delete`'s two cases delete.
    pub fn with_pull(mut self, pull: Arc<PullLoop>) -> Self {
        self.pull = Some(pull);
        self
    }

    /// For a caller that cannot check a `SYNC_DELETE_WINS` answer (the CLI
    /// without the device directory, #5445): with no pull, such an item is
    /// deferred with its upsert queued and nothing is deleted (§5.8).
    pub fn deferring_unchecked_delete_wins(mut self) -> Self {
        self.defer_unchecked = true;
        self
    }

    /// The batch size the next wave will claim. Starts at
    /// [`PUSH_BATCH_SIZE`].
    pub fn batch_ceiling(&self) -> usize {
        self.ceiling.size()
    }

    /// Drains the queue: at most [`MAX_PUSH_ITERATIONS`] batches, CRDT first.
    pub async fn drain_wave(&self) -> Result<PushReport, PushError> {
        self.wave(false).await
    }

    /// The wave; with `bodies`, its CRDT batches alone ([`Self::drain_bodies`]).
    async fn wave(&self, bodies: bool) -> Result<PushReport, PushError> {
        self.db
            .call(|conn| outbox::drop_orphaned_body_updates(conn))
            .await?;
        let mut report = PushReport::default();
        // Documents whose batch was deferred in this wave: one try per wave.
        let mut deferred_docs: Vec<String> = Vec::new();
        // Record rows a pre-push hook deferred in this wave: one try per wave.
        let mut waiting = pre_push_hook::WaveDeferrals::default();
        let mut iterations: u32 = 0;
        if !bodies {
            self.drain_fresh_crdt_batches(&mut deferred_docs, &mut iterations, &mut report)
                .await?;
        }
        self.drain_crdt_update_batches(bodies, &mut deferred_docs, &mut iterations, &mut report)
            .await?;
        while iterations < MAX_PUSH_ITERATIONS {
            let rows = waiting.rows.clone();
            let Some(batch) = self.claim_batch(&deferred_docs, rows).await? else {
                break;
            };
            // CRDT batches come first: a record batch means none is left.
            if bodies && matches!(batch, Batch::Records { .. }) {
                break;
            }
            iterations += 1;
            report.iterations = iterations;
            match batch {
                Batch::Crdt {
                    item_type,
                    doc_id,
                    rows,
                } => {
                    if self
                        .push_crdt(&item_type, &doc_id, rows, bodies, &mut report)
                        .await?
                        == BatchEnd::Deferred
                    {
                        deferred_docs.push(doc_id);
                    }
                }
                Batch::Records { items } => {
                    let items = self.pre_push.admit(items, &mut waiting).await;
                    self.push_records(items, &mut report).await?
                }
            }
        }
        report.iterations = iterations;
        report.batch_ceiling = self.batch_ceiling();
        report.halvings = self.ceiling.halvings();
        Ok(report)
    }

    /// One `POST /sync/push`.
    async fn push_records(
        &self,
        items: Vec<Collapsed>,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let ready = self.preflight_records(items, report).await?;
        let ready = self.republish_bodies(ready, report).await?;
        let mut sealed: Vec<Json> = Vec::with_capacity(ready.len());
        let mut sent: Vec<Collapsed> = Vec::with_capacity(ready.len());
        for (item, outcome) in self.seal_batch(ready).await? {
            match outcome {
                Ok(json) => {
                    sealed.push(json);
                    sent.push(item);
                }
                Err(error) => {
                    let too_large = matches!(error, EnvelopeError::ItemTooLarge { .. });
                    self.retire(&item, error.to_string(), report).await?;
                    if too_large {
                        self.tell_too_large(&item.row.item_type, &item.row.item_id)
                            .await;
                    }
                }
            }
        }
        if sealed.is_empty() {
            return Ok(());
        }

        // §5.6: a batch that can split answers a 5xx by halving; one that
        // cannot has no smaller shape, so only it is resent with backoff.
        let splittable = sealed.len() > MIN_PUSH_BATCH_SIZE;
        let request = self
            .request("POST", "/sync/push")
            .retry(RetryPolicy::push(splittable))
            .json(&json!({ "items": sealed }));
        let body: Json = match self.http.send_json(request).await {
            Ok(body) => body,
            Err(error) if splittable && is_5xx(&error) => {
                self.ceiling.halve(sealed.len());
                return Ok(());
            }
            Err(error) => return Err(error.into()),
        };
        self.ceiling.answered(sent.len());

        let accepted = string_set(&body, "accepted");
        let max_cursor = body.get("maxCursor").and_then(Json::as_i64).unwrap_or(0);
        let now = now_ms();
        let mut acked: Vec<i64> = Vec::new();
        let mut accepted_non_delete: HashSet<(String, String)> = HashSet::new();
        let mut deferred: Vec<(Vec<i64>, String, i64)> = Vec::new();
        let mut deleted_there: Vec<(String, String)> = Vec::new();
        let mut lost: Vec<Collapsed> = Vec::new();
        // Answers name no type: of two sent items under one id (a tag named
        // `inbox`, the `inbox` settings row), neither deletes on delete-wins.
        let sharing = |id: &str| sent.iter().filter(|item| item.row.item_id == id).count();
        let shared: Vec<bool> = sent
            .iter()
            .map(|item| sharing(&item.row.item_id) > 1)
            .collect();
        for (item, shared) in sent.into_iter().zip(shared) {
            let key = item.row.item_id.clone();
            if accepted.iter().any(|id| id == &key) {
                if item.row.op != outbox::OP_DELETE {
                    accepted_non_delete.insert((item.row.item_type.clone(), key));
                }
                acked.extend(item.ids());
                continue;
            }
            let reason = rejection_reason(&body, &key);
            // §5.7 and §5.8: a replay and a delete-wins are the server saying
            // it already holds a row this one cannot improve on. Keeping the
            // row queued would retry it every pass for ever.
            // A delete-wins for an id two sent items share deletes neither.
            // Otherwise [`take_the_delete`]'s two cases delete here, and any
            // other is checked through the by-id pull when one is wired
            // ([`Self::with_pull`]).
            let delete_wins = reason == REASON_DELETE_WINS && !shared;
            let (item_type, op) = (item.row.item_type.as_str(), item.row.op.as_str());
            let take_it = delete_wins
                && ((item_type == property_admin::ITEM_TYPE && op == outbox::OP_UPSERT)
                    || (op == outbox::OP_CREATE
                        && manifest::REUPLOADED.contains(&item_type)
                        && !manifest::PROBED.contains(&item_type)));
            if take_it {
                acked.extend(item.ids());
                deleted_there.push((item.row.item_type.clone(), key));
            } else if delete_wins && (self.pull.is_some() || self.defer_unchecked) {
                lost.push(item);
            } else if reason == REASON_REPLAY_DETECTED || reason == REASON_DELETE_WINS {
                acked.extend(item.ids());
            } else {
                let at = retry_at(now, item.row.attempt_count);
                deferred.push((item.ids(), reason, at));
            }
        }

        report.accepted += acked.len();
        report.rejected += deferred.len();
        let accepted_count = accepted.len();
        self.db
            .call(move |conn| {
                let tx = nested_tx::begin(conn).map_err(failed)?;
                super::account_binding::history::record_accepted(&tx, &sealed, &accepted)?;
                outbox::ack(&tx, &acked)?;
                for (ids, reason, at) in &deferred {
                    outbox::defer(&tx, ids, reason, Some(*at))?;
                }
                // #5849: a local delete is stamped inside the hold that writes it.
                let now = now_ms();
                for (item_type, item_id) in &deleted_there {
                    take_the_delete(&tx, item_type, item_id, now)?;
                }
                tx.commit().map_err(failed)
            })
            .await?;
        if let Some(tracker) = &self.self_pushed {
            tracker.note_record_push(accepted_count, max_cursor, accepted_non_delete);
        }
        self.settle_delete_wins(lost, report).await
    }

    /// Seals a batch on `spawn_blocking`: encryption and signing over a page
    /// are CPU work that must not hold a runtime worker (#3534).
    async fn seal_batch(
        &self,
        ready: Vec<(Collapsed, PendingRecord)>,
    ) -> Result<Vec<(Collapsed, Result<Json, EnvelopeError>)>, PushError> {
        let sealer = Arc::clone(&self.sealer);
        let sealed = off_runtime("sealing a push batch", move || {
            ready
                .into_iter()
                .map(|(item, pending)| {
                    let sealed = sealer.seal_record(&pending);
                    (item, sealed)
                })
                .collect()
        })
        .await?;
        Ok(sealed)
    }

    /// §A.2: acks a row that can never send, with its reason.
    async fn retire(
        &self,
        item: &Collapsed,
        reason: String,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let ids = item.ids();
        report.retired += ids.len();
        self.db
            .call(move |conn| outbox::retire(conn, &ids, &reason))
            .await?;
        Ok(())
    }

    fn request(&self, method: &str, path: &str) -> ApiRequest {
        let mut request = ApiRequest::new(method, path)
            .auth(Auth::Session)
            // §5.3: negotiation is a header, not a query parameter, and the
            // CRDT routes sit behind the same middleware (§7.2).
            .header(SYNC_TYPES_HEADER, &self.declaration.header_value());
        if let Some(vault_id) = &self.vault_id {
            request = request.header(VAULT_ID_HEADER, vault_id);
        }
        request
    }
}

/// `upsert` is `update` on the wire, chapter 04 §4.9's neutral spelling, since a reader that sees
/// no `operation` at all reads `update`. `create` is a record a user created (#4025).
fn operation_of(row: &OutboxRow) -> Option<SyncOperation> {
    match row.op.as_str() {
        outbox::OP_CREATE => Some(SyncOperation::Create),
        outbox::OP_UPSERT => Some(SyncOperation::Update),
        outbox::OP_DELETE => Some(SyncOperation::Delete),
        _ => None,
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

#[cfg(test)]
mod tests;
