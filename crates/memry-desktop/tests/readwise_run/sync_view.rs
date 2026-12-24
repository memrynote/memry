//! The pull gate's view of the session's sync (`readwise::sync_view`) over a real session and a
//! real supervisor whose driver never opens.
//!
//! | Test                                                                 | Electron                   |
//! | -------------------------------------------------------------------- | -------------------------- |
//! | the settings outbox reads from a run thread; no supervisor is queued | `pull-gate.ts` `readPullEnv` |
//! | signed out with no supervisor is decided and pulls with no claim     | `session-teardown.ts:59`, `pull-gate.ts:52-54` |
//! | signed in, the open sandbox is decided and a run pulls with no claim | `vault/index.ts:945-946`, `pull-gate.ts:52-54` |

use memry_core::api::errors::SyncError;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::sync::driver::ApplyObserver;
use memry_desktop::readwise::claim::Claim;
use memry_desktop::readwise::claim::write_claim;
use memry_desktop::readwise::pull_gate::{Authority, PullGate, SyncView, authority};
use memry_desktop::readwise::run_types::RunGate;
use memry_desktop::readwise::sync_view::SessionSyncView;
use memry_desktop::readwise::token::ReadwiseToken;
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_desktop::session::{OpenVault, SupervisorFactory};
use memry_desktop::sync::backend::{SyncBackend, SyncPasses};
use memry_desktop::sync::gate::{AuthFacts, SyncStartGate, VaultBinding};
use memry_desktop::sync::signals::AuthSignals;
use memry_desktop::sync::supervisor::{SupervisorParts, SyncSupervisor};

use super::claim::{TOKEN, vault_files};
use super::gate::{keychain_with_token, settings, two_books};
use super::*;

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

fn supervisor_factory(
    runtime: &tokio::runtime::Handle,
    binding: VaultBinding,
) -> SupervisorFactory {
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(binding);
    let handle = runtime.clone();
    Arc::new(move |open: &OpenVault, signals: &AuthSignals| {
        Some(SyncSupervisor::start(
            &handle,
            SupervisorParts {
                backend: Arc::new(NeverOpens),
                gate: Arc::clone(&gate),
                reachability: Arc::new(Online),
                power: None,
                keychain_recovered: None,
                db: open.vault.db_handle(),
                telemetry: None,
                signals: signals.clone(),
                on_status: Arc::new(|_| {}),
                on_event: Arc::new(|_| {}),
            },
        ))
    })
}

fn view(v: &Vault, signed_in: bool) -> SessionSyncView {
    let none = || None;
    SessionSyncView::new(
        v.e.session.clone(),
        NoteIndex::new(v.e.tier.clone(), |_| {}, |_| {}, |_| {}),
        v.library.runtime.clone(),
        Arc::new(none),
        Arc::new(none),
        Arc::new(move || signed_in),
    )
}

/// `settings_queued` blocks on the supervisor's outbox read from the run's own thread, as a run
/// calls it; with no supervisor the claim is not known to be delivered.
#[test]
fn the_settings_outbox_reads_from_a_run_thread_and_no_supervisor_reads_as_queued() {
    let v = vault(&[], two_books());
    let session = v.e.session.clone();
    let view = view(&v, true);
    assert!(view.settings_queued(), "no supervisor: not known delivered");

    session.attach_sync(supervisor_factory(&v.library.runtime, VaultBinding::Bound));
    assert!(session.sync_supervisor().is_some());
    assert!(!view.settings_queued(), "an empty outbox");

    write_claim(&settings(&v), "dev-a", Some("Desk Mac")).unwrap();
    assert!(view.settings_queued(), "the claim waits in the outbox");
    session.detach_sync();
}

/// Signed out there is no supervisor. Electron's sign-out calls `markSyncIneligible`, so the
/// install is decided, does not sync, and Readwise pulls with no claim. Signed in with no
/// supervisor yet (before the launch attach) is still no verdict.
#[test]
fn signed_out_with_no_supervisor_is_decided_and_pulls_with_no_claim() {
    let v = vault(&[], two_books());
    let claim = Claim::read(&v.library.store()).unwrap();

    let env = view(&v, false).env();
    assert!(env.decided && !env.eligible, "signed out: {env:?}");
    assert_eq!(authority(&env, &claim), Authority::Pull);

    let env = view(&v, true).env();
    assert!(!env.decided, "signed in, sync not attached yet: {env:?}");
}

/// Signed in, the open sandbox gets no supervisor, as Electron's open marks it sync-ineligible
/// instead of starting sync. That is a verdict: a Readwise run there pulls with no claim, as
/// with sync off, and is not held back waiting for a sync that never starts.
#[test]
fn signed_in_the_open_sandbox_is_decided_and_a_run_pulls_with_no_claim() {
    let v = vault_named("app/Sandbox", &[], two_books());
    assert!(v.e.session.sync_supervisor().is_none(), "the sandbox syncs");
    let sync: Arc<dyn SyncView> = Arc::new(view(&v, true));
    let env = sync.env();
    assert!(env.decided && !env.eligible, "the sandbox: {env:?}");

    let secrets: Arc<dyn GenericSecrets> = keychain_with_token(&v);
    let token = ReadwiseToken::new(secrets, &v.e.vault, None).unwrap();
    let gate = PullGate::new(v.library.store(), settings(&v), token, sync)
        .with_poll(Duration::from_millis(1));
    let engine = Engine::new(
        v._server.client(),
        Arc::new(gate) as Arc<dyn RunGate>,
        Arc::new(|| chrono::Utc::now().timestamp_millis()),
        Arc::new(|| Ok(chrono_tz::UTC)),
    );
    let cancel = CancellationToken::new();
    let run = engine
        .run(&v.library, TOKEN, &Unobserved, &cancel)
        .expect("the sandbox's run");
    assert!(!run.claim_lost, "{run:?}");
    assert!(vault_files(&v) > 0, "the run wrote no book");
    let claim = Claim::read(&v.library.store()).unwrap();
    assert_eq!(claim, Claim::default(), "the sandbox claimed Readwise");
}
