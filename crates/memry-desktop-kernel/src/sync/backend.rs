//! The seams the supervisor runs through: [`SyncBackend`] opens a driver for the open vault, and
//! [`SyncPasses`] is the driver as the supervisor uses it. `SyncDriver` and [`VaultSyncBackend`]
//! are the real ones; tests put fakes behind both.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::api::auth::AuthSession;
use memry_core::api::errors::SyncError;
use memry_core::api::vault::Vault;
use memry_core::protocol::types::Declaration;
use memry_core::seams::reachability::Reachability;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::delete_keep::OwnWrites;
use memry_core::sync::driver::progress::InitialSyncSink;
use memry_core::sync::driver::socket_items::{SocketItemsOutcome, SocketSkip};
use memry_core::sync::driver::{ApplyObserver, DriverConfig, PrePushHooks, SyncDriver};
use memry_core::sync::engine::{PassReport, PassSeed};
use memry_core::sync::policy::ServerClock;
use memry_core::sync::push::{CrdtFlushPacing, PrePushHook};
use memry_core::sync::socket::HintSink;
use memry_core::sync::socket_run::TerminalLatch;
use memry_core::sync::state::PassTrigger;
use serde_json::Value as Json;
use zeroize::Zeroizing;

use crate::session::at_rest_key::{AtRestKeyGuard, AtRestKeys};
use crate::vault::paths::sanitize_filename;

use super::attachments::AttachmentSync;
use super::first_sync_running::FirstSyncRunning;
use super::gate::AuthFacts;
use super::note_body_flush::NoteBodyFlush;
use super::realtime::{CoreSocket, PinWatch, RealtimeSocket};

#[async_trait::async_trait]
pub trait SyncPasses: Send + Sync {
    /// One pass; `None` while paused.
    async fn run_pass(&self, trigger: PassTrigger) -> Option<PassReport>;
    /// A socket hint's pass; `None` while paused or when the hint was dropped.
    async fn wake(&self, cursor: Option<i64>) -> Option<PassReport>;
    /// A `changes_available` frame's items (chapter 09 §9.13), applied before its wake.
    async fn apply_socket_items(
        &self,
        _cursor: Option<i64>,
        _items: Vec<Json>,
    ) -> SocketItemsOutcome {
        SocketItemsOutcome::Skipped(SocketSkip::Ineligible)
    }
    /// Whether this vault has not finished a first sync on this device.
    async fn needs_first_sync(&self) -> Result<bool, SyncError>;
    /// The first sync, its progress told to `progress`, then passes to the feed head. Answers
    /// the last pass, with the rows every pass pushed; `None` while paused.
    async fn first_sync(
        &self,
        progress: Arc<dyn InitialSyncSink>,
    ) -> Result<Option<PassReport>, SyncError>;
    /// The vault's realtime socket: hints to `sink`, `on_connected` at each open, terminal
    /// closes latched in `latch`.
    fn realtime(
        &self,
        sink: Arc<dyn HintSink>,
        latch: Arc<TerminalLatch>,
        on_connected: Arc<dyn Fn() + Send + Sync>,
    ) -> Arc<dyn RealtimeSocket>;
    fn pause(&self);
    fn resume(&self);
    fn set_entitled(&self, entitled: bool);
    fn server_clock(&self) -> Option<ServerClock>;
    /// Whether a requested snapshot is due (chapter 07 §7.13.3).
    fn snapshots_due(&self, _now_ms: i64) -> bool {
        false
    }
    /// When the next snapshot push or held `429` cooldown resume becomes due, or `None` when idle.
    fn next_snapshot_due(&self, _now_ms: i64) -> Option<tokio::time::Instant> {
        None
    }
    /// Pushes the due snapshots, under the pass gate; run at the end of each pass.
    async fn push_due_snapshots(&self, _now_ms: i64) {}
    /// Shutdown: every pending snapshot, batch by batch until `deadline`.
    async fn final_snapshots(&self, _deadline: tokio::time::Instant) {}
}

#[async_trait::async_trait]
impl SyncPasses for SyncDriver {
    async fn run_pass(&self, trigger: PassTrigger) -> Option<PassReport> {
        SyncDriver::run_pass(self, trigger).await
    }
    async fn wake(&self, cursor: Option<i64>) -> Option<PassReport> {
        SyncDriver::wake(self, cursor).await
    }
    async fn apply_socket_items(
        &self,
        cursor: Option<i64>,
        items: Vec<Json>,
    ) -> SocketItemsOutcome {
        SyncDriver::apply_socket_items(self, cursor, items).await
    }
    async fn needs_first_sync(&self) -> Result<bool, SyncError> {
        SyncDriver::needs_first_sync(self).await
    }
    async fn first_sync(
        &self,
        progress: Arc<dyn InitialSyncSink>,
    ) -> Result<Option<PassReport>, SyncError> {
        Ok(SyncDriver::first_sync(self, progress)
            .await?
            .and_then(|outcome| last_with_every_push(outcome.passes)))
    }
    fn realtime(
        &self,
        sink: Arc<dyn HintSink>,
        latch: Arc<TerminalLatch>,
        on_connected: Arc<dyn Fn() + Send + Sync>,
    ) -> Arc<dyn RealtimeSocket> {
        let watch = PinWatch::new(self.transport());
        // §9.13: this driver applies socket items, so its socket opts in to them.
        let client = self
            .realtime_client(Arc::clone(&watch) as _, sink)
            .with_socket_items(self.socket_sync_types());
        Arc::new(CoreSocket::new(
            client,
            self.token_provider(),
            &watch,
            latch,
            on_connected,
        ))
    }
    fn pause(&self) {
        SyncDriver::pause(self);
    }
    fn resume(&self) {
        SyncDriver::resume(self);
    }
    fn set_entitled(&self, entitled: bool) {
        SyncDriver::set_entitled(self, entitled);
    }
    fn server_clock(&self) -> Option<ServerClock> {
        SyncDriver::server_clock(self)
    }
    fn snapshots_due(&self, now_ms: i64) -> bool {
        SyncDriver::snapshots_due(self, now_ms)
    }
    fn next_snapshot_due(&self, now_ms: i64) -> Option<tokio::time::Instant> {
        SyncDriver::next_snapshot_due(self, now_ms)
    }
    async fn push_due_snapshots(&self, now_ms: i64) {
        let round = SyncDriver::push_due_snapshots(self, now_ms).await;
        if round != Default::default() {
            tracing::debug!(?round, "snapshot round");
        }
    }
    async fn final_snapshots(&self, deadline: tokio::time::Instant) {
        let round = SyncDriver::final_snapshots(self, deadline).await;
        tracing::info!(?round, "final snapshot push");
    }
}

/// The first sync's last catch-up pass, with the rows and push time of all of them: Electron's
/// full sync pushes once and tells queue-cleared with every row it sent
/// (`full-sync-runner.ts:453`).
pub(super) fn last_with_every_push(passes: Vec<PassReport>) -> Option<PassReport> {
    let pushed_items = passes.iter().map(|pass| pass.pushed_items).sum();
    let push_ms = passes.iter().map(|pass| pass.push_ms).sum();
    passes.into_iter().last().map(|mut last| {
        last.pushed |= pushed_items > 0;
        last.pushed_items = pushed_items;
        last.push_ms = push_ms;
        last
    })
}

#[async_trait::async_trait]
pub trait SyncBackend: Send + Sync {
    /// The account side of the gate, read at each start attempt.
    async fn auth_facts(&self) -> AuthFacts;
    /// A driver for the open vault, which `observers` hear from its open on. Fails offline (it
    /// fetches the device directory) and on a vault bound to no server vault; the supervisor
    /// retries on the next trigger.
    async fn open(
        &self,
        observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Result<Arc<dyn SyncPasses>, SyncError>;
    /// The server refused the session's refresh token for good. Answered from the session's
    /// tokens, so a refused refresh during [`SyncBackend::open`] counts too.
    fn refresh_refused(&self) -> bool;
    /// The OS keychain is not answering now: the last call answered locked, or one is still
    /// waiting for it (`KeyringStore::health`).
    fn keychain_unavailable(&self) -> bool {
        false
    }
    /// The driver was dropped, or never kept: release sync's hold on the at-rest key.
    fn close(&self);
    /// What a first sync holds while it runs, which the note index reads (#5409).
    fn first_sync_running(&self) -> Option<FirstSyncRunning> {
        None
    }
}

/// Told the message of a vault key that failed to open.
pub type RaiseVaultRecovery = Arc<dyn Fn(&str) + Send + Sync>;

/// Whether the OS keychain is not answering now (`KeyringStore::health` is `Unavailable`).
pub type KeychainUnavailable = Arc<dyn Fn() -> bool + Send + Sync>;

/// The open vault's backend over the app's session and keychain.
pub struct VaultSyncBackend {
    vault: Arc<Vault>,
    session: Arc<AuthSession>,
    store: Arc<dyn SecureStore>,
    reachability: Arc<dyn Reachability>,
    seeds: Vec<Arc<dyn PassSeed>>,
    account: Arc<dyn Fn() -> (bool, bool) + Send + Sync>,
    /// Heard by every driver this backend opens, after the supervisor's own.
    observers: Vec<Arc<dyn ApplyObserver>>,
    /// The open vault's folder, where a pulled delete reads a note's file (#5343).
    vault_root: Option<PathBuf>,
    /// The bytes the app writes to that folder's files, which a pulled delete reads as taken.
    own_writes: Option<Arc<dyn OwnWrites>>,
    first_sync: Option<FirstSyncRunning>,
    body_flush: Option<Arc<NoteBodyFlush>>,
    /// Registered on the push coordinator of every driver this backend opens.
    pre_push_hooks: PrePushHooks,
    keys: Arc<AtRestKeys>,
    /// Sync's hold on the at-rest key while a driver is open.
    guard: Arc<Mutex<Option<AtRestKeyGuard>>>,
    /// Bumped by each close, under this lock: a key hold that a close overtook (the pass was
    /// aborted, its blocking acquire was not) is released at once.
    closes: Arc<Mutex<u64>>,
    /// The vault's attachment drivers: they hear every driver this backend opens, and run while
    /// it is open.
    attachments: Option<AttachmentSync>,
    /// Told the message of each open whose vault key failed (`AccountService::raise_vault_recovery_needed`).
    vault_recovery: Option<RaiseVaultRecovery>,
    keychain_unavailable: Option<KeychainUnavailable>,
}

impl VaultSyncBackend {
    /// `account` answers signed in and `sync.recoveryPhraseConfirmed != false`, from the account
    /// service.
    pub fn new(
        vault: Arc<Vault>,
        session: Arc<AuthSession>,
        store: Arc<dyn SecureStore>,
        reachability: Arc<dyn Reachability>,
        seeds: Vec<Arc<dyn PassSeed>>,
        account: Arc<dyn Fn() -> (bool, bool) + Send + Sync>,
        keys: Arc<AtRestKeys>,
    ) -> Self {
        Self {
            vault,
            session,
            store,
            reachability,
            seeds,
            account,
            observers: Vec::new(),
            vault_root: None,
            own_writes: None,
            first_sync: None,
            body_flush: None,
            pre_push_hooks: PrePushHooks::default(),
            keys,
            guard: Arc::default(),
            closes: Arc::default(),
            attachments: None,
            vault_recovery: None,
            keychain_unavailable: None,
        }
    }

    /// The keychain's health, which tells a 401 the locked keychain caused from an expired
    /// session (#3536).
    pub fn with_keychain_health(mut self, unavailable: KeychainUnavailable) -> Self {
        self.keychain_unavailable = Some(unavailable);
        self
    }

    /// Told the message of each open whose vault key failed, as `startSyncRuntime` raises vault
    /// recovery from it (`sync/runtime.ts:452-466`).
    pub fn with_vault_recovery(mut self, raise: RaiseVaultRecovery) -> Self {
        self.vault_recovery = Some(raise);
        self
    }

    pub fn with_attachments(mut self, attachments: AttachmentSync) -> Self {
        self.attachments = Some(attachments);
        self
    }

    /// The open vault's folder, for every driver this backend opens: a pulled delete over a body
    /// log that does not replay keeps the note's file text, as Electron does (#5343).
    pub fn with_vault_root(mut self, root: PathBuf) -> Self {
        self.vault_root = Some(root);
        self
    }

    /// The bytes the app writes to the open vault's files itself: a pulled delete keeps no copy
    /// of a file that holds them before its row names them (#5809 review, low 2).
    pub fn with_own_writes(mut self, own: Arc<dyn OwnWrites>) -> Self {
        self.own_writes = Some(own);
        self
    }

    /// Paces the body flush of every driver this backend opens (`sync::note_body_flush`).
    pub fn with_body_flush(mut self, flush: Arc<NoteBodyFlush>) -> Self {
        self.body_flush = Some(flush);
        self
    }

    /// The open vault's first-sync flag, held while a first sync runs (#5409).
    pub fn with_first_sync(mut self, running: FirstSyncRunning) -> Self {
        self.first_sync = Some(running);
        self
    }

    /// Runs `hook` before each push of an `item_type` record by every driver this backend opens
    /// (`canvas::holds`).
    pub fn with_pre_push_hook(mut self, item_type: &str, hook: Arc<dyn PrePushHook>) -> Self {
        self.pre_push_hooks.0.push((item_type.to_owned(), hook));
        self
    }

    /// Adds `observer` to every driver this backend opens (`sync::disk`).
    pub fn with_observer(mut self, observer: Arc<dyn ApplyObserver>) -> Self {
        self.observers.push(observer);
        self
    }
}

/// The account facts the gate reads, with the master key read from `store` (blocking). The key it
/// hands back is zeroed on drop.
pub fn read_auth_facts(
    signed_in: bool,
    recovery_confirmed: bool,
    store: &dyn SecureStore,
) -> AuthFacts {
    let key = store
        .get(SecureStoreKey::MasterKey)
        .map(|key| key.map(Zeroizing::new).is_some());
    AuthFacts {
        signed_in,
        key_verified: matches!(key, Ok(true)),
        recovery_confirmed,
        // Locked, denied or failed: the key may be there, the keychain did not answer.
        keychain_unavailable: key.is_err(),
    }
}

#[async_trait::async_trait]
impl SyncBackend for VaultSyncBackend {
    async fn auth_facts(&self) -> AuthFacts {
        let (signed_in, recovery_confirmed) = (self.account)();
        // The keychain can block on an access prompt: off the async workers.
        let store = Arc::clone(&self.store);
        tokio::task::spawn_blocking(move || {
            read_auth_facts(signed_in, recovery_confirmed, store.as_ref())
        })
        .await
        .unwrap_or(AuthFacts {
            signed_in,
            key_verified: false,
            recovery_confirmed,
            keychain_unavailable: false,
        })
    }

    async fn open(
        &self,
        mut observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Result<Arc<dyn SyncPasses>, SyncError> {
        if let Some(attachments) = &self.attachments {
            observers.push(attachments.observer());
        }
        let vault = Arc::clone(&self.vault);
        let keys = Arc::clone(&self.keys);
        let held = Arc::clone(&self.guard);
        let closes = Arc::clone(&self.closes);
        let generation = *crate::session::lock(&self.closes);
        // The at-rest key is the vault key, installed only while the master key is readable. The
        // session's owner keeps it installed while the agent holds it too.
        let keyed = tokio::task::spawn_blocking(move || -> Result<(), SyncError> {
            let guard = keys.acquire(&vault)?;
            let closed = crate::session::lock(&closes);
            if *closed != generation {
                return Err(SyncError::Locked);
            }
            *crate::session::lock(&held) = Some(guard);
            drop(closed);
            Ok(())
        })
        .await
        .map_err(|error| SyncError::Storage {
            source: memry_core::api::errors::StorageError::Failed {
                what: format!("the at-rest key task failed: {error}"),
            },
        })?;
        if let (Err(error), Some(raise)) = (&keyed, &self.vault_recovery) {
            raise(&error.to_string());
        }
        keyed?;
        let driver = self
            .vault
            .sync_driver(
                Arc::clone(&self.session),
                Arc::clone(&self.reachability),
                DriverConfig {
                    vault_root: self.vault_root.clone(),
                    own_writes: self.own_writes.clone(),
                    crdt_flush: self
                        .body_flush
                        .clone()
                        .map(|flush| flush as Arc<dyn CrdtFlushPacing>),
                    pre_push_hooks: self.pre_push_hooks.clone(),
                    ..DriverConfig::desktop()
                },
                self.seeds.clone(),
                observers
                    .into_iter()
                    .chain(self.observers.iter().cloned())
                    .collect(),
            )
            .await
            .inspect_err(|_| self.close())?;
        let Some(attachments) = &self.attachments else {
            return Ok(Arc::new(driver));
        };
        // Sync runs without them: a transfer that cannot be built is logged, never fatal.
        match driver.attachment_transfer(&self.session, sanitize_filename) {
            Ok(transfer) => match self.session.local_device_id() {
                Ok(device_id) => {
                    // The Inbox pass reads and lands capture files under the vault folder (#4188),
                    // over the bound server vault as the driver (#7246).
                    let inbox = self.vault_root.clone().and_then(|root| {
                        match self
                            .vault
                            .bound_sync(Arc::clone(&self.session), Declaration::desktop())
                        {
                            Ok(sync) => Some(sync.with_vault_root(root)),
                            Err(error) => {
                                tracing::warn!(%error, "inbox attachments: not started");
                                None
                            }
                        }
                    });
                    attachments.start(transfer, &device_id, Arc::clone(&self.session), inbox);
                }
                Err(error) => attachments.not_started(&format!("no device id: {error}")),
            },
            Err(error) => attachments.not_started(&error),
        }
        Ok(Arc::new(Tracked {
            driver,
            attachments: attachments.clone(),
        }))
    }

    fn refresh_refused(&self) -> bool {
        self.session.refresh_refused()
    }

    fn keychain_unavailable(&self) -> bool {
        self.keychain_unavailable
            .as_ref()
            .is_some_and(|unavailable| unavailable())
    }

    fn first_sync_running(&self) -> Option<FirstSyncRunning> {
        self.first_sync.clone()
    }

    fn close(&self) {
        if let Some(attachments) = &self.attachments {
            attachments.stop();
        }
        let mut closes = crate::session::lock(&self.closes);
        *closes += 1;
        let guard = crate::session::lock(&self.guard).take();
        drop(closes);
        drop(guard);
    }
}

/// The driver, telling the attachment drivers every pass's result and every pause: the release
/// trusts the local view only while caught up with the server (`isCaughtUpWithServer`).
struct Tracked {
    driver: SyncDriver,
    attachments: AttachmentSync,
}

impl Tracked {
    fn heard(&self, pass: Option<PassReport>) -> Option<PassReport> {
        self.attachments.heard(pass.as_ref());
        pass
    }
}

#[async_trait::async_trait]
impl SyncPasses for Tracked {
    async fn run_pass(&self, trigger: PassTrigger) -> Option<PassReport> {
        let pass = SyncPasses::run_pass(&self.driver, trigger).await;
        // A body flush pulled nothing: it neither catches the attachments up nor holds them back.
        if trigger == PassTrigger::BodyFlush {
            return pass;
        }
        self.heard(pass)
    }
    async fn wake(&self, cursor: Option<i64>) -> Option<PassReport> {
        self.heard(SyncPasses::wake(&self.driver, cursor).await)
    }
    async fn apply_socket_items(
        &self,
        cursor: Option<i64>,
        items: Vec<Json>,
    ) -> SocketItemsOutcome {
        SyncPasses::apply_socket_items(&self.driver, cursor, items).await
    }
    async fn needs_first_sync(&self) -> Result<bool, SyncError> {
        SyncPasses::needs_first_sync(&self.driver).await
    }
    async fn first_sync(
        &self,
        progress: Arc<dyn InitialSyncSink>,
    ) -> Result<Option<PassReport>, SyncError> {
        let pass = SyncPasses::first_sync(&self.driver, progress).await;
        // A failed first sync is a pass that did not catch up.
        self.attachments
            .heard(pass.as_ref().ok().and_then(Option::as_ref));
        pass
    }
    fn realtime(
        &self,
        sink: Arc<dyn HintSink>,
        latch: Arc<TerminalLatch>,
        on_connected: Arc<dyn Fn() + Send + Sync>,
    ) -> Arc<dyn RealtimeSocket> {
        SyncPasses::realtime(&self.driver, sink, latch, on_connected)
    }
    fn pause(&self) {
        self.attachments.set_paused(true);
        SyncPasses::pause(&self.driver);
    }
    fn resume(&self) {
        self.attachments.set_paused(false);
        SyncPasses::resume(&self.driver);
    }
    fn set_entitled(&self, entitled: bool) {
        SyncPasses::set_entitled(&self.driver, entitled);
    }
    fn server_clock(&self) -> Option<ServerClock> {
        SyncPasses::server_clock(&self.driver)
    }
    fn snapshots_due(&self, now_ms: i64) -> bool {
        SyncPasses::snapshots_due(&self.driver, now_ms)
    }
    fn next_snapshot_due(&self, now_ms: i64) -> Option<tokio::time::Instant> {
        SyncPasses::next_snapshot_due(&self.driver, now_ms)
    }
    async fn push_due_snapshots(&self, now_ms: i64) {
        SyncPasses::push_due_snapshots(&self.driver, now_ms).await;
    }
    async fn final_snapshots(&self, deadline: tokio::time::Instant) {
        SyncPasses::final_snapshots(&self.driver, deadline).await;
    }
}
