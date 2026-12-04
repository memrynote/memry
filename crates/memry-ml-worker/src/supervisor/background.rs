//! A worker of background work: its child runs in macOS background QoS, its start and op
//! timeouts read the child's state ([`BackgroundDeadline`]), and a caller someone waits on lifts
//! it out of background QoS. Ports `moveToBackground`, `backgroundDeadline` and `setBackgroundQos`
//! (`apps/desktop/src/main/lib/low-priority.ts:29-106`) as Electron's embedding and OCR utility
//! processes use them (`embeddings.ts:367-379,600,642-651,773-783`, `ocr-engine.ts:102-111,164`).

use std::sync::Arc;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;

use super::{Shared, Supervisor, lock};
use crate::priority::{self, BackgroundDeadline};

impl Supervisor {
    /// Runs each child in the background ([`crate::priority`]).
    pub fn in_background(mut self) -> Self {
        Arc::get_mut(&mut self.shared)
            .expect("no lease or thread holds a supervisor before its first call")
            .background = true;
        self
    }

    /// `true` lifts the child out of background QoS while a caller waits on it, such as a search
    /// query, until the matching `false` (`whileQueryWaits`, embeddings.ts:367-379). A child that
    /// starts meanwhile starts lifted.
    pub fn foreground(&self, on: bool) {
        let shared = &self.shared;
        let mut state = lock(&shared.state);
        let edge = if on {
            state.lifted += 1;
            state.lifted == 1
        } else {
            state.lifted = state.lifted.saturating_sub(1);
            state.lifted == 0
        };
        let Some(running) = state.running.as_ref().filter(|_| edge && shared.background) else {
            return;
        };
        if let Err(error) = priority::set_background(running.child.id(), !on) {
            tracing::warn!(
                scope = "MlWorker",
                on,
                "could not change the worker's QoS: {error}"
            );
        }
    }
}

/// Waits `period` for an answer from the child `pid`. A background child gets more periods while
/// it is held back or working ([`BackgroundDeadline`]).
pub(super) fn wait<T>(
    shared: &Shared,
    answer: &Receiver<T>,
    period: Duration,
    pid: u32,
) -> Result<T, RecvTimeoutError> {
    if !shared.background {
        return answer.recv_timeout(period);
    }
    let mut deadline = BackgroundDeadline::start(Some(pid));
    loop {
        match answer.recv_timeout(period) {
            Err(RecvTimeoutError::Timeout) if deadline.extend(Some(pid)) => {
                tracing::info!(
                    scope = "MlWorker",
                    pid,
                    "the worker is held back or still working; waiting another period"
                );
            }
            outcome => return outcome,
        }
    }
}
