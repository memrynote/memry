//! The Readwise scheduler and the vault's run service (`readwise::scheduler`, Electron's
//! `runtime-effects.ts`) on a real vault, the local Readwise stand-in and the one-row sync fake
//! of `readwise_run/gate.rs`.
//!
//! | Test                                                         | Electron                          |
//! | ------------------------------------------------------------ | --------------------------------- |
//! | a scheduled tick imports, and waits for the cadence after    | `runtime-effects.test.ts` (tick, cadence) |
//! | the claim held elsewhere: no run, the token is dropped       | `runtime-effects.ts:113`, `release.ts` |
//! | a restart takes one launch run that writes nothing new       | `lastAttemptAt` null at launch    |
//! | a vault close or a sign-out cancel stops the run and the tick | `stop()`, `cancel()`             |
//! | a Sync now that loses the race with the close writes nothing  | `stop()`                         |
//! | a Sync now that joins the scheduled run lets it end           | `syncNow` joins `inflight`       |
//! | a category a pull switches on: the next run reads it all      | `settings.ts:165-181`            |

use std::sync::atomic::AtomicI64;

use memry_desktop::readwise::claim::write_claim;
use memry_desktop::readwise::pull_gate::PullGate;
use memry_desktop::readwise::run_state::RunState;
use memry_desktop::readwise::run_types::RunGate;
use memry_desktop::readwise::scheduler::{ReadwiseRuns, RunsParts, SyncNowError};
use memry_desktop::readwise::token::ReadwiseToken;
use memry_desktop::seams::secure_store::GenericSecrets;

use super::claim::{Keychain, vault_files};
use super::gate::{Cloud, FakeSync, fake_sync, keychain_with_token, settings, two_books};
use super::*;

pub(super) const HOUR_MS: i64 = 60 * 60 * 1000;
pub(super) const T0: i64 = 1_800_000_000_000;

pub(super) struct Rig {
    pub(super) v: Vault,
    pub(super) keychain: Arc<Keychain>,
    pub(super) sync: Arc<FakeSync>,
    clock: Arc<AtomicI64>,
    /// `readwise_sync_completed` results, in order.
    runs: Arc<Mutex<Vec<String>>>,
}

pub(super) fn rig(id: &str, indexing: Box<dyn Fn() -> bool + Send + Sync>) -> Rig {
    let cloud = Cloud::default();
    let v = vault(&[], two_books());
    let keychain = keychain_with_token(&v);
    let sync = fake_sync(&v, id, "Desk Mac", &cloud, indexing);
    Rig {
        v,
        keychain,
        sync,
        clock: Arc::new(AtomicI64::new(T0)),
        runs: Arc::default(),
    }
}

impl Rig {
    /// One service, as one launch builds it for the open vault.
    pub(super) fn service(&self) -> Arc<ReadwiseRuns> {
        let l = &self.v.library;
        let library = Library::new(
            l.open.clone(),
            Arc::clone(&l.notes),
            Arc::clone(&self.v.store),
            Arc::clone(&l.editor),
            Arc::clone(&l.images),
            ImageStaging::new(self.v.e._dir.path()),
            Arc::clone(&l.indexing),
            l.runtime.clone(),
            Arc::clone(&l.activity),
        );
        let token = || {
            let secrets: Arc<dyn GenericSecrets> = self.keychain.clone();
            ReadwiseToken::new(secrets, &self.v.e.vault, None).unwrap()
        };
        let gate = Arc::new(
            PullGate::new(l.store(), settings(&self.v), token(), self.sync.clone())
                .with_poll(Duration::from_millis(1)),
        );
        let clock = Arc::clone(&self.clock);
        let clock = Arc::new(move || clock.load(Ordering::SeqCst));
        let engine = Engine::new(
            self.v._server.client(),
            Arc::clone(&gate) as Arc<dyn RunGate>,
            clock.clone(),
            Arc::new(|| Ok(chrono_tz::UTC)),
        )
        .with_reader_limiter(Arc::new(RequestLimiter::new(1000, Duration::from_secs(1))));
        let runs = Arc::clone(&self.runs);
        Arc::new(ReadwiseRuns::new(RunsParts {
            library,
            engine,
            gate,
            token: token(),
            client: self.v._server.client(),
            sync: self.sync.clone(),
            online: Arc::new(|| true),
            clock,
            track: Arc::new(move |event| {
                runs.lock().unwrap().push(event.result.unwrap_or_default());
            }),
        }))
    }

    pub(super) fn runs(&self) -> Vec<String> {
        self.runs.lock().unwrap().clone()
    }

    pub(super) fn advance(&self, ms: i64) {
        self.clock.fetch_add(ms, Ordering::SeqCst);
    }

    pub(super) fn has_token(&self) -> bool {
        let secrets: Arc<dyn GenericSecrets> = self.keychain.clone();
        let token = ReadwiseToken::new(secrets, &self.v.e.vault, None).unwrap();
        token.read().unwrap().is_some()
    }

    pub(super) fn files(&self) -> usize {
        vault_files(&self.v)
    }
}

/// A tweet older than any cursor a run of [`rig`] sets: only a full read finds it.
pub(super) fn tweet_book() -> Value {
    let mut tweet = book(
        3,
        vec![highlight(31, "A tweet", "2026-10-01T00:00:00.000Z")],
    );
    tweet["category"] = json!("tweets");
    tweet
}

/// The last library export read the whole of it: no `updatedAfter`.
pub(super) fn last_export_read_all(r: &Rig) -> bool {
    let seen = r.v._server.seen();
    let export = (seen.iter().rev())
        .find(|s| s.path() == "/api/v2/export/" && s.param("ids").is_none())
        .expect("an export");
    export.param("updatedAfter").is_none()
}

#[test]
fn a_category_a_pull_switches_on_is_read_in_full_by_the_next_run() {
    let r = rig("dev-a", Box::new(|| false));
    r.v.books.lock().unwrap().push(tweet_book());
    let peer = vault(&[], Vec::new());
    let peer_sync = fake_sync(&peer, "dev-b", "Laptop", &r.sync.cloud, Box::new(|| false));
    // Another device switches `category` and this one pulls its leaf through the settings merge.
    let pulled = |category: &str, on: bool| {
        (settings(&peer).set(format!("readwise.categories.{category}"), on.to_string())).unwrap();
        peer_sync.push();
        r.sync.pull();
    };
    pulled("tweets", false);
    let runs = r.service();
    runs.sync_now().expect("the first import");
    assert_eq!(r.files(), 2, "no tweet while tweets are off");

    // Pulled just before a run: the run's own look flags it.
    pulled("tweets", true);
    runs.sync_now().unwrap();
    assert!(last_export_read_all(&r), "no updatedAfter");
    assert_eq!(r.files(), 3, "the old tweet is written");

    // Pulled between runs: the next tick flags it, and runs nothing before the cadence.
    let state = r.v.state();
    pulled("podcasts", false);
    runs.tick();
    assert!(!state.full_pass_pending().unwrap(), "on to off");
    pulled("podcasts", true);
    runs.tick();
    assert!(state.full_pass_pending().unwrap(), "off to on");
    assert_eq!(r.runs().len(), 2, "no run is due yet");
}

#[test]
fn a_scheduled_tick_imports_and_then_waits_for_the_cadence() {
    let r = rig("dev-a", Box::new(|| false));
    let runs = r.service();
    runs.tick();
    assert!(r.runs().is_empty(), "never before the first import");

    runs.sync_now().expect("the first import");
    assert_eq!(r.files(), 2);
    r.v.books.lock().unwrap().push(book(
        3,
        vec![highlight(31, "Third idea", "2026-10-22T18:07:00.000Z")],
    ));
    r.advance(HOUR_MS - 60_000);
    runs.tick();
    assert_eq!(r.runs().len(), 1, "an hourly cadence waits for its hour");
    assert_eq!(runs.next_run_at(), Some(T0 + HOUR_MS));

    r.advance(60_000);
    runs.tick();
    assert_eq!(r.runs(), ["success", "success"]);
    assert_eq!(r.files(), 3, "the scheduled run imported the new book");
}

#[test]
fn a_device_that_sees_the_claim_held_elsewhere_never_runs_and_drops_its_token() {
    let r = rig("dev-b", Box::new(|| false));
    r.v.state().set_cursor("2026-10-22T00:00:00.000Z").unwrap();
    write_claim(&settings(&r.v), "dev-a", Some("Desk Mac")).unwrap();
    let runs = r.service();
    assert!(!runs.can_pull());
    assert!(matches!(runs.sync_now(), Err(SyncNowError::OtherDevice)));
    runs.tick();
    assert!(r.runs().is_empty(), "no run started");
    assert_eq!(r.files(), 0);
    assert!(!r.has_token(), "the idle tick dropped the token");
    assert_eq!(r.v.state().cursor().unwrap(), None, "and the run state");
    assert!(matches!(runs.sync_now(), Err(SyncNowError::NotConnected)));
}

#[test]
fn a_restart_takes_one_launch_run_that_writes_nothing_new() {
    let r = rig("dev-a", Box::new(|| false));
    let first = r.service();
    first.sync_now().expect("the first import");
    first.stop();
    let state = RunState::new(r.v.library.store());
    let cursor = state.cursor().unwrap();

    let relaunched = r.service();
    relaunched.tick();
    relaunched.tick();
    assert_eq!(
        r.runs(),
        ["success", "success"],
        "one launch run, then the cadence"
    );
    assert_eq!(
        r.files(),
        2,
        "the launch run found the notes it wrote before"
    );
    let last = state.last_run().unwrap().unwrap().counts.unwrap();
    assert_eq!(changed(&last), 0, "{last:?}");
    assert_eq!(state.cursor().unwrap(), cursor);
}

#[test]
fn a_vault_close_or_a_sign_out_cancel_stops_the_run_and_the_tick() {
    let indexing = Arc::new(AtomicBool::new(true));
    let held = Arc::clone(&indexing);
    let r = rig("dev-a", Box::new(move || held.load(Ordering::SeqCst)));
    r.v.state().set_cursor("2026-10-22T00:00:00.000Z").unwrap();

    // Sign-out: the run in flight stops, and the tick goes on.
    let runs = r.service().with_tick_for_test();
    runs.start();
    wait_until(|| runs.is_running());
    runs.cancel();
    wait_until(|| r.runs().len() == 1);
    assert_eq!(r.runs(), ["canceled"]);

    // Vault close: the run waiting on the index stops, the tick ends, and nothing runs again.
    r.advance(HOUR_MS);
    wait_until(|| runs.is_running());
    stop_within(&runs);
    assert!(!runs.is_running());
    assert_eq!(r.runs(), ["canceled", "canceled"]);
    indexing.store(false, Ordering::SeqCst);
    r.advance(HOUR_MS);
    std::thread::sleep(Duration::from_millis(50));
    assert_eq!(r.runs().len(), 2, "no tick after the close");
    assert_eq!(r.files(), 0, "nothing was written");
    assert!(r.has_token(), "a cancel keeps the connection");
}

/// FIX-5252: a Sync now that reaches the run slot once `stop()` has returned starts no run and
/// writes no run state into the closing vault.
#[test]
fn a_sync_now_that_loses_the_race_with_the_close_writes_nothing() {
    let r = rig("dev-a", Box::new(|| false));
    r.v.state().set_cursor("2026-10-22T00:00:00.000Z").unwrap();
    let runs = r.service();
    stop_within(&runs);
    assert!(
        matches!(runs.sync_now(), Err(SyncNowError::Closing)),
        "the closing vault refuses the run"
    );
    assert!(r.runs().is_empty(), "no run started");
    assert!(
        r.v.state().last_run().unwrap().is_none(),
        "no run state written"
    );
    assert_eq!(r.files(), 0);
}

/// #3967: a Sync now that joins the scheduled run in flight waits without holding the schedule,
/// which the run takes to end. Here the quit's stop ends the run, and both return.
#[test]
fn a_sync_now_that_joins_the_scheduled_run_lets_it_end() {
    let indexing = Arc::new(AtomicBool::new(true));
    let held = Arc::clone(&indexing);
    let r = rig("dev-a", Box::new(move || held.load(Ordering::SeqCst)));
    r.v.state().set_cursor("2026-10-22T00:00:00.000Z").unwrap();
    let runs = r.service();
    let ticking = Arc::clone(&runs);
    std::thread::spawn(move || ticking.tick());
    wait_until(|| runs.is_running());

    let (ended, joined) = std::sync::mpsc::channel();
    let joining = Arc::clone(&runs);
    std::thread::spawn(move || ended.send(joining.sync_now()));
    // Time for Sync now to join. One that has not joined by the stop answers `Closing`, and
    // the test fails: it proves nothing about the join.
    std::thread::sleep(QUIET);
    runs.begin_stop();
    let joined = joined
        .recv_timeout(Duration::from_secs(30))
        .expect("Sync now never returned");
    assert!(
        matches!(&joined, Ok(run) if run.cancelled),
        "Sync now did not join the run: {joined:?}"
    );
    assert_eq!(r.runs(), ["canceled"], "the one scheduled run, joined");
    stop_within(&runs);
}

/// `stop()` from another thread, so a close that never returns fails here instead of hanging.
fn stop_within(runs: &Arc<ReadwiseRuns>) {
    let (done, stopped) = std::sync::mpsc::channel();
    let runs = Arc::clone(runs);
    std::thread::spawn(move || {
        runs.stop();
        let _ = done.send(());
    });
    stopped
        .recv_timeout(Duration::from_secs(30))
        .expect("stop() never returned");
}

trait FastTick {
    fn with_tick_for_test(self) -> Arc<ReadwiseRuns>;
}

impl FastTick for Arc<ReadwiseRuns> {
    fn with_tick_for_test(self) -> Arc<ReadwiseRuns> {
        let runs = Arc::into_inner(self).expect("one handle");
        Arc::new(runs.with_tick(Duration::from_millis(5)))
    }
}

pub(super) fn wait_until(done: impl Fn() -> bool) {
    for _ in 0..15_000 {
        if done() {
            return;
        }
        std::thread::sleep(Duration::from_millis(2));
    }
    panic!("the condition never held");
}
