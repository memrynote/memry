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
//! **A 5xx halves the batch; it never resends the same one** (§5.6).
//! [`RetryPolicy::push`] already encodes `retryOn5xx: false`, because
//! Cloudflare terminates an oversized `/sync/push` at the edge with an empty
//! 503 before any handler runs: there is no per-item verdict and an identical
//! resend fails identically. Retrying a push is also how a duplicate lands.
//! `PUSH_BATCH_SIZE` 100 halves down to `MIN_PUSH_BATCH_SIZE` 1, and
//! **the reduced size is held as a ceiling** — it is never raised again by
//! this coordinator, because the condition that produced it is a property of
//! the vault's row sizes rather than of one batch.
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

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde_json::{Value as Json, json};

use crate::api::errors::{ApiError, StorageError};
use crate::crypto::agent_envelope::AtRestKey;
use crate::crypto::agent_payload::{HELD_REASON, open_payload};
use crate::domain::notes::failed;
use crate::domain::property_admin;
use crate::protocol::envelope::{EnvelopeError, SyncOperation};
use crate::protocol::http::{
    ApiRequest, Auth, HttpClient, RetryPolicy, SYNC_TYPES_HEADER, VAULT_ID_HEADER,
};
use crate::protocol::types::Declaration;
use crate::storage::Db;
use crate::storage::nested_tx;
use crate::storage::repositories::projectors::agent::is_sealed_pending;
use crate::storage::repositories::sync_items::{self, SyncItemRow};

mod answer;
mod crdt;
mod delete_wins;
mod gate;
mod offline;
mod pre_push_hook;
mod settle;

use super::outbox::{self, Batch, Collapsed, OutboxRow};
use super::pull::PullLoop;
use super::{crypto_batch::off_runtime, engine::PushWave, hardening::manifest};
use answer::{is_retryable_5xx, rejection_reason, retry_at, string_set};
use crdt::BatchEnd;
pub use crdt::{SnapshotFallback, SnapshotFallbackOutcome};
use delete_wins::take_the_delete;
pub use pre_push_hook::{HoldDecision, MAX_HOLD_DEFERRALS, PrePushHook};

/// Chapter 05 §5.6, `apps/desktop/src/main/sync/engine/sync-context.ts:126-132`.
pub const PUSH_BATCH_SIZE: usize = 100;
pub const MIN_PUSH_BATCH_SIZE: usize = 1;
pub const MAX_PUSH_ITERATIONS: u32 = 50;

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
    /// Sealed agent rows left queued because they could not be opened for
    /// the wire: no at-rest key installed, or a value it does not open.
    pub held: usize,
    pub crdt_updates: usize,
    /// The batch ceiling in force after the wave. Below
    /// [`PUSH_BATCH_SIZE`] iff a 5xx halved it.
    pub batch_ceiling: usize,
    /// The wave stopped because the ladder reached [`MIN_PUSH_BATCH_SIZE`]
    /// and a single item still drew a 5xx.
    pub halvings: u32,
    /// Queued upserts of rows the server holds deleted, deleted here instead
    /// of dropped or sent ([`super::delete_wins`], #5406).
    pub deleted_locally: usize,
}

/// What [`PushCoordinator::build`] made of one queued row.
enum Built {
    /// Read and opened, sealed with the rest of the batch.
    Ready(Box<PendingRecord>),
    Retired(String),
    Held(String),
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
    /// §5.6's ceiling. Lowered by a 5xx and **never raised**.
    ceiling: AtomicUsize,
    halvings: AtomicUsize,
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
            at_rest: AtRestKey::default(),
            clock_device: clock_device.to_owned(),
            pull: None,
            defer_unchecked: false,
            ceiling: AtomicUsize::new(PUSH_BATCH_SIZE),
            halvings: AtomicUsize::new(0),
            pre_push: Default::default(),
            observers: None,
        }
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
    /// [`PUSH_BATCH_SIZE`] and only ever falls.
    pub fn batch_ceiling(&self) -> usize {
        self.ceiling.load(Ordering::Relaxed)
    }

    /// Drains the queue: at most [`MAX_PUSH_ITERATIONS`] batches, CRDT first.
    pub async fn drain_wave(&self) -> Result<PushReport, PushError> {
        let mut report = PushReport::default();
        // Documents whose batch was deferred in this wave: one try per wave.
        let mut deferred_docs: Vec<String> = Vec::new();
        // Record rows a pre-push hook deferred in this wave: one try per wave.
        let mut waiting = pre_push_hook::WaveDeferrals::default();
        for _ in 0..MAX_PUSH_ITERATIONS {
            let ceiling = self.batch_ceiling();
            let now = now_ms();
            let skip = self.skipped_docs(&deferred_docs).await?;
            let rows = waiting.rows.clone();
            let Some(batch) = self
                .db
                .call(move |conn| outbox::next_batch(conn, now, ceiling, &skip, &rows))
                .await?
            else {
                break;
            };
            report.iterations += 1;
            match batch {
                Batch::Crdt { doc_id, rows, .. } => {
                    if self.push_crdt(&doc_id, rows, &mut report).await? == BatchEnd::Deferred {
                        deferred_docs.push(doc_id);
                    }
                }
                Batch::Records { items } => {
                    let items = self.pre_push.admit(items, &mut waiting).await;
                    self.push_records(items, &mut report).await?
                }
            }
        }
        report.batch_ceiling = self.batch_ceiling();
        report.halvings = self.halvings.load(Ordering::Relaxed) as u32;
        Ok(report)
    }

    /// One `POST /sync/push`.
    async fn push_records(
        &self,
        items: Vec<Collapsed>,
        report: &mut PushReport,
    ) -> Result<(), PushError> {
        let mut ready: Vec<(Collapsed, PendingRecord)> = Vec::with_capacity(items.len());
        for item in items {
            if self.held_for_unknown_signer(&item).await? {
                continue;
            }
            match self.applies_kept_marker(&item).await {
                Ok(true) => {
                    report.deleted_locally += 1;
                    continue;
                }
                Ok(false) => {}
                Err(error) => {
                    self.defer_unsettled(&item, &error.to_string()).await?;
                    report.rejected += 1;
                    continue;
                }
            }
            match self.build(&item).await? {
                Built::Ready(pending) => ready.push((item, *pending)),
                // A sealed agent row that does not open waits: no key is
                // installed, or a sealed key fails under the installed one
                // (another key, an unknown envelope version, altered bytes).
                // Retiring it would lose it, and sending it would spread the
                // envelope text as the value.
                Built::Held(reason) => {
                    let ids = item.ids();
                    let at = retry_at(now_ms(), item.row.attempt_count);
                    report.held += ids.len();
                    self.db
                        .call(move |conn| outbox::defer(conn, &ids, &reason, Some(at)))
                        .await?;
                }
                // §A.2: two rows retire forever rather than retrying — a row
                // whose payload cannot be parsed, and a row rejected as too
                // large. Both are acked locally with a recorded reason,
                // because a retry reproduces the same failure for ever.
                Built::Retired(reason) => self.retire(&item, reason, report).await?,
            }
        }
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

        let request = self
            .request("POST", "/sync/push")
            .retry(RetryPolicy::push())
            .json(&json!({ "items": sealed }));
        let body: Json = match self.http.send_json(request).await {
            Ok(body) => body,
            Err(error) if is_retryable_5xx(&error) => return self.halve(error),
            Err(error) => return Err(error.into()),
        };

        let accepted = string_set(&body, "accepted");
        let now = now_ms();
        let mut acked: Vec<i64> = Vec::new();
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
        self.db
            .call(move |conn| {
                let tx = nested_tx::begin(conn).map_err(failed)?;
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
        self.settle_delete_wins(lost, report).await
    }

    /// Reads the live row and seals it, or names why the row retires or waits.
    async fn build(&self, item: &Collapsed) -> Result<Built, PushError> {
        let item_type = item.row.item_type.clone();
        let item_id = item.row.item_id.clone();
        let device = self.clock_device.clone();
        let loaded = self
            .db
            .call(move |conn| {
                offline::rebind(conn, &item_type, &item_id, &device, now_ms())?;
                let row = sync_items::load(conn, &item_type, &item_id)?;
                Ok((row, is_sealed_pending(conn, &item_type, &item_id)?))
            })
            .await?;
        let (Some(row), sealed_pending) = loaded else {
            // §6.5.2 P2 has no answer for a queued key whose row is gone:
            // there is nothing live to rebuild from, and inventing a payload
            // is the freeze the rule forbids.
            return Ok(Built::Retired(
                "no live sync_items row at send time".to_owned(),
            ));
        };
        if let Some(built) = self.gate(&item.row, &row).await? {
            return Ok(built);
        }
        let operation = match operation_of(&item.row) {
            Some(operation) => operation,
            None => {
                return Ok(Built::Retired(format!(
                    "unknown outbox op `{}`",
                    item.row.op
                )));
            }
        };
        let mut row = row;
        if let Some(payload) = &row.payload {
            match open_payload(&row.item_type, payload, sealed_pending, &self.at_rest) {
                Ok(Some(opened)) => row.payload = Some(opened),
                Ok(None) => {}
                Err(error) => return Ok(Built::Held(format!("{HELD_REASON}: {error}"))),
            }
        }
        let pending = PendingRecord { operation, row };
        if let Some(reason) = settle::undeletes(&pending) {
            return Ok(Built::Retired(reason));
        }
        Ok(Built::Ready(Box::new(pending)))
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

    /// §5.6's ladder: halve, hold the reduced size as a ceiling, and try
    /// again next iteration. At [`MIN_PUSH_BATCH_SIZE`] there is nothing left
    /// to halve, so the wave fails and §C.3 sends the pass to `Failed`.
    fn halve(&self, error: ApiError) -> Result<(), PushError> {
        let current = self.batch_ceiling();
        if current <= MIN_PUSH_BATCH_SIZE {
            return Err(error.into());
        }
        self.ceiling
            .store((current / 2).max(MIN_PUSH_BATCH_SIZE), Ordering::Relaxed);
        self.halvings.fetch_add(1, Ordering::Relaxed);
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

#[async_trait::async_trait]
impl PushWave for PushCoordinator {
    async fn pending(&self) -> Result<usize, ApiError> {
        let now = now_ms();
        self.db
            .call(move |conn| outbox::pending(conn, now))
            .await
            .map_err(local_failure)
    }

    async fn drain(&self) -> Result<usize, ApiError> {
        match self.drain_wave().await {
            Ok(report) => Ok(report.accepted),
            Err(PushError::Api { source }) => Err(source),
            Err(PushError::Storage { source }) => Err(local_failure(source)),
        }
    }
}

/// A local failure crossing the [`PushWave`] boundary, whose other arms are
/// all server answers.
///
/// It reports [`ApiError::Storage`] and no longer dresses a disk failure as a
/// transport one. The state it reaches is unchanged — the engine's
/// `is_offline` matches only [`TransportError::Offline`], so this was already
/// landing in `Failed` rather than `Offline` — but a reader can now tell "the
/// server is unreachable" from "this device cannot read its own database".
/// [`PushError`] remains the undamaged type and is what a non-engine caller
/// should use.
fn local_failure(error: StorageError) -> ApiError {
    ApiError::Storage {
        what: error.to_string(),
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
