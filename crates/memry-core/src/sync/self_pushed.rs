//! Tracks server cursor ranges provably occupied exclusively by this device's
//! own `POST /sync/push` commits, so multi-pass bulk uploads do not re-download,
//! re-verify, and re-decrypt their own records via `POST /sync/pull`.
//!
//! Safety proof (Pigeonhole Principle):
//! The sync server reserves one strictly increasing integer cursor per committed
//! row (`server_cursor_sequence`, #2282). If the client knows cursor `lo` was
//! already committed before a `POST /sync/push` batch, and that batch commits
//! `K` accepted rows returning `maxCursor = hi` with `hi == lo + K`, then every
//! single integer cursor in `(lo, hi]` belongs to one of those `K` accepted
//! rows. No foreign device write, delete, or CRDT write could have landed in
//! `(lo, hi]`.
//!
//! If any foreign write (or untracked CRDT write) interleaved, `hi > lo + K`,
//! so the batch is NOT recorded as self-authored and `PullLoop` pulls it in full.

use std::collections::HashSet;
use std::sync::{Mutex, MutexGuard, PoisonError};

struct PushedRange {
    lo_exclusive: i64,
    hi_inclusive: i64,
    /// Non-delete `(item_type, item_id)` pairs accepted in this contiguous batch.
    keys: HashSet<(String, String)>,
}

#[derive(Default)]
struct State {
    /// Highest server cursor known to immediately precede the next record push.
    base: Option<i64>,
    ranges: Vec<PushedRange>,
}

/// Shared between [`super::push::PushCoordinator`] and [`super::pull::PullLoop`]
/// on one driver so multi-pass pushes skip re-pulling their own echoes.
#[derive(Default)]
pub struct SelfPushedCursors {
    state: Mutex<State>,
}

impl SelfPushedCursors {
    /// Records the cursor at which a clean pull reached the head of the feed.
    pub fn note_pull_head(&self, cursor: i64) {
        let mut state = self.lock();
        state.ranges.retain(|r| r.hi_inclusive > cursor);
        state.base = Some(cursor);
    }

    /// Evicts ranges already passed by a committed pull cursor.
    pub fn evict_through(&self, cursor: i64) {
        let mut state = self.lock();
        state.ranges.retain(|r| r.hi_inclusive > cursor);
    }

    /// Invalidates the contiguous base (e.g., when CRDT writes consumed cursors
    /// whose `maxCursor` is not returned on the wire). Existing verified ranges
    /// stay valid; the next record push re-anchors `base`.
    pub fn invalidate_base(&self) {
        self.lock().base = None;
    }

    /// Clears all state (e.g., on feed restart, stale-cursor reset, or refused page).
    pub fn reset(&self) {
        let mut state = self.lock();
        state.base = None;
        state.ranges.clear();
    }

    /// Records the outcome of one `POST /sync/push` batch.
    ///
    /// `accepted_count` is the total number of rows accepted by the server in
    /// this batch (creates, upserts, and deletes combined — every one consumes
    /// one cursor). `non_delete_keys` lists only the non-delete `(type, id)`
    /// pairs accepted in the batch; tombstones are never skipped on pull.
    pub fn note_record_push(
        &self,
        accepted_count: usize,
        max_cursor: i64,
        non_delete_keys: HashSet<(String, String)>,
    ) {
        if accepted_count == 0 || max_cursor <= 0 {
            return;
        }
        let mut state = self.lock();
        if let Some(lo) = state.base
            && max_cursor == lo.saturating_add(accepted_count as i64)
            && !non_delete_keys.is_empty()
        {
            state.ranges.push(PushedRange {
                lo_exclusive: lo,
                hi_inclusive: max_cursor,
                keys: non_delete_keys,
            });
        }
        // Always advance `base` to the latest known server cursor from our own
        // push so subsequent back-to-back batches in the same wave can prove
        // contiguity even if an earlier batch had a gap.
        state.base = Some(max_cursor);
    }

    /// Returns true iff `(item_type, item_id)` at `server_cursor` is provably
    /// a non-delete record committed by this device's own contiguous push.
    pub fn is_self_echo(&self, item_type: &str, item_id: &str, server_cursor: i64) -> bool {
        let state = self.lock();
        state.ranges.iter().any(|r| {
            server_cursor > r.lo_exclusive
                && server_cursor <= r.hi_inclusive
                && r.keys.contains(&(item_type.to_owned(), item_id.to_owned()))
        })
    }

    /// Returns true when at least one verified self-authored range is active.
    pub fn has_ranges(&self) -> bool {
        !self.lock().ranges.is_empty()
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn keys(ids: &[(&str, &str)]) -> HashSet<(String, String)> {
        ids.iter()
            .map(|(t, id)| ((*t).to_owned(), (*id).to_owned()))
            .collect()
    }

    #[test]
    fn contiguous_batch_is_recognized_as_self_echo() {
        let tracker = SelfPushedCursors::default();
        tracker.note_pull_head(0);
        tracker.note_record_push(2, 2, keys(&[("note", "n1"), ("note", "n2")]));

        assert!(tracker.is_self_echo("note", "n1", 1));
        assert!(tracker.is_self_echo("note", "n2", 2));
        assert!(!tracker.is_self_echo("note", "n1", 3));
        assert!(!tracker.is_self_echo("note", "n3", 1));
        assert!(!tracker.is_self_echo("task", "n1", 1));
    }

    #[test]
    fn foreign_interleaved_cursor_prevents_skipping_that_batch() {
        let tracker = SelfPushedCursors::default();
        tracker.note_pull_head(10);
        // 2 accepted items, but maxCursor jumped by 3 (a foreign device took 1 cursor).
        tracker.note_record_push(2, 13, keys(&[("note", "n1"), ("note", "n2")]));

        assert!(!tracker.is_self_echo("note", "n1", 11));
        assert!(!tracker.is_self_echo("note", "n2", 13));

        // The next batch IS contiguous from 13 -> 15.
        tracker.note_record_push(2, 15, keys(&[("note", "n3"), ("note", "n4")]));
        assert!(tracker.is_self_echo("note", "n3", 14));
        assert!(tracker.is_self_echo("note", "n4", 15));
    }

    #[test]
    fn eviction_and_reset_clear_consumed_ranges() {
        let tracker = SelfPushedCursors::default();
        tracker.note_pull_head(0);
        tracker.note_record_push(1, 1, keys(&[("note", "n1")]));
        tracker.note_record_push(1, 2, keys(&[("note", "n2")]));

        tracker.evict_through(1);
        assert!(!tracker.is_self_echo("note", "n1", 1));
        assert!(tracker.is_self_echo("note", "n2", 2));

        tracker.reset();
        assert!(!tracker.has_ranges());
        assert!(!tracker.is_self_echo("note", "n2", 2));
    }
}
