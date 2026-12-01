//! Socket items (chapter 09 §9.13): the driver's side of a `changes_available` frame that carries
//! the committed rows. Advisory: the frame's wake pull runs after it either way, and every drop
//! here leaves the rows to that pull.

use std::time::Duration;

use serde_json::Value as Json;

pub use super::super::pull::{SOCKET_ITEMS_MAX, SocketApplied};
use super::SyncDriver;

/// How long a frame waits for a running pass to release the gate. Past it the items are dropped.
/// Electron waits 5 s (`SOCKET_APPLY_QUIESCENCE_TIMEOUT_MS`) for a page's transaction and a push
/// in flight only; the pass gate is also held through a failing pull's retry ladder (2 + 4 + 8 s,
/// `protocol::http::retry`), so this outlasts that ladder.
pub const SOCKET_ITEMS_WAIT: Duration = Duration::from_secs(20);

/// What one frame's items did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketItemsOutcome {
    Applied(SocketApplied),
    Skipped(SocketSkip),
}

impl SocketItemsOutcome {
    /// Whether the apply re-queued a merged row for the push.
    pub fn pushes_back(&self) -> bool {
        matches!(self, Self::Applied(applied) if applied.pushes_back)
    }
}

/// Why a frame's items were left to the pull.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SocketSkip {
    NoItems,
    /// Paused, or the vault has not finished its first sync.
    Ineligible,
    /// The frame's cursor is at or below the applied cursor: its items may be older than rows
    /// already applied, and the feed re-delivers nothing at or below it.
    Covered,
    /// A pass held the gate past [`SOCKET_ITEMS_WAIT`].
    Busy,
    Failed,
}

impl SyncDriver {
    /// The `X-Memry-Sync-Types` a socket that applies items declares: the value HTTP declares
    /// (Electron's `SYNC_TYPES_HEADER_VALUE`), so a frame never carries a type a pull would not.
    pub fn socket_sync_types(&self) -> String {
        self.engine.pull_loop().declaration().header_value()
    }

    /// Applies a frame's items (chapter 09 §9.13) under the pass gate, so no page and no push of
    /// the outbox runs beside it. Frames are applied one at a time in arrival order by the caller.
    /// The cursor check runs again under the gate: a pass that held it may have moved the cursor
    /// past the frame.
    pub async fn apply_socket_items(
        &self,
        cursor: Option<i64>,
        items: Vec<Json>,
    ) -> SocketItemsOutcome {
        if items.is_empty() {
            return SocketItemsOutcome::Skipped(SocketSkip::NoItems);
        }
        if let Some(skip) = self.socket_items_skip(cursor).await {
            return SocketItemsOutcome::Skipped(skip);
        }
        let Ok(_gate) = tokio::time::timeout(SOCKET_ITEMS_WAIT, self.engine.hold_gate()).await
        else {
            eprintln!(
                "memry-core: socket items dropped behind a running pass; the pull delivers them"
            );
            return SocketItemsOutcome::Skipped(SocketSkip::Busy);
        };
        if let Some(skip) = self.socket_items_skip(cursor).await {
            return SocketItemsOutcome::Skipped(skip);
        }
        match self.engine.pull_loop().apply_socket_items(items).await {
            Ok(applied) => SocketItemsOutcome::Applied(applied),
            Err(error) => {
                eprintln!("memry-core: socket items dropped; the pull delivers them: {error}");
                SocketItemsOutcome::Skipped(SocketSkip::Failed)
            }
        }
    }

    async fn socket_items_skip(&self, cursor: Option<i64>) -> Option<SocketSkip> {
        if self.is_paused() || !matches!(self.needs_first_sync().await, Ok(false)) {
            return Some(SocketSkip::Ineligible);
        }
        match cursor {
            Some(cursor) if self.engine.pull_loop().has_applied_through(cursor).await => {
                Some(SocketSkip::Covered)
            }
            _ => None,
        }
    }
}
