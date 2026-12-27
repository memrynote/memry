//! §5.6's batch ceiling: halved by a 5xx on a batch that can still split, and
//! doubled back after [`PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES`] clean
//! full-size pushes, up to [`PUSH_BATCH_SIZE`]
//! (`apps/desktop/src/main/sync/engine/push-coordinator.ts:689-698`).
//!
//! Held on the coordinator rather than per wave: a vault refused at 100 is
//! refused at 100 on every wave, so re-discovering the ceiling each time would
//! spend the same doomed requests forever. Raised again because one transient
//! 5xx would otherwise pin it low for the life of the process (#2293).

use std::sync::{Mutex, PoisonError};

use super::{MIN_PUSH_BATCH_SIZE, PUSH_BATCH_SIZE, PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES};

#[derive(Debug)]
struct State {
    max: usize,
    size: usize,
    /// Consecutive answered pushes at the current, lowered size.
    clean: u32,
    halvings: u32,
}

#[derive(Debug)]
pub(super) struct BatchCeiling(Mutex<State>);

impl Default for BatchCeiling {
    fn default() -> Self {
        Self::with_max(PUSH_BATCH_SIZE)
    }
}

impl BatchCeiling {
    pub(super) fn with_max(max: usize) -> Self {
        let max = max.max(MIN_PUSH_BATCH_SIZE);
        Self(Mutex::new(State {
            max,
            size: max,
            clean: 0,
            halvings: 0,
        }))
    }

    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        // Three counters with no invariant a panicking holder could break.
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub(super) fn size(&self) -> usize {
        self.state().size
    }

    pub(super) fn halvings(&self) -> u32 {
        self.state().halvings
    }

    /// A 5xx refused a batch of `sent` items, more than
    /// [`MIN_PUSH_BATCH_SIZE`]: the next one is half of it, so strictly
    /// smaller than the refused one even when fewer rows were queued than the
    /// ceiling (`push-coordinator.ts:400`). The clean-push count starts over.
    pub(super) fn halve(&self, sent: usize) {
        let mut state = self.state();
        state.size = state.size.min(sent / 2).max(MIN_PUSH_BATCH_SIZE);
        state.clean = 0;
        state.halvings += 1;
    }

    /// The server answered a push of `sent` items. A lowered ceiling counts
    /// it when the batch was full-size, and doubles after enough in a row.
    pub(super) fn answered(&self, sent: usize) {
        let mut state = self.state();
        if state.size >= state.max || sent < state.size {
            return;
        }
        state.clean += 1;
        if state.clean < PUSH_CEILING_RAISE_AFTER_CLEAN_PUSHES {
            return;
        }
        state.clean = 0;
        state.size = (state.size * 2).min(state.max);
    }
}
