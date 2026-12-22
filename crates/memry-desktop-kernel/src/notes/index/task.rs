//! The index task of one open vault: what the facts owe, when it is paid, and the `vault_reindex`
//! and app-write measure requests, in one loop that parks until a fact, a request or the owed work's time.

use std::collections::BTreeSet;
use std::sync::Arc;
use std::sync::mpsc as reply;
use std::time::Instant;

use memry_core::domain::search::LinkChanges;
use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::RecvError;
use tokio::sync::mpsc;

use super::pass::{Indexer, Pass};
use super::{
    Backfilled, IDLE_DELAY, IndexError, IndexProgress, PROGRESS_INTERVAL, ProgressThrottle,
    RETRY_FIRST, RETRY_MAX,
};
use crate::session::projection::CancelToken;
use crate::vault::consumer::Applied;
use crate::vault::watch::VaultEvent;

pub type Progress = Box<dyn FnMut(IndexProgress) + Send>;

/// The open's build, as the task tells it. Owed from the open, and again at the walk's end, to
/// the end of the pass that reports it (stopped or failed included), or of the reindexes that
/// took it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenBuild {
    /// Owed again: the walk ended after a pass had taken it.
    Owed,
    /// A step of the pass that reports it.
    Step(IndexProgress),
    /// `walked`: the pass ran after the walk's `Indexed`, so the rows hold every note the walk
    /// offered. A pass before it (a failed watcher's, a lag's) ends the build all the same.
    Ended { walked: bool },
}
pub type Answer = reply::Receiver<Result<Backfilled, IndexError>>;
type Reply = reply::Sender<Result<Backfilled, IndexError>>;
pub type Measured = reply::Receiver<Result<bool, IndexError>>;

enum Command {
    Reindex {
        progress: Progress,
        answer: Reply,
    },
    Measure {
        note_id: String,
        answer: reply::Sender<Result<bool, IndexError>>,
    },
    /// The definitions may have changed: a pass checks the rows' types.
    Retype,
    Stop,
}

/// Sends a task its requests.
#[derive(Clone)]
pub struct TaskHandle(Arc<mpsc::UnboundedSender<Command>>);

/// What a task reads its requests from.
pub struct TaskInbox(mpsc::UnboundedReceiver<Command>);

pub fn task_channel() -> (TaskHandle, TaskInbox) {
    let (sender, receiver) = mpsc::unbounded_channel();
    (TaskHandle(Arc::new(sender)), TaskInbox(receiver))
}

impl TaskHandle {
    /// Ends the task once its current pass stopped.
    pub fn stop(&self) {
        // A task that already ended needs no stop.
        let _ = self.0.send(Command::Stop);
    }

    /// Asks for a reindex, run once the open walk ended; `None` when the task already ended.
    /// Its progress is the shared pass's, throttled by the task.
    pub fn reindex(&self, progress: Progress) -> Option<Answer> {
        let (answer, receiver) = reply::channel();
        self.0
            .send(Command::Reindex { progress, answer })
            .ok()
            .map(|()| receiver)
    }

    /// Asks for one note measured now; `None` when the task already ended.
    pub fn measure(&self, note_id: String) -> Option<Measured> {
        let (answer, receiver) = reply::channel();
        self.0
            .send(Command::Measure { note_id, answer })
            .ok()
            .map(|()| receiver)
    }

    /// Asks for a pass that reads again the notes whose property rows the definitions typed
    /// otherwise; a task that already ended needs none.
    pub fn retype(&self) {
        let _ = self.0.send(Command::Retype);
    }

    pub(super) fn same(&self, other: &TaskHandle) -> bool {
        Arc::ptr_eq(&self.0, &other.0)
    }
}

/// Where the open walk is, as the facts tell it. Nothing is worked, a reindex included, until
/// it ended or cannot come: a pass beside the walk holds the database locks tier 0 needs.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
enum Walk {
    /// The walk waits for the watcher's first `Rescanned`.
    #[default]
    Before,
    /// The watcher failed before its first pass ended, so no walk may come: the work starts.
    /// A `Rescanned` after it still starts the walk.
    Failed,
    /// From the first `Rescanned` to `Indexed`. A watcher failure inside the walk does not end
    /// it: `Indexed` follows.
    During,
    /// `Indexed`, or facts were lost and it may have been one of them.
    Ended,
}

/// The work the facts owe and its time.
#[derive(Default)]
struct Owed {
    queue: BTreeSet<String>,
    scan: bool,
    /// The core search reindex (links, body tags, full text), with the relation values written
    /// since the last announce, which go out with the links it changes.
    links: Option<LinkChanges>,
    /// A pass, for the property rows' types alone.
    retype: bool,
    walk: Walk,
    /// The walk's `Indexed` was seen; a lag that lost it leaves this unset for the open.
    indexed: bool,
    /// The open's pass progress (`indexVault` on open) goes out with the next pass: the
    /// renderer refreshes the notes list on it.
    report: bool,
    /// Every note's tags are owed definitions (the open's sweep), until a mint for them all
    /// succeeded: a pass that failed, or whose mint did, leaves it to the next.
    sweep: bool,
    due: Option<Instant>,
    failures: u32,
    /// The notes an app write asked measured that were left to a pass: `landed` is told when
    /// a pass writes their rows.
    awaited: BTreeSet<String>,
}

impl Owed {
    /// Due [`IDLE_DELAY`] from the first fact of a burst, and no later: a retry's backoff does
    /// not hold back a live edit.
    fn arm(&mut self) {
        let soon = Instant::now() + IDLE_DELAY;
        self.due = Some(self.due.map_or(soon, |due| due.min(soon)));
    }

    /// A type was learned: the rows holding its name are owed it.
    fn learned(&mut self) {
        self.retype = true;
        self.arm();
    }

    fn owe_scan(&mut self) {
        self.scan = true;
        self.arm();
    }

    fn end_walk(&mut self) {
        self.walk = Walk::Ended;
        self.owe_scan();
    }

    fn walked(&self) -> bool {
        matches!(self.walk, Walk::Failed | Walk::Ended)
    }

    /// When the owed work is due; `None` while nothing is owed or the walk has not ended. A
    /// search reindex alone is not due while a first sync holds it (`first_sync`, #5409).
    fn next(&self, first_sync: bool) -> Option<Instant> {
        let links = self.links.is_some() && !first_sync;
        let owed = self.scan || links || self.retype || !self.queue.is_empty();
        (self.walked() && owed).then(|| self.due.unwrap_or_else(Instant::now))
    }

    /// What a pass over the queued `ids` (and a scan, `scan`) leaves owed.
    fn settle(&mut self, ids: BTreeSet<String>, scan: bool, outcome: &Result<Pass, IndexError>) {
        if let Ok(pass) = outcome
            && pass.learned
        {
            self.learned();
        }
        match outcome {
            Ok(pass) if pass.stopped => {
                self.queue.extend(ids);
                self.scan |= scan;
            }
            Ok(pass) if pass.unread.is_empty() && (self.links.is_none() || pass.held) => {
                self.failures = 0;
            }
            Ok(pass) => {
                tracing::warn!(
                    scope = "note_index",
                    unread = pass.unread.len(),
                    links_owed = self.links.is_some(),
                    "the pass did not finish: retrying"
                );
                self.retry(pass.unread.iter().cloned().collect());
            }
            Err(error) => {
                tracing::warn!(scope = "note_index", "index pass failed, retrying: {error}");
                self.retry(ids);
            }
        }
    }

    /// `landed` told of each awaited note the pass wrote a row for.
    fn land(&mut self, outcome: &Result<Pass, IndexError>, landed: &dyn Fn(&str)) {
        let Ok(pass) = outcome else {
            return;
        };
        for note_id in &pass.written {
            if self.awaited.remove(note_id) {
                landed(note_id);
            }
        }
    }

    /// A pass did not finish: its notes and a scan are owed again, after a backoff.
    fn retry(&mut self, notes: BTreeSet<String>) {
        self.queue.extend(notes);
        self.scan = true;
        self.failures += 1;
        let delay = RETRY_FIRST.saturating_mul(1 << self.failures.min(16).saturating_sub(1));
        self.due = Some(Instant::now() + delay.min(RETRY_MAX));
    }
}

/// What the task tells its owner, on the task's thread.
pub struct TaskEvents<'a> {
    /// The open's build (owed at the start).
    pub report: &'a dyn Fn(OpenBuild),
    /// The links each pass changed, once committed.
    pub announce: &'a dyn Fn(LinkChanges),
    /// Each note a measure request left to a pass, once a pass wrote its row.
    pub landed: &'a dyn Fn(&str),
    /// A pass minted tag definitions, once committed.
    pub defined: &'a dyn Fn(),
}

impl Indexer {
    /// The task: facts and requests in, passes out, until the handle stops it or `cancel` is
    /// seen. Errs only when it could not start. What it did goes to `events`.
    pub fn run(
        &self,
        facts: Receiver<Applied>,
        inbox: TaskInbox,
        cancel: &CancelToken,
        events: TaskEvents<'_>,
    ) -> Result<(), String> {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_time()
            .build()
            .map_err(|error| format!("the note index task has no runtime: {error}"))?;
        runtime.block_on(self.serve(facts, inbox, cancel, events));
        Ok(())
    }

    async fn serve(
        &self,
        mut facts: Receiver<Applied>,
        inbox: TaskInbox,
        cancel: &CancelToken,
        events: TaskEvents<'_>,
    ) {
        let TaskEvents {
            report,
            announce,
            landed,
            defined,
        } = events;
        let TaskInbox(mut commands) = inbox;
        // Owed at every open: a pass that wrote rows may have ended before its search reindex.
        // The open's report too: a watcher that failed before any walk still refreshes the list.
        let mut owed = Owed {
            links: Some(LinkChanges::default()),
            report: true,
            sweep: true,
            ..Owed::default()
        };
        let mut waiting: Vec<(Progress, Reply)> = Vec::new();
        // One throttle for the askers' shared pass, until it answers them: a pass a first sync
        // held and its rerun never report backwards, but for the rerun's last step, which ends
        // the askers' progress. An asker that joins during the hold is told no step before the
        // held pass's, so the shared `NoteIndex::indexing` never goes back.
        let mut shared = ProgressThrottle::new(PROGRESS_INTERVAL);
        // The indexer holds its sender, so `changed` never ends while this runs.
        let mut first_sync = self.first_sync.subscribe();
        while !cancel.is_cancelled() {
            // An asked reindex stays pending while a first sync runs, which holds its search
            // reindex (#5409): its answer says the search is current. The inbox is read first,
            // so one pass answers every asker already waiting when it starts; one asked during
            // it waits in the inbox for a pass of its own.
            if owed.walked()
                && !waiting.is_empty()
                && !self.first_sync.is_running()
                && commands.is_empty()
            {
                // A reindex reports through its askers' callbacks, which refresh the list. The
                // open's build ends after it, once the rows hold every note, and before the
                // askers hear: an asker that failed reads `NoteIndex::indexing` for the status
                // carrying its error, which then says the indexing ended.
                let carried = std::mem::take(&mut owed.report);
                let mut progress = |step| {
                    if shared.offer(step, Instant::now()) {
                        for (asker, _) in &mut waiting {
                            asker(step);
                        }
                    }
                };
                let outcome =
                    self.reindex(&mut owed, &mut progress, cancel, announce, landed, defined);
                if carried {
                    report(OpenBuild::Ended {
                        walked: owed.indexed,
                    });
                }
                // `None`: a first sync that started meanwhile held its search reindex, and every
                // asker waits for it to end, as one asked during it does.
                if let Some(done) = outcome {
                    shared = ProgressThrottle::new(PROGRESS_INTERVAL);
                    for (_, answer) in waiting.drain(..) {
                        // The asker may have gone; the work is done either way.
                        let _ = answer.send(done.clone());
                    }
                    #[cfg(feature = "test-hooks")]
                    super::after_reindex_answer(&self.root);
                }
            }
            let next = owed.next(self.first_sync.is_running());
            let wake = tokio::time::Instant::from_std(next.unwrap_or_else(Instant::now));
            tokio::select! {
                biased;
                command = commands.recv() => match command {
                    Some(Command::Reindex { progress, answer }) => waiting.push((progress, answer)),
                    Some(Command::Measure { note_id, answer }) => {
                        let measured = self.measure(&mut owed, note_id.clone());
                        let now = matches!(measured, Ok(true));
                        // An asker that stopped waiting learns of the row from `landed`.
                        if answer.send(measured).is_err() && now {
                            landed(&note_id);
                        } else if !now {
                            owed.awaited.insert(note_id);
                        }
                    }
                    Some(Command::Retype) => {
                        owed.retype = true;
                        owed.arm();
                    }
                    Some(Command::Stop) | None => return,
                },
                fact = facts.recv() => match fact {
                    Ok(fact) => self.take(&mut owed, fact, report),
                    Err(RecvError::Lagged(missed)) => {
                        tracing::warn!(scope = "note_index", missed, "facts were lost: scanning");
                        owed.end_walk();
                    }
                    Err(RecvError::Closed) => return,
                },
                // A first sync that ended makes a held reindex due.
                _ = first_sync.changed() => {}
                () = tokio::time::sleep_until(wake), if next.is_some() => {
                    let carried = std::mem::take(&mut owed.report);
                    let step = |step| report(OpenBuild::Step(step));
                    let steps = carried.then_some(&step as &dyn Fn(IndexProgress));
                    self.work(&mut owed, cancel, steps, announce, landed, defined);
                    if carried {
                        report(OpenBuild::Ended { walked: owed.indexed });
                    }
                }
            }
        }
    }

    fn take(&self, owed: &mut Owed, fact: Applied, report: &dyn Fn(OpenBuild)) {
        match fact {
            Applied::Added { note_id, .. }
            | Applied::Changed { note_id, .. }
            | Applied::Renamed { note_id, .. } => {
                owed.queue.insert(note_id);
                // Binary notes skip file measurement but still have a search row.
                owed.links.get_or_insert_default();
                owed.arm();
            }
            Applied::Removed { note_id, .. } => {
                owed.queue.remove(&note_id);
                if let Err(error) = self.search.forget_note_stats(&note_id) {
                    tracing::warn!(scope = "note_index", note_id, "row not dropped: {error}");
                    owed.owe_scan();
                }
            }
            // The walk's end owes the open's report, even when a pass before it (a failed
            // watcher's, or a lag's) took it: the walk's pass is what fills the list.
            Applied::Indexed { .. } => {
                if !std::mem::replace(&mut owed.report, true) {
                    report(OpenBuild::Owed);
                }
                owed.sweep = true;
                owed.indexed = true;
                owed.end_walk();
            }
            Applied::Vault(VaultEvent::Rescanned { .. }) => {
                if matches!(owed.walk, Walk::Before | Walk::Failed) {
                    owed.walk = Walk::During;
                }
            }
            Applied::Vault(VaultEvent::WatchFailed { .. }) => {
                if owed.walk == Walk::Before {
                    owed.walk = Walk::Failed;
                }
                owed.owe_scan();
            }
            // The write it follows published its `Changed` (which indexes pulled tags); a lock's
            // revert leaves the file as its row names it.
            Applied::OutsideEditKept { .. }
            | Applied::TagsPulled { .. }
            | Applied::LockRestored { .. }
            | Applied::Vault(_)
            | Applied::JournalFollowed
            | Applied::FolderChanged { .. } => {}
        }
    }

    /// One pass over what is owed. With `report`, its progress goes out as a reindex's does:
    /// throttled, never backwards, ending at the total once every file was read.
    fn work(
        &self,
        owed: &mut Owed,
        cancel: &CancelToken,
        report: Option<&dyn Fn(IndexProgress)>,
        announce: &dyn Fn(LinkChanges),
        landed: &dyn Fn(&str),
        defined: &dyn Fn(),
    ) {
        let ids = std::mem::take(&mut owed.queue);
        let scan = std::mem::take(&mut owed.scan);
        owed.retype = false;
        owed.due = None;
        let stop = || cancel.is_cancelled();
        let mut throttle = ProgressThrottle::new(PROGRESS_INTERVAL);
        let mut progress = |step| {
            if let Some(report) = report
                && throttle.offer(step, Instant::now())
            {
                report(step);
            }
        };
        let outcome = self.typing().and_then(|mut typing| {
            let notes = if typing.all {
                self.scan(true)?
            } else {
                self.listed(scan, &ids, &mut typing)?
            };
            self.pass(
                notes,
                typing,
                &mut owed.links,
                &stop,
                &mut progress,
                announce,
            )
        });
        // The sweep mints for every note, a later pass for the files it read. A pass a first
        // sync held mints nothing, and the reindex run once it ended reads no file: it owes the
        // sweep (#5409).
        if let Ok(pass) = &outcome
            && pass.held
        {
            owed.sweep = true;
        }
        if let Ok(pass) = &outcome
            && pass.reindexed
        {
            let only = (!owed.sweep).then(|| pass.written.clone());
            if self.define_tags(only, defined) {
                owed.sweep = false;
            }
        }
        owed.settle(ids, scan, &outcome);
        owed.land(&outcome, landed);
    }

    /// One note measured now, an app write's (`NoteIndex::measure`); `false` when it is left to
    /// a pass: the walk has not ended, or the file did not read. Its search reindex is owed to
    /// the next pass, as the write's own fact owes it.
    fn measure(&self, owed: &mut Owed, note_id: String) -> Result<bool, IndexError> {
        if !owed.walked() {
            return Ok(false);
        }
        owed.arm();
        let refs = owed.links.get_or_insert_default();
        let measured = self.measure_now(&note_id, refs);
        if !matches!(measured, Ok(true)) {
            owed.queue.insert(note_id);
        }
        measured
    }

    /// Every note measured again, the queue and an owed scan with it; `None` when a first sync
    /// held its search reindex, which is still owed.
    fn reindex(
        &self,
        owed: &mut Owed,
        progress: &mut dyn FnMut(IndexProgress),
        cancel: &CancelToken,
        announce: &dyn Fn(LinkChanges),
        landed: &dyn Fn(&str),
        defined: &dyn Fn(),
    ) -> Option<Result<Backfilled, IndexError>> {
        let ids = std::mem::take(&mut owed.queue);
        let scan = std::mem::take(&mut owed.scan);
        owed.retype = false;
        let stop = || cancel.is_cancelled();
        let outcome = self.scan(true).map_err(IndexError::from).and_then(|notes| {
            let typing = self.typing_all()?;
            self.pass(notes, typing, &mut owed.links, &stop, progress, announce)
        });
        if let Ok(pass) = &outcome
            && pass.reindexed
            && self.define_tags(None, defined)
        {
            owed.sweep = false;
        }
        owed.settle(ids, scan, &outcome);
        owed.land(&outcome, landed);
        match outcome {
            Ok(pass) if pass.stopped => Some(Err(IndexError::NotOpen)),
            Ok(pass) if pass.held => None,
            Ok(pass) => Some(Ok(pass.done)),
            Err(error) => Some(Err(error)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn finished(unread: &[&str]) -> Result<Pass, IndexError> {
        Ok(Pass {
            done: Backfilled::default(),
            unread: unread.iter().map(|id| (*id).to_owned()).collect(),
            stopped: false,
            written: Vec::new(),
            learned: false,
            reindexed: false,
            held: false,
        })
    }

    /// A search reindex a first sync held stays owed with no backoff, and is due once the first
    /// sync ended (#5409).
    #[test]
    fn a_held_reindex_stays_owed_and_is_due_once_the_first_sync_ended() {
        let mut owed = Owed {
            links: Some(LinkChanges::default()),
            walk: Walk::Ended,
            ..Owed::default()
        };
        let mut held = finished(&[]);
        if let Ok(pass) = &mut held {
            pass.held = true;
        }
        owed.settle(BTreeSet::new(), false, &held);
        assert_eq!(owed.failures, 0);
        assert!(owed.links.is_some() && !owed.scan && owed.queue.is_empty());
        assert_eq!(owed.next(true), None, "not due while the first sync runs");
        assert!(owed.next(false).is_some(), "due once it ended");
    }

    /// A pass that finished, a reindex's included, starts the next backoff from the first step.
    #[test]
    fn a_finished_pass_ends_the_backoff() {
        let mut owed = Owed::default();
        for _ in 0..3 {
            owed.settle(BTreeSet::new(), true, &finished(&["unread"]));
        }
        assert_eq!(owed.failures, 3);
        assert!(owed.queue.contains("unread") && owed.scan);
        owed.settle(BTreeSet::new(), false, &finished(&[]));
        assert_eq!(owed.failures, 0);
    }
}
