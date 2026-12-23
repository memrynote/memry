//! Sync-gate integration, reconcile loop, cold-launch check, window-focus / power-resume check,
//! and post-setup key-state updates for [`BillingService`].

use std::sync::{Arc, Weak};

use memry_core::api::errors::ApiError;
use memry_core::protocol::billing::EncryptionKeyState;

use super::{
    BillingService, BillingShared, CHECKOUT_FOCUS_THROTTLE, CHECKOUT_FOCUS_WINDOW,
    FOCUS_CHECK_THROTTLE, RECONCILE_ATTEMPTS, RECONCILE_SPACING, failure, key_setup_state, now_ms,
    verdict,
};
use crate::account::AccountService;
use crate::billing::dto::BillingStatusDto;
use crate::billing::entitlement::EntitlementCache;
use crate::session::lock;
use crate::sync::gate::{Entitlement, KeySetupState, SyncStartGate};
use crate::telemetry::main_warning::Level;

/// Observer handler wired from `AccountService` to `BillingService`: atomically advances the
/// billing watermark, writes `EntitlementCache`, updates `SyncStartGate`, updates `last_status`,
/// and emits `BillingStatusChangedEvent`.
pub(super) fn apply_account_key_state_change(
    shared: &Weak<BillingShared>,
    account: &Weak<AccountService>,
    cache: &EntitlementCache,
    state: EncryptionKeyState,
) {
    let Some(shared) = shared.upgrade() else {
        if let Err(error) = cache.set_encryption_key_state(state) {
            tracing::warn!(
                scope = "Billing",
                "could not cache encryption key state: {error}"
            );
        }
        return;
    };
    let current_term = account.upgrade().and_then(|account| account.term());
    let updated = {
        let mut order = lock(&shared.asked);
        order.issued += 1;
        order.applied = order.issued;
        if let Err(error) = cache.set_encryption_key_state(state) {
            tracing::warn!(
                scope = "Billing",
                "could not cache encryption key state: {error}"
            );
        }
        if let Some(gate) = lock(&shared.gate).upgrade() {
            gate.set_key_setup_state(key_setup_state(Some(state)));
        }
        let mut slot = lock(&shared.last_status);
        match slot.as_mut() {
            Some((term, status)) if Some(*term) == current_term => {
                status.encryption_key_state = Some(state.into());
                Some(status.clone())
            }
            _ => None,
        }
    };
    if let Some(status) = updated {
        let listener = lock(&shared.on_status_changed).clone();
        if let Some(listener) = listener {
            listener(status);
        }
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
                    if let Some((true, dto)) = self.remember(asked, &snapshot).await {
                        if self.session.current().is_some()
                            && let Some(supervisor) = self.session.sync_supervisor()
                        {
                            supervisor.foreground();
                        }
                        return Some(dto);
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
        let is_cold_check = self.account.term().is_some_and(|term| {
            let mut checked = lock(&self.cold_checked_term);
            if *checked == Some(term) {
                false
            } else {
                *checked = Some(term);
                true
            }
        });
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
            return self.fallback_gate_from_cache().await;
        };
        match self.account.session().billing_snapshot().await {
            Ok(snapshot) => match self.remember(asked, &snapshot).await {
                Some((true, _)) => Entitlement::Entitled,
                Some((false, _)) => Entitlement::Unentitled,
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
                self.fallback_gate_from_cache().await
            }
        }
    }

    async fn fallback_gate_from_cache(&self) -> Entitlement {
        let hold_pending = if !self.account.is_account_key_confirmed() {
            self.account.has_local_master_key().await.unwrap_or(true)
        } else {
            false
        };
        let _order = lock(&self.shared.asked);
        let cached = self.cache.get();
        let cached_key_state = self.cache.encryption_key_state();
        let ent = verdict(cached.as_ref());
        if let Some(gate) = lock(&self.shared.gate).upgrade()
            && gate.key_setup_state() == KeySetupState::Pending
        {
            let next_key_setup = if hold_pending {
                match cached_key_state {
                    Some(EncryptionKeyState::Unconfigured) => KeySetupState::Unconfigured,
                    _ => KeySetupState::Pending,
                }
            } else {
                key_setup_state(cached_key_state)
            };
            gate.set_billing(ent, next_key_setup);
        }
        ent
    }

    /// A new vault supervisor's gate: atomically seeds the cached entitlement and key setup state,
    /// holding cold unconfirmed caches in `KeySetupState::Pending` until `resolve_for_sync_start`
    /// finishes, then feeds every subsequent answer in order until the next gate replaces it.
    pub fn attach_gate(self: &Arc<Self>, gate: &Arc<SyncStartGate>) {
        {
            // Under the ordering lock, as in `remember`: an answer applied between the cache read
            // and the gate write would otherwise be overwritten by the older verdict.
            let _order = lock(&self.shared.asked);
            *lock(&self.shared.gate) = Arc::downgrade(gate);
            let cached = self.cache.get();
            let cached_key_state = self.cache.encryption_key_state();
            let key_setup = if cached.is_none() && !self.account.is_account_key_confirmed() {
                match cached_key_state {
                    Some(EncryptionKeyState::Unconfigured) => KeySetupState::Unconfigured,
                    _ => KeySetupState::Pending,
                }
            } else {
                key_setup_state(cached_key_state)
            };
            gate.set_billing(verdict(cached.as_ref()), key_setup);
        }
        let service = Arc::clone(self);
        self.runtime.spawn(async move {
            service.resolve_for_sync_start().await;
        });
    }

    /// Throttled billing check on window focus or power resume: catches web purchases and
    /// cross-device encryption setup completion without waiting for a deep link.
    ///
    /// Runs only while signed in and either unpaid, not yet confirmed configured, or holding a
    /// `Pending` sync gate. Throttled to [`CHECKOUT_FOCUS_THROTTLE`] (5 s) within
    /// [`CHECKOUT_FOCUS_WINDOW`] (10 min) of `start_checkout`, otherwise [`FOCUS_CHECK_THROTTLE`]
    /// (30 s).
    pub async fn check_on_focus(&self) -> Option<BillingStatusDto> {
        let term = self.account.term()?;
        let pending_gate = lock(&self.shared.gate)
            .upgrade()
            .is_some_and(|gate| gate.key_setup_state() == KeySetupState::Pending);
        let cached = self.cache.get();
        let needs_check = pending_gate
            || cached.as_ref().is_none_or(|entitlement| {
                !entitlement.is_paid
                    || entitlement.encryption_key_state != Some(EncryptionKeyState::Configured)
            });
        if !needs_check {
            return None;
        }
        let now = tokio::time::Instant::now();
        {
            let mut clock = lock(&self.focus_clock);
            let clock = clock.for_term(term);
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
            Ok(snapshot) => self.remember(asked, &snapshot).await.map(|(_, dto)| dto),
            Err(error) => {
                tracing::debug!(scope = "Billing", "focus billing check failed: {error}");
                None
            }
        }
    }
}
