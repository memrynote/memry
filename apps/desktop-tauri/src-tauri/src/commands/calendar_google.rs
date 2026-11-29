//! Google's side of `calendar:connect-provider` and `calendar:disconnect-provider`
//! (`google-provider.ts` `connectGoogle`, `disconnectGoogle`), each one call of
//! `memry_desktop::calendar_providers::google_accounts::GoogleAccounts`. A refused consent or
//! Google call answers `success: false` with its text, as Electron's `withDb` does; a storage
//! failure throws, as the CalDAV commands do.

use std::sync::Arc;

use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::GoogleAuth;
use memry_desktop::calendar_providers::google::errors::GoogleError;
use memry_desktop::calendar_providers::google_accounts::{GoogleAccountError, GoogleAccounts};
use memry_desktop::config::RuntimeConfig;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::locale::LocaleService;
use memry_desktop::paths::DEVICE_VAR;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::telemetry::events::Metrics;
use memry_desktop::telemetry::service::Service;
use tauri::{AppHandle, Manager, Wry};

use super::calendar_providers::ProviderMutationView;
use super::error::{CommandError, ErrorKind, log_failure};
use crate::shell::{external, services};

const SCOPE: &str = "calendar_providers";

fn thrown(command: &str, error: &GoogleAccountError) -> CommandError {
    let error = CommandError::from_core(error);
    log_failure(command, &error);
    error
}

/// The service, built on first use from the app's keychain, device and build config.
fn accounts(app: &AppHandle<Wry>) -> Result<Arc<GoogleAccounts>, CommandError> {
    if let Some(accounts) = app.try_state::<Arc<GoogleAccounts>>() {
        return Ok(accounts.inner().clone());
    }
    let unavailable = |what: &str| {
        CommandError::new(
            ErrorKind::Internal,
            "calendar_providers_unavailable",
            format!("calendar providers cannot run: {what}"),
        )
    };
    let keychain = app
        .try_state::<Arc<KeyringStore>>()
        .ok_or_else(|| unavailable("no keychain"))?
        .inner()
        .clone();
    let identity = app
        .try_state::<Arc<DeviceIdentityStore>>()
        .ok_or_else(|| unavailable("no device identity"))?
        .inner()
        .clone();
    let config = app
        .try_state::<RuntimeConfig>()
        .ok_or_else(|| unavailable("no runtime config"))?;
    let device = app.state::<LaunchEnv>().get(DEVICE_VAR).map(str::to_owned);
    let credentials = Arc::new(ProviderCredentials::new(keychain, device));
    let auth = GoogleAuth::for_app(&config, credentials);
    app.manage(Arc::new(GoogleAccounts::new(auth, identity)));
    // A concurrent first call may have managed its own first; both use the one that won.
    Ok(app.state::<Arc<GoogleAccounts>>().inner().clone())
}

/// What the settings form shows for a refused consent or Google call: the
/// `errors:googleCalendar.*` string in the app's locale, else the English message.
fn user_text(app: &AppHandle<Wry>, error: &GoogleError) -> String {
    let locale = app
        .try_state::<Arc<LocaleService>>()
        .map_or("en", |locale| locale.get());
    match error {
        GoogleError::User(message) | GoogleError::Api { message, .. } => message.text(locale),
        other => other.to_string(),
    }
}

/// `trackMainEvent('calendar_google_*', { source: 'google', result: 'success' })`.
fn track(app: &AppHandle<Wry>, name: &str, action: &str, item_count: Option<usize>) {
    let Some(telemetry) = services::telemetry(app) else {
        return;
    };
    let mut event = Service::event(name, "calendar", action);
    event.source = Some("google".to_owned());
    event.result = Some("success".to_owned());
    event.metrics = item_count.map(|count| Metrics {
        item_count: Some(count as f64),
        ..Metrics::default()
    });
    telemetry.track(event);
}

async fn answer(
    command: &str,
    accounts: &GoogleAccounts,
    open: &OpenVault,
    error: Option<String>,
) -> Result<ProviderMutationView, CommandError> {
    let status = accounts
        .status(open)
        .await
        .map_err(|e| thrown(command, &e))?;
    Ok(ProviderMutationView {
        success: error.is_none(),
        status,
        error,
        error_code: None,
    })
}

/// `connectGoogle`: the consent in the browser, then the rows.
pub(super) async fn connect(
    app: &AppHandle<Wry>,
    open: &OpenVault,
) -> Result<ProviderMutationView, CommandError> {
    const COMMAND: &str = "calendar_connect_provider";
    let accounts = accounts(app)?;
    let opener = app.clone();
    let browser =
        move |url: &str| external::open_url(&opener, url).map_err(|error| error.code.to_string());
    let outcome = accounts
        .connect(&app.state::<Session>(), open, &browser)
        .await;
    let error = match outcome {
        Ok(_) => {
            track(app, "calendar_google_connected", "connected", None);
            None
        }
        Err(GoogleAccountError::Google(error)) => {
            tracing::warn!(scope = SCOPE, "Google Calendar connect failed: {error}");
            Some(user_text(app, &error))
        }
        Err(error) => return Err(thrown(COMMAND, &error)),
    };
    answer(COMMAND, &accounts, open, error).await
}

/// `disconnectGoogle`: one account, or every one.
pub(super) async fn disconnect(
    app: &AppHandle<Wry>,
    open: &OpenVault,
    account_id: Option<&str>,
) -> Result<ProviderMutationView, CommandError> {
    const COMMAND: &str = "calendar_disconnect_provider";
    let accounts = accounts(app)?;
    let count = accounts
        .disconnect(open, account_id)
        .await
        .map_err(|e| thrown(COMMAND, &e))?;
    track(
        app,
        "calendar_google_disconnected",
        "disconnected",
        Some(count),
    );
    answer(COMMAND, &accounts, open, None).await
}
