//! One pull-then-push pass (spec 004 TP028a).
//!
//! Until this landed the FFI surface could fill a vault and never empty its
//! outbox: every phone write was durable locally and invisible everywhere
//! else. The pass is the only write verb, and it is **pull first, then push**,
//! never push alone — chapter 06 §6.5.2: a field-merged type pushed without
//! pulling first silently destroys a concurrent peer's field.
//!
//! 1. Records: `GET /sync/changes` + `POST /sync/pull` from the stored cursor
//!    to the end ([`PullLoop::run`]), with the note bodies the feed serves
//!    (`note_body`, chapter 07 §7.17) landed before each page's cursor.
//!    When that pull reached the feed head, the unclocked Inbox is clocked
//!    and queued ([`ProjectSeed`]), as the driver's pass does.
//! 2. Bodies: the per-note pull of every note or journal owed one
//!    ([`crate::sync::body_debt`]): each whose record arrived in step 1, each
//!    a feed body could not land for, and each still owed from an earlier
//!    pass, so a checkbox flipped in a note on desktop reaches the phone's
//!    copy of that note (FR-058) without waiting for the note to be opened.
//!    Best effort, within a request budget ([`body_step`]): a failure here
//!    never stops step 3. Then the journal day merges owed by step 1
//!    ([`crate::sync::journal_day_merge`]).
//! 3. Push: the outbox drained by [`PushCoordinator`], sealed with this
//!    device's identity ([`AccountSealer`]).

use std::collections::HashMap;
use std::sync::{Arc, LazyLock, Mutex, RwLock};

use zeroize::Zeroizing;

use super::snapshot_fallback::{LastPull, PassSnapshots};
use super::{QueuedAttachmentNews, VaultSync};
use crate::api::errors::{CryptoError, StorageError, SyncError};
use crate::api::projects::ProjectSeed;
use crate::crdt::SnapshotPusher;
use crate::crypto::keys;
use crate::protocol::account::{AccountSealer, DeviceSigner};
use crate::sync::body_pull::BodyPull;
use crate::sync::body_step;
use crate::sync::engine::seed_at_head;
use crate::sync::journal_day_merge;
use crate::sync::note_refs_heal;
use crate::sync::pull::{PullError, PullLoop};
use crate::sync::push::{PushCoordinator, PushError};
use crate::sync::revive_heal;
use crate::sync::unknown_signer;

/// Pages one pass may pull before it stops and lets the next pass continue.
const MAX_PULL_PAGES: u32 = 200;

/// What one pass did.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct SyncPassSummary {
    /// Records applied locally.
    pub pulled: u32,
    /// Records deleted locally.
    pub deleted: u32,
    /// Documents whose body log was pulled.
    pub bodies: u32,
    /// Outbox rows the server accepted.
    pub pushed: u32,
    /// Outbox rows the server rejected and that stay queued.
    pub rejected: u32,
    /// Rows still queued after the pass.
    pub pending: u32,
    /// Attachment refusals the user was not told of yet, and landed uploads
    /// they were (#5532).
    #[uniffi(default = [])]
    pub attachments: Vec<QueuedAttachmentNews>,
}

fn count(value: usize) -> u32 {
    u32::try_from(value).unwrap_or(u32::MAX)
}

impl From<PullError> for SyncError {
    fn from(error: PullError) -> Self {
        match error {
            PullError::Api { source } => SyncError::Api { source },
            PullError::Storage { source } => SyncError::Storage { source },
            PullError::UnsupportedCryptoVersion { version } => {
                SyncError::UnsupportedCryptoVersion { version }
            }
            PullError::InvalidCryptoVersion { what } => SyncError::Crypto {
                source: CryptoError::InvalidParameter { what },
            },
        }
    }
}

/// One lock per vault, shared by every `VaultSync` the shell mints for it and
/// every `SyncDriver` over it (`Vault::sync_driver`), and
/// held by a pass and by a first sync alike.
static PASS_GATES: LazyLock<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub(crate) fn pass_gate(directory: &str) -> Arc<tokio::sync::Mutex<()>> {
    // A poisoned map only means another thread panicked while inserting; the
    // map itself is still a valid set of locks.
    let mut gates = PASS_GATES
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    Arc::clone(gates.entry(directory.to_owned()).or_default())
}

impl VaultSync {
    /// Gives each lock written before Step 16 its record before anything is
    /// pulled ([`vault_locks::seed_unsynced`]), so a peer's record of the same
    /// lock meets this device's and the push carries it. Under the pass gate.
    /// Desktop only: iOS keeps no locks. A declaration without `vault_lock`
    /// seeds nothing: it never pulls a peer's edit of the lock, so its pushes
    /// would tick only its own clock.
    pub(super) async fn seed_vault_locks(&self) -> Result<(), SyncError> {
        #[cfg(feature = "markdown")]
        if self
            .declaration
            .classify(crate::domain::vault_locks::ITEM_TYPE)
            == crate::protocol::types::ArrivingItemType::Subscribed
        {
            let device = self.session.device_id()?;
            self.db
                .call(move |conn| {
                    crate::domain::vault_locks::seed_unsynced(conn, &device, super::now_ms())
                })
                .await?;
        }
        Ok(())
    }
}

impl From<PushError> for SyncError {
    fn from(error: PushError) -> Self {
        match error {
            PushError::Api { source } => SyncError::Api { source },
            PushError::Storage { source } => SyncError::Storage { source },
        }
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl VaultSync {
    /// One pass: pull records, pull the bodies they touched, then push.
    ///
    /// **`async`**: tens of round trips on a busy vault. Like every sync call
    /// it cannot be cancelled from the shell (spec-defect 108); a killed pass
    /// resumes at the last cursor it committed, and an unsent outbox row stays
    /// queued. Safe to call repeatedly. Passes over one vault run one at a
    /// time: two overlapping passes would push the same outbox rows twice and
    /// report the second copy as rejected, so a second call waits for the
    /// first and then runs its own pass. It waits for a running
    /// [`VaultSync::first_sync`] the same way.
    pub async fn sync_now(&self) -> Result<SyncPassSummary, SyncError> {
        let gate = pass_gate(&self.directory);
        let _held = gate.lock().await;
        self.authorize()?;
        self.seed_vault_locks().await?;
        // Notes applied before #5675 get their attachment rows, once.
        self.db
            .call(|conn| note_refs_heal::merge_applied_notes(conn))
            .await?;
        let cipher = self.cipher().await?;
        let http = self.session.http();

        let pull = Arc::new(
            PullLoop::new(
                Arc::clone(&http),
                self.db.clone(),
                self.declaration.clone(),
                cipher.clone(),
            )
            .with_vault(&self.vault_id)
            .with_clock_device(&self.session.device_id()?)
            .with_at_rest_key(self.at_rest.clone())
            .with_note_bodies(cipher.clone()),
        );
        // Records an earlier pass refused for a signer its directory lacked,
        // re-pulled over this pass's directory before the feed (#5413).
        unknown_signer::retry(&self.db, &pull).await?;
        let pulled = pull.run(MAX_PULL_PAGES).await?;
        // The unclocked Inbox becomes this device's record only once the feed is read to its
        // head, so an Inbox another device pushed first has replaced it (#3538).
        let device_id = self.session.device_id()?;
        seed_at_head(
            &pulled,
            &[ProjectSeed::over(self.db.clone(), device_id) as _],
        )
        .await;

        // Bodies next, best effort: every document owed a per-note pull,
        // within a budget. Nothing in it stops the push below (#2297).
        let body_pull = BodyPull::new(
            Arc::clone(&http),
            self.db.clone(),
            self.declaration.clone(),
            cipher,
        )
        .with_vault(&self.vault_id);
        let bodies = body_step::run(&self.db, &body_pull).await?.pulled;
        // Foreign journal ids owed to their canonical day (#2939). Queues
        // the merged body and the tombstones for the push below.
        journal_day_merge::drain(&self.db, &body_pull, &self.session.device_id()?).await?;
        // A document re-created on a build before #5351 re-pushes its full
        // state once when the server holds its body pending (#5354).
        revive_heal::run(&self.db, &body_pull).await?;
        // Attachments kept while offline go up before the push, so the note's
        // new reference leaves with it (#5510).
        let attachments = self.upload_queued_attachments().await?;

        let master_key = Zeroizing::new(self.session.master_key()?.ok_or(SyncError::Locked)?);
        let vault_key = Zeroizing::new(keys::derive_vault_key(&master_key)?.to_vec());
        // The server's id for this device, not the local clock id: the server
        // finds the signer among registered devices (`registered_device_id`).
        let signer = DeviceSigner::new(
            &self.session.registered_device_id()?,
            self.session.signing_secret_key()?,
        )
        .map_err(|e| StorageError::Failed {
            what: e.to_string(),
        })?;
        // Delete attestations stay v1 until production servers verify v2
        // (#5247, chapter 04 §4.8.4): an older server rejects a v2 delete.
        // The flip adds `.with_vault(&self.vault_id)`.
        let sealer = Arc::new(AccountSealer::new(vault_key.to_vec(), signer));
        // An update too large for the incremental route goes as a snapshot of
        // its document (chapter 07 §7.4.2). The gate is clean only when the
        // pull above ran to its end with nothing refused or dropped.
        let snapshots = PassSnapshots {
            pusher: SnapshotPusher::new(
                Arc::clone(&http),
                self.db.clone(),
                sealer.clone(),
                self.declaration.clone(),
            )
            .with_single_attempt()
            .with_vault(&self.vault_id),
            db: self.db.clone(),
            device_id: self.session.device_id()?,
            pull: Arc::new(RwLock::new(LastPull::of(&pulled, false))),
            admission: None,
        };
        // Built per pass, so it takes no pre-push hook: its deferral counts would restart every
        // pass and never reach the limit. Hooks go on the driver's coordinator (`driver/mod.rs`).
        let push = PushCoordinator::new(
            http,
            self.db.clone(),
            self.declaration.clone(),
            sealer,
            &self.session.device_id()?,
        )
        .with_vault(&self.vault_id)
        .with_at_rest_key(self.at_rest.clone())
        .with_snapshot_fallback(Arc::new(snapshots))
        .with_pull(pull);
        let report = push.drain_wave().await?;
        let pending = self
            .db
            .call(|conn| {
                conn.query_row("SELECT COUNT(*) FROM outbox", [], |row| {
                    row.get::<_, i64>(0)
                })
                .map_err(|e| StorageError::Failed {
                    what: e.to_string(),
                })
            })
            .await?;

        // Last, so a pass that failed above tells its refusals next time.
        self.remember_told(&attachments.news).await?;
        Ok(SyncPassSummary {
            pulled: count(pulled.applied),
            deleted: count(pulled.deleted),
            bodies: count(bodies.documents),
            pushed: count(report.accepted),
            // A refused attachment upload counts too: it is the only failure
            // of this pass the shell would otherwise never see (#5510).
            rejected: count(report.rejected).saturating_add(attachments.refused),
            pending: u32::try_from(pending).unwrap_or(u32::MAX),
            attachments: attachments.news,
        })
    }
}
