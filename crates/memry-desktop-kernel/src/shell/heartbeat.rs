//! Renderer liveness. Tauri has no `unresponsive` event, so the page invokes a heartbeat every
//! 2 s and the shell counts misses (`apps/desktop/src/main/index.ts:886-896` logged the same
//! two transitions).

/// The renderer's beat interval.
pub const BEAT_INTERVAL_MS: u64 = 2000;
/// Missed beats before the renderer counts as unresponsive.
pub const MISSED_BEATS: u64 = 3;

#[derive(Debug, Default)]
pub struct HeartbeatMonitor {
    last_beat_ms: Option<u64>,
    unresponsive_since_ms: Option<u64>,
}

impl HeartbeatMonitor {
    /// Re-arm the missed-beat clock after sleep without acknowledging a renderer hang.
    pub fn resume(&mut self, now_ms: u64) {
        if self.last_beat_ms.is_some() {
            self.last_beat_ms = Some(now_ms);
        }
    }

    /// A beat at `now_ms`. Returns how long the renderer was unresponsive when it recovers.
    pub fn beat(&mut self, now_ms: u64) -> Option<u64> {
        self.last_beat_ms = Some(now_ms);
        self.unresponsive_since_ms
            .take()
            .map(|since| now_ms.saturating_sub(since))
    }

    /// A check at `now_ms`. True once, when the renderer first counts as unresponsive. The
    /// monitor stays quiet until the first beat, because the page starts beating at first
    /// paint.
    pub fn poll(&mut self, now_ms: u64, observable: bool) -> bool {
        // Webview timers or IPC delivery paused. Re-arm without inventing a recovery.
        if !observable {
            self.resume(now_ms);
            return false;
        }
        let Some(last) = self.last_beat_ms else {
            return false;
        };
        if self.unresponsive_since_ms.is_some()
            || now_ms.saturating_sub(last) < BEAT_INTERVAL_MS * MISSED_BEATS
        {
            return false;
        }
        self.unresponsive_since_ms = Some(last);
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quiet_before_the_first_beat() {
        let mut m = HeartbeatMonitor::default();
        assert!(!m.poll(60_000, true));
        m.resume(61_000);
        assert!(!m.poll(70_000, true));
    }

    #[test]
    fn wake_leaves_a_reported_hang_open_until_the_first_renderer_beat() {
        let mut m = HeartbeatMonitor::default();
        assert_eq!(m.beat(1_000), None);
        assert!(m.poll(7_000, true));
        m.resume(67_000);
        assert_eq!(m.beat(68_000), Some(67_000));
        assert_eq!(m.beat(70_000), None);
    }

    #[test]
    fn sleep_without_a_hang_restarts_the_missed_beat_interval() {
        let mut m = HeartbeatMonitor::default();
        assert_eq!(m.beat(1_000), None);
        m.resume(67_000);
        assert!(!m.poll(72_999, true));
        assert_eq!(m.beat(73_000), None);
        assert!(m.poll(79_000, true));
    }

    #[test]
    fn hidden_time_is_not_a_hang_but_a_renderer_still_stuck_after_show_is_reported() {
        let mut m = HeartbeatMonitor::default();
        m.beat(1_000);
        assert!(!m.poll(121_000, false));
        assert!(!m.poll(122_000, true));
        assert!(m.poll(127_000, true));
        assert!(!m.poll(128_000, false));
        assert_eq!(m.beat(129_000), Some(8_000));
    }

    #[test]
    fn three_missed_beats_flag_once_and_recovery_reports_the_duration() {
        let mut m = HeartbeatMonitor::default();
        assert_eq!(m.beat(1_000), None);
        assert!(!m.poll(6_999, true));
        assert!(m.poll(7_000, true));
        assert!(!m.poll(9_000, true));
        assert_eq!(m.beat(12_000), Some(11_000));
        assert!(!m.poll(13_000, true));
        assert_eq!(m.beat(14_000), None);
    }
}
