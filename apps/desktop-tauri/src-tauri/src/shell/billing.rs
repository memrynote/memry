//! Billing's place in the app: the service over the account and the session, the browser it
//! opens the checkout and the portal in, window-focus / power-resume checks, and the
//! `memry://billing/start` and `memry://billing/complete` handlers
//! (`apps/desktop/src/main/index.ts:1229-1238`).

use std::sync::Arc;

use memry_desktop::account::{AccountService, EncryptionState};
use memry_desktop::billing::dto::EncryptionKeyStateDto;
use memry_desktop::billing::{BillingService, CheckoutPage, OpenFailed, UrlOpener};
use memry_desktop::config::RuntimeConfig;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::registry::config::AppConfig;
use memry_desktop::session::Session;
use memry_desktop::shell::deep_link::DeepLink;
use tauri::{AppHandle, Manager, Runtime, Wry};

use crate::commands::error::ErrorKind;
use crate::deep_link::DeepLinkRouter;
use crate::events::{BillingStatusChangedEvent, broadcast};
use crate::shell::{external, services};

/// The checkout and the portal in the system browser, offered to copy when no browser opened.
pub struct Browser<R: Runtime>(pub AppHandle<R>);

impl<R: Runtime> UrlOpener for Browser<R> {
    /// The opener's message names the URL, which carries the checkout token: only its kind leaves.
    fn open(&self, url: &str) -> Result<(), OpenFailed> {
        external::open_url_or_offer(&self.0, url).map_err(|error| match error.kind {
            ErrorKind::Invalid => OpenFailed::Refused,
            _ => OpenFailed::Failed,
        })
    }
}

/// Builds and manages the service, wires `BillingStatusChangedEvent`, and registers its deep link
/// handlers.
pub fn manage(
    app: &AppHandle<Wry>,
    runtime: tokio::runtime::Handle,
    account: Arc<AccountService>,
    session: Session,
) -> Arc<BillingService> {
    let billing = Arc::new(BillingService::new(
        account,
        app.state::<Arc<AppConfig>>().inner().clone(),
        Arc::new(Browser(app.clone())),
        session,
        services::telemetry(app),
        runtime,
        CheckoutPage::resolve(&app.state::<LaunchEnv>(), app.state::<RuntimeConfig>().env),
    ));
    let emitter = app.clone();
    billing.set_on_status_changed(Arc::new(move |status| {
        broadcast(&emitter, BillingStatusChangedEvent(status));
    }));
    app.manage(billing.clone());
    let router = app.state::<DeepLinkRouter>();
    router.on("billing_start", Arc::new(start_checkout));
    router.on("billing_complete", Arc::new(reconcile));
    billing
}

/// Throttled billing refresh on main-window focus or system power resume.
pub fn on_focus(app: &AppHandle<Wry>) {
    let Some(billing) = app
        .try_state::<Arc<BillingService>>()
        .map(|state| state.inner().clone())
    else {
        return;
    };
    tauri::async_runtime::spawn(async move {
        billing.check_on_focus().await;
    });
}

fn service(app: &AppHandle<Wry>) -> Arc<BillingService> {
    app.state::<Arc<BillingService>>().inner().clone()
}

fn start_checkout(app: &AppHandle<Wry>, _link: &DeepLink) {
    let billing = service(app);
    tauri::async_runtime::spawn(async move {
        match billing.start_checkout(None).await {
            Ok(result) if !result.success => tracing::warn!(
                scope = "Billing",
                "the checkout link did not open the checkout: {}",
                result.error.unwrap_or_default()
            ),
            Ok(_) => {}
            Err(error) => tracing::warn!(
                scope = "Billing",
                "the checkout link could not start the checkout: {error}"
            ),
        }
    });
}

fn reconcile(app: &AppHandle<Wry>, link: &DeepLink) {
    let DeepLink::BillingComplete { transaction_id } = link else {
        return;
    };
    let billing = service(app);
    let account = app.state::<Arc<AccountService>>().inner().clone();
    let transaction_id = transaction_id.clone();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        match billing.reconcile_and_start(transaction_id).await {
            Some(status) => {
                // `remember()` inside `reconcile_and_start` already broadcast
                // `BillingStatusChangedEvent(status)`. When the account still needs encryption
                // setup or recovery unlock, leave Settings closed so the full-screen setup flow
                // opens cleanly without cluttering Settings behind it.
                let ready =
                    status.encryption_key_state != Some(EncryptionKeyStateDto::Unconfigured) && {
                        let account = Arc::clone(&account);
                        tauri::async_runtime::spawn_blocking(move || {
                            account.info().encryption_state == EncryptionState::Ready
                        })
                        .await
                        .unwrap_or(false)
                    };
                if ready {
                    app.state::<DeepLinkRouter>().open_settings(&app, "account");
                }
            }
            None => {
                app.state::<DeepLinkRouter>().open_settings(&app, "account");
            }
        }
    });
}
