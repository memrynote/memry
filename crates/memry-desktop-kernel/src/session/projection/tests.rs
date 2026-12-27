use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender, channel};

use super::*;

#[test]
fn cancel_token_wait_timeout_wakes_immediately_on_cancel() {
    let cancel = CancelToken::default();
    let waiter = cancel.clone();
    let (started_tx, started_rx) = channel();
    let (done_tx, done_rx) = channel();
    let thread = std::thread::spawn(move || {
        started_tx.send(()).unwrap();
        let completed = waiter.wait_timeout(Duration::from_secs(60));
        done_tx.send(completed).unwrap();
    });
    started_rx.recv().unwrap();
    cancel.cancel();
    assert!(
        !done_rx.recv_timeout(Duration::from_secs(5)).unwrap(),
        "wait_timeout must return false immediately when cancelled"
    );
    thread.join().unwrap();
}

#[test]
fn cancel_token_on_cancel_invokes_callbacks_once() {
    let cancel = CancelToken::default();
    let hits = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&hits);
    cancel.on_cancel(Arc::new(move || {
        count.fetch_add(1, Ordering::SeqCst);
    }));
    assert_eq!(hits.load(Ordering::SeqCst), 0);
    cancel.cancel();
    assert_eq!(hits.load(Ordering::SeqCst), 1);
    let late = Arc::clone(&hits);
    cancel.on_cancel(Arc::new(move || {
        late.fetch_add(1, Ordering::SeqCst);
    }));
    assert_eq!(hits.load(Ordering::SeqCst), 2);
}

/// A projector that records its calls and can be held inside `project`.
struct Fake {
    name: &'static str,
    background: bool,
    projected: AtomicUsize,
    reconciled: AtomicUsize,
    rebuilt: AtomicUsize,
    rebuild_asked: AtomicUsize,
    entered: Sender<()>,
    gate: Mutex<Receiver<()>>,
    gated: bool,
    reconcile_error: Option<&'static str>,
    reconcile_until_cancelled: bool,
}

struct Handle {
    fake: Arc<Fake>,
    entered: Receiver<()>,
    release: Sender<()>,
}

fn fake(name: &'static str, gated: bool) -> Handle {
    let (entered_tx, entered) = channel();
    let (release, gate) = channel();
    Handle {
        fake: Arc::new(Fake {
            name,
            background: false,
            projected: AtomicUsize::new(0),
            reconciled: AtomicUsize::new(0),
            rebuilt: AtomicUsize::new(0),
            rebuild_asked: AtomicUsize::new(0),
            entered: entered_tx,
            gate: Mutex::new(gate),
            gated,
            reconcile_error: None,
            reconcile_until_cancelled: false,
        }),
        entered,
        release,
    }
}

impl Projector for Fake {
    fn name(&self) -> &str {
        self.name
    }
    fn background(&self) -> bool {
        self.background
    }
    fn handles(&self, _: &ProjectionEvent) -> bool {
        true
    }
    fn project(&self, _: &ProjectionEvent, _: &CancelToken) -> Result<(), String> {
        self.projected.fetch_add(1, Ordering::SeqCst);
        if self.gated {
            let _ = self.entered.send(());
            let _ = lock(&self.gate).recv();
        }
        Ok(())
    }
    fn rebuild(&self, _: &CancelToken) -> Result<Rebuilt, String> {
        self.rebuilt.fetch_add(1, Ordering::SeqCst);
        Ok(Rebuilt::default())
    }
    fn rebuild_asked(&self) {
        self.rebuild_asked.fetch_add(1, Ordering::SeqCst);
    }
    fn reconcile(&self, cancel: &CancelToken) -> Result<(), String> {
        self.reconciled.fetch_add(1, Ordering::SeqCst);
        while self.reconcile_until_cancelled && !cancel.is_cancelled() {
            std::thread::sleep(Duration::from_millis(2));
        }
        self.reconcile_error.map_or(Ok(()), |e| Err(e.to_owned()))
    }
}

fn task(id: impl ToString) -> ProjectionEvent {
    ProjectionEvent::TaskUpserted {
        task_id: id.to_string(),
    }
}

const SETTLE: Duration = Duration::from_secs(5);

#[test]
fn projection_2001_queued_events_drop_one_count_it_and_reconcile_once() {
    let handle = fake("held", true);
    let runtime =
        ProjectionRuntime::start(vec![handle.fake.clone()], DEFAULT_QUEUE_LIMIT).expect("start");
    runtime.publish(task("first"));
    handle
        .entered
        .recv_timeout(SETTLE)
        .expect("the lane took the first event");
    for n in 0..=DEFAULT_QUEUE_LIMIT {
        runtime.publish(task(n));
    }
    // 2001 distinct events queued behind the held one: the cap kept 2000.
    for _ in 0..=DEFAULT_QUEUE_LIMIT {
        let _ = handle.release.send(());
    }
    assert!(runtime.flush(SETTLE));
    assert_eq!(runtime.dropped("held"), 1);
    assert_eq!(
        handle.fake.reconciled.load(Ordering::SeqCst),
        1,
        "exactly one repair"
    );
    assert_eq!(
        handle.fake.projected.load(Ordering::SeqCst),
        1 + DEFAULT_QUEUE_LIMIT
    );
    assert!(runtime.stop(true).stuck.is_empty());
}

#[test]
fn projection_equal_events_coalesce_to_one_project_call() {
    let handle = fake("held", true);
    let runtime =
        ProjectionRuntime::start(vec![handle.fake.clone()], DEFAULT_QUEUE_LIMIT).expect("start");
    runtime.publish(task("busy"));
    handle.entered.recv_timeout(SETTLE).expect("held");
    runtime.publish(task("same"));
    runtime.publish(task("same"));
    runtime.publish(task("same"));
    for _ in 0..3 {
        let _ = handle.release.send(());
    }
    assert!(runtime.flush(SETTLE));
    assert_eq!(
        handle.fake.projected.load(Ordering::SeqCst),
        2,
        "the held one plus one `same`"
    );
    runtime.stop(true);
}

#[test]
fn projection_a_sleeping_background_lane_does_not_delay_flush() {
    let slow = fake("embedding", true);
    let quick = fake("search", false);
    let mut background = Arc::try_unwrap(slow.fake).ok().expect("sole owner");
    background.background = true;
    let background = Arc::new(background);
    let runtime = ProjectionRuntime::start(
        vec![quick.fake.clone(), background.clone()],
        DEFAULT_QUEUE_LIMIT,
    )
    .expect("start");
    runtime.publish(task("a"));
    slow.entered
        .recv_timeout(SETTLE)
        .expect("the background lane is inside project");
    // The background lane is held until after this: a flush that waited for it would time out.
    assert!(runtime.flush(Duration::from_secs(2)));
    assert_eq!(quick.fake.projected.load(Ordering::SeqCst), 1);
    let _ = slow.release.send(());
    runtime.stop(true);
    assert_eq!(
        background.projected.load(Ordering::SeqCst),
        1,
        "it still got the event"
    );
}

#[test]
fn projection_stop_returns_within_the_deadline_with_a_stuck_lane() {
    let handle = fake("stuck", true);
    let runtime =
        ProjectionRuntime::start(vec![handle.fake.clone()], DEFAULT_QUEUE_LIMIT).expect("start");
    runtime.publish(task("a"));
    handle.entered.recv_timeout(SETTLE).expect("held");
    runtime.publish(task("queued"));
    let started = Instant::now();
    // The 5 s production deadline is a constant; the test uses a short one so scheduler
    // jitter on a loaded runner cannot decide it.
    assert_eq!(STOP_DRAIN_TIMEOUT, Duration::from_millis(5000));
    // The lane is held until after this: a stop that waited for it would never return.
    let report = runtime.stop_within(true, Duration::from_millis(300));
    assert!(
        started.elapsed() >= Duration::from_millis(300),
        "the drain waited for its deadline"
    );
    // timing-bound: a stop that waited out the 5 s production deadline instead of the 300 ms it
    // was given would take at least STOP_DRAIN_TIMEOUT; this one takes the 300 ms.
    assert!(
        started.elapsed() < STOP_DRAIN_TIMEOUT,
        "{:?}",
        started.elapsed()
    );
    assert_eq!(report.stuck, ["stuck"]);
    assert_eq!(runtime.live_threads(), 1);
    // Publishing after stop is refused.
    runtime.publish(task("late"));
    let _ = handle.release.send(());
    let _ = handle.release.send(());
    let end = Instant::now() + SETTLE;
    while runtime.live_threads() > 0 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        handle.fake.projected.load(Ordering::SeqCst),
        1,
        "the queued event was dropped"
    );
}

#[test]
fn projection_close_during_a_slow_reconcile_cancels_it_and_no_thread_survives() {
    let mut slow = fake("slow", false);
    let inner = Arc::get_mut(&mut slow.fake).expect("sole owner");
    inner.reconcile_until_cancelled = true;
    let runtime =
        ProjectionRuntime::start(vec![slow.fake.clone()], DEFAULT_QUEUE_LIMIT).expect("start");
    runtime.start_reconcile(Arc::new(|_, _| {})).expect("chain");
    let end = Instant::now() + SETTLE;
    while slow.fake.reconciled.load(Ordering::SeqCst) == 0 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(
        slow.fake.reconciled.load(Ordering::SeqCst),
        1,
        "the pass is running"
    );
    // The pass runs until it is cancelled: a stop that did not cancel it would report it stuck.
    let report = runtime.stop(false);
    assert!(report.stuck.is_empty());
    assert_eq!(runtime.live_threads(), 0);
}

#[test]
fn projection_a_failed_reconcile_is_reported_and_rebuilt_once_without_stopping_the_pass() {
    let mut bad = fake("bad", false);
    Arc::get_mut(&mut bad.fake)
        .expect("sole owner")
        .reconcile_error = Some("index is broken");
    let good = fake("good", false);
    let runtime = ProjectionRuntime::start(
        vec![bad.fake.clone(), good.fake.clone()],
        DEFAULT_QUEUE_LIMIT,
    )
    .expect("start");
    let (tx, rx) = channel();
    runtime
        .start_reconcile(Arc::new(move |name, error| {
            let _ = tx.send((name.to_owned(), error.to_owned()));
        }))
        .expect("chain");
    assert_eq!(
        rx.recv_timeout(SETTLE).expect("reported"),
        ("bad".to_owned(), "index is broken".to_owned())
    );
    // Let the pass reach the next projector before stopping, which cancels what is left.
    let end = Instant::now() + SETTLE;
    while good.fake.reconciled.load(Ordering::SeqCst) == 0 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(2));
    }
    runtime.stop(false);
    assert_eq!(bad.fake.rebuilt.load(Ordering::SeqCst), 1);
    assert_eq!(
        good.fake.reconciled.load(Ordering::SeqCst),
        1,
        "the next projector still ran"
    );
}

/// Records the highest number of calls inside the projector at once.
struct Exclusive {
    inside: AtomicUsize,
    peak: AtomicUsize,
}

impl Exclusive {
    fn enter(&self) {
        let now = self.inside.fetch_add(1, Ordering::SeqCst) + 1;
        self.peak.fetch_max(now, Ordering::SeqCst);
        std::thread::sleep(Duration::from_millis(20));
        self.inside.fetch_sub(1, Ordering::SeqCst);
    }
}

impl Projector for Exclusive {
    fn name(&self) -> &str {
        "exclusive"
    }
    fn handles(&self, _: &ProjectionEvent) -> bool {
        true
    }
    fn project(&self, _: &ProjectionEvent, _: &CancelToken) -> Result<(), String> {
        self.enter();
        Ok(())
    }
    fn rebuild(&self, _: &CancelToken) -> Result<Rebuilt, String> {
        self.enter();
        Ok(Rebuilt::default())
    }
    fn reconcile(&self, _: &CancelToken) -> Result<(), String> {
        self.enter();
        Err("force a rebuild too".into())
    }
}

#[test]
fn projection_project_reconcile_and_rebuild_never_overlap_on_one_projector() {
    let probe = Arc::new(Exclusive {
        inside: AtomicUsize::new(0),
        peak: AtomicUsize::new(0),
    });
    let runtime =
        ProjectionRuntime::start(vec![probe.clone()], DEFAULT_QUEUE_LIMIT).expect("start");
    for n in 0..10 {
        runtime.publish(task(n));
    }
    runtime.start_reconcile(Arc::new(|_, _| {})).expect("chain");
    assert!(runtime.flush(SETTLE));
    runtime.stop(true);
    assert_eq!(probe.peak.load(Ordering::SeqCst), 1);
}

/// `reconcileProjections(['embedding', ...])` when AI turns on (ai-settings.ts:105-113): only the
/// named projectors run, a failure is not rebuilt, and a stopped runtime runs nothing.
#[test]
fn projection_a_named_reconcile_runs_only_those_projectors_and_rebuilds_nothing() {
    let mut named = fake("embedding", false);
    Arc::get_mut(&mut named.fake)
        .expect("sole owner")
        .reconcile_error = Some("model offline");
    let other = fake("search", false);
    let runtime = ProjectionRuntime::start(
        vec![named.fake.clone(), other.fake.clone()],
        DEFAULT_QUEUE_LIMIT,
    )
    .expect("start");
    runtime
        .reconcile_named(&["embedding", "voice-embedding"])
        .expect("pass");
    let end = Instant::now() + SETTLE;
    while runtime.live_threads() > 2 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(named.fake.reconciled.load(Ordering::SeqCst), 1);
    assert_eq!(named.fake.rebuilt.load(Ordering::SeqCst), 0);
    assert_eq!(other.fake.reconciled.load(Ordering::SeqCst), 0);

    runtime.stop(false);
    runtime.reconcile_named(&["embedding"]).expect("no pass");
    assert_eq!(named.fake.reconciled.load(Ordering::SeqCst), 1);
}

/// A rebuild asked while the lane's turn is held tells the projector before it waits, so the
/// pass holding the turn can stop early (Settings > AI "Rebuild Index" during the open's
/// embedding backfill, #3540 LIVE-23).
#[test]
fn projection_a_rebuild_tells_its_projector_before_waiting_for_the_turn() {
    let handle = fake("embedding", true);
    let runtime = Arc::new(
        ProjectionRuntime::start(vec![handle.fake.clone()], DEFAULT_QUEUE_LIMIT).expect("start"),
    );
    runtime.publish(task("held"));
    handle
        .entered
        .recv_timeout(SETTLE)
        .expect("the lane holds its turn");
    let asker = {
        let runtime = runtime.clone();
        std::thread::spawn(move || runtime.rebuild_named("embedding"))
    };
    let end = Instant::now() + SETTLE;
    while handle.fake.rebuild_asked.load(Ordering::SeqCst) == 0 && Instant::now() < end {
        std::thread::sleep(Duration::from_millis(2));
    }
    assert_eq!(handle.fake.rebuild_asked.load(Ordering::SeqCst), 1);
    assert_eq!(
        handle.fake.rebuilt.load(Ordering::SeqCst),
        0,
        "still waiting"
    );

    handle.release.send(()).unwrap();
    assert_eq!(asker.join().unwrap(), Some(Ok(Rebuilt::default())));
    assert_eq!(handle.fake.rebuilt.load(Ordering::SeqCst), 1);
    runtime.stop(true);
}
