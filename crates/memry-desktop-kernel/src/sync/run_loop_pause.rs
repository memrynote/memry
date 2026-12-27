//! Pausing and closing: what ends a pass before it is done.

use memry_core::api::errors::StorageError;
use memry_core::sync::pause;
use tokio::sync::oneshot;
use tokio::time::Instant;

use super::{Loop, now_ms};
use crate::sync::result::{SyncNowBlockedReason as Blocked, TriggerSyncResult};
use crate::sync::triggers::Trigger;

impl Loop {
    /// The pause switch: a resume runs a pass and reopens the socket.
    pub(super) async fn pause_command(
        &mut self,
        paused: bool,
        reply: oneshot::Sender<Result<bool, StorageError>>,
    ) {
        let resume = self.resume_trigger();
        let outcome = self.set_paused(paused).await;
        if !paused {
            self.request(resume);
            self.ensure_socket();
        }
        let _ = reply.send(outcome);
    }

    /// Ending a clock-skew pause polls the server clock again (a foreground pass), so a clock
    /// that is still off pauses at once.
    pub(super) fn resume_trigger(&self) -> Trigger {
        if self.skew_paused {
            Trigger::Foreground
        } else {
            Trigger::Explicit
        }
    }

    /// Persists the pause, then holds it in memory and tells the driver, even when the write
    /// failed, as Electron's `setPaused` does: the pause asked for holds until a restart. A pause
    /// also cuts the pass in flight and answers its Sync Now callers `paused`, as Electron's
    /// `pause` aborts its run (`engine.ts:663-668`). The driver makes the cut: its requests answer
    /// `Cancelled`, and the pass ends on its own. Aborting the task instead would drop it at an
    /// await, and with it whatever it held in memory there. Answers the pause it replaced.
    pub(super) async fn set_paused(&mut self, paused: bool) -> Result<bool, StorageError> {
        let was_paused = self.paused;
        let db = self.db.clone();
        let write = move || db.call_blocking(move |conn| pause::write(conn, paused));
        let written = match tokio::task::spawn_blocking(write).await {
            Ok(written) => written,
            Err(error) => Err(StorageError::Failed {
                what: format!("the pause write task failed: {error}"),
            }),
        };
        self.paused = paused;
        self.pause.send_replace(paused);
        self.skew_paused = false;
        if let Some(driver) = &self.driver {
            if paused {
                driver.pause();
            } else {
                driver.resume();
            }
        }
        if paused {
            self.stop_socket();
            self.snapshot_at = None;
            self.release_waiters(Blocked::Paused);
        } else {
            self.arm_snapshot_timer();
        }
        written.map(|()| was_paused)
    }

    /// Aborts a running pass, with the driver it runs on about to go, and releases its waiters.
    fn abort_pass(&mut self, reason: Blocked) {
        if let Some(running) = self.running.take() {
            running.abort();
        }
        self.release_waiters(reason);
    }

    /// Drops the trailing pass and answers every Sync Now caller with `reason`.
    fn release_waiters(&mut self, reason: Blocked) {
        self.trailing = None;
        for (_, reply) in self.waiters.drain(..) {
            let _ = reply.send(TriggerSyncResult::blocked(reason, None));
        }
    }

    /// Aborts a running pass, answers whoever waited on it, and forgets the driver and the
    /// at-rest key. The key goes even with no driver kept: the open that installed it may have
    /// failed, or its pass was cut before it handed the driver back. A loop that never opened
    /// one leaves the key alone: another owner may have installed it.
    pub(super) fn close_driver(&mut self) {
        self.stop_socket();
        // As the pass is: a frame's items never apply through a closed driver.
        if let Some(items) = self.socket_items.take() {
            items.abort();
        }
        self.abort_pass(Blocked::Unavailable);
        self.push_at = None;
        self.snapshot_at = None;
        self.engine = None;
        self.driver = None;
        self.seen_clock = None;
        if std::mem::take(&mut self.opened) {
            self.backend.close();
        }
    }

    /// Arms the one-shot snapshot timer only when the open driver has a pending snapshot or held
    /// CRDT cooldown and automatic passes are not blocked or backing off.
    pub(super) fn arm_snapshot_timer(&mut self) {
        if self.blocked().is_some()
            || self.backoff_until.is_some_and(|u| u >= Instant::now())
            || self.keychain.is_some_and(|w| w.retry_at.is_some())
        {
            self.snapshot_at = None;
            return;
        }
        self.snapshot_at = self
            .driver
            .as_ref()
            .and_then(|driver| driver.next_snapshot_due(now_ms()));
    }

    /// A scheduled snapshot came due: run a pass (which ends with `push_due_snapshots`).
    pub(super) fn snapshot_tick(&mut self) {
        self.snapshot_at = None;
        if let Some(driver) = &self.driver
            && driver.snapshots_due(now_ms())
        {
            self.request(Trigger::Push);
        }
        if self.running.is_none() {
            self.arm_snapshot_timer();
        }
    }

    /// Shutdown's final snapshot push (`stop-sync-runtime`): skipped while paused or with no
    /// driver open. Answered on every path; a dropped reply reads as done.
    pub(super) async fn final_snapshots(&mut self, deadline: Instant, reply: oneshot::Sender<()>) {
        if let Some(driver) = self.driver.clone().filter(|_| !self.paused) {
            let _ = tokio::time::timeout_at(deadline, driver.final_snapshots(deadline)).await;
        }
        let _ = reply.send(());
    }
}
