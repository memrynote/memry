//! Clean-close sentinel handling and post-open background integrity checks for
//! `data.db` and `index.db`.
//!
//! When a clean-close sentinel lets [`Session::open_locked`] defer synchronous
//! `PRAGMA quick_check(1)`, this module runs the deferred check on a background
//! read-only connection (cancelled immediately via `sqlite3_interrupt`, a
//! 32-page progress handler, and a cancellable busy handler on close) and only
//! allows stamping a new clean-close sentinel if the check actually completed
//! with `Ok(())`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use memry_core::api::errors::StorageError;
use memry_core::storage::{clean_close, guard};
use rusqlite::InterruptHandle;

use super::hooks::run_with_deadline;
use super::projection::CancelToken;
use super::{Session, SessionEvent, SessionStatus, canonical, lock, open};

/// Default delay before running deferred background `PRAGMA quick_check(1)` so
/// it does not contend with window reveal and initial note load.
pub(super) const DEFAULT_BACKGROUND_CHECK_DELAY_MS: u64 = 2_000;

#[derive(Default)]
struct WakeState {
    cancelled: bool,
    interrupt: Option<InterruptHandle>,
    done: bool,
}

/// Instant wakeup + `sqlite3_interrupt` handle so [`Session::close_locked`] cancels
/// either a sleeping or running background `PRAGMA quick_check(1)` immediately.
#[derive(Default)]
pub(super) struct IntegrityWake {
    state: Mutex<WakeState>,
    notify: Condvar,
}

impl IntegrityWake {
    pub(super) fn wake(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.cancelled = true;
        if let Some(ref handle) = state.interrupt {
            handle.interrupt();
        }
        self.notify.notify_all();
    }

    fn register_interrupt(&self, handle: InterruptHandle) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.cancelled {
            handle.interrupt();
        }
        state.interrupt = Some(handle);
    }

    fn clear_interrupt(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.interrupt = None;
    }

    fn mark_done(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        state.done = true;
        state.interrupt = None;
        self.notify.notify_all();
    }

    fn wait(&self, delay: Duration, cancel: &CancelToken) -> bool {
        if delay.is_zero() {
            return !cancel.is_cancelled() && !self.is_cancelled();
        }
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let (guard, _) = self
            .notify
            .wait_timeout_while(guard, delay, |s| !s.cancelled && !cancel.is_cancelled())
            .unwrap_or_else(PoisonError::into_inner);
        !guard.cancelled && !cancel.is_cancelled()
    }

    fn is_cancelled(&self) -> bool {
        self.state
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .cancelled
    }

    #[cfg(test)]
    pub(super) fn wait_until_done(&self) {
        let guard = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        drop(
            self.notify
                .wait_while(guard, |s| !s.done)
                .unwrap_or_else(PoisonError::into_inner),
        );
    }
}

/// Per-open integrity verification state for `data.db` and `index.db`.
pub(super) struct IntegrityState {
    data_verified: AtomicBool,
    index_verified: AtomicBool,
    data_corrupt: AtomicBool,
    index_corrupt: AtomicBool,
    pub(super) wake: IntegrityWake,
}

impl IntegrityState {
    pub(super) fn new(data_deferred: bool, index_deferred: bool) -> Self {
        let wake = IntegrityWake::default();
        if !data_deferred && !index_deferred {
            wake.mark_done();
        }
        Self {
            data_verified: AtomicBool::new(!data_deferred),
            index_verified: AtomicBool::new(!index_deferred),
            data_corrupt: AtomicBool::new(false),
            index_corrupt: AtomicBool::new(false),
            wake,
        }
    }

    pub(super) fn mark_data_corrupt(&self) {
        self.data_corrupt.store(true, Ordering::SeqCst);
    }

    fn can_record_data(&self) -> bool {
        self.data_verified.load(Ordering::SeqCst) && !self.data_corrupt.load(Ordering::SeqCst)
    }

    fn can_record_index(&self) -> bool {
        self.index_verified.load(Ordering::SeqCst) && !self.index_corrupt.load(Ordering::SeqCst)
    }
}

impl Session {
    /// Marks that the previous app session ended uncleanly (`CrashMarker`), forcing
    /// the next vault open to run synchronous `PRAGMA quick_check(1)` regardless of
    /// any clean-close sentinel on disk.
    pub fn mark_previous_crash(&self) {
        self.inner.previous_crash.store(true, Ordering::SeqCst);
    }

    /// Configures the post-open delay before deferred background `PRAGMA quick_check(1)`
    /// starts. Tests set `Duration::ZERO` for deterministic verification.
    pub fn set_integrity_check_delay(&self, delay: Duration) {
        let ms = u64::try_from(delay.as_millis()).unwrap_or(u64::MAX);
        self.inner.integrity_delay_ms.store(ms, Ordering::SeqCst);
    }

    /// Records that `SQLITE_CORRUPT` was observed while the current vault was open so
    /// closing the vault will not write a clean-close sentinel.
    pub(super) fn mark_corrupt_detected(&self) {
        if let Some(open) = lock(&self.inner.state).open.as_ref() {
            open.integrity.mark_data_corrupt();
        }
    }

    /// Whether a prior app crash requires synchronous `PRAGMA quick_check(1)`.
    pub(super) fn should_force_sync_integrity_check(&self) -> bool {
        self.inner.previous_crash.load(Ordering::SeqCst)
    }

    /// Clears the prior-crash flag once `data.db` has completed its synchronous check.
    pub(super) fn clear_previous_crash(&self) {
        self.inner.previous_crash.store(false, Ordering::SeqCst);
    }

    #[cfg(test)]
    pub(super) fn wait_for_background_integrity(&self) {
        let state = lock(&self.inner.state)
            .open
            .as_ref()
            .map(|open| Arc::clone(&open.integrity));
        if let Some(state) = state {
            state.wake.wait_until_done();
        }
    }

    /// Spawns the cancellable post-open background `PRAGMA quick_check(1)` on
    /// read-only connections for whichever databases deferred their check.
    pub(super) fn spawn_background_integrity_check(
        &self,
        core_dir: PathBuf,
        data_deferred: bool,
        index_deferred: bool,
        cancel: CancelToken,
        state: Arc<IntegrityState>,
    ) -> Option<(String, JoinHandle<()>)> {
        let session = self.clone();
        let delay = Duration::from_millis(self.inner.integrity_delay_ms.load(Ordering::SeqCst));
        let state_bg = Arc::clone(&state);
        let spawned = std::thread::Builder::new()
            .name("open-integrity-check".to_owned())
            .spawn(move || {
                run_background_checks(
                    &session,
                    &core_dir,
                    data_deferred,
                    index_deferred,
                    delay,
                    &cancel,
                    &state_bg,
                );
                state_bg.wake.mark_done();
            });
        match spawned {
            Ok(handle) => Some(("integrity-check".to_owned(), handle)),
            Err(error) => {
                // Thread did not start: keep `*_verified == false` so close will not
                // stamp a clean-close sentinel for an unverified database.
                state.wake.mark_done();
                tracing::warn!(%error, "could not start background integrity check thread");
                None
            }
        }
    }

    pub(super) fn close_locked(&self, emit_status: bool) {
        let Some(open) = lock(&self.inner.state).open.take() else {
            return;
        };
        let key = canonical(&open.view.path);
        let core = open::core_dir(&open.view.path);
        let data_db = core.join("data.db");
        let index_db = core.join("index.db");
        let integrity = Arc::clone(&open.integrity);

        // A reconcile pass reads the vault, so it stops before anything else closes.
        open.runtime.cancel_token().cancel();
        integrity.wake.wake();
        let hooks: Vec<_> = lock(&self.inner.hooks)
            .close
            .iter()
            .rev()
            .cloned()
            .collect();
        let mut hooks_clean = true;
        for (name, hook) in hooks {
            let view = open.view.clone();
            hooks_clean &= run_with_deadline(&name, self.inner.hook_deadline, move || hook(&view));
        }
        let report = open.runtime.stop(true);
        if !report.stuck.is_empty() {
            tracing::warn!(stuck = ?report.stuck, "the vault stays held by projection threads");
        }
        // Background tasks were told to stop with the runtime's token; give them the same
        // deadline as a close hook. One that overruns keeps its clone of the vault, which
        // `ensure_not_held` sees.
        let end = Instant::now() + self.inner.hook_deadline;
        let mut bg_clean = true;
        for (name, handle) in open.background {
            while !handle.is_finished() && Instant::now() < end {
                std::thread::sleep(Duration::from_millis(5));
            }
            if handle.is_finished() {
                let _ = handle.join();
            } else {
                bg_clean = false;
                tracing::warn!(task = %name, "a background task did not stop before the deadline");
            }
        }
        lock(&self.inner.held).insert(
            key.clone(),
            (
                Arc::downgrade(&open.view.vault),
                Arc::downgrade(&open.view.search),
            ),
        );
        drop(open.view);
        drop(open.runtime);

        let base_clean = hooks_clean && report.stuck.is_empty() && bg_clean && !self.held_now(&key);
        record_clean_close(&data_db, base_clean && integrity.can_record_data());
        record_clean_close(&index_db, base_clean && integrity.can_record_index());

        {
            let mut state = lock(&self.inner.state);
            state.error = None;
            state.not_moved = None;
        }
        if emit_status {
            self.emit(SessionEvent::StatusChanged(SessionStatus {
                is_open: false,
                path: None,
                error: None,
                not_moved: None,
                moves_recovered: None,
            }));
        }
    }
}

fn run_background_checks(
    session: &Session,
    core_dir: &Path,
    data_deferred: bool,
    index_deferred: bool,
    delay: Duration,
    cancel: &CancelToken,
    state: &Arc<IntegrityState>,
) {
    if !state.wake.wait(delay, cancel) {
        return;
    }
    if data_deferred {
        let data_db = core_dir.join("data.db");
        let cancel_sql = cancel.clone();
        let state_sql = Arc::clone(state);
        let outcome = guard::check_integrity_cancellable(
            &data_db,
            move || cancel_sql.is_cancelled() || state_sql.wake.is_cancelled(),
            |handle| state.wake.register_interrupt(handle),
        );
        state.wake.clear_interrupt();
        match outcome {
            Ok(()) => {
                state.data_verified.store(true, Ordering::SeqCst);
                tracing::debug!(path = %data_db.display(), "background data.db integrity check passed");
            }
            Err(StorageError::Corrupt { path }) => {
                state.data_corrupt.store(true, Ordering::SeqCst);
                let _ = clean_close::invalidate(&data_db);
                tracing::error!(%path, "background data.db integrity check detected corruption");
                session.emit(SessionEvent::DataCorruptionDetected { path });
            }
            Err(_) if cancel.is_cancelled() || state.wake.is_cancelled() => return,
            Err(error) => {
                tracing::warn!(
                    path = %data_db.display(),
                    %error,
                    "background data.db integrity check did not finish"
                );
            }
        }
    }
    if index_deferred && !cancel.is_cancelled() && !state.wake.is_cancelled() {
        let index_db = core_dir.join("index.db");
        let cancel_sql = cancel.clone();
        let state_sql = Arc::clone(state);
        let outcome = guard::check_integrity_cancellable(
            &index_db,
            move || cancel_sql.is_cancelled() || state_sql.wake.is_cancelled(),
            |handle| state.wake.register_interrupt(handle),
        );
        state.wake.clear_interrupt();
        match outcome {
            Ok(()) => {
                state.index_verified.store(true, Ordering::SeqCst);
                tracing::debug!(path = %index_db.display(), "background index.db integrity check passed");
            }
            Err(StorageError::Corrupt { path }) => {
                state.index_corrupt.store(true, Ordering::SeqCst);
                let _ = clean_close::invalidate(&index_db);
                tracing::error!(
                    %path,
                    "background index.db integrity check detected corruption; next open will rebuild index.db"
                );
            }
            Err(_) if cancel.is_cancelled() || state.wake.is_cancelled() => {}
            Err(error) => {
                tracing::warn!(
                    path = %index_db.display(),
                    %error,
                    "background index.db integrity check did not finish"
                );
            }
        }
    }
}

fn record_clean_close(db_path: &Path, clean: bool) {
    if !clean {
        let _ = clean_close::invalidate(db_path);
        return;
    }
    if let Err(error) = clean_close::record(db_path) {
        tracing::warn!(
            path = %db_path.display(),
            %error,
            "could not record clean-close integrity sentinel"
        );
    }
}

#[cfg(test)]
#[path = "integrity_tests.rs"]
mod tests;
