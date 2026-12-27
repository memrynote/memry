//! Circuit breaker and unattended rate budget for NoteFold (`FoldService` / `Queue`).
//!
//! Protects every fold backend (Claude CLI, Codex CLI, Antigravity CLI, and local models) from
//! draining usage allowances or pinning the machine while unattended:
//! - Sustained failures (schema mismatch, invalid JSON, non-zero exit, timeout) drop concurrency
//!   to 1 on the first failure and trip to [`Breaker::Paused`] at [`CONSECUTIVE_FAILURE_LIMIT`].
//! - Quota, rate-limit, billing, and auth failures trip to [`Breaker::Paused`] immediately.
//! - A sliding-window budget ([`WINDOW_CHUNK_LIMIT`] starts per [`BUDGET_WINDOW`]) caps
//!   unattended bursts even when chunks succeed.
//! - [`PauseState`] persists in device-local vault settings ([`SUMMARIZE_PAUSED_KEY`]) so wake
//!   or restart does not immediately restart the same failing workload.

use std::collections::VecDeque;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::session::OpenVault;
use crate::settings::SettingsService;

const SCOPE: &str = "NoteFold";

/// Consecutive chunk failures that pause unattended folding.
pub const CONSECUTIVE_FAILURE_LIMIT: u32 = 3;
/// Maximum unattended chunk runs started within one [`BUDGET_WINDOW`] before pausing.
pub const WINDOW_CHUNK_LIMIT: usize = 40;
/// Sliding window for [`WINDOW_CHUNK_LIMIT`].
pub const BUDGET_WINDOW: Duration = Duration::from_secs(10 * 60);
/// Device-local vault setting holding the serialized [`PauseState`] across restarts.
pub const SUMMARIZE_PAUSED_KEY: &str = "ai.summarizePaused";

/// Why unattended folding paused, shown in the fold pill and AI settings row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum PauseReason {
    Failures,
    RateLimit,
    Budget,
}

/// Persisted pause record; cleared only by explicit resume/retry or switching the agent/setting.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseState {
    pub model_id: String,
    pub reason: PauseReason,
    pub note_id: Option<String>,
    pub paused_at: i64,
}

/// Configurable limits for [`FoldGuard`]; production uses [`Default`], tests inject smaller caps.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FoldLimits {
    pub consecutive_failure_limit: u32,
    pub window_chunk_limit: usize,
    pub budget_window: Duration,
}

impl Default for FoldLimits {
    fn default() -> Self {
        Self {
            consecutive_failure_limit: CONSECUTIVE_FAILURE_LIMIT,
            window_chunk_limit: WINDOW_CHUNK_LIMIT,
            budget_window: BUDGET_WINDOW,
        }
    }
}

/// Circuit breaker state machine for unattended folding.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Breaker {
    /// Healthy (0 failures: full concurrency) or degraded (1+ failures: concurrency 1).
    Closed { consecutive_failures: u32 },
    /// User explicitly resumed after a failure/rate-limit pause: run one probe chunk first while
    /// keeping the previous [`PauseState`] on disk until the probe succeeds.
    Probing(PauseState),
    /// Unattended dispatching stopped until explicit resume or agent/setting change.
    Paused(PauseState),
}

impl Default for Breaker {
    fn default() -> Self {
        Self::Closed {
            consecutive_failures: 0,
        }
    }
}

/// Coarse classification of a failed fold run at the backend boundary.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FailureKind {
    QuotaOrAuth,
    Other,
}

/// Quota, rate-limit, billing, and auth error markers across Claude, Codex, Antigravity, and
/// OpenAI-compatible local providers. Status codes are scoped so numeric parse positions such as
/// `column 429` never trigger false positives.
const QUOTA_OR_AUTH_MARKERS: [&str; 29] = [
    "rate limit",
    "rate_limit",
    "ratelimit",
    "too many requests",
    "http 429",
    "status 429",
    "code 429",
    "error 429",
    "429 too many requests",
    "usage limit",
    "hit your limit",
    "extra usage",
    "quota",
    "credit balance",
    "insufficient_quota",
    "billing",
    "allowance",
    "payment required",
    "http 402",
    "status 402",
    "http 401",
    "status 401",
    "401 unauthorized",
    "http 403",
    "status 403",
    "forbidden",
    "unauthorized",
    "authentication failed",
    "not logged in",
];

pub fn classify_failure(error: &str) -> FailureKind {
    let lower = error.to_ascii_lowercase();
    if QUOTA_OR_AUTH_MARKERS
        .iter()
        .any(|marker| lower.contains(marker))
        || lower.contains("invalid api key")
    {
        FailureKind::QuotaOrAuth
    } else {
        FailureKind::Other
    }
}

/// Pure circuit-breaker and sliding-window budget guard owned by [`super::queue::Queue`].
pub struct FoldGuard {
    limits: FoldLimits,
    breaker: Breaker,
    recent_starts: VecDeque<i64>,
}

impl Default for FoldGuard {
    fn default() -> Self {
        Self::new(FoldLimits::default())
    }
}

impl FoldGuard {
    pub fn new(limits: FoldLimits) -> Self {
        Self {
            limits,
            breaker: Breaker::default(),
            recent_starts: VecDeque::new(),
        }
    }

    pub fn limits(&self) -> FoldLimits {
        self.limits
    }

    /// Allowed concurrent runs in the current breaker state.
    pub fn effective_concurrency(&self, max: usize) -> usize {
        match &self.breaker {
            Breaker::Paused(_) => 0,
            Breaker::Probing(_) => 1,
            Breaker::Closed {
                consecutive_failures: 0,
            } => max,
            Breaker::Closed { .. } => 1,
        }
    }

    pub fn pause_state(&self) -> Option<&PauseState> {
        match &self.breaker {
            Breaker::Paused(state) => Some(state),
            Breaker::Closed { .. } | Breaker::Probing(_) => None,
        }
    }

    /// The pause record that should exist on disk (`Paused` and `Probing` both stay persisted
    /// until a probe succeeds or the user clears/switches settings).
    pub fn persisted_pause(&self) -> Option<&PauseState> {
        match &self.breaker {
            Breaker::Paused(state) | Breaker::Probing(state) => Some(state),
            Breaker::Closed { .. } => None,
        }
    }

    pub fn is_paused(&self) -> bool {
        matches!(self.breaker, Breaker::Paused(_))
    }

    pub fn is_probing(&self) -> bool {
        matches!(self.breaker, Breaker::Probing(_))
    }

    pub fn has_persisted_pause(&self) -> bool {
        self.persisted_pause().is_some()
    }

    /// Returns the pause reason when paused for `model_id`.
    pub fn paused_for(&self, model_id: &str) -> Option<PauseReason> {
        self.pause_state()
            .filter(|state| state.model_id == model_id)
            .map(|state| state.reason)
    }

    /// Restores persisted pause state on vault open / restart.
    pub fn restore_pause(&mut self, state: PauseState) {
        self.breaker = Breaker::Paused(state);
    }

    /// Clears pause state and resets counters (used when switching agent/settings).
    pub fn clear_pause(&mut self) {
        self.breaker = Breaker::Closed {
            consecutive_failures: 0,
        };
        self.recent_starts.clear();
    }

    /// User explicitly clicked Retry / Resume. Resets the window budget so an explicit resume
    /// always gets a fresh batch and is never immediately bounced back into a budget pause.
    ///
    /// Returns `true` when the persisted pause changed and should be written to disk immediately.
    pub fn resume(&mut self) -> bool {
        match self.breaker.clone() {
            Breaker::Paused(state) if state.reason == PauseReason::Budget => {
                self.recent_starts.clear();
                self.breaker = Breaker::Closed {
                    consecutive_failures: 0,
                };
                true
            }
            Breaker::Paused(state) => {
                self.recent_starts.clear();
                self.breaker = Breaker::Probing(state);
                false
            }
            Breaker::Closed { .. } | Breaker::Probing(_) => false,
        }
    }

    /// Resolves a [`Breaker::Probing`] state when `retry()` queued no chunks (for example, the
    /// target note was already cached, short, deleted, or folding is off/has no agent).
    /// Returns `true` when persisted state changed and should be written to disk.
    pub fn finish_empty_probe(&mut self, restore_pause: bool) -> bool {
        match self.breaker.clone() {
            Breaker::Probing(previous) => {
                if restore_pause {
                    self.breaker = Breaker::Paused(previous);
                    false
                } else {
                    self.breaker = Breaker::Closed {
                        consecutive_failures: 0,
                    };
                    true
                }
            }
            Breaker::Closed { .. } | Breaker::Paused(_) => false,
        }
    }

    /// Attempts to consume one unattended chunk slot from the sliding window.
    /// Returns `Err(PauseState)` when the window budget is exhausted and pauses the guard.
    pub fn try_consume_budget(
        &mut self,
        now_ms: i64,
        model_id: &str,
        note_id: Option<String>,
    ) -> Result<(), PauseState> {
        let window_ms = i64::try_from(self.limits.budget_window.as_millis()).unwrap_or(i64::MAX);
        while let Some(&oldest) = self.recent_starts.front() {
            let expired = now_ms.saturating_sub(oldest) >= window_ms;
            let far_future = oldest.saturating_sub(now_ms) > window_ms;
            if expired || far_future {
                self.recent_starts.pop_front();
            } else {
                break;
            }
        }
        if self.recent_starts.len() >= self.limits.window_chunk_limit {
            let state = PauseState {
                model_id: model_id.to_owned(),
                reason: PauseReason::Budget,
                note_id,
                paused_at: now_ms,
            };
            self.breaker = Breaker::Paused(state.clone());
            return Err(state);
        }
        self.recent_starts.push_back(now_ms);
        Ok(())
    }

    /// Records a successful chunk write. Returns `true` when a probe succeeded and persisted pause
    /// state should now be cleared. Does not unpause an already-paused guard.
    pub fn on_success(&mut self) -> bool {
        match self.breaker {
            Breaker::Probing(_) => {
                self.breaker = Breaker::Closed {
                    consecutive_failures: 0,
                };
                true
            }
            Breaker::Closed { .. } => {
                self.breaker = Breaker::Closed {
                    consecutive_failures: 0,
                };
                false
            }
            Breaker::Paused(_) => false,
        }
    }

    /// Records a failed chunk run. Returns `Some(PauseState)` on the transition into
    /// [`Breaker::Paused`].
    pub fn on_failure(
        &mut self,
        error: &str,
        model_id: &str,
        note_id: Option<String>,
        now_ms: i64,
    ) -> Option<PauseState> {
        if self.is_paused() {
            return None;
        }
        if classify_failure(error) == FailureKind::QuotaOrAuth {
            let state = PauseState {
                model_id: model_id.to_owned(),
                reason: PauseReason::RateLimit,
                note_id,
                paused_at: now_ms,
            };
            self.breaker = Breaker::Paused(state.clone());
            return Some(state);
        }
        match self.breaker {
            Breaker::Probing(_) => {
                let state = PauseState {
                    model_id: model_id.to_owned(),
                    reason: PauseReason::Failures,
                    note_id,
                    paused_at: now_ms,
                };
                self.breaker = Breaker::Paused(state.clone());
                Some(state)
            }
            Breaker::Closed {
                consecutive_failures,
            } => {
                let next = consecutive_failures.saturating_add(1);
                if next >= self.limits.consecutive_failure_limit.max(1) {
                    let state = PauseState {
                        model_id: model_id.to_owned(),
                        reason: PauseReason::Failures,
                        note_id,
                        paused_at: now_ms,
                    };
                    self.breaker = Breaker::Paused(state.clone());
                    Some(state)
                } else {
                    self.breaker = Breaker::Closed {
                        consecutive_failures: next,
                    };
                    None
                }
            }
            Breaker::Paused(_) => None,
        }
    }
}

/// Reads the persisted pause state for `vault`, ignoring missing or corrupt entries.
pub fn load_pause(settings: &SettingsService, vault: &OpenVault) -> Option<PauseState> {
    let raw = match settings.get_local_text(Some(vault), SUMMARIZE_PAUSED_KEY) {
        Ok(Some(text)) if !text.trim().is_empty() => text,
        Ok(_) => return None,
        Err(error) => {
            tracing::warn!(scope = SCOPE, "reading fold pause state failed: {error}");
            return None;
        }
    };
    match serde_json::from_str::<PauseState>(&raw) {
        Ok(state) => Some(state),
        Err(error) => {
            tracing::warn!(
                scope = SCOPE,
                "ignoring unreadable fold pause state: {error}"
            );
            None
        }
    }
}

/// Persists `state` (`None` clears it) to device-local vault settings.
pub fn persist_pause(settings: &SettingsService, vault: &OpenVault, state: Option<&PauseState>) {
    let text = match state {
        Some(state) => match serde_json::to_string(state) {
            Ok(json) => json,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "serializing fold pause state failed: {error}"
                );
                return;
            }
        },
        None => String::new(),
    };
    if let Err(error) = settings.set_local_text(Some(vault), SUMMARIZE_PAUSED_KEY, &text) {
        tracing::warn!(scope = SCOPE, "writing fold pause state failed: {error}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn consecutive_failures_degrade_concurrency_then_trip_breaker() {
        let mut guard = FoldGuard::default();
        assert_eq!(guard.effective_concurrency(4), 4);
        assert!(
            guard
                .on_failure("invalid json", "claude_cli:default", Some("n1".into()), 1)
                .is_none()
        );
        assert_eq!(guard.effective_concurrency(4), 1);
        assert!(
            guard
                .on_failure(
                    "schema mismatch",
                    "claude_cli:default",
                    Some("n1".into()),
                    2
                )
                .is_none()
        );
        let paused = guard
            .on_failure(
                "schema mismatch",
                "claude_cli:default",
                Some("n1".into()),
                3,
            )
            .expect("trips on third consecutive failure");
        assert_eq!(paused.reason, PauseReason::Failures);
        assert_eq!(guard.effective_concurrency(4), 0);
        assert_eq!(
            guard.paused_for("claude_cli:default"),
            Some(PauseReason::Failures)
        );
        assert_eq!(guard.paused_for("codex_cli:default"), None);
    }

    #[test]
    fn quota_and_auth_errors_trip_immediately_without_false_positives_on_column_429() {
        assert_eq!(
            classify_failure("model reply is not JSON: expected value at line 1 column 429"),
            FailureKind::Other
        );
        for msg in [
            "claude_cli failed: You've hit your limit · resets 5am",
            "codex_cli failed: HTTP 429 Too Many Requests",
            "antigravity_cli failed: quota exhausted",
            "local_openai_compatible failed: 401 Unauthorized",
            "local_openai_compatible failed: Forbidden",
            "local_openai_compatible failed: Payment Required",
            "codex_cli failed: usage limit reached",
        ] {
            let mut guard = FoldGuard::default();
            let paused = guard
                .on_failure(msg, "m", None, 10)
                .unwrap_or_else(|| panic!("expected immediate pause for: {msg}"));
            assert_eq!(paused.reason, PauseReason::RateLimit, "{msg}");
        }
    }

    #[test]
    fn probing_after_failure_pause_resets_budget_repauses_on_failure_and_recovers_on_success() {
        let mut guard = FoldGuard::new(FoldLimits {
            consecutive_failure_limit: 3,
            window_chunk_limit: 2,
            budget_window: Duration::from_secs(60),
        });
        // Exhaust window before tripping on failures, then verify resume resets the window so the
        // probe actually runs instead of bouncing immediately into Budget.
        assert!(guard.try_consume_budget(1_000, "m", None).is_ok());
        assert!(guard.try_consume_budget(2_000, "m", None).is_ok());
        guard.restore_pause(PauseState {
            model_id: "m".into(),
            reason: PauseReason::Failures,
            note_id: Some("n1".into()),
            paused_at: 3_000,
        });
        assert!(!guard.resume());
        assert!(guard.has_persisted_pause());
        assert_eq!(guard.effective_concurrency(4), 1);
        assert!(guard.try_consume_budget(3_100, "m", None).is_ok());

        let repaused = guard
            .on_failure("still invalid", "m", Some("n1".into()), 3_200)
            .expect("repauses immediately on probe failure");
        assert_eq!(repaused.reason, PauseReason::Failures);

        assert!(!guard.resume());
        assert!(guard.on_success(), "probe success clears persistence");
        assert!(!guard.has_persisted_pause());
        assert_eq!(guard.effective_concurrency(4), 4);
    }

    #[test]
    fn budget_window_caps_unattended_starts_and_expires_after_window() {
        let mut guard = FoldGuard::new(FoldLimits {
            consecutive_failure_limit: 3,
            window_chunk_limit: 2,
            budget_window: Duration::from_secs(60),
        });
        assert!(
            guard
                .try_consume_budget(1_000, "m", Some("n1".into()))
                .is_ok()
        );
        assert!(
            guard
                .try_consume_budget(2_000, "m", Some("n1".into()))
                .is_ok()
        );
        let paused = guard
            .try_consume_budget(3_000, "m", Some("n1".into()))
            .expect_err("third start in window pauses");
        assert_eq!(paused.reason, PauseReason::Budget);
        // In-flight success after budget pause must not silently unpause.
        assert!(!guard.on_success());
        assert!(guard.is_paused());
        // Explicit resume clears budget window immediately.
        assert!(guard.resume());
        assert!(
            guard
                .try_consume_budget(4_000, "m", Some("n1".into()))
                .is_ok()
        );
        // Window expiration frees slots without tripping.
        assert!(
            guard
                .try_consume_budget(65_000, "m", Some("n1".into()))
                .is_ok()
        );
        assert!(
            guard
                .try_consume_budget(66_000, "m", Some("n1".into()))
                .is_ok()
        );
    }
}
