//! Billing for the signed-in account, ported from Electron's `billing/paddle-billing.ts`: status,
//! the web checkout, the billing portal, plan changes, the reconcile after a `memry://billing`
//! link, and the plan verdict the open vault's sync gate starts on.
//!
//! Every status the server answers is cached (`sync.entitlement`) and told to the open vault's
//! gate, which hands a paid verdict to the driver's policy tier (`SyncDriver::set_entitled`), to
//! [`BillingService::subscribe_entitlement`]'s receivers (the agent chat's sync gate), and to
//! [`BillingService::set_on_status_changed`] (the shell's `BillingStatusChangedEvent`).

use std::sync::atomic::AtomicBool;
use std::sync::{Arc, Mutex, Weak};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use memry_core::api::errors::ApiError;
use memry_core::protocol::billing::{BillingSnapshot, EncryptionKeyState};
use tokio::sync::watch;

use super::checkout_page::CheckoutPage;
use super::dto::{
    BillingActionResult, BillingStatusDto, BillingStatusResult, CheckoutResult,
    PlanChangePreviewResult, PlanChangeTarget, PortalFailureReason, PortalResult,
    StartCheckoutInput,
};
use super::entitlement::{CachedEntitlement, EntitlementCache, is_paid};
use crate::account::AccountService;
use crate::error::CoreError;
use crate::registry::config::AppConfig;
use crate::session::{Session, lock};
use crate::sync::gate::{Entitlement, KeySetupState, SyncStartGate};
use crate::telemetry::Service;
use crate::telemetry::diagnostics::Failure;

#[path = "service_sync.rs"]
mod sync_bridge;

/// Reconcile attempts after a `memry://billing/complete` link, [`RECONCILE_SPACING`] apart: the
/// payment webhook may land a few seconds after the browser returns.
pub const RECONCILE_ATTEMPTS: u32 = 5;
pub const RECONCILE_SPACING: Duration = Duration::from_secs(2);

/// Minimum interval between window-focus / power-resume billing checks outside an active checkout.
pub const FOCUS_CHECK_THROTTLE: Duration = Duration::from_secs(30);
/// Shorter throttle while the user recently opened checkout in the browser.
pub const CHECKOUT_FOCUS_THROTTLE: Duration = Duration::from_secs(5);
/// How long after `start_checkout` the shorter focus-check throttle stays active.
pub const CHECKOUT_FOCUS_WINDOW: Duration = Duration::from_secs(10 * 60);

/// Callback invoked whenever a billing status is applied (from a server response or after local
/// encryption setup marks the account's recovery key configured).
pub type OnBillingStatusChanged = Arc<dyn Fn(BillingStatusDto) + Send + Sync>;

/// Opens a URL in the system browser (`tauri-plugin-opener` in the app).
pub trait UrlOpener: Send + Sync {
    fn open(&self, url: &str) -> Result<(), OpenFailed>;
}

/// Why the browser did not open, without the URL: the opener's own error names its command line,
/// and a checkout URL carries its token, a portal URL its Paddle session.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum OpenFailed {
    /// The app does not open this URL's scheme.
    Refused,
    /// The OS could not launch a browser.
    Failed,
}

/// The checkout page's UTM tags (`marketing/utm.md`), so PostHog credits the visit to the app.
const CHECKOUT_UTM: [(&str, &str); 3] = [
    ("utm_source", "app"),
    ("utm_medium", "desktop"),
    ("utm_campaign", "checkout"),
];

/// `buildCheckoutPageUrl`: `plan` and `cadence` in the query when preselected, then the UTM tags,
/// and `token=` in the fragment, all form-encoded as `URLSearchParams` writes them.
fn build_checkout_url(page: &str, token: &str, preselect: Option<StartCheckoutInput>) -> String {
    let mut url = url::Url::parse(page).expect("the checkout page parsed in CheckoutPage::resolve");
    let set: Vec<(&str, &str)> = preselect
        .map(|input| {
            [
                ("plan", input.plan.as_str()),
                ("cadence", input.cadence.as_str()),
            ]
        })
        .into_iter()
        .flatten()
        .chain(CHECKOUT_UTM)
        .collect();
    let kept: Vec<(String, String)> = url
        .query_pairs()
        .filter(|(key, _)| set.iter().all(|(name, _)| key != name))
        .map(|(key, value)| (key.into_owned(), value.into_owned()))
        .collect();
    url.query_pairs_mut()
        .clear()
        .extend_pairs(kept)
        .extend_pairs(set);
    let fragment = url::form_urlencoded::Serializer::new(String::new())
        .append_pair("token", token)
        .finish();
    url.set_fragment(Some(&fragment));
    url.into()
}

pub(super) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_millis()).unwrap_or(i64::MAX))
}

pub(super) fn failure(error: &ApiError) -> Failure {
    Failure::new(Some(error.kind_and_code().1), error.to_string())
}

pub(super) fn verdict(cached: Option<&CachedEntitlement>) -> Entitlement {
    match cached {
        Some(cached) if cached.is_paid => Entitlement::Entitled,
        Some(_) => Entitlement::Unentitled,
        None => Entitlement::Unknown,
    }
}

pub(super) fn key_setup_from_server(state: Option<EncryptionKeyState>) -> KeySetupState {
    match state {
        Some(EncryptionKeyState::Unconfigured) => KeySetupState::Unconfigured,
        Some(EncryptionKeyState::Configured) | None => KeySetupState::Configured,
    }
}

/// Orders the server's answers: each request takes a number before it is sent, and only an
/// answer newer than the last one applied reaches the cache and the gate.
#[derive(Default)]
pub(super) struct Asked {
    pub(super) issued: u64,
    pub(super) applied: u64,
}

/// A request about to be sent: its number, and the account term it was asked under.
#[derive(Clone, Copy)]
pub(super) struct Ticket {
    pub(super) term: u64,
    pub(super) number: u64,
}

/// Timestamps governing window-focus / power-resume billing checks (on Tokio's clock so tests can
/// advance virtual time deterministically).
#[derive(Default)]
pub(super) struct FocusClock {
    pub(super) last_checkout_started_at: Option<tokio::time::Instant>,
    pub(super) last_focus_check_at: Option<tokio::time::Instant>,
}

pub struct BillingService {
    pub(super) account: Arc<AccountService>,
    pub(super) asked: Mutex<Asked>,
    pub(super) cache: EntitlementCache,
    opener: Arc<dyn UrlOpener>,
    pub(super) session: Session,
    pub(super) telemetry: Option<Arc<Service>>,
    pub(super) runtime: tokio::runtime::Handle,
    checkout_page: CheckoutPage,
    /// The open vault's sync gate; dangling when no supervisor runs.
    pub(super) gate: Mutex<Weak<SyncStartGate>>,
    /// Whether the account is paid: the cached verdict at launch, then every answer applied.
    paid: watch::Sender<bool>,
    /// Listener told whenever billing status updates (`BillingStatusChangedEvent`).
    on_status_changed: Mutex<Option<OnBillingStatusChanged>>,
    /// The last status applied for an account term, reused by `mark_encryption_configured`.
    pub(super) last_status: Mutex<Option<(u64, BillingStatusDto)>>,
    /// Whether the one cold-launch server check has already run in this process.
    pub(super) cold_checked: AtomicBool,
    pub(super) focus_clock: Mutex<FocusClock>,
}

impl BillingService {
    pub fn new(
        account: Arc<AccountService>,
        config: Arc<AppConfig>,
        opener: Arc<dyn UrlOpener>,
        session: Session,
        telemetry: Option<Arc<Service>>,
        runtime: tokio::runtime::Handle,
        checkout_page: CheckoutPage,
    ) -> Self {
        let cache = EntitlementCache::new(config);
        // No verdict reads unpaid, as `getBillingStatusOrCached` (`paddle-billing.ts:208`).
        let paid = watch::Sender::new(cache.get().is_some_and(|cached| cached.is_paid));
        Self {
            account,
            asked: Mutex::default(),
            cache,
            opener,
            session,
            telemetry,
            runtime,
            checkout_page,
            gate: Mutex::new(Weak::new()),
            paid,
            on_status_changed: Mutex::new(None),
            last_status: Mutex::new(None),
            cold_checked: AtomicBool::new(false),
            focus_clock: Mutex::default(),
        }
    }

    pub fn cache(&self) -> &EntitlementCache {
        &self.cache
    }

    /// Registers the listener called whenever billing status updates.
    pub fn set_on_status_changed(&self, listener: OnBillingStatusChanged) {
        *lock(&self.on_status_changed) = Some(listener);
    }

    /// Whether the account is paid, now and at each answer that changes it (#3545 28g).
    pub fn subscribe_entitlement(&self) -> watch::Receiver<bool> {
        self.paid.subscribe()
    }

    /// `getValidAccessToken() == null`: signed out, or no token could be read.
    pub(super) async fn signed_out(&self) -> bool {
        self.account.access_token_if_signed_in().await.is_none()
    }

    /// The ticket of a request about to be sent, for [`Self::remember`]; `None` signed out or
    /// while a sign-out runs. Taken before the signed-in check, so a sign-out between the two
    /// still ends its term.
    pub(super) fn ask(&self) -> Option<Ticket> {
        let term = self.account.term()?;
        let mut asked = lock(&self.asked);
        asked.issued += 1;
        Some(Ticket {
            term,
            number: asked.issued,
        })
    }

    pub(super) fn notify_status_changed(&self, status: BillingStatusDto) {
        let listener = lock(&self.on_status_changed).clone();
        if let Some(listener) = listener {
            listener(status);
        }
    }

    /// Caches the answer to `asked`, tells the open vault's gate both entitlement and key setup
    /// state, and notifies the status listener. `None` when a newer answer was applied first, or
    /// any sign-out ended the account's term since: the answer is dropped.
    pub(super) fn remember(&self, asked: Ticket, snapshot: &BillingSnapshot) -> Option<bool> {
        let dto = BillingStatusDto::from(snapshot.clone());
        let applied = {
            let mut order = lock(&self.asked);
            if asked.number <= order.applied {
                tracing::debug!(
                    scope = "Billing",
                    "dropped a billing answer older than the last one"
                );
                return None;
            }
            self.account.write_in_term(asked.term, || {
                order.applied = asked.number;
                let now = now_ms();
                let paid = is_paid(snapshot, now.div_euclid(1000));
                if let Err(error) = self.cache.set_from_snapshot(snapshot, now) {
                    tracing::warn!(
                        scope = "Billing",
                        "could not cache the plan verdict: {error}"
                    );
                }
                if let Some(gate) = lock(&self.gate).upgrade() {
                    gate.set_entitlement(if paid {
                        Entitlement::Entitled
                    } else {
                        Entitlement::Unentitled
                    });
                    gate.set_key_setup_state(key_setup_from_server(snapshot.encryption_key_state));
                }
                *lock(&self.last_status) = Some((asked.term, dto.clone()));
                self.paid
                    .send_if_modified(|was| std::mem::replace(was, paid) != paid);
                paid
            })
        };
        if applied.is_some() {
            self.notify_status_changed(dto);
        } else {
            tracing::debug!(
                scope = "Billing",
                "dropped a billing answer of an account that signed out"
            );
        }
        applied
    }

    fn status_answer(&self, asked: Ticket, snapshot: BillingSnapshot) -> BillingStatusResult {
        self.remember(asked, &snapshot);
        BillingStatusResult::Status(snapshot.into())
    }

    /// `GET /auth/billing` (`getBillingStatus`).
    pub async fn status(&self) -> Result<BillingStatusResult, ApiError> {
        let asked = self.ask();
        let (Some(asked), false) = (asked, self.signed_out().await) else {
            return Ok(signed_out("Sign in to view billing"));
        };
        let snapshot = self.account.session().billing_snapshot().await?;
        Ok(self.status_answer(asked, snapshot))
    }

    /// `POST /auth/billing/reconcile` (`refreshBillingStatus`), naming the checkout's
    /// transaction when the return link carried one.
    pub async fn refresh(
        &self,
        transaction_id: Option<String>,
    ) -> Result<BillingStatusResult, ApiError> {
        let asked = self.ask();
        let (Some(asked), false) = (asked, self.signed_out().await) else {
            return Ok(signed_out("Sign in to refresh billing"));
        };
        let snapshot = self
            .account
            .session()
            .reconcile_billing(transaction_id)
            .await?;
        Ok(self.status_answer(asked, snapshot))
    }

    /// `startBillingCheckout`: a checkout token, then the checkout page in the browser.
    pub async fn start_checkout(
        &self,
        preselect: Option<StartCheckoutInput>,
    ) -> Result<CheckoutResult, ApiError> {
        if self.signed_out().await {
            return Ok(CheckoutResult {
                success: false,
                error: Some("Sign in to start checkout".into()),
                checkout_url: None,
            });
        }
        let token = self.account.session().checkout_token().await?;
        let url = build_checkout_url(self.checkout_page.as_str(), &token.token, preselect);
        if let Err(error) = self.opener.open(&url) {
            tracing::warn!(
                scope = "Billing",
                "could not open the checkout page: {error:?}"
            );
            return Ok(CheckoutResult {
                success: false,
                error: Some("The browser could not be opened".into()),
                checkout_url: None,
            });
        }
        lock(&self.focus_clock).last_checkout_started_at = Some(tokio::time::Instant::now());
        Ok(CheckoutResult {
            success: true,
            error: None,
            checkout_url: Some(url),
        })
    }

    /// `openBillingPortal`: a `409` is `no-billing-customer`, another refusal a plain failure.
    pub async fn open_portal(&self) -> Result<PortalResult, ApiError> {
        let failed = |reason, error| PortalResult {
            success: false,
            reason,
            portal_url: None,
            error,
        };
        if self.signed_out().await {
            return Ok(failed(None, Some("Sign in to manage billing".into())));
        }
        let url = match self.account.session().billing_portal_url().await {
            Ok(url) => url,
            Err(ApiError::BillingPortalUnavailable { .. }) => {
                tracing::warn!(scope = "Billing", "no billing customer for the portal");
                return Ok(failed(Some(PortalFailureReason::NoBillingCustomer), None));
            }
            Err(
                error @ (ApiError::Status { .. }
                | ApiError::RateLimited { .. }
                | ApiError::PaymentRequired { .. }
                | ApiError::WritesDisabled { .. }),
            ) => {
                tracing::warn!(scope = "Billing", "billing portal session failed: {error}");
                return Ok(failed(None, None));
            }
            Err(error) => return Err(error),
        };
        if let Err(error) = self.opener.open(&url) {
            tracing::warn!(
                scope = "Billing",
                "could not open the billing portal: {error:?}"
            );
            return Ok(failed(None, Some("The browser could not be opened".into())));
        }
        Ok(PortalResult {
            success: true,
            reason: None,
            portal_url: Some(url),
            error: None,
        })
    }

    pub async fn preview_plan_change(
        &self,
        target: PlanChangeTarget,
    ) -> Result<PlanChangePreviewResult, ApiError> {
        if self.signed_out().await {
            return Ok(PlanChangePreviewResult::Failed(
                BillingActionResult::signed_out("Sign in to change your plan"),
            ));
        }
        let preview = self
            .account
            .session()
            .preview_plan_change(target.into())
            .await?;
        Ok(PlanChangePreviewResult::Preview(preview.into()))
    }

    /// Switches the subscription; Paddle prorates an upgrade today and a downgrade at renewal.
    pub async fn change_plan(
        &self,
        target: PlanChangeTarget,
    ) -> Result<BillingStatusResult, ApiError> {
        let asked = self.ask();
        let (Some(asked), false) = (asked, self.signed_out().await) else {
            return Ok(signed_out("Sign in to change your plan"));
        };
        let snapshot = self.account.session().change_plan(target.into()).await?;
        Ok(self.status_answer(asked, snapshot))
    }

    /// The upload preflight's limit; `None` fails open.
    pub fn max_file_size(&self) -> Option<i64> {
        self.cache.max_file_size(now_ms())
    }

    /// The server refused an upload on its own size limit: the cached limit is wrong.
    pub fn invalidate_file_limit(&self) {
        if let Err(error) = self.cache.invalidate_limits() {
            tracing::warn!(
                scope = "Billing",
                "could not drop the cached file limit: {error}"
            );
        }
    }
}

fn signed_out(error: &str) -> BillingStatusResult {
    BillingStatusResult::Failed(BillingActionResult::signed_out(error))
}

#[cfg(test)]
#[path = "service_tests.rs"]
mod tests;
