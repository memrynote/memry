//! Sync-gate integration, reconcile loop, cold-launch check, window-focus / power-resume check,
//! and post-setup key-state updates for [`BillingService`].

use std::sync::Arc;
use std::sync::atomic::Ordering;

use memry_core::api::errors::ApiError;
use memry_core::protocol::billing::EncryptionKeyState;

use super::{
    BillingService, CHECKOUT_FOCUS_THROTTLE, CHECKOUT_FOCUS_WINDOW, FOCUS_CHECK_THROTTLE,
    RECONCILE_ATTEMPTS, RECONCILE_SPACING, failure, now_ms, verdict,
};
use crate::billing::dto::{BillingStatusDto, EncryptionKeyStateDto};
use crate::session::lock;
use crate::sync::gate::{Entitlement, KeySetupState, SyncStartGate};
use crate::telemetry::main_warning::Level;

fn key_setup_from_cache(state: Option<EncryptionKeyState>) -> KeySetupState {
    match state {
        Some(EncryptionKeyState::Unconfigured) => KeySetupState::Unconfigured,
        Some(EncryptionKeyState::Configured) => KeySetupState::Configured,
        None => KeySetupState::Unknown,
    }
}

impl BillingService {
    /// `reconcileBillingAndSync`, run for `memry://billing/complete`: up to
    /// [`RECONCILE_ATTEMPTS`] reconciles until the account reads paid. With no vault open the
    /// cached verdict is the result (opening one starts sync); otherwise the paid verdict
    /// reached the gate, which starts sync, and a pass runs. The server's `409 Transaction is
    /// not completed yet` is not paid yet (Electron's loop ended on it, `paddle-billing.ts:155-177`);
    /// any other failure ends the loop. A failure is logged and counted, never a sign-out.
    /// Returns the paid status it applied, for the shell to act on (#7155); `None` when the
    /// account did not read paid or the loop failed.
    pub async fn reconcile_and_start(
        &self,
        transaction_id: Option<String>,
    ) -> Option<BillingStatusDto> {
        let mut not_completed = None;
        for attempt in 0..RECONCILE_ATTEMPTS {
            if attempt > 0 {
                tokio::time::sleep(RECONCILE_SPACING).await;
            }
            let asked = self.ask();
            let (Some(asked), false) = (asked, self.signed_out().await) else {
                continue;
            };
            match self
                .account
                .session()
                .reconcile_billing(transaction_id.clone())
                .await
            {
                Ok(snapshot) => {
                    not_completed = None;
                    if self.remember(asked, &snapshot) == Some(true) {
                        if self.session.current().is_some()
                            && let Some(supervisor) = self.session.sync_supervisor()
                        {
                            supervisor.foreground();
                        }
                        return Some(snapshot.into());
                    }
                }
                Err(error @ ApiError::Status { status: 409, .. }) => not_completed = Some(error),
                Err(error) => {
                    self.reconcile_failed(&error);
                    return None;
                }
            }
        }
        if let Some(error) = not_completed {
            self.reconcile_failed(&error);
            return None;
        }
        tracing::info!(
            scope = "Billing",
            "the account did not read paid after {RECONCILE_ATTEMPTS} reconciles"
        );
        None
    }

    fn reconcile_failed(&self, error: &ApiError) {
        tracing::warn!(
            scope = "Billing",
            "failed to reconcile billing from the deep link: {error}"
        );
        if let Some(telemetry) = &self.telemetry {
            telemetry.track_main_error("billing", "deep_link_reconcile", &failure(error));
        }
    }

    /// `resolveEntitlementForSyncStart`: on the first signed-in call of the process, queries
    /// `GET /auth/billing` even when an unpaid verdict is fresh so a purchase completed while the
    /// app was closed is detected immediately at launch. Subsequent calls honor `is_unpaid_fresh`.
    /// Signed out or unreachable, the cached verdict holds for this launch, and with none the gate
    /// starts (the server answers `402` to an unpaid account).
    pub async fn resolve_for_sync_start(&self) -> Entitlement {
        let cached = self.cache.get();
        let signed_in_term = self.account.term();
        let is_cold_check =
            signed_in_term.is_some() && !self.cold_checked.swap(true, Ordering::AcqRel);
        if !is_cold_check
            && cached
                .as_ref()
                .is_some_and(|cached| cached.is_unpaid_fresh(now_ms()))
        {
            return Entitlement::Unentitled;
        }
        let asked = self.ask();
        let (Some(asked), false) = (asked, self.signed_out().await) else {
            tracing::warn!(
                scope = "Billing",
                "billing status unavailable; the cached plan holds for this launch"
            );
            if let Some(telemetry) = &self.telemetry {
                telemetry.track_main_log(
                    Level::Warn,
                    "Billing",
                    "entitlement_unavailable_treated_unpaid",
                    None,
                    None,
                    None,
                );
            }
            return verdict(cached.as_ref());
        };
        match self.account.session().billing_snapshot().await {
            Ok(snapshot) => match self.remember(asked, &snapshot) {
                Some(true) => Entitlement::Entitled,
                Some(false) => Entitlement::Unentitled,
                // A newer answer was applied while this one was in flight.
                None => verdict(self.cache.get().as_ref()),
            },
            Err(error) => {
                tracing::warn!(
                    scope = "Billing",
                    "billing status fetch failed; the cached plan holds for this launch: {error}"
                );
                if let Some(telemetry) = &self.telemetry {
                    telemetry.track_main_error("billing", "entitlement_resolve", &failure(&error));
                }
                // A newer answer may have landed while this request failed.
                verdict(self.cache.get().as_ref())
            }
        }
    }

    /// A new vault supervisor's gate: the cached entitlement and key setup state at once, then the
    /// server's, which [`Self::remember`] tells it in order with every later answer until the next
    /// gate replaces it.
    pub fn attach_gate(self: &Arc<Self>, gate: &Arc<SyncStartGate>) {
        {
            // Under the ordering lock, as in `remember`: an answer applied between the cache read
            // and the gate write would otherwise be overwritten by the older verdict.
            let _order = lock(&self.asked);
            *lock(&self.gate) = Arc::downgrade(gate);
            gate.set_entitlement(verdict(self.cache.get().as_ref()));
            gate.set_key_setup_state(key_setup_from_cache(self.cache.encryption_key_state()));
        }
        let service = Arc::clone(self);
        self.runtime.spawn(async move {
            service.resolve_for_sync_start().await;
        });
    }

    /// Called immediately after this device completes encryption setup or links via recovery
    /// phrase: flips cached `encryptionKeyState` and `SyncStartGate` to `Configured` and emits
    /// `BillingStatusChangedEvent` when a status for this account term has been seen.
    pub fn mark_encryption_configured(&self) {
        if let Err(error) = self
            .cache
            .set_encryption_key_state(EncryptionKeyState::Configured)
        {
            tracing::warn!(
                scope = "Billing",
                "could not cache configured encryption key state: {error}"
            );
        }
        let current_term = self.account.term();
        let updated = {
            let _order = lock(&self.asked);
            if let Some(gate) = lock(&self.gate).upgrade() {
                gate.set_key_setup_state(KeySetupState::Configured);
            }
            let mut slot = lock(&self.last_status);
            match slot.as_mut() {
                Some((term, status)) if Some(*term) == current_term => {
                    status.encryption_key_state = Some(EncryptionKeyStateDto::Configured);
                    Some(status.clone())
                }
                _ => None,
            }
        };
        if let Some(status) = updated {
            self.notify_status_changed(status);
        }
    }

    /// Throttled billing check on window focus or power resume: catches web purchases and
    /// cross-device encryption setup completion without waiting for a deep link.
    ///
    /// Runs only while signed in and either unpaid or not yet confirmed configured. Throttled to
    /// [`CHECKOUT_FOCUS_THROTTLE`] (5 s) within [`CHECKOUT_FOCUS_WINDOW`] (10 min) of
    /// `start_checkout`, otherwise [`FOCUS_CHECK_THROTTLE`] (30 s).
    pub async fn check_on_focus(&self) -> Option<BillingStatusDto> {
        self.account.term()?;
        let cached = self.cache.get();
        let needs_check = cached.as_ref().is_none_or(|entitlement| {
            !entitlement.is_paid
                || entitlement.encryption_key_state != Some(EncryptionKeyState::Configured)
        });
        if !needs_check {
            return None;
        }
        let now = tokio::time::Instant::now();
        {
            let mut clock = lock(&self.focus_clock);
            let throttle = match clock.last_checkout_started_at {
                Some(started)
                    if now.saturating_duration_since(started) <= CHECKOUT_FOCUS_WINDOW =>
                {
                    CHECKOUT_FOCUS_THROTTLE
                }
                _ => FOCUS_CHECK_THROTTLE,
            };
            if clock
                .last_focus_check_at
                .is_some_and(|last| now.saturating_duration_since(last) < throttle)
            {
                return None;
            }
            clock.last_focus_check_at = Some(now);
        }
        let asked = self.ask();
        let (Some(asked), false) = (asked, self.signed_out().await) else {
            return None;
        };
        match self.account.session().billing_snapshot().await {
            Ok(snapshot) => {
                self.remember(asked, &snapshot)?;
                Some(snapshot.into())
            }
            Err(error) => {
                tracing::debug!(scope = "Billing", "focus billing check failed: {error}");
                None
            }
        }
    }
}
