//! Mutable per-vault state and side-effect bundle for [`super::service::FoldService`].

use std::collections::{HashMap, HashSet};
use std::time::{SystemTime, UNIX_EPOCH};

use tokio::task::AbortHandle;

use super::FoldStatus;
use super::guard::{PauseReason, PauseState, persist_pause};
use super::invalid_chunks::{InvalidChunkRecord, persist_invalid_chunks};
use super::queue::{NoteIds, PersistFlags, Queue};
use crate::session::OpenVault;
use crate::settings::SettingsService;

/// What one vault open holds; a new open or a close starts over.
#[derive(Default)]
pub(super) struct State {
    /// Bumped by every open and close: a run or timer of an earlier one changes nothing.
    pub generation: u64,
    pub open: Option<OpenVault>,
    /// Every note the renderer fetched; [`State::opened`] holds those being summarized.
    pub seen: HashSet<String>,
    /// Fetched before the index knew them; refetched once they are indexed.
    pub unindexed: HashSet<String>,
    /// Notes the renderer opened this session; only these regenerate on a change.
    pub opened: HashSet<String>,
    pub timers: HashMap<String, AbortHandle>,
    pub queue: Queue,
    pub pending: PersistFlags,
}

impl State {
    pub fn reset(
        &mut self,
        open: Option<OpenVault>,
        paused: Option<PauseState>,
        invalid_chunks: HashMap<String, i64>,
    ) {
        let limits = self.queue.guard.limits();
        self.queue.clear();
        self.abort_timers();
        let generation = self.generation + 1;
        let mut queue = Queue::with_limits(limits);
        if let Some(paused) = paused {
            queue.guard.restore_pause(paused);
        }
        queue.invalid_chunks.restore(invalid_chunks);
        *self = Self {
            generation,
            open,
            queue,
            ..Self::default()
        };
    }

    /// Record changes before releasing the state lock so close can flush queued writes.
    pub fn mark_pending(&mut self, flags: PersistFlags) -> bool {
        self.pending.pause |= flags.pause;
        self.pending.invalid_chunks |= flags.invalid_chunks;
        flags.any()
    }

    pub fn clear_pause(&mut self) -> Option<u64> {
        let flags = PersistFlags {
            pause: self.queue.guard.has_persisted_pause(),
            invalid_chunks: self.queue.invalid_chunks.clear(),
        };
        self.queue.guard.clear_pause();
        self.queue.failed.clear();
        self.queue.last_failure = None;
        self.mark_pending(flags).then_some(self.generation)
    }

    pub fn begin_retry(
        &mut self,
        note_id: Option<String>,
    ) -> Option<(Option<String>, bool, u64, bool)> {
        let was_paused = self.queue.guard.is_paused();
        let paused_note = self
            .queue
            .guard
            .pause_state()
            .and_then(|paused| paused.note_id.clone());
        let target = note_id
            .or(paused_note)
            .or_else(|| self.queue.last_failure.clone());
        if !was_paused && target.is_none() {
            return None;
        }
        let pause_changed = self.queue.guard.resume();
        let invalid_changed = if was_paused {
            self.queue.failed.clear();
            self.queue.last_failure = None;
            self.queue.invalid_chunks.clear()
        } else if let Some(target) = &target {
            self.queue.forget_failures_of(target)
        } else {
            false
        };
        let persist = PersistFlags {
            pause: pause_changed,
            invalid_chunks: invalid_changed,
        };
        Some((
            target,
            self.mark_pending(persist),
            self.generation,
            was_paused,
        ))
    }

    pub fn settle_empty_probe(
        &mut self,
        generation: u64,
        restore: bool,
        only_if_unseen: bool,
    ) -> bool {
        if self.generation != generation || !self.queue.guard.is_probing() {
            return false;
        }
        let idle = if only_if_unseen {
            self.seen.is_empty()
        } else {
            self.queue.running == 0 && self.queue.waiting.is_empty()
        };
        let changed = idle && self.queue.guard.finish_empty_probe(restore);
        self.pending.pause |= changed;
        changed
    }

    pub fn timer_fired(&mut self, note_id: &str, task: tokio::task::Id) {
        if self
            .timers
            .get(note_id)
            .is_some_and(|timer| timer.id() == task)
        {
            self.timers.remove(note_id);
        }
    }

    pub fn abort_timers(&mut self) {
        for timer in self.timers.drain().map(|(_, handle)| handle) {
            timer.abort();
        }
    }

    pub fn take_pending(&mut self, generation: u64) -> Option<PersistSnapshot> {
        if self.generation != generation || !self.pending.any() {
            return None;
        }
        let vault = self.open.clone()?;
        let flags = std::mem::take(&mut self.pending);
        Some(PersistSnapshot {
            vault,
            pause: flags
                .pause
                .then(|| self.queue.guard.persisted_pause().cloned()),
            invalid_chunks: flags
                .invalid_chunks
                .then(|| self.queue.invalid_chunks.snapshot()),
        })
    }
}

pub(super) struct PersistSnapshot {
    vault: OpenVault,
    pause: Option<Option<PauseState>>,
    invalid_chunks: Option<Vec<InvalidChunkRecord>>,
}

impl PersistSnapshot {
    pub fn write(&self, settings: &SettingsService) {
        if let Some(pause) = &self.pause {
            persist_pause(settings, &self.vault, pause.as_ref());
        }
        if let Some(records) = &self.invalid_chunks {
            persist_invalid_chunks(settings, &self.vault, records);
        }
    }
}

/// Side effects collected under `state` lock and executed after releasing it.
pub(super) struct QueueDecision {
    pub status: FoldStatus,
    pub pause_reason: Option<PauseReason>,
    pub pause_detail: Option<String>,
    pub persist: bool,
    pub notify: NoteIds,
}

pub(super) fn system_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

#[cfg(test)]
mod tests {
    use super::State;

    #[tokio::test]
    async fn a_fired_timer_removes_only_itself() {
        let pending = || tokio::spawn(std::future::pending::<()>());
        let (old, new) = (pending(), pending());
        let mut state = State::default();
        state.timers.insert("n".into(), new.abort_handle());

        state.timer_fired("n", old.id());
        assert_eq!(state.timers.get("n").map(|t| t.id()), Some(new.id()));
        state.timer_fired("n", new.id());
        assert!(state.timers.is_empty());
        old.abort();
        new.abort();
    }
}
