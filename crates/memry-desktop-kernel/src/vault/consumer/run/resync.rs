//! Resyncs asked of the watcher after the consumer's inbox overflowed.

use std::time::{Duration, Instant};

/// The wait before a resync whose previous pass overflowed again; it doubles up to the cap.
const FIRST_RESYNC_DELAY: Duration = Duration::from_secs(1);
const MAX_RESYNC_DELAY: Duration = Duration::from_secs(60);

/// Resyncs asked of the watcher after the queue overflowed.
pub(super) struct Resync {
    /// Facts were dropped since the last resync was asked for.
    pub(super) owed: bool,
    /// A resync was asked for and its pass has not reported `Rescanned` yet.
    pub(super) waiting: bool,
    pub(super) not_before: Instant,
    delay: Duration,
}

impl Default for Resync {
    fn default() -> Self {
        Self {
            owed: false,
            waiting: false,
            not_before: Instant::now(),
            delay: FIRST_RESYNC_DELAY,
        }
    }
}

impl Resync {
    /// The pass of the last resync ended. When the queue overflowed again meanwhile, the next
    /// resync waits, longer each time.
    pub(super) fn pass_ended(&mut self, now: Instant) {
        if !self.waiting {
            return;
        }
        self.waiting = false;
        if self.owed {
            self.not_before = now + self.delay;
            self.delay = (self.delay * 2).min(MAX_RESYNC_DELAY);
        } else {
            self.not_before = now;
            self.delay = FIRST_RESYNC_DELAY;
        }
    }

    pub(super) fn due(&self, now: Instant) -> bool {
        self.owed && !self.waiting && self.not_before <= now
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_resync_waits_for_the_pass_before_it_and_longer_while_passes_overflow() {
        let t0 = Instant::now();
        let mut resync = Resync {
            owed: true,
            ..Resync::default()
        };
        assert!(resync.due(t0 + FIRST_RESYNC_DELAY));
        resync.owed = false;
        resync.waiting = true;
        resync.owed = true;
        assert!(
            !resync.due(t0 + MAX_RESYNC_DELAY),
            "a second resync before its pass ended"
        );
        resync.pass_ended(t0);
        assert!(!resync.due(t0));
        assert!(resync.due(t0 + FIRST_RESYNC_DELAY));
        resync.owed = false;
        resync.waiting = true;
        resync.owed = true;
        resync.pass_ended(t0);
        assert!(!resync.due(t0 + FIRST_RESYNC_DELAY));
        assert!(resync.due(t0 + FIRST_RESYNC_DELAY * 2));
        resync.owed = false;
        resync.waiting = true;
        resync.pass_ended(t0);
        resync.owed = true;
        assert!(resync.due(t0), "a pass that kept up did not reset the wait");
    }
}
