//! When a note's queued body flushes: the triggers and per-document pacing of Electron's
//! note-body outbox (`apps/desktop/src/main/sync/note-body-outbox.ts`).
//!
//! The push wave stays the one pusher of the `crdt-update` outbox rows; it asks this owner
//! before it claims a document's rows ([`CrdtFlushPacing`]) and merges what one flush carries
//! (`memry_core::sync::push::flush`). This owner decides when:
//!
//! - an edit flushes at once, on the leading edge (`enqueue` -> `drain`, `:155,195`), unless the
//!   document's last flush started under [`FLUSH_INTERVAL`] ago (`:19,208`);
//! - a document held by the interval flushes when it ends, with one push owed for the earliest
//!   such moment (`wakeAtTime`, `:182`), so a burst of edits is one trailing flush;
//! - a deferred flush retries when its backoff ends (`:330-338`; the 2 s to 60 s ladder is the
//!   rows' own, `push/crdt.rs`).
//!
//! A push it owes goes through the supervisor's push request, so it shares the pass gate, the
//! pause and the 300 ms debounce with every other push: nothing is pushed twice.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, OnceLock, PoisonError};
use std::time::Duration;

use memry_core::sync::push::CrdtFlushPacing;
use tokio::runtime::Handle;
use tokio::time::Instant;

/// `FLUSH_INTERVAL_MS` (`note-body-outbox.ts:19`): one flush per document per second.
pub const FLUSH_INTERVAL: Duration = Duration::from_millis(1000);

type RequestPush = Box<dyn Fn() + Send + Sync>;

/// The open vault's body flush pacing. Cheap to share; the supervisor binds its push request.
pub struct NoteBodyFlush {
    shared: Arc<Shared>,
}

struct Shared {
    runtime: Handle,
    request: OnceLock<RequestPush>,
    state: Mutex<State>,
}

#[derive(Default)]
struct State {
    /// When each document's last flush started, while that is under [`FLUSH_INTERVAL`] ago.
    started: HashMap<String, Instant>,
    /// The earliest push this owes, while one is armed.
    wake: Option<Instant>,
}

impl NoteBodyFlush {
    /// Owed pushes wait on `runtime`'s clock.
    pub fn new(runtime: Handle) -> Arc<Self> {
        Arc::new(Self {
            shared: Arc::new(Shared {
                runtime,
                request: OnceLock::new(),
                state: Mutex::new(State::default()),
            }),
        })
    }

    /// How this asks for a push; the first binding wins.
    pub(crate) fn bind(&self, request: impl Fn() + Send + Sync + 'static) {
        if self.shared.request.set(Box::new(request)).is_err() {
            tracing::warn!(
                scope = "sync",
                "note body flush bound twice; keeping the first"
            );
        }
    }

    /// A local edit of `doc_id`'s body was queued: a push now, or when the document's interval
    /// ends.
    pub fn edited(&self, doc_id: &str) {
        match self.shared.held_until(doc_id) {
            None => self.shared.request(),
            Some(at) => self.shared.wake_at(at),
        }
    }
}

impl Shared {
    fn state(&self) -> std::sync::MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// When `doc_id` may flush again, while its last flush is under [`FLUSH_INTERVAL`] ago.
    fn held_until(&self, doc_id: &str) -> Option<Instant> {
        let now = Instant::now();
        let started = self.state().started.get(doc_id).copied()?;
        Some(started + FLUSH_INTERVAL).filter(|at| *at > now)
    }

    fn request(&self) {
        match self.request.get() {
            Some(request) => request(),
            // Only before the supervisor binds: the rows wait in the outbox for its first pass.
            None => tracing::info!(scope = "sync", "a body flush waits for the sync supervisor"),
        }
    }

    /// Owes a push at `at`, unless one is owed no later.
    fn wake_at(self: &Arc<Self>, at: Instant) {
        {
            let mut state = self.state();
            if state.wake.is_some_and(|armed| armed <= at) {
                return;
            }
            state.wake = Some(at);
        }
        let shared = Arc::clone(self);
        self.runtime.spawn(async move {
            tokio::time::sleep_until(at).await;
            {
                let mut state = shared.state();
                if state.wake == Some(at) {
                    state.wake = None;
                }
            }
            shared.request();
        });
    }
}

impl CrdtFlushPacing for NoteBodyFlush {
    fn admit(&self, doc_id: &str) -> bool {
        match self.shared.held_until(doc_id) {
            None => true,
            Some(at) => {
                self.shared.wake_at(at);
                false
            }
        }
    }

    fn started(&self, doc_id: &str) {
        let now = Instant::now();
        let mut state = self.shared.state();
        state
            .started
            .retain(|_, started| now.duration_since(*started) < FLUSH_INTERVAL);
        state.started.insert(doc_id.to_owned(), now);
    }

    fn retry_in(&self, _doc_id: &str, delay: Duration) {
        self.shared.wake_at(Instant::now() + delay);
    }
}

impl fmt::Debug for NoteBodyFlush {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let state = self.shared.state();
        f.debug_struct("NoteBodyFlush")
            .field("paced", &state.started.len())
            .field("wake", &state.wake)
            .finish()
    }
}

#[cfg(test)]
#[path = "note_body_flush_tests.rs"]
mod tests;
