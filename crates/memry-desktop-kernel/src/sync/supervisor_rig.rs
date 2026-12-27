//! The supervisor's test rig: a fake driver, socket and backend over a real `data.db`, run on a
//! paused tokio clock.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::errors::{ApiError, SyncError, TransportError};
use memry_core::protocol::http::{ClientIdentity, TokenProvider};
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::{Db, open_data};
use memry_core::sync::driver::progress::{InitialSyncPhase, InitialSyncProgress, InitialSyncSink};
use memry_core::sync::engine::PassReport;
use memry_core::sync::policy::ServerClock;
use memry_core::sync::pull::PullReport;
use memry_core::sync::socket::{HintSink, RealtimeClient};
use memry_core::sync::socket_run::TerminalLatch;
use memry_core::sync::state::{PassTrigger, SyncState};
use tokio::sync::broadcast;
use tokio::time::{Instant, sleep};

use super::super::backend::{SyncBackend, SyncPasses};
use super::super::events::SyncEvent;
use super::super::first_sync_running::FirstSyncRunning;
use super::super::gate::{AuthFacts, Entitlement, SyncStartGate, VaultBinding};
use super::super::realtime::{CoreSocket, PinWatch, RealtimeSocket, SocketEnd};
use super::super::signals::AuthSignals;
use super::super::status::SyncStatus;
use super::{SupervisorParts, SyncSupervisor};
pub use crate::session::lock;

/// One pass takes this long on the fake, so a request can land while it runs.
pub const PASS: Duration = Duration::from_millis(50);
/// How long each pass reports its push took: less than the whole pass.
pub const PASS_PUSH: Duration = Duration::from_millis(7);

/// Optional factory replacing `FakeSocket` in [`SyncPasses::realtime`].
pub type RealtimeFactory = Arc<
    dyn Fn(
            Arc<dyn HintSink>,
            Arc<TerminalLatch>,
            Arc<dyn Fn() + Send + Sync>,
        ) -> Arc<dyn RealtimeSocket>
        + Send
        + Sync,
>;

#[derive(Default)]
pub struct FakeDriver {
    pub passes: Mutex<Vec<PassTrigger>>,
    /// When each pass started.
    pub starts: Mutex<Vec<Instant>>,
    pub paused: AtomicBool,
    pub entitled: Mutex<Option<bool>>,
    /// Errors the next passes fail with, in order.
    pub errors: Mutex<Vec<SyncError>>,
    /// The last reading, kept across passes as `PolicyTier` keeps it.
    pub clock: Mutex<Option<ServerClock>>,
    /// A pass reads the server clock this far behind the local one, as a status poll does.
    pub skew_ms: Mutex<Option<i64>>,
    /// Passes end `Refused` with no error, as a non-envelope pull body does.
    pub refuse: AtomicBool,
    /// Passes end `Unentitled`, as a reactive `402` demotion does.
    pub unentitled: AtomicBool,
    /// The next pass panics.
    pub panic_next: AtomicBool,
    /// Passes stop at the page cap with more on the server.
    pub has_more: AtomicBool,
    /// Sockets end at once with this; `None` holds them quietly until stopped.
    pub socket_end: Mutex<Option<SocketEnd>>,
    /// Custom realtime socket factory; `None` keeps `FakeSocket`.
    pub realtime_factory: Mutex<Option<RealtimeFactory>>,
    /// Sockets opened.
    pub sockets: AtomicUsize,
    /// Sockets running now, and stops asked of them.
    pub live: Arc<AtomicUsize>,
    pub socket_stops: Arc<AtomicUsize>,
    /// Passes that ran to their end, not aborted.
    pub finished: AtomicUsize,
    /// Each pass waits here before it pushes, when set.
    pub hold: Mutex<Option<Arc<tokio::sync::Notify>>>,
    /// Rows each pass reports pushed.
    pub pushed_items: AtomicUsize,
    pub observers: Mutex<Vec<Arc<dyn memry_core::sync::driver::ApplyObserver>>>,
    /// A snapshot is due until a pass pushes it, or scheduled at `snapshot_due_at`.
    pub snapshot_due: AtomicBool,
    pub snapshot_due_at: Mutex<Option<Instant>>,
    pub snapshot_checks: AtomicUsize,
    pub snapshot_rounds: AtomicUsize,
    pub final_rounds: AtomicUsize,
    /// The vault has not finished a first sync: the next pass is one.
    pub fresh: AtomicBool,
    pub first_syncs: AtomicUsize,
    pub first_sync_error: Mutex<Option<SyncError>>,
    pub first_sync_keeps_failing: AtomicBool,
    pub bodies_left: AtomicUsize,
    pub first_sync_running: FirstSyncRunning,
    pub held_in_first_sync: Mutex<Vec<bool>>,
}

impl FakeDriver {
    pub fn passes(&self) -> usize {
        lock(&self.passes).len()
    }

    /// Mounts a real [`CoreSocket`] + [`PinWatch`] + [`RealtimeClient`] over `transport`.
    pub fn mount_core_socket(&self, transport: Arc<impl Transport + 'static>) {
        let transport: Arc<dyn Transport> = transport;
        *lock(&self.realtime_factory) = Some(Arc::new(move |sink, latch, on_connected| {
            let watch = PinWatch::new(Arc::clone(&transport));
            let tokens: Arc<dyn TokenProvider> = Arc::new(StaticTokens);
            let client = RealtimeClient::new(
                Arc::clone(&watch) as Arc<dyn Transport>,
                "https://sync.example",
                ClientIdentity::new("desktop", "1.2.3").unwrap(),
                Arc::clone(&tokens),
                sink,
            );
            Arc::new(CoreSocket::new(client, tokens, &watch, latch, on_connected))
        }));
    }

    async fn until_paused(&self) {
        while !self.paused.load(Ordering::SeqCst) {
            sleep(Duration::from_millis(1)).await;
        }
    }
}

/// What a pass the pause cut reports: its request answered `Cancelled`.
fn cut_report(trigger: PassTrigger) -> PassReport {
    PassReport {
        trigger,
        transitions: vec![SyncState::Pulling, SyncState::Failed],
        final_state: SyncState::Failed,
        pull: PullReport::default(),
        parked: false,
        pushed: false,
        pushed_items: 0,
        push_ms: 0,
        pull_error: Some(SyncError::from(ApiError::Transport {
            source: TransportError::Cancelled,
        })),
        push_error: None,
        bodies_left: false,
    }
}

#[async_trait::async_trait]
impl SyncPasses for FakeDriver {
    async fn run_pass(&self, trigger: PassTrigger) -> Option<PassReport> {
        if self.paused.load(Ordering::SeqCst) {
            return None;
        }
        lock(&self.passes).push(trigger);
        lock(&self.starts).push(Instant::now());
        assert!(
            !self.panic_next.swap(false, Ordering::SeqCst),
            "the fake pass panics"
        );
        if let Some(skew) = *lock(&self.skew_ms) {
            let local_ms = super::super::run_loop::now_ms();
            *lock(&self.clock) = Some(ServerClock {
                server_ms: local_ms - skew,
                local_ms,
            });
        }
        let hold = lock(&self.hold).clone();
        if let Some(hold) = hold {
            // A pause cuts the held pass as the driver's cancelled requests do: it ends at
            // once, pushes nothing, and runs to its end.
            let cut = tokio::select! {
                () = hold.notified() => false,
                () = self.until_paused() => true,
            };
            if cut {
                self.finished.fetch_add(1, Ordering::SeqCst);
                return Some(cut_report(trigger));
            }
        }
        tokio::time::sleep(PASS).await;
        let error = {
            let mut errors = lock(&self.errors);
            (!errors.is_empty()).then(|| errors.remove(0))
        };
        self.finished.fetch_add(1, Ordering::SeqCst);
        let failed = error.is_some();
        Some(PassReport {
            trigger,
            transitions: vec![SyncState::Pulling, SyncState::Applying, SyncState::Idle],
            final_state: if self.unentitled.load(Ordering::SeqCst) {
                SyncState::Unentitled
            } else if failed {
                SyncState::Failed
            } else if self.refuse.load(Ordering::SeqCst) {
                SyncState::Refused
            } else {
                SyncState::Idle
            },
            pull: PullReport {
                has_more: self.has_more.load(Ordering::SeqCst),
                ..PullReport::default()
            },
            parked: false,
            pushed: self.pushed_items.load(Ordering::SeqCst) > 0,
            pushed_items: self.pushed_items.load(Ordering::SeqCst),
            push_ms: PASS_PUSH.as_millis() as u64,
            pull_error: error,
            push_error: None,
            bodies_left: self
                .bodies_left
                .fetch_update(Ordering::SeqCst, Ordering::SeqCst, |left| {
                    left.checked_sub(1)
                })
                .is_ok(),
        })
    }
    async fn needs_first_sync(&self) -> Result<bool, SyncError> {
        Ok(self.fresh.load(Ordering::SeqCst))
    }
    /// One page of notes, then a pass to the head, then `complete`; as the driver, `None`
    /// while paused.
    async fn first_sync(
        &self,
        progress: Arc<dyn InitialSyncSink>,
    ) -> Result<Option<PassReport>, SyncError> {
        if self.paused.load(Ordering::SeqCst) {
            return Ok(None);
        }
        self.first_syncs.fetch_add(1, Ordering::SeqCst);
        lock(&self.held_in_first_sync).push(self.first_sync_running.is_running());
        progress.progress(InitialSyncProgress {
            phase: InitialSyncPhase::Notes,
            processed_items: 1,
            total_items: 2,
        });
        let error = if self.first_sync_keeps_failing.load(Ordering::SeqCst) {
            lock(&self.first_sync_error).clone()
        } else {
            lock(&self.first_sync_error).take()
        };
        if let Some(error) = error {
            return Err(error);
        }
        self.fresh.store(false, Ordering::SeqCst);
        let report = self.run_pass(PassTrigger::Explicit).await;
        progress.progress(InitialSyncProgress {
            phase: InitialSyncPhase::Complete,
            processed_items: 0,
            total_items: 0,
        });
        Ok(report)
    }
    fn snapshots_due(&self, _now_ms: i64) -> bool {
        self.snapshot_checks.fetch_add(1, Ordering::SeqCst);
        self.snapshot_due.load(Ordering::SeqCst)
            || lock(&self.snapshot_due_at).is_some_and(|at| at <= Instant::now())
    }
    fn next_snapshot_due(&self, _now_ms: i64) -> Option<Instant> {
        if self.snapshot_due.load(Ordering::SeqCst) {
            return Some(Instant::now());
        }
        *lock(&self.snapshot_due_at)
    }
    async fn push_due_snapshots(&self, _now_ms: i64) {
        let was_due = self.snapshot_due.swap(false, Ordering::SeqCst);
        let was_scheduled = {
            let mut slot = lock(&self.snapshot_due_at);
            slot.take_if(|at| *at <= Instant::now()).is_some()
        };
        if was_due || was_scheduled {
            self.snapshot_rounds.fetch_add(1, Ordering::SeqCst);
        }
    }
    async fn final_snapshots(&self, _deadline: tokio::time::Instant) {
        self.final_rounds.fetch_add(1, Ordering::SeqCst);
    }
    async fn wake(&self, _cursor: Option<i64>) -> Option<PassReport> {
        self.run_pass(PassTrigger::SocketHint).await
    }
    fn realtime(
        &self,
        sink: Arc<dyn HintSink>,
        latch: Arc<TerminalLatch>,
        on_connected: Arc<dyn Fn() + Send + Sync>,
    ) -> Arc<dyn RealtimeSocket> {
        self.sockets.fetch_add(1, Ordering::SeqCst);
        if let Some(factory) = lock(&self.realtime_factory).clone() {
            return factory(sink, latch, on_connected);
        }
        Arc::new(FakeSocket {
            end: *lock(&self.socket_end),
            stopped: tokio::sync::Notify::new(),
            live: Arc::clone(&self.live),
            stops: Arc::clone(&self.socket_stops),
        })
    }
    fn pause(&self) {
        self.paused.store(true, Ordering::SeqCst);
    }
    fn resume(&self) {
        self.paused.store(false, Ordering::SeqCst);
    }
    fn set_entitled(&self, entitled: bool) {
        *lock(&self.entitled) = Some(entitled);
        if entitled {
            self.unentitled.store(false, Ordering::SeqCst);
        }
    }
    fn server_clock(&self) -> Option<ServerClock> {
        *lock(&self.clock)
    }
}

/// A socket that ends at once with `end`, or never connects and ends only when stopped.
struct FakeSocket {
    end: Option<SocketEnd>,
    stopped: tokio::sync::Notify,
    live: Arc<AtomicUsize>,
    stops: Arc<AtomicUsize>,
}

#[async_trait::async_trait]
impl RealtimeSocket for FakeSocket {
    async fn run(&self) -> SocketEnd {
        if let Some(end) = self.end {
            return end;
        }
        self.live.fetch_add(1, Ordering::SeqCst);
        self.stopped.notified().await;
        // Closing takes a moment, as a real socket's close does.
        sleep(Duration::from_millis(1)).await;
        self.live.fetch_sub(1, Ordering::SeqCst);
        SocketEnd::Stopped
    }
    fn stop(&self) {
        self.stops.fetch_add(1, Ordering::SeqCst);
        self.stopped.notify_one();
    }
}

pub struct FakeBackend {
    pub driver: Arc<FakeDriver>,
    pub signed_in: AtomicBool,
    /// The gate read waits while set, as a keychain access prompt nobody has answered yet.
    pub stall_facts: AtomicBool,
    /// The keychain does not answer the master-key read.
    pub keychain_locked: AtomicBool,
    /// `KeyringStore::health` says the keychain is not answering.
    pub keychain_outage: AtomicBool,
    /// When each gate read ran.
    pub fact_reads: Mutex<Vec<Instant>>,
    /// `open` fails, as it does offline or on an unbound vault: with `open_error`, else `Locked`.
    pub fail_open: AtomicBool,
    pub open_error: Mutex<Option<SyncError>>,
    /// The session's token manager says the server refused the refresh token for good.
    pub refresh_refused: AtomicBool,
    pub opens: Mutex<Vec<Instant>>,
    pub closes: AtomicUsize,
}

impl FakeBackend {
    pub fn opens(&self) -> usize {
        lock(&self.opens).len()
    }
}

#[async_trait::async_trait]
impl SyncBackend for FakeBackend {
    async fn auth_facts(&self) -> AuthFacts {
        lock(&self.fact_reads).push(Instant::now());
        while self.stall_facts.load(Ordering::SeqCst) {
            sleep(Duration::from_millis(1)).await;
        }
        let locked = self.keychain_locked.load(Ordering::SeqCst);
        AuthFacts {
            signed_in: self.signed_in.load(Ordering::SeqCst),
            key_verified: !locked,
            recovery_confirmed: true,
            keychain_unavailable: locked,
        }
    }
    async fn open(
        &self,
        observers: Vec<Arc<dyn memry_core::sync::driver::ApplyObserver>>,
    ) -> Result<Arc<dyn SyncPasses>, SyncError> {
        lock(&self.opens).push(Instant::now());
        if self.fail_open.load(Ordering::SeqCst) {
            return Err(lock(&self.open_error).clone().unwrap_or(SyncError::Locked));
        }
        // A new `SyncDriver` starts unpaused, with only the observers it opened with.
        self.driver.paused.store(false, Ordering::SeqCst);
        *lock(&self.driver.observers) = observers;
        Ok(Arc::clone(&self.driver) as Arc<dyn SyncPasses>)
    }
    fn refresh_refused(&self) -> bool {
        self.refresh_refused.load(Ordering::SeqCst)
    }
    fn keychain_unavailable(&self) -> bool {
        self.keychain_outage.load(Ordering::SeqCst)
    }
    fn close(&self) {
        self.closes.fetch_add(1, Ordering::SeqCst);
    }
    fn first_sync_running(&self) -> Option<FirstSyncRunning> {
        Some(self.driver.first_sync_running.clone())
    }
}

#[derive(Default)]
pub struct Net {
    observers: Mutex<Vec<Arc<dyn ReachabilityObserver>>>,
    offline: AtomicBool,
}

impl Net {
    pub fn set(&self, reachable: Reachable) {
        self.offline
            .store(reachable == Reachable::Offline, Ordering::SeqCst);
        for observer in lock(&self.observers).iter() {
            observer.on_change(reachable);
        }
    }
}

impl Reachability for Net {
    fn current(&self) -> Reachable {
        if self.offline.load(Ordering::SeqCst) {
            Reachable::Offline
        } else {
            Reachable::Wifi
        }
    }
    fn observe(&self, observer: Arc<dyn ReachabilityObserver>) {
        lock(&self.observers).push(observer);
    }
}

pub struct Rig {
    _dir: tempfile::TempDir,
    pub db: Db,
    pub backend: Arc<FakeBackend>,
    pub gate: Arc<SyncStartGate>,
    pub net: Arc<Net>,
    /// `KeyringStore::subscribe_recovered`'s stand-in.
    pub recovered: broadcast::Sender<()>,
    pub events: Arc<Mutex<Vec<(Instant, SyncStatus)>>>,
    /// Every [`SyncEvent`] besides the status.
    pub sync_events: Arc<Mutex<Vec<SyncEvent>>>,
    pub telemetry: Option<Arc<crate::telemetry::Service>>,
    /// The session's account signals, shared by every supervisor the rig starts.
    pub signals: AuthSignals,
}

#[allow(clippy::new_without_default)] // A test fixture: `new()` is its one constructor.
impl Rig {
    pub fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let db = open_data(&dir.path().join("data.db")).unwrap();
        let gate = Arc::new(SyncStartGate::default());
        gate.set_binding(VaultBinding::Bound);
        gate.set_entitlement(Entitlement::Entitled);
        Self {
            _dir: dir,
            db,
            backend: Arc::new(FakeBackend {
                driver: Arc::default(),
                signed_in: AtomicBool::new(true),
                stall_facts: AtomicBool::new(false),
                keychain_locked: AtomicBool::new(false),
                keychain_outage: AtomicBool::new(false),
                fact_reads: Mutex::default(),
                fail_open: AtomicBool::new(false),
                open_error: Mutex::default(),
                refresh_refused: AtomicBool::new(false),
                opens: Mutex::default(),
                closes: AtomicUsize::new(0),
            }),
            gate,
            net: Arc::default(),
            recovered: broadcast::Sender::new(4),
            events: Arc::default(),
            sync_events: Arc::default(),
            telemetry: None,
            signals: AuthSignals::new(),
        }
    }

    pub async fn start(&self) -> SyncSupervisor {
        let events = Arc::clone(&self.events);
        let sync_events = Arc::clone(&self.sync_events);
        let supervisor = SyncSupervisor::start(
            &tokio::runtime::Handle::current(),
            SupervisorParts {
                backend: Arc::clone(&self.backend) as Arc<dyn SyncBackend>,
                gate: Arc::clone(&self.gate),
                reachability: Arc::clone(&self.net) as Arc<dyn Reachability>,
                power: None,
                keychain_recovered: Some(self.recovered.subscribe()),
                db: self.db.clone(),
                telemetry: self.telemetry.clone(),
                signals: self.signals.clone(),
                on_status: Arc::new(move |status| {
                    lock(&events).push((Instant::now(), status.clone()));
                }),
                on_event: Arc::new(move |event| lock(&sync_events).push(event.clone())),
            },
        );
        settle().await;
        supervisor
    }

    pub fn passes(&self) -> usize {
        self.backend.driver.passes()
    }

    pub fn closes(&self) -> usize {
        self.backend.closes.load(Ordering::SeqCst)
    }
}

/// Scripted `Transport` for real [`CoreSocket`] tests inside [`SyncSupervisor`].
#[derive(Default)]
pub struct ScriptedSocketTransport {
    errors: Mutex<VecDeque<TransportError>>,
    listeners: Mutex<Vec<Arc<dyn SocketListener>>>,
    closes: Arc<AtomicUsize>,
}

impl ScriptedSocketTransport {
    pub fn with_errors(errors: impl IntoIterator<Item = TransportError>) -> Arc<Self> {
        Arc::new(Self {
            errors: Mutex::new(errors.into_iter().collect()),
            ..Self::default()
        })
    }
    pub fn opens(&self) -> usize {
        lock(&self.listeners).len()
    }
    pub fn latest(&self) -> Arc<dyn SocketListener> {
        lock(&self.listeners).last().cloned().expect("socket")
    }
    pub fn closes(&self) -> usize {
        self.closes.load(Ordering::SeqCst)
    }
}

#[async_trait::async_trait]
impl Transport for ScriptedSocketTransport {
    async fn send(&self, _request: HttpRequest) -> Result<HttpResponse, TransportError> {
        unreachable!("socket transport handles no HTTP requests")
    }
    fn open_socket(
        &self,
        _request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        lock(&self.listeners).push(Arc::clone(&listener));
        if let Some(error) = lock(&self.errors).pop_front() {
            tokio::spawn(async move { listener.on_error(error) });
        }
        Ok(Arc::new(ScriptedHandle(Arc::clone(&self.closes))))
    }
}

struct ScriptedHandle(Arc<AtomicUsize>);

impl SocketHandle for ScriptedHandle {
    fn send(&self, _payload: Vec<u8>) -> Result<(), TransportError> {
        Ok(())
    }
    fn close(&self) {
        self.0.fetch_add(1, Ordering::SeqCst);
    }
}

struct StaticTokens;

#[async_trait::async_trait]
impl TokenProvider for StaticTokens {
    async fn access_token(&self) -> Option<String> {
        Some("token".to_owned())
    }
    async fn refresh(&self, stale: &str) -> Result<String, ApiError> {
        Ok(stale.to_owned())
    }
}

/// Lets the loop and a pass run to completion on a paused clock.
pub async fn settle() {
    for _ in 0..4 {
        sleep(PASS).await;
    }
}
