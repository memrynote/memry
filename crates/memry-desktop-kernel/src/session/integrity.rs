//! Clean-close sentinel handling and post-open background integrity check for `data.db`.
//!
//! When a clean-close sentinel lets [`Session::open_locked`] defer synchronous
//! `PRAGMA quick_check(1)`, this module runs the deferred check on a background
//! read-only connection (cancellable via SQLite's progress handler on close) and
//! emits [`SessionEvent::DataCorruptionDetected`] if silent corruption is found.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use memry_core::api::errors::StorageError;
use memry_core::storage::{clean_close, guard};

use super::hooks::run_with_deadline;
use super::projection::CancelToken;
use super::{Session, SessionEvent, SessionStatus, canonical, lock, open};

/// Default delay before running the deferred background `PRAGMA quick_check(1)` so
/// it does not contend with window reveal and initial note load.
pub(super) const DEFAULT_BACKGROUND_CHECK_DELAY_MS: u64 = 2_000;

/// Instant wakeup signal so [`Session::close_locked`] cancels a sleeping background
/// integrity check without waiting out a polling interval.
#[derive(Default)]
pub(super) struct IntegrityWake {
    cancelled: Mutex<bool>,
    notify: Condvar,
}

impl IntegrityWake {
    pub(super) fn wake(&self) {
        *self
            .cancelled
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = true;
        self.notify.notify_all();
    }

    fn wait(&self, delay: Duration, cancel: &CancelToken) -> bool {
        if delay.is_zero() {
            return !cancel.is_cancelled();
        }
        let guard = self
            .cancelled
            .lock()
            .unwrap_or_else(PoisonError::into_inner);
        let (guard, _) = self
            .notify
            .wait_timeout_while(guard, delay, |woken| !*woken && !cancel.is_cancelled())
            .unwrap_or_else(PoisonError::into_inner);
        !*guard && !cancel.is_cancelled()
    }
}

impl Session {
    /// Marks that the previous app session ended uncleanly (`CrashMarker`), forcing
    /// the next vault open to run synchronous `PRAGMA quick_check(1)` regardless of
    /// any clean-close sentinel on disk.
    pub fn mark_previous_crash(&self) {
        self.inner.previous_crash.store(true, Ordering::SeqCst);
    }

    /// Configures the post-open delay before a deferred background `PRAGMA quick_check(1)`
    /// starts. Tests set `Duration::ZERO` for deterministic verification.
    pub fn set_integrity_check_delay(&self, delay: Duration) {
        let ms = u64::try_from(delay.as_millis()).unwrap_or(u64::MAX);
        self.inner.integrity_delay_ms.store(ms, Ordering::SeqCst);
    }

    /// Records that `SQLITE_CORRUPT` was observed while the current vault was open so
    /// closing the vault will not write a clean-close sentinel.
    pub(super) fn mark_corrupt_detected(&self) {
        if let Some(open) = lock(&self.inner.state).open.as_ref() {
            open.corrupt_detected.store(true, Ordering::SeqCst);
        }
    }

    /// Consumes the one-shot previous-crash flag for this open.
    pub(super) fn take_force_sync_integrity_check(&self) -> bool {
        self.inner.previous_crash.swap(false, Ordering::SeqCst)
    }

    /// Spawns the cancellable post-open background `PRAGMA quick_check(1)` on a
    /// read-only connection to catch silent bit-rot even when mtime/size matched.
    pub(super) fn spawn_background_integrity_check(
        &self,
        data_db: PathBuf,
        cancel: CancelToken,
        corrupt_detected: Arc<AtomicBool>,
        wake: Arc<IntegrityWake>,
    ) -> Option<(String, JoinHandle<()>)> {
        let session = self.clone();
        let delay = Duration::from_millis(self.inner.integrity_delay_ms.load(Ordering::SeqCst));
        let spawned = std::thread::Builder::new()
            .name("open-integrity-check".to_owned())
            .spawn(move || {
                if !wake.wait(delay, &cancel) {
                    return;
                }
                let cancel_sql = cancel.clone();
                match guard::check_integrity_cancellable(&data_db, move || {
                    cancel_sql.is_cancelled()
                }) {
                    Ok(()) => {
                        tracing::debug!(
                            path = %data_db.display(),
                            "background data.db integrity check passed"
                        );
                    }
                    Err(StorageError::Corrupt { path }) => {
                        corrupt_detected.store(true, Ordering::SeqCst);
                        tracing::error!(
                            %path,
                            "background data.db integrity check detected corruption"
                        );
                        session.emit(SessionEvent::DataCorruptionDetected { path });
                    }
                    Err(_) if cancel.is_cancelled() => {}
                    Err(error) => {
                        tracing::warn!(
                            path = %data_db.display(),
                            %error,
                            "background data.db integrity check did not finish"
                        );
                    }
                }
            });
        match spawned {
            Ok(handle) => Some(("integrity-check".to_owned(), handle)),
            Err(error) => {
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
        let data_db = open::core_dir(&open.view.path).join("data.db");
        let corrupt_detected = open.corrupt_detected.clone();

        // A reconcile pass reads the vault, so it stops before anything else closes.
        open.runtime.cancel_token().cancel();
        open.integrity_wake.wake();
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

        let clean = hooks_clean
            && report.stuck.is_empty()
            && bg_clean
            && !corrupt_detected.load(Ordering::SeqCst)
            && !self.held_now(&key);
        record_clean_close(&data_db, clean);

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

fn record_clean_close(data_db: &Path, clean: bool) {
    if !clean {
        clean_close::invalidate(data_db);
        return;
    }
    if let Err(error) = clean_close::record(data_db) {
        tracing::warn!(
            path = %data_db.display(),
            %error,
            "could not record clean-close integrity sentinel"
        );
    }
}

#[cfg(test)]
#[path = "integrity_tests.rs"]
mod tests;
