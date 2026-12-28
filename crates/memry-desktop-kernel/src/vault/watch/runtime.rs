//! The `notify` watcher and the thread that owns the reconciler.
//!
//! The OS callback only queues: it pushes the reported paths into a bounded channel and never
//! touches a file or the database. When the channel is full, or the debouncer holds too many
//! paths, the queue is dropped and one full rescan stands in for what was lost, so a flood
//! (`git checkout` of a big branch, a folder copy) costs a rescan and never memory without
//! bound and never a silently missed change.
//!
//! One worker thread does everything else, in a loop with a short tick: take what arrived,
//! look at the paths that went quiet, settle deletes whose rename window closed. A vault that
//! becomes unreachable (an unplugged drive) is polled until it is back, then watched again and
//! rescanned.

use std::path::{Path, PathBuf};
use std::sync::Arc;
#[cfg(any(test, feature = "test-hooks"))]
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{
    Receiver, RecvTimeoutError, SyncSender, TryRecvError, TrySendError, sync_channel,
};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use memry_core::api::note_files::NoteFiles;
use notify::{EventKind, RecursiveMode, Watcher};

use super::debounce::Debouncer;
use super::echo::EchoGuard;
use super::event::{EventSink, VaultEvent};
use super::gone::is_vault_reachable;
use super::handle::{Gate, Msg, NewFiles, SharedWalk, WatchHandle};
use super::os_watch::OsWatch;
use super::reconcile::Reconciler;
use super::safety::{SafetyNet, Tuning};
use crate::vault::config::CONFIG_REL;

/// Messages queued between the OS callback and the worker.
pub const CHANNEL_CAPACITY: usize = 65_536;
/// Messages taken per turn, so a flood cannot starve the debounce and the settle.
const MAX_PER_TICK: usize = 4096;
/// `VAULT_RETURN_POLL_MS`: how often an unreachable vault is looked at.
const RETURN_POLL: Duration = Duration::from_secs(2);
/// A burst of identical OS errors is reported once a minute.
const ERROR_REPORT_EVERY: Duration = Duration::from_secs(60);

#[derive(Debug, thiserror::Error)]
pub enum WatchError {
    #[error("the file watcher could not start: {0}")]
    Notify(#[from] notify::Error),
    #[error("the watcher thread could not start: {0}")]
    Thread(std::io::Error),
}

pub struct VaultWatcher {
    stop: Arc<AtomicBool>,
    gate: Gate,
    handle: WatchHandle,
    thread: Option<JoinHandle<()>>,
    /// The first OS watch's [`OsWatch::stop_hold`].
    #[cfg(test)]
    os_stop_hold: Arc<Mutex<Option<HoldFn>>>,
}

/// What a test runs where it holds a stop or a start.
#[cfg(test)]
pub(crate) type HoldFn = Box<dyn FnOnce() + Send>;

impl VaultWatcher {
    /// Starts watching `root`. The OS watcher is set up before this returns, so a failure is
    /// the caller's error; the Linux inotify limit is not one ([`watch`]).
    ///
    /// The start rescan runs on the worker, after this returns, and always ends with a
    /// [`VaultEvent::Rescanned`], sent at the pass's deadline: when the windows it opened end
    /// (the rename window of each removal it found, the grace of each new file it holds), so
    /// what it found is reported before it. A writer that touches one of those files again
    /// restarts its window, and that `Removed` or `Added` follows the signal as a live event
    /// (the deadline is the cap, `rescan::end_pass`). Electron ran the pass before the open's
    /// index walk (it replays the removals of files deleted while the app was closed). The
    /// consumer that applies events (12e) must run its open walk after that first
    /// `Rescanned`, or the walk indexes a file whose removal is still on its way, and must
    /// handle a later event for a path the walk already covered like any live event.
    pub fn start(
        root: PathBuf,
        exclude: Vec<String>,
        files: NoteFiles,
        echo: Arc<EchoGuard>,
        sink: EventSink,
        new_files: NewFiles,
    ) -> Result<Self, WatchError> {
        Self::start_with(
            root,
            exclude,
            files,
            echo,
            sink,
            Tuning::platform(),
            new_files,
        )
    }

    pub fn start_with(
        root: PathBuf,
        exclude: Vec<String>,
        files: NoteFiles,
        echo: Arc<EchoGuard>,
        sink: EventSink,
        tuning: Tuning,
        new_files: NewFiles,
    ) -> Result<Self, WatchError> {
        let (tx, rx) = sync_channel(CHANNEL_CAPACITY);
        let lost = Arc::<Lost>::default();
        let watcher = watch(&root, &tx, &lost)?;
        #[cfg(test)]
        let os_stop_hold = watcher.stop_hold.clone();
        let stop = Arc::new(AtomicBool::new(false));
        let gate = Gate::open();
        let sink = gate.wrap(sink);
        let open_walk = SharedWalk::default();
        let reconciler = Reconciler::new(root.clone(), exclude, files, echo, sink.clone())
            .with_stop(stop.clone())
            .with_new_files(new_files)
            .with_open_walk(open_walk.clone());
        let mut worker = Worker::new(reconciler, root, sink, tuning, (tx, rx), lost, stop.clone());
        worker.watcher = Some(watcher);
        let handle = WatchHandle::new(worker.tx.clone(), worker.resync.clone(), open_walk);
        let thread = std::thread::Builder::new()
            .name("vault-watcher".into())
            .spawn(move || worker.run())
            .map_err(WatchError::Thread)?;
        Ok(Self {
            stop,
            gate,
            handle,
            thread: Some(thread),
            #[cfg(test)]
            os_stop_hold,
        })
    }

    pub fn handle(&self) -> WatchHandle {
        self.handle.clone()
    }

    /// Runs `then` where the OS watch stops, before it stops: a backend whose stop is slow.
    #[cfg(test)]
    pub(crate) fn hold_os_stop(&self, then: HoldFn) {
        *self.os_stop_hold.lock().unwrap_or_else(|e| e.into_inner()) = Some(then);
    }

    /// Stops the worker and waits for it. No event leaves from the moment this is called
    /// (`Gate`). The worker looks at the flag every tick, between the files of a batch and
    /// between the steps of a rescan; the walk of the vault or of a new folder cannot be
    /// interrupted (it is bounded by the walk caps), so the join can take as long as one walk.
    /// The OS watch stops after this returns, on its own thread ([`OsWatch`]).
    pub fn stop(&mut self) {
        self.gate.close();
        self.stop.store(true, Ordering::Release);
        self.handle.wake_stop();
        if let Some(thread) = self.thread.take()
            && thread.join().is_err()
        {
            tracing::error!(scope = "vault_watch", "the watcher thread panicked");
        }
    }
}

impl VaultWatcher {
    /// [`VaultWatcher::stop`] by value, for a caller that is done with it.
    pub fn stop_and_drop(mut self) {
        self.stop();
    }
}

impl Drop for VaultWatcher {
    fn drop(&mut self) {
        self.stop();
    }
}

/// What the OS callback could not queue, flagged for the worker, which takes the flags each turn.
#[derive(Default)]
struct Lost {
    /// A message did not fit the channel: one rescan stands in for what was dropped.
    overflow: AtomicBool,
    /// The OS ran out of watches (the Linux inotify limit). A flag and not a message, so a full
    /// channel cannot drop the notice with it.
    limit: AtomicBool,
}

/// Arms the OS watch on `root`. The Linux inotify limit fails nothing: the folders armed before
/// it keep their watch, and [`Lost::limit`] tells the worker, which reports it (the notice) and
/// rescans the vault on a timer from then on ([`SafetyNet::lost_events`]).
fn watch(root: &Path, tx: &SyncSender<Msg>, lost: &Arc<Lost>) -> notify::Result<OsWatch> {
    let (queue, flags) = (tx.clone(), lost.clone());
    let mut watcher =
        notify::recommended_watcher(move |result| queue_event(result, &queue, &flags))?;
    let armed = match at_limit(root) {
        true => Err(notify::Error::new(notify::ErrorKind::MaxFilesWatch).add_path(root.into())),
        false => watcher.watch(root, RecursiveMode::Recursive),
    };
    match armed {
        Ok(()) => {}
        Err(error) if matches!(error.kind, notify::ErrorKind::MaxFilesWatch) => {
            lost.limit.store(true, Ordering::Release);
        }
        Err(error) => return Err(error),
    }
    Ok(OsWatch {
        watcher: Some(watcher),
        root: root.to_path_buf(),
        #[cfg(test)]
        stop_hold: Arc::default(),
    })
}

/// The OS callback: queues what the OS reported, never blocks.
fn queue_event(result: notify::Result<notify::Event>, queue: &SyncSender<Msg>, flags: &Lost) {
    let msg = match result {
        Ok(event) if matches!(event.kind, EventKind::Access(_)) => return,
        Ok(event) if event.need_rescan() => Msg::Rescan,
        Ok(event) => Msg::Paths(event.paths),
        Err(error) if matches!(error.kind, notify::ErrorKind::MaxFilesWatch) => {
            flags.limit.store(true, Ordering::Release);
            let _ = queue.try_send(Msg::Wake);
            return;
        }
        Err(error) => Msg::Error(error),
    };
    match queue.try_send(msg) {
        Ok(()) => {}
        Err(TrySendError::Full(_)) => {
            flags.overflow.store(true, Ordering::Release);
            let _ = queue.try_send(Msg::Wake);
        }
        Err(TrySendError::Disconnected(_)) => {}
    }
}

/// The vault roots whose next OS watch hits the Linux inotify limit before it arms a folder:
/// the limit on a platform that has none ([`hit_watch_limit`]).
#[cfg(feature = "test-hooks")]
static AT_LIMIT: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

/// The next OS watch of `root` hits the Linux inotify limit and arms nothing.
#[cfg(feature = "test-hooks")]
#[doc(hidden)]
pub fn hit_watch_limit(root: &Path) {
    AT_LIMIT
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push(root.to_path_buf());
}

#[cfg(feature = "test-hooks")]
fn at_limit(root: &Path) -> bool {
    let mut roots = AT_LIMIT.lock().unwrap_or_else(|e| e.into_inner());
    let at = roots.iter().position(|held| held == root);
    at.map(|i| roots.remove(i)).is_some()
}

#[cfg(not(feature = "test-hooks"))]
fn at_limit(_: &Path) -> bool {
    false
}

pub(super) fn error_kind(kind: &notify::ErrorKind) -> &'static str {
    match kind {
        notify::ErrorKind::Generic(_) => "generic",
        notify::ErrorKind::Io(_) => "io",
        notify::ErrorKind::PathNotFound => "path_not_found",
        notify::ErrorKind::WatchNotFound => "watch_not_found",
        notify::ErrorKind::InvalidConfig(_) => "invalid_config",
        notify::ErrorKind::MaxFilesWatch => "max_files_watch",
    }
}

struct Worker {
    reconciler: Reconciler,
    root: PathBuf,
    canonical_root: Option<PathBuf>,
    sink: EventSink,
    tx: SyncSender<Msg>,
    rx: Receiver<Msg>,
    lost: Arc<Lost>,
    /// Set by [`WatchHandle::resync`].
    resync: Arc<AtomicBool>,
    stop: Arc<AtomicBool>,
    /// Replaced when the vault returns.
    watcher: Option<OsWatch>,
    /// The old watch stops on this thread before the vault's return arms a new one: inotify's
    /// limit counts the watches of both, so arming first can hit the limit only because the old
    /// one is still up. Linux only: an FSEvents stop can block for seconds ([`OsWatch`]).
    stop_before_rewatch: bool,
    net: SafetyNet,
    last_error: Option<Instant>,
    /// The limit notice's own throttle, so another error cannot hide it.
    last_limit: Option<Instant>,
}

impl Worker {
    fn new(
        reconciler: Reconciler,
        root: PathBuf,
        sink: EventSink,
        tuning: Tuning,
        (tx, rx): (SyncSender<Msg>, Receiver<Msg>),
        lost: Arc<Lost>,
        stop: Arc<AtomicBool>,
    ) -> Self {
        Self {
            reconciler,
            canonical_root: std::fs::canonicalize(&root).ok(),
            root,
            sink,
            tx,
            rx,
            lost,
            resync: Arc::default(),
            stop,
            watcher: None,
            stop_before_rewatch: cfg!(target_os = "linux"),
            net: SafetyNet::new(tuning, Instant::now()),
            last_error: None,
            last_limit: None,
        }
    }

    fn run(mut self) {
        let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| self.work()));
        if outcome.is_err() {
            (self.sink)(VaultEvent::WatchFailed {
                message: "the vault watcher stopped unexpectedly".into(),
                limit: false,
            });
        }
    }

    fn next_deadline(
        &self,
        debounce: &Debouncer,
        force: bool,
        last_poll: Instant,
    ) -> Option<Instant> {
        if force
            || self.lost.limit.load(Ordering::Acquire)
            || self.lost.overflow.load(Ordering::Acquire)
            || self.resync.load(Ordering::Acquire)
            || debounce.has_overflow()
            || self.reconciler.has_rescan_owed()
        {
            return Some(Instant::now());
        }
        if self.reconciler.is_away() {
            return Some(last_poll + RETURN_POLL);
        }
        [
            debounce.next_due(),
            self.net.next_due(),
            self.reconciler.next_settle_due(),
        ]
        .into_iter()
        .flatten()
        .min()
    }

    fn recv_next(&self, deadline: Option<Instant>) -> Option<Option<Msg>> {
        match deadline {
            Some(at) => match at.checked_duration_since(Instant::now()) {
                Some(wait) if !wait.is_zero() => match self.rx.recv_timeout(wait) {
                    Ok(msg) => Some(Some(msg)),
                    Err(RecvTimeoutError::Timeout) => Some(None),
                    Err(RecvTimeoutError::Disconnected) => None,
                },
                _ => match self.rx.try_recv() {
                    Ok(msg) => Some(Some(msg)),
                    Err(TryRecvError::Empty) => Some(None),
                    Err(TryRecvError::Disconnected) => None,
                },
            },
            None => self.rx.recv().ok().map(Some),
        }
    }

    fn work(&mut self) {
        let mut debounce = Debouncer::standard();
        let mut force_rescan = false;
        let mut last_poll = Instant::now();
        // Files removed while the app was closed get the removal a live unlink would have.
        self.rescan(false);

        while !self.stop.load(Ordering::Acquire) {
            let deadline = self.next_deadline(&debounce, force_rescan, last_poll);
            let Some(mut next) = self.recv_next(deadline) else {
                return;
            };
            let now = Instant::now();
            let mut taken = 0;
            let mut paths_taken = 0;
            while let Some(msg) = next {
                match msg {
                    Msg::Paths(paths) => {
                        paths_taken += paths.len();
                        for path in paths {
                            match self.rel_of(&path) {
                                Some(rel) if rel.is_empty() => self.reconciler.check_reachable(),
                                Some(rel) => debounce.touch(rel, now),
                                None => {}
                            }
                        }
                    }
                    Msg::Rescan => force_rescan = true,
                    Msg::Forget(rel) => {
                        self.reconciler.forget(&rel);
                        debounce.touch(rel, now);
                    }
                    Msg::Rehome(rel) => {
                        self.reconciler.rehome(&rel);
                        debounce.touch(rel, now);
                    }
                    Msg::Named(rel, note_id) => self.reconciler.named(&rel, &note_id),
                    Msg::Error(error) => {
                        self.report(&error, now);
                        self.net.lost_events(now);
                    }
                    Msg::Resync | Msg::Wake => {}
                    Msg::Stop => break,
                }
                taken += 1;
                next = if taken < MAX_PER_TICK {
                    self.rx.try_recv().ok()
                } else {
                    None
                };
            }
            if self.stop.load(Ordering::Acquire) {
                break;
            }
            if self.lost.limit.swap(false, Ordering::AcqRel) {
                self.report(&notify::Error::new(notify::ErrorKind::MaxFilesWatch), now);
                self.net.lost_events(now);
            }

            self.net.traffic(paths_taken, now);
            if self.reconciler.is_away() {
                debounce.clear();
                if now.duration_since(last_poll) >= RETURN_POLL {
                    last_poll = now;
                    self.try_return();
                }
                continue;
            }
            if self.net.rescan_due(now) {
                if self.net.rearms() {
                    // A watch the OS dropped without saying so is back.
                    self.rearm(now);
                }
                force_rescan = true;
            }
            if self.resync.swap(false, Ordering::AcqRel) {
                self.reconciler.reported.clear();
                self.reconciler.clear();
                force_rescan = true;
            }
            if self.lost.overflow.swap(false, Ordering::AcqRel)
                | debounce.take_overflow()
                | std::mem::take(&mut force_rescan)
                | self.reconciler.take_rescan_owed()
            {
                self.rescan(true);
            }
            let mut due = debounce.due(now);
            if let Some(i) = due.iter().position(|p| p == CONFIG_REL) {
                due.remove(i);
                (self.sink)(VaultEvent::ConfigTouched);
            }
            if !due.is_empty() {
                self.reconciler.batch(due, now);
            }
            self.reconciler.settle_expired(now);
        }
        self.reconciler.clear();
    }

    fn rescan(&mut self, with_changes: bool) {
        if let Err(error) = self
            .reconciler
            .rescan(with_changes, Instant::now(), &self.stop)
        {
            tracing::error!(scope = "vault_watch", "the rescan failed: {error}");
            (self.sink)(VaultEvent::WatchFailed {
                message: error.to_string(),
                limit: false,
            });
        }
    }

    /// The vault is back: watch it again (the old watch may point at nothing) and rescan.
    fn try_return(&mut self) {
        if !is_vault_reachable(&self.root) {
            return;
        }
        match self.watcher.take() {
            Some(old) if self.stop_before_rewatch => old.stop_here(),
            old => drop(old),
        }
        match watch(&self.root, &self.tx, &self.lost) {
            Ok(watcher) => self.watcher = Some(watcher),
            Err(error) => {
                (self.sink)(VaultEvent::WatchFailed {
                    message: error.to_string(),
                    limit: false,
                });
                return;
            }
        }
        self.reconciler.come_back();
        self.rescan(true);
    }

    /// Sets the OS watch up again. The old watch is replaced only once the new one is armed: a
    /// failed re-arm leaves the watching that still works.
    fn rearm(&mut self, now: Instant) {
        match watch(&self.root, &self.tx, &self.lost) {
            Ok(watcher) => self.watcher = Some(watcher),
            Err(error) => self.report(&error, now),
        }
    }

    fn report(&mut self, error: &notify::Error, now: Instant) {
        // notify's Display names the paths (`about [...]`), and a generic message may too:
        // only the kind reaches the log, the paths stay out of it.
        let io = match &error.kind {
            notify::ErrorKind::Io(io) => Some(io.kind()),
            _ => None,
        };
        let limit = matches!(error.kind, notify::ErrorKind::MaxFilesWatch);
        let last = match limit {
            true => &mut self.last_limit,
            false => &mut self.last_error,
        };
        if last.is_some_and(|at| now.duration_since(at) < ERROR_REPORT_EVERY) {
            return;
        }
        *last = Some(now);
        tracing::warn!(
            scope = "vault_watch",
            kind = error_kind(&error.kind),
            io = ?io,
            paths = error.paths.len(),
            "the OS watcher reported an error"
        );
        (self.sink)(VaultEvent::WatchFailed {
            message: error.to_string(),
            limit,
        });
    }

    /// The vault-relative `/` path of an absolute one. The OS may report the root through a
    /// link (`/var` for `/private/var` on macOS), so the canonical root is tried too.
    fn rel_of(&self, path: &Path) -> Option<String> {
        let rest = path.strip_prefix(&self.root).ok().or_else(|| {
            let canonical = self.canonical_root.as_deref()?;
            path.strip_prefix(canonical).ok()
        })?;
        let mut rel = String::new();
        for part in rest.components() {
            if !rel.is_empty() {
                rel.push('/');
            }
            rel.push_str(part.as_os_str().to_str()?);
        }
        Some(rel)
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
