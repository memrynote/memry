//! A [`PassTrigger::BodyFlush`] pass: desktop's note-body flush, which posts
//! the queued body rows with no pull (`note-body-outbox.ts:255-266`).
//!
//! A pull per flush would cost one `GET /sync/changes` per second of typing
//! against a per-user bucket of 60 a minute; pulls stay on the tick and the
//! socket's hints. The wave takes CRDT rows alone: a record row waits for a
//! pass that pulls first, and so does a snapshot, whose gate wants this pass's
//! pull (chapter 07 §7.13.2), so a row too large for the update route is left
//! queued ([`crate::sync::push::CrdtFlushPacing::owes_pull`]).

use super::{Done, PassReport, PullReport, SyncEngine, SyncState, Trail, WriteGate};
use crate::sync::state::PassTrigger;

impl SyncEngine {
    /// The body flush after the reachability check and the policy poll. The
    /// caller holds the gate.
    pub(super) async fn flush_bodies(&self, mut trail: Trail, gate: &WriteGate) -> PassReport {
        // A parked state's exits are `Pulling` and `Idle` (§C.3).
        if trail.current != SyncState::Idle {
            trail.enter(SyncState::Idle);
        }
        let mut done = Done::default();
        match gate.blocked_state() {
            Some(blocked) => {
                trail.enter(blocked);
                done.parked = true;
            }
            None => self.push_wave(&mut trail, &mut done, true).await,
        }
        self.finish(PassTrigger::BodyFlush, trail, PullReport::default(), done)
    }
}
