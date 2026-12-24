//! The sync socket's `calendar_changes_available` frame (`engine.ts:1122` `calendarSyncOneSource`)
//! over a real session, a real supervisor's frame sink and the registered Google runner: the
//! frame asks the runner for a pass, a burst during one coalesces into one more, and with no
//! Google account connected here no request reaches Google.

use memry_core::api::errors::SyncError;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::sync::driver::ApplyObserver;
use memry_core::sync::socket::{HintSink, parse_frame};
use memry_desktop::sync::backend::{SyncBackend, SyncPasses};
use memry_desktop::sync::gate::{AuthFacts, SyncStartGate, VaultBinding};
use memry_desktop::sync::signals::AuthSignals;
use memry_desktop::sync::supervisor::{SupervisorParts, SyncSupervisor};

use super::*;

const HINT: &[u8] =
    br#"{"type":"calendar_changes_available","payload":{"sourceId":"google:me@example.com"}}"#;

struct NeverOpens;

#[async_trait::async_trait]
impl SyncBackend for NeverOpens {
    async fn auth_facts(&self) -> AuthFacts {
        AuthFacts {
            signed_in: true,
            key_verified: true,
            recovery_confirmed: true,
            keychain_unavailable: false,
        }
    }
    async fn open(
        &self,
        _observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Result<Arc<dyn SyncPasses>, SyncError> {
        Err(SyncError::Locked)
    }
    fn refresh_refused(&self) -> bool {
        false
    }
    fn close(&self) {}
}

struct Online;

impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

/// The open vault's supervisor, built by the session, and the sink its socket feeds frames to.
async fn socket(rig: &Rig) -> Arc<dyn HintSink> {
    let (session, handle) = (rig.session.clone(), tokio::runtime::Handle::current());
    tokio::task::spawn_blocking(move || {
        let sink = Arc::new(Mutex::new(None));
        let slot = sink.clone();
        session.attach_sync(Arc::new(move |open: &OpenVault, signals: &AuthSignals| {
            let gate = Arc::new(SyncStartGate::default());
            gate.set_binding(VaultBinding::Bound);
            let supervisor = SyncSupervisor::start(
                &handle,
                SupervisorParts {
                    backend: Arc::new(NeverOpens),
                    gate,
                    reachability: Arc::new(Online),
                    power: None,
                    keychain_recovered: None,
                    db: open.vault.db_handle(),
                    telemetry: None,
                    signals: signals.clone(),
                    on_status: Arc::new(|_| {}),
                    on_event: Arc::new(|_| {}),
                },
            );
            *slot.lock().unwrap() = Some(supervisor.hint_sink());
            Some(supervisor)
        }));
        let sink = sink.lock().unwrap().take();
        sink.expect("the session built a supervisor for the open vault")
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_calendar_hint_pulls_and_a_burst_during_that_pull_pulls_once_more() {
    let rig = Rig::new().await;
    let open = rig.connected().await;
    let runner = idle_runner(&rig, &open).await;
    let socket = socket(&rig).await;
    let before = rig.fake.seen(PRIMARY).len();
    let (arrived_tx, arrived) = mpsc::channel::<()>();
    let (release, released) = mpsc::channel::<()>();
    let (arrived_tx, released) = (Mutex::new(arrived_tx), Mutex::new(released));
    rig.hook(move |path| {
        if path == PRIMARY {
            arrived_tx.lock().unwrap().send(()).unwrap();
            released.lock().unwrap().recv().unwrap();
        }
    });

    socket.hint(parse_frame(HINT).unwrap());
    tokio::task::spawn_blocking(move || arrived.recv_timeout(Duration::from_secs(10)))
        .await
        .unwrap()
        .expect("the hint started a pull");
    for _ in 0..9 {
        socket.hint(parse_frame(HINT).unwrap());
    }
    *rig.hooks.lock().unwrap() = None;
    release.send(()).unwrap();

    eventually(|| rig.fake.seen(PRIMARY).len() == before + 2 && runner.is_idle()).await;
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        rig.fake.seen(PRIMARY).len(),
        before + 2,
        "the hinted pull and one more for the burst during it"
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn without_google_connected_here_a_calendar_hint_pulls_nothing() {
    let rig = Rig::new().await;
    let open = rig.open("vault").await;
    let runner = rig.runner(Duration::from_secs(3600));
    runner.register();
    runner.start(&open);
    eventually(|| !runner.is_running()).await;
    let socket = socket(&rig).await;

    for _ in 0..3 {
        socket.hint(parse_frame(HINT).unwrap());
    }
    tokio::time::sleep(Duration::from_millis(300)).await;

    assert_eq!(runner.pull_soon(), Triggered::NotPolling);
    assert!(rig.fake.harness.seen().is_empty(), "no request to Google");
}
