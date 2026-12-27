//! The consumer's thread: takes the watcher's facts from a bounded queue and applies them one
//! at a time, runs the open walk after the session's first `Rescanned` (the owed moves that
//! changed what their file is first, [`super::identity::NoteIdentity::settle_crossings`]) and
//! then the open's
//! `after_walk` (the write-back's reconcile), and asks the watcher to report again a path
//! whose fact could not be applied.
//!
//! The watcher's sink never blocks. When the queue is full the facts that do not fit are
//! dropped; the queued ones are still applied, and the watcher is asked to resync: it forgets
//! what it reported and rescans against the rows, which hold what was applied, so every
//! dropped fact is found again. One resync waits for the `Rescanned` of the one before it,
//! and when that pass overflowed too the next waits longer: a flood the consumer cannot keep
//! up with costs a resync now and then, never a loop. When the identity adopts nothing, a
//! resync reads and reports no file without a row except one that can be a moved note
//! (`NewFiles::PairOnly`), so such files cannot flood it.

use std::collections::BTreeSet;
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, SyncSender, TrySendError, sync_channel};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

mod preparing;
mod retries;

use preparing::Preparing;
use retries::Retries;

use super::Applied;
use super::apply::{Applier, Step};
use super::walked::{Found, Walked};
use crate::vault::activity::ScanActivity;
use crate::vault::file_types::{FileType, extension, file_type_of_extension};
use crate::vault::walk::{Limits, walk_vault_with};
use crate::vault::watch::filter::WatchFilter;
use crate::vault::watch::{EventSink, VaultEvent, WatchHandle};

/// Facts queued between the watcher and the consumer.
pub const QUEUE_CAPACITY: usize = 65_536;
/// Attempts per path and session before a fact waits for the next open.
pub const MAX_RETRIES: u32 = 5;
/// The first retry's delay; each next one doubles it.
pub const FIRST_RETRY: Duration = Duration::from_secs(1);
/// New markdown files the open walk applies together at most: a vault's first open creates
/// its notes this many to a transaction.
const FOUND_TOGETHER: usize = 128;
/// The bytes of the files the walk puts aside before it applies them, at most about: they are
/// read together. With the batch being prepared while the one before it is applied, a walk
/// holds at most two batches.
const FOUND_TOGETHER_BYTES: u64 = 16 * 1024 * 1024;
/// How long the loop waits for a fact before it looks at the clock.
const IDLE: Duration = Duration::from_millis(250);
/// The wait before a resync whose previous pass overflowed again; it doubles up to the cap.
const FIRST_RESYNC_DELAY: Duration = Duration::from_secs(1);
const MAX_RESYNC_DELAY: Duration = Duration::from_secs(60);

/// The watcher's side of the queue.
enum InboxMsg {
    Event(VaultEvent),
    Wake,
}

pub struct Inbox {
    rx: Receiver<InboxMsg>,
    wake: SyncSender<InboxMsg>,
    overflow: Arc<AtomicBool>,
}

#[cfg(test)]
impl Inbox {
    /// Simulates the post-drain overflow race: flags `overflow` with Release and sends `Wake`.
    pub(super) fn overflow_waker(&self) -> Box<dyn Fn() + Send + Sync> {
        let full = self.overflow.clone();
        let wake = self.wake.clone();
        Box::new(move || {
            full.store(true, Ordering::Release);
            let _ = wake.try_send(InboxMsg::Wake);
        })
    }
}

/// A queue for one session: the sink the watcher reports to, and the consumer's end.
pub fn inbox(capacity: usize) -> (EventSink, Inbox) {
    let (tx, rx) = sync_channel(capacity);
    let wake = tx.clone();
    let overflow = Arc::new(AtomicBool::new(false));
    let full = overflow.clone();
    let sink: EventSink = Arc::new(move |event| match tx.try_send(InboxMsg::Event(event)) {
        Ok(()) | Err(TrySendError::Disconnected(_)) => {}
        Err(TrySendError::Full(_)) => {
            full.store(true, Ordering::Release);
            let _ = tx.try_send(InboxMsg::Wake);
        }
    });
    (sink, Inbox { rx, wake, overflow })
}

pub struct Consumer {
    stop: Arc<AtomicBool>,
    wake: SyncSender<InboxMsg>,
    thread: Option<JoinHandle<()>>,
}

/// The work an open runs once its walk ended (the write-back's reconcile), given the owed notes
/// whose file the open's crossings left theirs ([`super::identity::Settled::theirs`]) and
/// whether the consumer was stopped since, so a close does not wait for all of it.
pub(crate) type AfterWalk = Box<dyn FnOnce(&BTreeSet<String>, &dyn Fn() -> bool) + Send>;

impl Consumer {
    pub(super) fn start(
        applier: Applier,
        inbox: Inbox,
        watch: WatchHandle,
        exclude: Vec<String>,
        after_walk: AfterWalk,
    ) -> std::io::Result<Self> {
        let stop = applier.stop.clone();
        let wake = inbox.wake.clone();
        let mut run = Run {
            filter: WatchFilter::new(exclude.clone()),
            exclude,
            applier: Arc::new(applier),
            inbox,
            watch,
            stop: stop.clone(),
            walk_owed: true,
            after_walk: Some(after_walk),
            retries: Retries::default(),
            resync: Resync::default(),
            walk_clean: false,
            follow_pending: false,
        };
        let thread = std::thread::Builder::new()
            .name("vault-consumer".into())
            .spawn(move || run.work())?;
        Ok(Self {
            stop,
            wake,
            thread: Some(thread),
        })
    }

    /// Stops after the fact or the file being applied, and waits. Facts still queued are
    /// dropped: the rows do not hold them, so the next open finds them again.
    pub fn stop(&mut self) {
        self.stop.store(true, Ordering::Release);
        let _ = self.wake.try_send(InboxMsg::Wake);
        if let Some(thread) = self.thread.take()
            && thread.join().is_err()
        {
            tracing::error!(scope = "vault_consumer", "the consumer thread panicked");
        }
    }
}

impl Drop for Consumer {
    fn drop(&mut self) {
        self.stop();
    }
}

struct Run {
    /// Shared with the thread that prepares the open walk's next batch ([`Preparing`]).
    applier: Arc<Applier>,
    inbox: Inbox,
    watch: WatchHandle,
    filter: WatchFilter,
    exclude: Vec<String>,
    stop: Arc<AtomicBool>,
    /// The open walk waits for the session's first `Rescanned`.
    walk_owed: bool,
    /// Runs once the open walk ended, so the files edited while the vault was closed are fed
    /// before it.
    after_walk: Option<AfterWalk>,
    retries: Retries,
    resync: Resync,
    /// The walk ended complete and listed every folder: once no file waits for a retry, every
    /// file it found has a row ([`RowOwner::walked`](super::rows::RowOwner::walked)).
    walk_clean: bool,
    /// Events were applied since the last quiet check; run `follow_held` once the queue settles.
    follow_pending: bool,
}

/// Resyncs asked of the watcher after the queue overflowed.
struct Resync {
    /// Facts were dropped since the last resync was asked for.
    owed: bool,
    /// A resync was asked for and its pass has not reported `Rescanned` yet.
    waiting: bool,
    not_before: Instant,
    delay: Duration,
}

impl Default for Resync {
    fn default() -> Self {
        Self {
            owed: false,
            waiting: false,
            not_before: Instant::now(),
            delay: FIRST_RESYNC_DELAY,
        }
    }
}

impl Resync {
    /// The pass of the last resync ended. When the queue overflowed again meanwhile, the next
    /// resync waits, longer each time.
    fn pass_ended(&mut self, now: Instant) {
        if !self.waiting {
            return;
        }
        self.waiting = false;
        if self.owed {
            self.not_before = now + self.delay;
            self.delay = (self.delay * 2).min(MAX_RESYNC_DELAY);
        } else {
            self.not_before = now;
            self.delay = FIRST_RESYNC_DELAY;
        }
    }

    fn due(&self, now: Instant) -> bool {
        self.owed && !self.waiting && self.not_before <= now
    }
}

impl Run {
    fn work(&mut self) {
        // This consumer walks again (an open, or an exclude pattern's restart): the folders it may
        // newly read have no rows yet, so the last walk's end no longer completes the scan.
        self.mark_walked();
        while !self.stopped() {
            self.note_overflow();
            let now = Instant::now();
            let quiet = (self.follow_pending || (self.resync.owed && self.resync.waiting))
                .then(|| now + IDLE);
            let resync =
                (self.resync.owed && !self.resync.waiting).then_some(self.resync.not_before);
            let deadline = [self.retries.next_due(), quiet, resync]
                .into_iter()
                .flatten()
                .min();
            let received = match deadline {
                Some(at) => self
                    .inbox
                    .rx
                    .recv_timeout(at.saturating_duration_since(now)),
                None => self
                    .inbox
                    .rx
                    .recv()
                    .map_err(|_| RecvTimeoutError::Disconnected),
            };
            match received {
                Ok(InboxMsg::Event(event)) => {
                    self.follow_pending = true;
                    self.take(event);
                }
                Ok(InboxMsg::Wake) => {
                    if self.stopped() {
                        break;
                    }
                    self.note_overflow();
                }
                Err(RecvTimeoutError::Timeout) => {
                    if self.resync.owed && self.resync.waiting {
                        self.resync.pass_ended(Instant::now());
                    }
                    if self.follow_pending {
                        self.applier.follow_held();
                        self.follow_pending =
                            crate::journal::folder_follow::has_held_batch(&self.applier.root);
                    }
                }
                Err(RecvTimeoutError::Disconnected) => return,
            }
            let now = Instant::now();
            for path in self.retries.due(now) {
                self.watch.forget(path);
            }
            if self.resync.due(now) {
                self.resync.owed = false;
                self.resync.waiting = true;
                self.watch.resync();
            }
        }
    }

    fn stopped(&self) -> bool {
        self.stop.load(Ordering::Acquire)
    }

    fn note_overflow(&mut self) {
        if self.inbox.overflow.swap(false, Ordering::Acquire) && !self.resync.owed {
            tracing::warn!(
                scope = "vault_consumer",
                "the watcher reported faster than the index could follow; resyncing"
            );
            self.resync.owed = true;
        }
    }

    fn take(&mut self, event: VaultEvent) {
        if let VaultEvent::CanvasGone { path } = &event {
            if let Some(gone) = &self.applier.canvas.gone {
                gone(path);
            }
            return;
        }
        let rescanned = match &event {
            VaultEvent::Rescanned {
                removals_withheld, ..
            } => Some(*removals_withheld),
            _ => None,
        };
        let path = match &event {
            VaultEvent::Added { path, .. }
            | VaultEvent::Changed { path, .. }
            | VaultEvent::FolderFound { path }
            | VaultEvent::FolderGone { path } => Some(path.clone()),
            _ => None,
        };
        let folder = matches!(
            event,
            VaultEvent::FolderFound { .. } | VaultEvent::FolderGone { .. }
        );
        match self.applier.apply(event) {
            Step::Retry(path) if folder => self.retries.schedule_folder(path, Instant::now()),
            step => self.settle(step, path.as_deref()),
        }
        if let Some(removals_withheld) = rescanned {
            self.resync.pass_ended(Instant::now());
            if self.walk_owed {
                self.walk_owed = false;
                self.walk(removals_withheld);
            } else {
                self.applier.refresh_observed_folders();
            }
        }
    }

    /// Schedules the retry a step asks for, or forgets the path's failures.
    fn settle(&mut self, step: Step, path: Option<&str>) {
        match step {
            Step::Retry(path) => self.retries.schedule(path, Instant::now()),
            Step::Wait(path, until) => self.retries.wait(path, until),
            Step::Done => {
                if let Some(path) = path
                    && self.retries.succeeded(path)
                {
                    self.mark_walked();
                }
            }
        }
    }

    /// Tells the rows whether every file the walk found has one.
    fn mark_walked(&self) {
        let stopped = || self.stopped();
        let lane = (self.applier.rows).lane_owed(self.applier.session, "the walk's mark", &stopped);
        if let Ok(lane) = lane {
            let walked = self.walk_clean && self.retries.owes_no_file();
            let finished = walked && !self.applier.rows.walked(&self.applier.vault);
            lane.set_walked(walked);
            drop(lane);
            // The open reconcile already ran while the last identity was still owed.
            if finished && let Some(writeback) = &self.applier.writeback {
                writeback.schedule_unfiled_pulls(&self.applier.vault.note_files(), &stopped);
            }
        }
    }

    /// Starts preparing the new markdown files the walk put aside (`new`, which it empties) on
    /// their own thread, then applies the batch prepared before them, if any: its new notes
    /// together ([`Applier::found_together`]), the facts that arrived meanwhile, then each
    /// file sent back alone as the walk applies a file. So the next batch's reads and
    /// conversions run while this one's transactions do, and at most two batches are in
    /// flight. `false` when a close stopped it.
    fn found_together(
        &mut self,
        new: &mut Vec<Found>,
        preparing: &mut Option<Preparing>,
        scan: &mut ScanActivity,
    ) -> bool {
        let next = (!new.is_empty()).then(|| Preparing::start(&self.applier, new, &self.stop));
        let Some(previous) = std::mem::replace(preparing, next) else {
            return true;
        };
        let batch = previous.join();
        if self.stopped() {
            return false;
        }
        let together = self.applier.found_together(batch, scan);
        for (path, step) in together.steps {
            self.settle(step, Some(&path));
        }
        for file in together.alone {
            if self.stopped() {
                return false;
            }
            self.note_overflow();
            self.take_waiting();
            let path = file.path.clone();
            let step = self.applier.found_alone(file, scan);
            self.settle(step, Some(&path));
        }
        self.take_waiting();
        true
    }

    /// Applies the facts waiting in the inbox.
    fn take_waiting(&mut self) {
        while let Ok(msg) = self.inbox.rx.try_recv() {
            if let InboxMsg::Event(event) = msg {
                self.follow_pending = true;
                self.take(event);
            }
        }
    }

    /// Offers every file of the vault, as a watcher `Added` would: the start rescan reports
    /// no new or edited file when nothing went missing, so this is where they are found.
    /// The facts that arrive meanwhile are applied between files, so a long walk does not
    /// overflow the queue.
    ///
    /// Every other file comes before the notes, so a note's seed never depends on the order
    /// of the walk: a `![[photo.png]]` resolves through the image rows, and a note seeded
    /// before its image got its row would keep the embed as written, a file the hash rule
    /// never feeds again. The markdown files no row names are applied [`FOUND_TOGETHER`] at a
    /// time ([`Applier::found_together`]): a vault the app has never seen is all such files.
    ///
    /// A walk that ends tells the activity log what it found (`indexVault`'s scan activity):
    /// the files that got a new note, the ones whose read failed and the unsupported ones. One
    /// a close stops tells nothing, and so does one in a vault the identity leaves as it is (an
    /// Electron vault not imported yet).
    fn walk(&mut self, removals_withheld: bool) {
        let theirs = self.applier.settle_crossings();
        let root = self.applier.root.clone();
        let walk = walk_vault_with(&root, &self.exclude, Limits::DEFAULT);
        let walk_truncated = walk.truncated.is_some() || walk.too_deep > 0;
        let complete = !walk_truncated;
        let collected = walk.unsupported.len();
        let mut scan = ScanActivity {
            unsupported: walk
                .unsupported
                .into_iter()
                .filter(|path| !self.filter.ignores(path))
                .collect(),
            ..ScanActivity::default()
        };
        // The walk counts every unsupported file, kept or past its cap; the ignored ones it kept
        // are dropped, and so leave the count. (Past the cap, an ignored one still counts.)
        scan.unsupported_count = walk.unsupported_count - (collected - scan.unsupported.len());
        let (notes, others): (Vec<_>, Vec<_>) = walk
            .files
            .into_iter()
            .partition(|path| file_type_of_extension(&extension(path)) == Some(FileType::Markdown));
        let (mut new, mut new_bytes, mut preparing) = (Vec::new(), 0, None);
        for path in others.into_iter().chain(notes) {
            if self.stopped() {
                return;
            }
            self.note_overflow();
            self.take_waiting();
            if !self.filter.takes_file(&path) {
                continue;
            }
            let Ok(meta) = std::fs::symlink_metadata(PathBuf::from(&root).join(&path)) else {
                continue;
            };
            if meta.is_file() {
                match self.applier.walked(&path, &meta, &mut scan) {
                    Walked::Applied(step) => {
                        self.settle(step, Some(&path));
                        // A batch prepared while the walk went on through known files is
                        // applied now, not when the next batch fills, which in a vault of
                        // mostly known files may be the walk's end. Among new files the walk
                        // fills the next batch first, so the two overlap.
                        if preparing.as_ref().is_some_and(Preparing::is_finished)
                            && !self.found_together(&mut Vec::new(), &mut preparing, &mut scan)
                        {
                            return;
                        }
                    }
                    Walked::New(file) => {
                        new_bytes += file.size;
                        new.push(file);
                        let full = new.len() == FOUND_TOGETHER || new_bytes >= FOUND_TOGETHER_BYTES;
                        if full && !self.found_together(&mut new, &mut preparing, &mut scan) {
                            return;
                        }
                        if new.is_empty() {
                            new_bytes = 0;
                        }
                    }
                }
            }
        }
        // The last batch put aside, then the one being prepared.
        while !new.is_empty() || preparing.is_some() {
            if !self.found_together(&mut new, &mut preparing, &mut scan) {
                return;
            }
        }
        self.applier.report_scan(&scan);
        let complete = complete && self.applier.identity.adopts();
        self.walk_clean = complete && walk.unreadable.is_empty();
        let stopped = || self.stopped();
        let lane = (self.applier.rows).lane_owed(self.applier.session, "the walk's end", &stopped);
        if let Ok(lane) = lane {
            self.applier
                .reconcile_folders_in_lane(&lane, removals_withheld || walk_truncated);
            lane.set_walked(self.walk_clean && self.retries.owes_no_file());
            lane.publish(Applied::Indexed { complete });
        }
        if let Some(after_walk) = self.after_walk.take() {
            after_walk(&theirs, &|| self.stopped());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_resync_waits_for_the_pass_before_it_and_longer_while_passes_overflow() {
        let t0 = Instant::now();
        let mut resync = Resync {
            owed: true,
            ..Resync::default()
        };
        assert!(resync.due(t0 + FIRST_RESYNC_DELAY));
        resync.owed = false;
        resync.waiting = true;
        resync.owed = true;
        assert!(
            !resync.due(t0 + MAX_RESYNC_DELAY),
            "a second resync before its pass ended"
        );
        resync.pass_ended(t0);
        assert!(!resync.due(t0));
        assert!(resync.due(t0 + FIRST_RESYNC_DELAY));
        resync.owed = false;
        resync.waiting = true;
        resync.owed = true;
        resync.pass_ended(t0);
        assert!(!resync.due(t0 + FIRST_RESYNC_DELAY));
        assert!(resync.due(t0 + FIRST_RESYNC_DELAY * 2));
        resync.owed = false;
        resync.waiting = true;
        resync.pass_ended(t0);
        resync.owed = true;
        assert!(resync.due(t0), "a pass that kept up did not reset the wait");
    }

    /// Regression: overflow flags with Release ordering and attempts a wake send so a consumer
    /// that drained to idle between `Full` and `overflow.store` wakes and resyncs.
    #[test]
    fn inbox_overflow_sets_flag_and_wake_wakes_idle_receiver() {
        let (sink, inbox) = inbox(1);
        sink(VaultEvent::Reachable);
        // Channel is now full: second event triggers overflow.
        sink(VaultEvent::Reachable);
        assert!(inbox.overflow.load(Ordering::Acquire));
        assert!(matches!(
            inbox.rx.try_recv(),
            Ok(InboxMsg::Event(VaultEvent::Reachable))
        ));

        // Simulate consumer blocking in `rx.recv()` while overflow flag + Wake land concurrently.
        inbox.overflow.store(true, Ordering::Release);
        let wake = inbox.wake.clone();
        let rx = inbox.rx;
        let reader = std::thread::spawn(move || rx.recv().ok());
        let _ = wake.try_send(InboxMsg::Wake);
        assert!(matches!(reader.join().unwrap(), Some(InboxMsg::Wake)));
        assert!(inbox.overflow.swap(false, Ordering::Acquire));
    }
}
