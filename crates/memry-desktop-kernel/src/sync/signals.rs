//! What the open vault's sync tells the rest of the app: the account signals the account service
//! turns into the session-expired, revoked and linking events (Step 19), the pull counter
//! tests and e2e commands wait on, and the verdict and catch-up facts the Readwise pull gate
//! reads (`sync-eligibility.ts`, `engine.ts` `isCaughtUpWithServer`).

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use serde::Serialize;
use tokio::sync::{broadcast, watch};

use super::gate::{GateInputs, VaultBinding};

/// `SessionExpiredReason` in `ipc-events.ts`, the ones sync produces.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SessionEndReason {
    /// The server refused the refresh token for good (`token-manager.ts:144`).
    RefreshRejected,
}

/// One account-side fact sync learned. Each terminal one is sent once per supervisor: sync stops
/// on it, so nothing reports it again.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AuthSignal {
    SessionExpired {
        reason: SessionEndReason,
    },
    /// The server revoked this device: a `403 AUTH_DEVICE_REVOKED`, a socket close 4004 or an
    /// `AUTH_DEVICE_REVOKED` frame (§9.9). A handshake refused 403 is not one: an edge can answer
    /// it too.
    DeviceRevoked,
    /// §9.5.1: another device asks to be linked. Advisory; the linking flow still polls.
    LinkingRequest {
        session_id: String,
        new_device_name: String,
        new_device_platform: String,
    },
    LinkingApproved {
        session_id: String,
    },
}

impl AuthSignal {
    /// What the log may say: never a linking session id or a device name.
    fn kind(&self) -> &'static str {
        match self {
            Self::SessionExpired { .. } => "session_expired",
            Self::DeviceRevoked => "device_revoked",
            Self::LinkingRequest { .. } => "linking_request",
            Self::LinkingApproved { .. } => "linking_approved",
        }
    }
}

/// Called with the source id of each `calendar_changes_available` frame (§9.5): the server saw a
/// change in that calendar. Synchronous, like the socket's sink: it schedules and returns.
pub type OnCalendarHint = Arc<dyn Fn(&str) + Send + Sync>;

/// The account signals of every supervisor of one session. The [`crate::session::Session`] owns
/// the one hub and hands it to its `SupervisorFactory` for each supervisor it builds, so a
/// subscriber ([`crate::session::Session::subscribe_auth_signals`]) hears the supervisors a vault
/// switch rebuilds too. No `Default`: a factory that minted its own would drop every signal.
/// It also carries the session's calendar hint hook, a callback and not a broadcast: a burst of
/// hints must not lag a receiver past a revoked signal.
#[derive(Clone)]
pub struct AuthSignals {
    sender: broadcast::Sender<AuthSignal>,
    calendar: Arc<Mutex<Option<OnCalendarHint>>>,
}

impl AuthSignals {
    /// The session's hub; tests that run a supervisor without a session build their own.
    #[doc(hidden)]
    pub fn new() -> Self {
        Self {
            sender: broadcast::Sender::new(16),
            calendar: Arc::new(Mutex::new(None)),
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<AuthSignal> {
        self.sender.subscribe()
    }

    pub(crate) fn send(&self, signal: AuthSignal) {
        tracing::info!(signal = signal.kind(), "sync signal");
        // No subscriber is not a failure: nobody is listening yet.
        let _ = self.sender.send(signal);
    }

    /// Replaces the calendar hint hook.
    pub(crate) fn on_calendar_hint(&self, hook: OnCalendarHint) {
        *self.calendar.lock().unwrap_or_else(PoisonError::into_inner) = Some(hook);
    }

    fn calendar_hint(&self, source_id: &str) {
        let hook = self
            .calendar
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone();
        match hook {
            Some(hook) => hook(source_id),
            None => tracing::debug!(%source_id, "calendar changes available; nothing listens"),
        }
    }
}

/// Shared by the handle and the loop.
pub(super) struct Signals {
    auth: AuthSignals,
    pulls: watch::Sender<u64>,
    decided: AtomicBool,
    caught_up: AtomicBool,
}

impl Signals {
    pub(super) fn new(auth: AuthSignals) -> Self {
        Self {
            auth,
            pulls: watch::Sender::new(0),
            decided: AtomicBool::new(false),
            caught_up: AtomicBool::new(false),
        }
    }

    pub(super) fn send(&self, signal: AuthSignal) {
        self.auth.send(signal);
    }

    pub(super) fn subscribe(&self) -> broadcast::Receiver<AuthSignal> {
        self.auth.subscribe()
    }

    pub(super) fn calendar_hint(&self, source_id: &str) {
        self.auth.calendar_hint(source_id);
    }

    pub(super) fn pulled(&self) {
        self.pulls.send_modify(|n| *n += 1);
    }

    pub(super) fn completed_pulls(&self) -> u64 {
        *self.pulls.borrow()
    }

    /// Waits until more than `after` passes have pulled, and answers how many have.
    pub(super) async fn wait_for_pull(&self, after: u64) -> u64 {
        let mut pulls = self.pulls.subscribe();
        // The sender lives as long as `self`, so the wait cannot fail.
        let seen = pulls.wait_for(|n| *n > after).await.map(|n| *n);
        seen.unwrap_or(after)
    }

    /// The gate answered for the open vault (`markSyncEligible` / `markSyncIneligible`). A
    /// keychain that did not answer, a vault list not fetched yet and a binding the user has
    /// not chosen are no answer: sync may still start, so a Readwise run waits.
    pub(super) fn decide(&self, inputs: &GateInputs, keychain_unavailable: bool) {
        let pending = matches!(
            inputs.binding,
            VaultBinding::Unknown | VaultBinding::NeedsDecision
        );
        let open = keychain_unavailable || (inputs.auth.signed_in && pending);
        self.decided.store(!open, Ordering::SeqCst);
    }

    pub(super) fn decided(&self) -> bool {
        self.decided.load(Ordering::SeqCst)
    }

    /// The last pass ended without an error and online (`lastRunCaughtUp`).
    pub(super) fn set_caught_up(&self, caught_up: bool) {
        self.caught_up.store(caught_up, Ordering::SeqCst);
    }

    pub(super) fn caught_up(&self) -> bool {
        self.caught_up.load(Ordering::SeqCst)
    }
}
