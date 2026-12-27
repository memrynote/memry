//! Snapshot push and local prune, chapter 07 §7.5 – §7.8, §7.12 and §7.13
//! (the client obligation T041 wrote).
//!
//! Four rules carry this file and each one loses data if it is dropped:
//!
//! 1. **A snapshot is destructive** (§7.7): storing one makes the server
//!    delete every device's `crdt_updates` row at or below the watermark. So
//!    the gate of §7.13.2 is a **MUST**, not a heuristic, and
//!    [`SnapshotGate::check`] is the only door to [`SnapshotPusher::push`].
//! 2. **A snapshot is `encode_state_as_update_v1(&StateVector::default())` and
//!    nothing else** (chapter 12 §12.5.1). The bytes come from
//!    [`Document::encode_state`], which is that call; assembling a document
//!    from named roots drops every root this build has not heard of.
//! 3. **The watermark is the server's and it does not move** (§7.6). A second
//!    snapshot for a document reuses the sequence number the first one took,
//!    because a client-uploaded snapshot carries no causal metadata proving it
//!    already contains every server update above the prior watermark. The
//!    client therefore stores the sequence number **the response gave it** and
//!    never one it computed, and [`stable_watermark`] refuses to let a stored
//!    watermark walk forward. A `coversThrough` push (#2299) may move the
//!    server's forward; keeping the lower one locally only replays more.
//! 4. **A pushed snapshot stores the revision the response answered** (§7.13.4,
//!    #2187, #2299), and NULL when a server answered none: an invented token
//!    can collide with a real one and suppress a baseline the client needed.
//!    The stored revision is the `baseRevision` of the next claimed push.
//!
//! **The prune here is the local one.** §7.7 is explicit that a client does no
//! pruning of the *server's* log — the server does that itself, between the
//! store and the broadcast (§7.12). What this file prunes is this device's own
//! server-namespace rows at or below the watermark, which the snapshot now
//! contains and [`super::update_log::load_plan`] would never read again.

use std::sync::Arc;
use std::sync::atomic::AtomicBool;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use serde_json::{Value as Json, json};
use yrs::ReadTxn as _;

use crate::api::errors::{ApiError, StorageError};
use crate::domain::note_files;
use crate::protocol::account::MAX_UPDATE_BYTES;
use crate::protocol::envelope::EnvelopeError;
use crate::protocol::http::{
    ApiRequest, Auth, HttpClient, RetryPolicy, SYNC_TYPES_HEADER, VAULT_ID_HEADER,
};
use crate::protocol::types::Declaration;
use crate::storage::Db;
use crate::sync::body_pull::crdt_cursor_scope;
use crate::sync::{body_debt, note_body_feed, store as sync_store};

use super::epoch::Epoch;
use super::errors::CrdtError;
use super::registry::{Document, DocumentRegistry, UpdateSink};
use super::resident::LogMark;
use super::update_log;
pub(crate) use store::{PushedSnapshot, store_pushed_snapshot};

pub use super::snapshot_cadence::{SNAPSHOT_MAX_WAIT_MS, SNAPSHOT_QUIET_MS, snapshot_is_due};
pub use store::{claimed_watermark, stable_watermark};

/// The per-note refusal of a `coversThrough` push (chapter 07 §7.7).
pub const CRDT_SNAPSHOT_NOT_COVERED: &str = "CRDT_SNAPSHOT_NOT_COVERED";

/// Seals one full-state encode as chapter 04 §4.11's packed envelope.
///
/// A seam rather than a direct call into `crdt_envelope::pack`, for the same
/// reason [`crate::sync::push::PushSealer`] is one: sealing needs the vault
/// key and this device's Ed25519 signing key, and the key directory is not
/// this module's. **There is no separate snapshot envelope** (§7.11) — this is
/// the identical packing an update gets.
pub trait SnapshotSealer: Send + Sync {
    fn seal_snapshot(&self, doc_id: &str, state: &[u8]) -> Result<Vec<u8>, EnvelopeError>;
}

/// Why a snapshot push refused a document.
///
/// Distinct variants rather than a bool, because each clears its own way:
/// unmerged state on the next clean pull, a local-only or deleted document
/// never, an empty encode on the first edit, and a stale load on a reload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Refusal {
    /// Condition 1: the last pull ended holding debt — a stop-at-gap, an
    /// unresolvable signer, or a document still missing an antecedent.
    UnmergedRemoteState,
    /// Condition 2: the document is local-only.
    LocalOnly,
    /// Condition 2: the gate says the document was deleted. Never retried.
    Purged,
    /// Condition 3: the encoded state is empty.
    EmptyState,
    /// The sealed snapshot is over the server's 5 MiB cap on one decoded
    /// envelope (chapter 07 §7.3). Decided from the sealed bytes, before any
    /// request, so a note this large costs no upload on any retry.
    TooLarge,
    /// A purge moved the epoch since the document loaded, so it holds the
    /// purged body (#5356). Reload it under a fresh [`Epoch`] and retry.
    PurgedSinceLoad,
}

impl Refusal {
    pub fn reason(&self) -> &'static str {
        match self {
            Self::UnmergedRemoteState => "the document still holds unmerged remote state",
            Self::LocalOnly => "the document is local-only",
            Self::Purged => "the document was purged",
            Self::EmptyState => "the encoded state is empty",
            Self::TooLarge => "the document is too large to sync: its snapshot is over 5 MiB",
            Self::PurgedSinceLoad => "the document was purged since it loaded",
        }
    }
}

/// The two facts §7.13.2 needs that a `yrs` document cannot answer for itself
/// and the pusher cannot read: whether the pull ended clean, and whether the
/// document was purged. The third, local-only, is read by the pusher from
/// `note_files` ([`crate::domain::note_files::is_local_only`]) so no caller can
/// forget it or get it wrong.
///
/// `has_missing_updates` covers the third — a document holding an update whose
/// antecedent never arrived — and [`SnapshotGate::check`] reads it directly,
/// so a caller cannot forget to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct SnapshotGate {
    /// §7.13.2 condition 1, the half only the pull loop knows: the document's
    /// last pull completed with no stopped-at-gap and no unresolvable signer.
    /// Desktop's equivalent is `hasUnmergedRemoteCrdtState`, true for any
    /// document whose session ended holding debt.
    pub pull_completed_clean: bool,
    /// §7.13.2 condition 2.
    pub purged: bool,
}

impl SnapshotGate {
    /// The gate a document that has merged everything and lives on the server
    /// passes.
    pub fn clean() -> Self {
        Self {
            pull_completed_clean: true,
            purged: false,
        }
    }

    /// §7.13.2's conditions the gate holds (the pusher checks local-only). `Ok(None)` means the push may proceed.
    ///
    /// The encoded state is returned alongside rather than recomputed by the
    /// caller: condition 3 is about the very bytes that get pushed, and
    /// encoding twice invites a document that changed in between passing the
    /// gate on one encode and shipping another.
    pub fn check(&self, document: &Document) -> Result<Result<Vec<u8>, Refusal>, CrdtError> {
        if let Some(refusal) = self.check_without_encode(document)? {
            return Ok(Err(refusal));
        }
        // Chapter 12 §12.5.1: the full-state encode, and never a walk of named
        // roots.
        Ok(Ok(document.encode_state()?))
    }

    fn check_without_encode(&self, document: &Document) -> Result<Option<Refusal>, CrdtError> {
        if !self.pull_completed_clean || document.has_missing_updates()? {
            return Ok(Some(Refusal::UnmergedRemoteState));
        }
        if self.purged {
            return Ok(Some(Refusal::Purged));
        }
        // Condition 3, read as "this document has no content", which is the
        // state vector being empty rather than the encode being zero bytes:
        // `encode_state_as_update_v1` of an untouched document is two zero
        // varints, not an empty run, so a length test never fires and every
        // freshly opened document would pass a gate whose whole job is to
        // stop exactly that.
        if document.read(|txn| txn.state_vector().is_empty())? {
            return Ok(Some(Refusal::EmptyState));
        }
        Ok(None)
    }
}

/// What [`SnapshotPusher::push`] did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SnapshotOutcome {
    /// §7.13.2 refused. **The endpoint was not called.** §7.13.2's fallback is
    /// open to the caller: the same full state MAY go to
    /// `POST /sync/crdt/updates`, which prunes nothing.
    Refused(Refusal),
    /// Stored server-side at `sequence_num`, which is the **stable** watermark
    /// of §7.6 and not necessarily the document's highest sequence.
    Pushed {
        sequence_num: i64,
        /// Local server-namespace update rows this device deleted because the
        /// stored snapshot now contains them.
        pruned: usize,
    },
}

#[derive(Debug, thiserror::Error)]
pub enum SnapshotError {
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
    #[error("{source}")]
    Crdt {
        #[from]
        source: CrdtError,
    },
    /// The batch route answered `accepted: false` for this document with a
    /// reason other than `CRDT_SNAPSHOT_NOT_COVERED`. Nothing was stored.
    #[error("the server rejected the snapshot: {reason}")]
    Rejected { reason: String },
    #[error("could not seal the snapshot: {source}")]
    Seal {
        #[from]
        source: EnvelopeError,
    },
}

/// A document that passed every check, encoded and sealed, with its request
/// entry built.
pub(super) struct Prepared {
    pub(super) doc_id: String,
    /// The body's epoch when `document` loaded (#5356).
    epoch: Epoch,
    /// Highest per-note server sequence proven in `state` when `coversThrough`
    /// was claimed, or `None` for legacy §7.6 pushes.
    covered_seq: Option<i64>,
    state: Vec<u8>,
    pub(super) payload: Json,
}

/// The snapshot writer. One per vault.
pub struct SnapshotPusher {
    /// Latched on the first 404 from `POST /sync/crdt/snapshot/batch`: a
    /// server older than #1857 has only the single-note route.
    pub(super) batch_unsupported: AtomicBool,
    pub(super) http: Arc<HttpClient>,
    /// The retry policy of the snapshot upload: §7.10's by default.
    retry: RetryPolicy,
    db: Db,
    sealer: Arc<dyn SnapshotSealer>,
    declaration: Declaration,
    vault_id: Option<String>,
}

impl SnapshotPusher {
    pub fn new(
        http: Arc<HttpClient>,
        db: Db,
        sealer: Arc<dyn SnapshotSealer>,
        declaration: Declaration,
    ) -> Self {
        Self {
            batch_unsupported: AtomicBool::new(false),
            http,
            retry: RetryPolicy::polled(),
            db,
            sealer,
            declaration,
            vault_id: None,
        }
    }

    /// One attempt per upload, no inner retries: a caller with its own retry
    /// ladder would otherwise multiply a full upload by the policy's four.
    pub fn with_single_attempt(mut self) -> Self {
        self.retry = RetryPolicy {
            max_retries: 0,
            retry_on_5xx: false,
            ..RetryPolicy::polled()
        };
        self
    }

    pub fn with_vault(mut self, vault_id: &str) -> Self {
        self.vault_id = Some(vault_id.to_owned());
        self
    }

    /// Gate, encode, seal, `POST /sync/crdt/snapshot`, store, prune.
    ///
    /// In that order and no other. The gate runs before the encode so a
    /// refused document never pays for one, and the store runs before the
    /// prune so a kill between them leaves rows that are merely redundant
    /// rather than rows the snapshot never absorbed.
    ///
    /// `opened_at` is the document's [`Epoch`], captured before its log loaded
    /// into `document` (#5356). A purge since then left `document` holding
    /// the purged body, which is refused [`Refusal::PurgedSinceLoad`] before the
    /// endpoint, since a stored snapshot deletes the server's rows.
    pub async fn push(
        &self,
        document: &Document,
        opened_at: Epoch,
        gate: SnapshotGate,
    ) -> Result<SnapshotOutcome, SnapshotError> {
        let prepared = match self.prepare(document, opened_at, None, gate).await? {
            Ok(prepared) => prepared,
            Err(refusal) => return Ok(SnapshotOutcome::Refused(refusal)),
        };
        self.push_prepared(prepared).await
    }

    /// [`Self::push`] for a caller that replayed `document` from the log at
    /// `loaded_at`: proves log coverage by comparing [`LogMark`] instead of
    /// reading and replaying `yjs_updates` a second time.
    pub(crate) async fn push_at_mark(
        &self,
        document: &Document,
        opened_at: Epoch,
        loaded_at: &LogMark,
        gate: SnapshotGate,
    ) -> Result<SnapshotOutcome, SnapshotError> {
        let prepared = match self
            .prepare(document, opened_at, Some(loaded_at), gate)
            .await?
        {
            Ok(prepared) => prepared,
            Err(refusal) => return Ok(SnapshotOutcome::Refused(refusal)),
        };
        self.push_prepared(prepared).await
    }

    /// The single-note request for a document [`Self::prepare`] passed.
    pub(super) async fn push_prepared(
        &self,
        prepared: Prepared,
    ) -> Result<SnapshotOutcome, SnapshotError> {
        let request = self
            .request("POST", "/sync/crdt/snapshot")
            // §7.10: every CRDT request is `maxRetries: 3`, `baseDelayMs:
            // 2000`, `retryOn429: false`, unless the caller set its own.
            .retry(self.retry)
            .json(&prepared.payload);
        let body: Json = match self.http.send_json(request).await {
            Ok(body) => body,
            // The stored snapshot holds state this push does not cover. Owing
            // the document a pull refuses every push until a pull (which takes
            // that snapshot, its revision being unknown here) settles it.
            Err(ApiError::Status {
                status: 409,
                code: Some(code),
                ..
            }) if code == CRDT_SNAPSHOT_NOT_COVERED => {
                return self.not_covered(prepared.doc_id).await;
            }
            Err(error) => return Err(error.into()),
        };
        self.settle(prepared, &body).await
    }

    /// Every check of §7.13.2, then the encode and the seal. `Err(refusal)`
    /// means no endpoint may be called for this document.
    pub(super) async fn prepare(
        &self,
        document: &Document,
        opened_at: Epoch,
        loaded_at: Option<&LogMark>,
        gate: SnapshotGate,
    ) -> Result<Result<Prepared, Refusal>, SnapshotError> {
        // §7.13.2 condition 1, from the durable side: a document owed a
        // whole-body pull has not merged the updates this snapshot would
        // prune, whatever the caller's gate says.
        // The claim is read before the log check and the encode (#2299): the
        // log only grows, so the state then holds every body at or below it.
        let owed_id = document.id().to_owned();
        let (owed, covers_through, body_cursor, local_only, current_mark) = self
            .db
            .call(move |conn| {
                let mark = LogMark::read(conn, &owed_id).map_err(crdt_to_storage)?;
                let body_cursor = sync_store::read_cursor(conn, &crdt_cursor_scope(&owed_id))?
                    .and_then(|text| text.parse::<i64>().ok());
                Ok((
                    body_debt::is_owed(conn, &owed_id)?,
                    note_body_feed::covers_through(conn, &owed_id)?,
                    body_cursor,
                    note_files::is_local_only(conn, &owed_id)?,
                    mark,
                ))
            })
            .await?;
        let base_revision = current_mark.server_revision().map(str::to_owned);
        // §7.13.2 condition 2, from the one place the flag lives.
        if local_only {
            return Ok(Err(Refusal::LocalOnly));
        }
        // #5356: purged since `document` loaded, so it holds the purged body.
        if current_mark.epoch() != opened_at {
            return Ok(Err(Refusal::PurgedSinceLoad));
        }
        if owed {
            return Ok(Err(Refusal::UnmergedRemoteState));
        }
        // The other half: a settled debt means the rows are in the log, not
        // that this resident document has loaded them. A feed page can land
        // an update while the document is open (chapter 07 §7.17.4).
        let (state, proven_server_seq) = if let Some(loaded_at) = loaded_at {
            if current_mark != *loaded_at {
                return Ok(Err(Refusal::UnmergedRemoteState));
            }
            let state = match gate.check(document)? {
                Ok(state) => state,
                Err(refusal) => return Ok(Err(refusal)),
            };
            (state, current_mark.max_server_seq())
        } else if current_mark.is_empty() {
            let state = match gate.check(document)? {
                Ok(state) => state,
                Err(refusal) => return Ok(Err(refusal)),
            };
            (state, 0)
        } else {
            let plan_id = document.id().to_owned();
            let plan = self
                .db
                .call(move |conn| update_log::load_plan(conn, &plan_id).map_err(crdt_to_storage))
                .await?;
            let state = document.encode_state()?;
            if !holds_every_logged_update(document, &state, &plan)? {
                return Ok(Err(Refusal::UnmergedRemoteState));
            }
            if let Some(refusal) = gate.check_without_encode(document)? {
                return Ok(Err(refusal));
            }
            let proven = plan
                .server_snapshot
                .as_ref()
                .map_or(0, |row| row.last_seq)
                .max(plan.server_updates.last().map_or(0, |row| row.seq));
            (state, proven)
        };
        let doc_id = document.id().to_owned();
        let packed = self.sealer.seal_snapshot(&doc_id, &state)?;
        if packed.len() > MAX_UPDATE_BYTES {
            return Ok(Err(Refusal::TooLarge));
        }

        // §7.3's field name, §7.4's request shape: the payload base64 of the
        // same packed envelope an update travels in (§7.11). The batch route
        // takes this exact object as one entry of `snapshots`.
        let mut payload = json!({ "noteId": doc_id, "snapshot": BASE64.encode(&packed) });
        if let Some(covers_through) = covers_through {
            payload["coversThrough"] = json!(covers_through);
            if let Some(base) = &base_revision {
                payload["baseRevision"] = json!(base);
            }
        }
        let covered_seq =
            covers_through.and_then(|_| body_cursor.map(|cursor| cursor.min(proven_server_seq)));
        Ok(Ok(Prepared {
            doc_id,
            epoch: opened_at,
            covered_seq,
            state,
            payload,
        }))
    }

    /// A `CRDT_SNAPSHOT_NOT_COVERED` refusal: the document is owed a pull.
    pub(super) async fn not_covered(
        &self,
        doc_id: String,
    ) -> Result<SnapshotOutcome, SnapshotError> {
        self.db
            .call(move |conn| body_debt::owe(conn, &doc_id))
            .await?;
        Ok(SnapshotOutcome::Refused(Refusal::UnmergedRemoteState))
    }

    /// Stores what an accepting response answered, then prunes.
    pub(super) async fn settle(
        &self,
        prepared: Prepared,
        body: &Json,
    ) -> Result<SnapshotOutcome, SnapshotError> {
        // §7.4: the server assigns the sequence number and a client never
        // proposes one. §7.6: on a document that already had a snapshot this
        // is the *original* watermark coming back, not a new one.
        let answered = body.get("sequenceNum").and_then(Json::as_i64);
        let revision = body
            .get("revision")
            .and_then(Json::as_str)
            .map(str::to_owned);

        let Prepared {
            doc_id,
            epoch,
            covered_seq,
            state,
            ..
        } = prepared;
        let stored = self
            .db
            .call(move |conn| {
                let pushed = PushedSnapshot {
                    epoch,
                    state: &state,
                    answered,
                    covered_seq,
                    revision: revision.as_deref(),
                };
                store_pushed_snapshot(conn, &doc_id, pushed)
            })
            .await?;
        // #5356: purged during the request, by a delete or a revive. The state
        // pushed is the purged body's, and the new body owes a pull.
        let Some((sequence_num, pruned)) = stored else {
            return Ok(SnapshotOutcome::Refused(Refusal::PurgedSinceLoad));
        };

        Ok(SnapshotOutcome::Pushed {
            sequence_num,
            pruned,
        })
    }

    pub(super) fn request(&self, method: &str, path: &str) -> ApiRequest {
        let mut request = ApiRequest::new(method, path)
            .auth(Auth::Session)
            // §7.2: the CRDT routes sit behind the same sync-types middleware
            // as the record routes.
            .header(SYNC_TYPES_HEADER, &self.declaration.header_value());
        if let Some(vault_id) = &self.vault_id {
            request = request.header(VAULT_ID_HEADER, vault_id);
        }
        request
    }
}

/// Whether the resident document already holds everything its update log
/// holds: its state and delete set are unchanged by replaying the log over it.
/// A log row that will not decode answers `false`, so the push refuses.
fn holds_every_logged_update(
    document: &Document,
    encoded_state: &[u8],
    plan: &update_log::LoadPlan,
) -> Result<bool, CrdtError> {
    if plan.is_empty() {
        return Ok(true);
    }
    let resident = document.read(|txn| txn.snapshot())?;
    let sink: UpdateSink = Arc::new(|_, _| {});
    let replayed = DocumentRegistry::with_client_id(0, sink).get_or_open(document.id())?;
    match replayed.apply_durable_updates(std::iter::once(encoded_state).chain(plan.blobs())) {
        Ok(()) => Ok(replayed.read(|txn| txn.snapshot())? == resident),
        Err(CrdtError::Undecodable { .. } | CrdtError::NotApplicable { .. }) => Ok(false),
        Err(error) => Err(error),
    }
}

fn crdt_to_storage(error: CrdtError) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

mod store;

#[cfg(test)]
mod tests;
