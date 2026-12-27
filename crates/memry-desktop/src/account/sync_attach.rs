//! When the open vault's sync may attach: only once the master key has a definite answer against
//! the account. Tauri has no vault-level key verifier (Electron's `getVerifiedVaultKey`), so this
//! check is the only guard between a wrong master key and a pass that brands every pulled item
//! corrupt and pushes data no other device can read.
//!
//! An answer that cannot be had now holds the attach instead of skipping the check: a keychain
//! that does not answer shows the `keychain_unavailable` status and is read again on the
//! `KEYCHAIN_RETRY` ladder or at `KeyringStore::subscribe_recovered`, whichever comes first
//! (Electron's `pauseForKeychain`, `keychain-retry.ts:93-104`, `sync/runtime.ts:452-458`), and a verifier that cannot be fetched waits
//! for the network to return or [`VERIFIER_RETRY`]. A retry runs the runtime-start check, as
//! Electron's restart does; only the launch attempt runs the integrity sign-out, after the device-key
//! steps of the same check (`AccountService::check_device_keys`).

use std::sync::Arc;
use std::time::Duration;

use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use tokio::sync::{broadcast, watch};

use super::{AccountKeyCheck, AccountService, DeviceKeyCheck};
use crate::session::Session;
use crate::sync::gate::{GateDecision, SyncNotStartedReason};
use crate::sync::status::{self, StatusFacts, SyncStatus};
use crate::sync::triggers::keychain_retry;

/// Told each status the held attach shows (`sync:status-changed`).
pub type OnStatus = Arc<dyn Fn(&SyncStatus) + Send + Sync>;

/// Initial wait before a held attach retries an unreachable verifier; doubles up to
/// [`MAX_VERIFIER_RETRY`] and resets when reachability returns online.
pub const VERIFIER_RETRY: Duration = Duration::from_secs(60);
/// Ceiling for exponential backoff when the account verifier stays unreachable.
pub const MAX_VERIFIER_RETRY: Duration = Duration::from_secs(30 * 60);

pub(crate) fn verifier_retry(attempt: u32) -> Duration {
    VERIFIER_RETRY
        .saturating_mul(1u32 << attempt.min(16))
        .min(MAX_VERIFIER_RETRY)
}

/// Why an attach runs: the launch runs `checkSyncIntegrity`, every later attach (sign-in, phrase,
/// link, repair) the account check of `startSyncRuntime`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AttachTrigger {
    Launch,
    Flow,
}

/// The one owner of the check-then-attach step. The latest call wins: an attach held behind an
/// earlier call ends when a newer one starts.
pub struct SyncAttach {
    account: Arc<AccountService>,
    keychain_recovered: broadcast::Sender<()>,
    online: broadcast::Sender<()>,
    latest: watch::Sender<u64>,
    on_status: OnStatus,
}

struct OnlineSignal(broadcast::Sender<()>);

impl ReachabilityObserver for OnlineSignal {
    fn on_change(&self, reachable: Reachable) {
        if reachable != Reachable::Offline {
            let _ = self.0.send(());
        }
    }
}

impl SyncAttach {
    /// `keychain_recovered` fires on `KeyringStore::subscribe_recovered`.
    pub fn new(
        account: Arc<AccountService>,
        keychain_recovered: broadcast::Sender<()>,
        reachability: &dyn Reachability,
        on_status: OnStatus,
    ) -> Self {
        let online = broadcast::Sender::new(4);
        reachability.observe(Arc::new(OnlineSignal(online.clone())));
        Self {
            account,
            keychain_recovered,
            online,
            latest: watch::Sender::new(0),
            on_status,
        }
    }

    /// Runs `attach` (off the async workers) when the account is signed in and its master key is
    /// not confirmed wrong; holds it while the check cannot answer; never runs it on a mismatch.
    pub async fn run(
        &self,
        session: &Session,
        trigger: AttachTrigger,
        attach: impl FnOnce() + Send + 'static,
    ) {
        let mut ticket = 0;
        self.latest.send_modify(|latest| {
            *latest += 1;
            ticket = *latest;
        });
        let mut superseded = self.latest.subscribe();
        let mut trigger = trigger;
        // `checkSyncIntegrity`'s device-key steps first: a device without its keys is not signed
        // in (`info`), so the account step below would never reach it.
        if trigger == AttachTrigger::Launch {
            match self.account.check_device_keys(session).await {
                Ok(DeviceKeyCheck::Kept) => {}
                // Electron's integrity check returns here; the runtime's account check still runs.
                Ok(DeviceKeyCheck::Unreadable) => trigger = AttachTrigger::Flow,
                Ok(DeviceKeyCheck::SignedOut) => return,
                Err(error) => {
                    tracing::error!(scope = "Sync", "sync integrity sign-out failed: {error}");
                    return;
                }
            }
        }
        let mut keychain_attempt = 0;
        let mut verifier_attempt: u32 = 0;
        loop {
            // Subscribed before the check, so a signal during it is not missed.
            let mut keychain = self.keychain_recovered.subscribe();
            let mut online = self.online.subscribe();
            if *superseded.borrow_and_update() != ticket || !self.signed_in().await {
                return;
            }
            let check = match trigger {
                AttachTrigger::Launch => self.account.check_sync_integrity(session).await,
                AttachTrigger::Flow => Ok(self.account.check_sync_start().await),
            };
            trigger = AttachTrigger::Flow;
            match check {
                Ok(AccountKeyCheck::Match | AccountKeyCheck::Unknown) => break,
                // `Transition` never comes from these checks: both wait for `key_op`.
                Ok(AccountKeyCheck::Mismatch | AccountKeyCheck::Transition) => return,
                Ok(AccountKeyCheck::KeychainUnreadable) => {
                    tracing::warn!(
                        scope = "Sync",
                        attempt = keychain_attempt,
                        "sync held: the keychain did not answer"
                    );
                    (self.on_status)(&keychain_unavailable());
                    let retry = keychain_retry(keychain_attempt);
                    keychain_attempt = keychain_attempt.saturating_add(1);
                    tokio::select! {
                        _ = keychain.recv() => {}
                        () = tokio::time::sleep(retry) => {}
                        _ = superseded.changed() => return,
                    }
                    // The next status is the check's: a supervisor's, or idle if none starts.
                    (self.on_status)(&status::idle());
                }
                Ok(AccountKeyCheck::VerifierUnreachable) => {
                    tracing::warn!(
                        scope = "Sync",
                        attempt = verifier_attempt,
                        "sync held: the account key verifier is unreachable"
                    );
                    let retry = verifier_retry(verifier_attempt);
                    verifier_attempt = verifier_attempt.saturating_add(1);
                    tokio::select! {
                        _ = online.recv() => { verifier_attempt = 0; }
                        () = tokio::time::sleep(retry) => {}
                        _ = superseded.changed() => return,
                    }
                }
                Err(error) => {
                    tracing::error!(scope = "Sync", "sync integrity sign-out failed: {error}");
                    return;
                }
            }
        }
        if let Err(error) = tokio::task::spawn_blocking(attach).await {
            tracing::error!(scope = "Sync", "sync attach failed: {error}");
        }
    }

    async fn signed_in(&self) -> bool {
        let account = self.account.clone();
        tokio::task::spawn_blocking(move || account.info().signed_in)
            .await
            .unwrap_or(false)
    }
}

/// `KEYCHAIN_UNAVAILABLE_STATUS` with no supervisor running.
fn keychain_unavailable() -> SyncStatus {
    status::derive(&StatusFacts {
        gate: GateDecision::NotStarted(SyncNotStartedReason::Unavailable),
        paused: false,
        online: true,
        syncing: false,
        engine: None,
        last_error: None,
        last_sync_at: None,
        pending: 0,
        offline_since: None,
        keychain_unavailable: true,
        socket_version_incompatible: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn verifier_retry_backs_off_exponentially_to_thirty_minute_cap() {
        let secs: Vec<u64> = (0..8).map(|n| verifier_retry(n).as_secs()).collect();
        assert_eq!(secs, [60, 120, 240, 480, 960, 1800, 1800, 1800]);
    }
}
