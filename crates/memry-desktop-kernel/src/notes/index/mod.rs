//! The note index (Step 13e, #3530): tier 1 of ingest, Electron's `ingest-backfill.ts` and the
//! note-state projector. The vault tier gives every file its note and row (tier 0, from
//! `stat`); this measures the file's text into `note_stats` (word and character counts,
//! snippet, cover, task ids, header tags, journal day), all through core functions.
//!
//! - **One task per open vault** does all of it, so no two passes interleave: it takes the
//!   tier's [`Applied`] facts and the `vault_reindex` requests in order ([`task`]), and parks
//!   between them.
//! - **What a fact owes.** `Added`, `Changed` and `Renamed` queue the note, worked
//!   [`IDLE_DELAY`] after the first fact that filled the queue, as `scheduleDrain` arms its
//!   timer once per burst. `Removed` drops its row. The end of the open walk (`Indexed`), a
//!   lagged subscription and a failed watcher owe a scan: the rows of notes with no markdown
//!   file are dropped, and every markdown note whose row is missing, names other bytes than its
//!   file or another journal day than its record is measured, with the queue
//!   ([`Indexer::scan`]). Nothing is worked, a reindex included, before the walk ends or a
//!   failed watcher means none will come: tier 0 goes first, and a pass beside a first walk
//!   holds its database locks.
//! - **The index converges.** A pass that does not finish (stopped, a failed write, a file that
//!   could not be read, a failed search reindex) leaves its work owed, and the next pass, after
//!   a backoff from [`RETRY_FIRST`] to [`RETRY_MAX`], pays it. Nothing waits for a file to
//!   change again, and a backoff never holds back a live fact's note. A finished pass ends the
//!   backoff.
//! - **Links, body tags and full text** have one owner, the core search reindex, which reads
//!   them from the note's document. It is owed at every open and after every pass that wrote a
//!   row, and stops when the vault closes ([`Search::reindex_until`]). It commits in batches
//!   that let go of the `data.db` writer between them; a stopped one keeps its committed
//!   batches, stays owed, and the next pass goes on after them. The links each committed batch
//!   changed stay owed with it and go to the `links` callback once a pass finishes: a note event goes out when the file's row changes, before this,
//!   so a links panel refetching on it would read the links the edit replaced.
//! - **An app write is measured before it answers** ([`NoteIndex::measure`]): a journal save
//!   sends its event once the day's row holds the saved text, so the calendar's refetch on it
//!   reads the new counts, as Electron's handler syncs its cache before it emits. Through the
//!   task, so the row has one writer; its search reindex is the next pass's. A note it leaves
//!   to a pass (the walk has not ended, the file did not read, the asker stopped waiting) goes
//!   to the `landed` callback once a pass, or the late request itself, writes its row, so the
//!   counts the asker could not wait for still reach the calendar.
//! - **Property values** go to `note_properties` with the row, typed by the definitions
//!   (`setNoteProperties`). A pass first reads again the notes holding a name whose definition
//!   changed type since their rows were written (`retypeIndexedProperties`), and every note when
//!   the index never recorded the definitions (an index from before the rows were filled). A
//!   definition command asks for that pass ([`NoteIndex::retype`]).
//! - **A property read with no definition is typed by a learned type**, the type it was first
//!   read with ([`learn`], `learnCanonicalPropertyType`); the next pass retypes the rows that
//!   hold it.
//! - **Not measured:** a file in the large-file class (Electron streams it; a follow-up).
//! - [`NoteIndex::reindex`] measures every note again, through the task once the open walk
//!   ended (`vault_reindex` asks with [`NoteIndex::ask_reindex`] and answers at once), and
//!   reports its progress at most once per [`PROGRESS_INTERVAL`], never backwards, ending at
//!   the total once every file was read. The open's pass, the first after the walk, reports
//!   the same way (Electron's `indexVault` on open, `0` of `0` included): the renderer
//!   refreshes the notes list on it. A close or a failed write ends a pass without the total,
//!   and the pass that pays the rest does not report.
//! - **Indexing, as the vault status says it** ([`NoteIndex::indexing`]): from the open to the
//!   end of the pass that reports it (Electron's open-time build: a stopped or failed pass and
//!   a close end it too), and from a reindex's request to its answer (Electron's `reindex`),
//!   at the last step either reported. Each change goes to the shell as
//!   [`IndexReport::Indexing`], which sends the status again.
//!
//! [`Search::reindex_until`]: memry_core::api::search::Search::reindex_until

mod date_pills;
mod learn;
mod pass;
mod progress;
mod task;

#[cfg(feature = "test-hooks")]
use std::collections::BTreeSet;
#[cfg(feature = "test-hooks")]
use std::path::{Path, PathBuf};
#[cfg(feature = "test-hooks")]
use std::sync::Condvar;
use std::sync::mpsc::RecvTimeoutError;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use memry_core::api::errors::StorageError;
pub use memry_core::domain::search::LinkChanges;
use tokio::sync::broadcast::Receiver;

pub use pass::Indexer;
pub use progress::{IndexProgress, ProgressThrottle};
pub use task::{OpenBuild, TaskEvents, TaskHandle, TaskInbox, task_channel};

use crate::session::{OpenStage, Session};
use crate::vault::consumer::{Applied, VaultTier};

/// How long after the first queued fact the queue is worked (`IDLE_DELAY_MS`): a burst of
/// adds lands first.
pub const IDLE_DELAY: Duration = Duration::from_millis(500);
/// Progress goes out at most this often during a reindex.
pub const PROGRESS_INTERVAL: Duration = Duration::from_millis(250);
/// Files measured per core write, at most.
pub const BATCH: usize = 200;
/// File text one core write carries, at most: a batch of large notes stays small in memory.
pub const BATCH_BYTES: usize = 8 * 1024 * 1024;
/// The wait before the first retry of a pass that did not finish; doubled per failure.
pub const RETRY_FIRST: Duration = Duration::from_secs(1);
/// The longest wait between retries.
pub const RETRY_MAX: Duration = Duration::from_secs(300);
/// How long an app write waits for its note to be measured: a save is not held behind a long
/// reindex, whose pass measures the note anyway.
pub const MEASURE_WAIT: Duration = Duration::from_secs(2);

#[derive(Debug, Clone, thiserror::Error)]
pub enum IndexError {
    #[error("no vault is open")]
    NotOpen,
    /// The vault is open but its index task did not start, or stopped.
    #[error("the note index is not running for this vault")]
    NotRunning,
    #[error(transparent)]
    Storage(#[from] StorageError),
}

/// What one pass did.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Backfilled {
    /// Notes the pass was given.
    pub listed: usize,
    /// Rows written.
    pub indexed: usize,
    /// Missing, or in the large-file class.
    pub skipped: usize,
    /// Could not be read: owed to the next pass.
    pub unread: usize,
}

/// The index of the open vault, as the app's commands reach it.
enum Slot {
    Closed,
    /// `start` waits for the background task, which takes it.
    Open {
        handle: TaskHandle,
        start: Option<(Receiver<Applied>, TaskInbox)>,
    },
    /// The open's task did not start, or ended on an error.
    Failed,
}

/// What the index tells the shell, on the task's thread or a reindex's asker's.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IndexReport {
    /// A step of an open's pass: the renderer refreshes the notes list on it.
    Progress(IndexProgress),
    /// [`NoteIndex::indexing`] changed: the shell sends the vault status again.
    Indexing,
    /// A pass minted tag definitions: a tag list read before showed the default colour of a
    /// name the mint coloured otherwise, so the renderer reads the tags again.
    TagsDefined,
}

type Report = Arc<dyn Fn(IndexReport) + Send + Sync>;

/// What the vault status says the index is doing.
#[derive(Default)]
struct Indexing {
    /// The open's build: from the open to the end of the pass that reports it.
    building: bool,
    /// The open's build ended with a pass after the walk's `Indexed`: the rows hold every note
    /// the open walk offered ([`NoteIndex::wait_built`]).
    built: bool,
    /// Reindexes asked and not answered yet.
    asked: usize,
    /// The last step either reported; `0` of `0` before the first.
    step: IndexProgress,
}

impl Indexing {
    fn now(&self) -> Option<IndexProgress> {
        (self.building || self.asked > 0).then_some(self.step)
    }

    /// Starts indexing: a step left from earlier work is not this work's.
    fn start(&mut self) {
        if self.now().is_none() {
            self.step = IndexProgress::default();
        }
    }
}

/// Changes what [`NoteIndex::indexing`] says, then tells the shell, with the lock released.
fn set_indexing(indexing: &Mutex<Indexing>, report: &Report, change: impl FnOnce(&mut Indexing)) {
    change(&mut lock(indexing));
    report(IndexReport::Indexing);
}

/// Counts a reindex as asked until it is answered, however it ends.
struct Asked {
    indexing: Arc<Mutex<Indexing>>,
    report: Report,
}

impl Asked {
    fn new(index: &NoteIndex) -> Self {
        set_indexing(&index.indexing, &index.report, |state| {
            state.start();
            state.asked += 1;
        });
        Self {
            indexing: index.indexing.clone(),
            report: index.report.clone(),
        }
    }
}

impl Drop for Asked {
    fn drop(&mut self) {
        set_indexing(&self.indexing, &self.report, |state| state.asked -= 1);
    }
}

/// A reindex the open vault's task took ([`NoteIndex::ask_reindex`]): [`NoteIndex::indexing`]
/// says so until it is answered or this is dropped.
pub struct Reindexing {
    answer: task::Answer,
    _asked: Asked,
}

impl Reindexing {
    /// Blocks until the task answers, which waits out a running first sync (#5409); `None` when
    /// the vault closed or its task ended first.
    pub fn wait(self) -> Option<Result<Backfilled, IndexError>> {
        self.answer.recv().ok()
    }
}

/// Ends the open's build however its task ends, a panic included: no "Indexing…" outlives the
/// task. A task of an earlier open leaves the next open's build alone.
struct BuildEnds<'a>(&'a NoteIndex, &'a TaskHandle);

impl Drop for BuildEnds<'_> {
    fn drop(&mut self) {
        let BuildEnds(index, handle) = self;
        // The slot stays locked across the change, so a next open cannot start its build in
        // between; both locks are released before the shell hears of it.
        let ended = {
            let slot = lock(&index.slot);
            let other = matches!(&*slot, Slot::Open { handle: open, .. } if !open.same(handle));
            !other && std::mem::replace(&mut lock(&index.indexing).building, false)
        };
        if ended {
            (index.report)(IndexReport::Indexing);
        }
    }
}

/// The note index of whichever vault is open. The app holds one.
pub struct NoteIndex {
    tier: Arc<VaultTier>,
    slot: Mutex<Slot>,
    indexing: Arc<Mutex<Indexing>>,
    report: Report,
    links: Box<dyn Fn(LinkChanges) + Send + Sync>,
    landed: Box<dyn Fn(&str) + Send + Sync>,
}

impl NoteIndex {
    /// `report` gets the progress of each open's pass, each change of [`Self::indexing`] and
    /// each mint of tag definitions, `links` the links each pass changed once it committed them
    /// (`NoteLinksChangedEvent`), and `landed` each note [`Self::measure`] left to a pass once a pass wrote its row, all on the
    /// task's thread (a reindex's request and answer on its asker's).
    pub fn new(
        tier: Arc<VaultTier>,
        report: impl Fn(IndexReport) + Send + Sync + 'static,
        links: impl Fn(LinkChanges) + Send + Sync + 'static,
        landed: impl Fn(&str) + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            tier,
            slot: Mutex::new(Slot::Closed),
            indexing: Arc::default(),
            report: Arc::new(report),
            links: Box::new(links),
            landed: Box::new(landed),
        })
    }

    /// Runs the index task as a background task of every open, and stops it at the close. Each
    /// open's build hands its rows to the project link repair ([`super::project_links`]).
    pub fn register(self: &Arc<Self>, session: &Session) {
        let index = self.clone();
        // A stage before `Watcher`, whose walk publishes `Indexed`: the background task starts
        // after the open, by when a small vault's walk may have ended.
        session.on_open(
            "note-index",
            OpenStage::LockGuard,
            Arc::new(move |_| {
                let (handle, inbox) = task_channel();
                let start = Some((index.tier.subscribe(), inbox));
                *lock(&index.slot) = Slot::Open { handle, start };
                // The session sends the open's status after its hooks: it reads this. A step
                // left from the vault before is not this open's.
                let mut indexing = lock(&index.indexing);
                indexing.step = IndexProgress::default();
                indexing.building = true;
                indexing.built = false;
                Ok(())
            }),
        );
        let index = self.clone();
        session.on_background(
            "note-index",
            Arc::new(move |vault, cancel| {
                let started = match &mut *lock(&index.slot) {
                    Slot::Open { handle, start } => start.take().map(|s| (handle.clone(), s)),
                    _ => None,
                };
                // The slot is not this open's (a close came first): it is left as it is.
                let Some((handle, (facts, inbox))) = started else {
                    return Err("the open subscribed no facts".into());
                };
                let _build = BuildEnds(&index, &handle);
                let ended = Indexer::new(vault, index.tier.store()).run(
                    facts,
                    inbox,
                    cancel,
                    TaskEvents {
                        report: &|build| index.open_build(&handle, build),
                        announce: &index.links,
                        landed: &index.landed,
                        defined: &|| (index.report)(IndexReport::TagsDefined),
                    },
                );
                if ended.is_err() {
                    let mut slot = lock(&index.slot);
                    if matches!(&*slot, Slot::Open { handle: open, .. } if open.same(&handle)) {
                        *slot = Slot::Failed;
                    }
                }
                ended
            }),
        );
        super::project_links::register(self, &self.tier, session);
        let index = self.clone();
        // Wakes the parked task: the close's cancel token alone does not.
        session.on_close(
            "note-index",
            Arc::new(move |_| {
                if let Slot::Open { handle, .. } =
                    std::mem::replace(&mut *lock(&index.slot), Slot::Closed)
                {
                    handle.stop();
                }
                // No vault is open, so there is no status to send again.
                let mut indexing = lock(&index.indexing);
                indexing.building = false;
                indexing.built = false;
            }),
        );
    }

    /// Measures every note of the open vault again, through its task, once the open walk ended
    /// and after the pass the task is in. Blocks; `progress` is called on the task's thread,
    /// after [`Self::indexing`] names the step.
    pub fn reindex(
        &self,
        progress: impl FnMut(IndexProgress) + Send + 'static,
    ) -> Result<Backfilled, IndexError> {
        self.ask_reindex(progress)?
            .wait()
            .unwrap_or_else(|| Err(self.gone()))
    }

    /// Asks the open vault's task for a [`Self::reindex`] and returns once it took the request,
    /// without waiting for the answer, which a running first sync holds back.
    pub fn ask_reindex(
        &self,
        mut progress: impl FnMut(IndexProgress) + Send + 'static,
    ) -> Result<Reindexing, IndexError> {
        let handle = match &*lock(&self.slot) {
            Slot::Closed => return Err(IndexError::NotOpen),
            Slot::Failed => return Err(IndexError::NotRunning),
            Slot::Open { handle, .. } => handle.clone(),
        };
        let asked = Asked::new(self);
        let (indexing, report) = (self.indexing.clone(), self.report.clone());
        let answer = handle.reindex(Box::new(move |step| {
            set_indexing(&indexing, &report, |state| state.step = step);
            progress(step);
        }));
        let answer = answer.ok_or_else(|| self.gone())?;
        Ok(Reindexing {
            answer,
            _asked: asked,
        })
    }

    /// While the open's build runs or a reindex is asked and not answered, the last step either
    /// reported (`0` of `0` before the first).
    pub fn indexing(&self) -> Option<IndexProgress> {
        lock(&self.indexing).now()
    }

    /// The open's build as the task of `handle` tells it; a task of an earlier open is not heard.
    fn open_build(&self, handle: &TaskHandle, build: OpenBuild) {
        let current =
            matches!(&*lock(&self.slot), Slot::Open { handle: open, .. } if open.same(handle));
        if !current {
            return;
        }
        match build {
            OpenBuild::Owed => set_indexing(&self.indexing, &self.report, |state| {
                state.start();
                state.building = true;
                state.built = false;
            }),
            OpenBuild::Step(step) => {
                set_indexing(&self.indexing, &self.report, |state| state.step = step);
                (self.report)(IndexReport::Progress(step));
            }
            OpenBuild::Ended { walked } => set_indexing(&self.indexing, &self.report, |state| {
                state.building = false;
                state.built = walked;
            }),
        }
    }

    /// Measures one note of the open vault now, through its task, once the open walk ended:
    /// `false` when it is left to a pass (the walk has not ended, the file did not read, or
    /// the task did not answer within [`MEASURE_WAIT`]), whose row then goes to `landed`.
    /// Blocks.
    pub fn measure(&self, note_id: &str) -> Result<bool, IndexError> {
        let handle = match &*lock(&self.slot) {
            Slot::Closed => return Err(IndexError::NotOpen),
            Slot::Failed => return Err(IndexError::NotRunning),
            Slot::Open { handle, .. } => handle.clone(),
        };
        let Some(answer) = handle.measure(note_id.to_owned()) else {
            return Err(self.gone());
        };
        match answer.recv_timeout(MEASURE_WAIT) {
            Ok(measured) => measured,
            Err(RecvTimeoutError::Timeout) => Ok(false),
            Err(RecvTimeoutError::Disconnected) => Err(self.gone()),
        }
    }

    /// Blocks until the open's build ended, so the rows hold every note the open walk offered
    /// (Electron resumes its jobs after `indexVault`). `false` when `cancel` says so, or the vault
    /// closed or its task ended first: a job that reads the rows waits for the next open.
    pub fn wait_built(&self, cancel: &dyn Fn() -> bool) -> bool {
        loop {
            if cancel() || !matches!(&*lock(&self.slot), Slot::Open { .. }) {
                return false;
            }
            if lock(&self.indexing).built {
                return true;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Reads again, in a pass of the open vault's task, the notes whose property rows were
    /// typed by definitions that changed since. Nothing when no vault is open.
    pub fn retype(&self) {
        if let Slot::Open { handle, .. } = &*lock(&self.slot) {
            handle.retype();
        }
    }

    /// Why a request got no answer: the vault closed, or its task ended.
    fn gone(&self) -> IndexError {
        match &*lock(&self.slot) {
            Slot::Closed => IndexError::NotOpen,
            _ => IndexError::NotRunning,
        }
    }
}

/// The vault roots whose index task waits after answering a reindex's askers.
#[cfg(feature = "test-hooks")]
static ANSWER_HELD: (Mutex<BTreeSet<PathBuf>>, Condvar) =
    (Mutex::new(BTreeSet::new()), Condvar::new());

/// Test hook: the index task of the vault at `root` waits after it answered a reindex's askers,
/// until the guard drops, so an asker reads [`NoteIndex::indexing`] before the task goes on.
#[cfg(feature = "test-hooks")]
#[doc(hidden)]
#[must_use]
pub fn hold_after_reindex_answer(root: &Path) -> HeldAfterAnswer {
    lock(&ANSWER_HELD.0).insert(root.to_path_buf());
    HeldAfterAnswer(root.to_path_buf())
}

/// [`hold_after_reindex_answer`]'s guard.
#[cfg(feature = "test-hooks")]
#[doc(hidden)]
pub struct HeldAfterAnswer(PathBuf);

#[cfg(feature = "test-hooks")]
impl Drop for HeldAfterAnswer {
    fn drop(&mut self) {
        lock(&ANSWER_HELD.0).remove(&self.0);
        ANSWER_HELD.1.notify_all();
    }
}

/// The task's side of [`hold_after_reindex_answer`].
#[cfg(feature = "test-hooks")]
fn after_reindex_answer(root: &Path) {
    let (held, released) = &ANSWER_HELD;
    drop(
        released
            .wait_while(lock(held), |held| held.contains(root))
            .unwrap_or_else(PoisonError::into_inner),
    );
}

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}
