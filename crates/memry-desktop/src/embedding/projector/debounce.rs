//! Coalesces rapid `NoteFileChanged` / `NoteTextExtracted` bursts (500 ms CRDT write-backs while
//! typing) into one embedding pass per quiet window, with zero threads and zero wakeups when idle.

use std::collections::HashMap;
use std::sync::{Arc, Condvar, Mutex, PoisonError, Weak};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use super::NoteEmbeddingProjector;
use crate::session::projection::CancelToken;

/// Quiet window before an edited note's embeddings recompute.
pub const CHANGE_DEBOUNCE: Duration = Duration::from_secs(5);

#[derive(Default)]
struct PendingState {
    due: HashMap<String, (Instant, Option<u64>)>,
    running: bool,
    epoch: u64,
    cancel: Option<CancelToken>,
    thread: Option<JoinHandle<()>>,
}

pub(super) struct ChangeDebouncer {
    delay: Duration,
    state: Mutex<PendingState>,
    changed: Condvar,
}

impl ChangeDebouncer {
    pub(super) fn new(delay: Duration) -> Arc<Self> {
        Arc::new(Self {
            delay,
            state: Mutex::default(),
            changed: Condvar::new(),
        })
    }

    pub(super) fn is_enabled(&self) -> bool {
        !self.delay.is_zero()
    }

    pub(super) fn schedule(
        self: &Arc<Self>,
        projector: &Weak<NoteEmbeddingProjector>,
        note_id: String,
        revision: Option<u64>,
        cancel: &CancelToken,
    ) {
        if cancel.is_cancelled() {
            return;
        }
        let mut prev_thread = None;
        let mut spawned = false;
        {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            if cancel.is_cancelled() {
                return;
            }
            if state.running && state.cancel.as_ref().is_some_and(CancelToken::is_cancelled) {
                state.due.clear();
                state.running = false;
            }
            state
                .due
                .insert(note_id, (Instant::now() + self.delay, revision));
            if !state.running {
                prev_thread = state.thread.take();
                state.epoch = state.epoch.wrapping_add(1);
                let epoch = state.epoch;
                state.running = true;
                state.cancel = Some(cancel.clone());
                let debouncer = Arc::clone(self);
                let projector = projector.clone();
                let cancel = cancel.clone();
                match std::thread::Builder::new()
                    .name("embedding-debounce".into())
                    .spawn(move || debouncer.run(projector, cancel, epoch))
                {
                    Ok(handle) => {
                        state.thread = Some(handle);
                        spawned = true;
                    }
                    Err(error) => {
                        tracing::warn!(%error, "embedding debounce thread did not start");
                        state.running = false;
                    }
                }
            }
            self.changed.notify_all();
        }

        if spawned {
            let wake_on_cancel = Arc::clone(self);
            cancel.on_cancel(Arc::new(move || {
                let _guard = wake_on_cancel
                    .state
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                wake_on_cancel.changed.notify_all();
            }));
        }
        if let Some(handle) = prev_thread
            && handle.thread().id() != std::thread::current().id()
        {
            let _ = handle.join();
        }
    }

    /// Cancels pending debounced work and joins the worker thread so no cloned `OpenVault`
    /// outlives `Session::close`.
    pub(super) fn stop_and_join(&self) {
        let handle = {
            let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
            state.due.clear();
            state.epoch = state.epoch.wrapping_add(1);
            state.running = false;
            self.changed.notify_all();
            state.thread.take()
        };
        if let Some(handle) = handle
            && handle.thread().id() != std::thread::current().id()
        {
            let _ = handle.join();
        }
    }

    pub(super) fn cancel_note(&self, note_id: &str) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if state.due.remove(note_id).is_some() {
            self.changed.notify_all();
        }
    }

    pub(super) fn clear(&self) {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        if !state.due.is_empty() {
            state.due.clear();
            self.changed.notify_all();
        }
    }

    pub(super) fn take_all(&self) -> Vec<(String, Option<u64>)> {
        let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
        let items = state
            .due
            .drain()
            .map(|(note_id, (_, revision))| (note_id, revision))
            .collect();
        self.changed.notify_all();
        items
    }

    fn run(
        self: Arc<Self>,
        projector: Weak<NoteEmbeddingProjector>,
        cancel: CancelToken,
        epoch: u64,
    ) {
        loop {
            let ready: Vec<(String, Option<u64>)> = {
                let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                loop {
                    if state.epoch != epoch {
                        return;
                    }
                    if cancel.is_cancelled() {
                        state.due.clear();
                        state.running = false;
                        return;
                    }
                    let Some(earliest) = state.due.values().map(|(at, _)| *at).min() else {
                        state.running = false;
                        return;
                    };
                    let now = Instant::now();
                    if earliest <= now {
                        let mut due = Vec::new();
                        state.due.retain(|note_id, (at, revision)| {
                            if *at <= now {
                                due.push((note_id.clone(), *revision));
                                false
                            } else {
                                true
                            }
                        });
                        break due;
                    }
                    let wait = earliest.saturating_duration_since(now);
                    state = self
                        .changed
                        .wait_timeout(state, wait)
                        .unwrap_or_else(PoisonError::into_inner)
                        .0;
                }
            };
            let Some(projector) = projector.upgrade() else {
                let mut state = self.state.lock().unwrap_or_else(PoisonError::into_inner);
                if state.epoch == epoch {
                    state.due.clear();
                    state.running = false;
                }
                return;
            };
            projector.flush_debounced(&ready, &cancel);
        }
    }
}

impl Drop for ChangeDebouncer {
    fn drop(&mut self) {
        self.stop_and_join();
    }
}
