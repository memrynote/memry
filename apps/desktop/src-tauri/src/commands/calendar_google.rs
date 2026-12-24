//! Google's side of `calendar:connect-provider`, `calendar:refresh-provider` and
//! `calendar:disconnect-provider` (`google-provider.ts` `connectGoogle`, `refreshGoogle`,
//! `disconnectGoogle`), over `memry_desktop::calendar_providers::google_accounts::GoogleAccounts`
//! and the pull runner (`google_sync::GoogleRunner`). A refused consent or
//! Google call answers `success: false` with its text, as Electron's `withDb` does; a storage
//! failure throws, as the CalDAV commands do. A wake and a main-window focus trigger a pass, and
//! a pass that wrote a calendar sends `CalendarChangedEvent` (`google-sync-runner.ts`).

use std::sync::Arc;

use memry_desktop::calendar_providers::calendar_change::{CalendarChange, OnCalendarChanged};
use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::GoogleAuth;
use memry_desktop::calendar_providers::google::errors::{GoogleError, GoogleMessage};
use memry_desktop::calendar_providers::google_accounts::{GoogleAccountError, GoogleAccounts};
use memry_desktop::calendar_providers::google_sync::{self, GoogleRunner, GoogleSync, Trigger};
use memry_desktop::config::RuntimeConfig;
use memry_desktop::error::CoreError;
use memry_desktop::launch_env::LaunchEnv;
use memry_desktop::locale::LocaleService;
use memry_desktop::paths::DEVICE_VAR;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore};
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::telemetry::diagnostics::Failure;
use memry_desktop::telemetry::events::Metrics;
use memry_desktop::telemetry::service::Service;
use tauri::{AppHandle, Manager, Runtime, Wry};

use super::calendar_providers::ProviderMutationView;
use super::error::{CommandError, ErrorKind, log_failure};
use crate::events::{
    CalendarChangeEntityType, CalendarChangedEvent, CalendarWriteFailedEvent, broadcast,
};
use crate::power::PowerMonitor;
use crate::shell::{external, services, test_origin};
use crate::shutdown::ShutdownService;

const SCOPE: &str = "calendar_providers";

/// The e2e switch that points Google OAuth and Calendar at a spec's fake server (HOOKS.md).
pub const TEST_ORIGIN_VAR: &str = "MEMRY_TEST_GOOGLE_ORIGIN";

fn thrown(command: &str, error: &GoogleAccountError) -> CommandError {
    let error = CommandError::from_core(error);
    log_failure(command, &error);
    error
}

/// The service, built on first use from the app's keychain, device and build config.
pub(super) fn accounts<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<Arc<GoogleAccounts>, CommandError> {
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
    let env = app.state::<LaunchEnv>();
    let device = env.get(DEVICE_VAR).map(str::to_owned);
    let credentials = Arc::new(ProviderCredentials::new(keychain, device));
    let auth = match test_origin::read(&env, TEST_ORIGIN_VAR) {
        Some(origin) => GoogleAuth::for_test_origin(&origin, credentials),
        None => GoogleAuth::for_app(&config, credentials),
    };
    app.manage(Arc::new(GoogleAccounts::new(auth, identity)));
    // A concurrent first call may have managed its own first; both use the one that won.
    Ok(app.state::<Arc<GoogleAccounts>>().inner().clone())
}

/// Builds the pull runner on the app's one `GoogleAccounts` and hangs it on the session (open and
/// close hooks) and on the `stop-schedulers` shutdown step (`startGoogleCalendarSyncRunner` at
/// launch), and on the power monitor's wakes. At `VaultOpen`, once the keychain, device identity
/// and shutdown service exist.
pub fn register(app: &AppHandle<Wry>, session: &Session) {
    let accounts = match accounts(app) {
        Ok(accounts) => accounts,
        Err(error) => {
            tracing::error!(
                scope = SCOPE,
                "Google Calendar sync does not run: {}",
                error.code
            );
            return;
        }
    };
    let runner = GoogleRunner::new(
        GoogleSync::new(accounts, on_calendar_changed(app.clone())),
        session.clone(),
        tauri::async_runtime::handle().inner().clone(),
        google_sync::TICK,
    );
    runner.register();
    if let Err(error) = app
        .state::<ShutdownService>()
        .register("stop-schedulers", runner.shutdown_step())
    {
        tracing::error!(
            scope = SCOPE,
            "the Google Calendar runner has no shutdown step: {error}"
        );
    }
    if let Some(power) = app.try_state::<PowerMonitor>() {
        runner.listen(power.subscribe());
    }
    app.manage(runner);
}

/// `emitCalendarChanged({ entityType, id })` for each calendar a pass listed or wrote a failure
/// to, and each Memry event it wrote a Google edit onto; a write refused for good goes out as
/// `CalendarWriteFailedEvent`, in the app's locale.
pub fn on_calendar_changed<R: Runtime>(app: AppHandle<R>) -> OnCalendarChanged {
    Arc::new(move |change| {
        let (entity_type, id) = match change {
            CalendarChange::Source(id) => (CalendarChangeEntityType::CalendarSource, id),
            CalendarChange::Event(id) => (CalendarChangeEntityType::CalendarEvent, id),
            CalendarChange::WriteRefused {
                source_type,
                source_id,
                message,
            } => {
                let locale = app
                    .try_state::<Arc<LocaleService>>()
                    .map_or("en", |locale| locale.get());
                let message = message.text(locale);
                broadcast(
                    &app,
                    CalendarWriteFailedEvent {
                        source_type,
                        source_id,
                        message,
                    },
                );
                return;
            }
        };
        broadcast(&app, CalendarChangedEvent { entity_type, id });
    })
}

/// The main window gained focus (`mainWindow.on('focus')`, `triggerGoogleCalendarSyncNow`).
pub fn on_focus(app: &AppHandle<Wry>) {
    if let Some(runner) = runner(app) {
        runner.trigger(Trigger::Focus);
    }
}

fn runner(app: &AppHandle<Wry>) -> Option<Arc<GoogleRunner>> {
    app.try_state::<Arc<GoogleRunner>>()
        .map(|runner| runner.inner().clone())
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
    let browser = move |url: &str| {
        external::open_url_or_offer(&opener, url).map_err(|error| error.code.to_string())
    };
    let outcome = accounts
        .connect(&app.state::<Session>(), open, &browser)
        .await;
    let error = match outcome {
        Ok(_) => {
            // Fire and forget: a pass already polling this vault picks the account up.
            if let Some(runner) = runner(app) {
                runner.start(open);
            }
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
    let count = match runner(app) {
        Some(runner) => runner.disconnect(open, account_id).await,
        None => accounts.disconnect(open, account_id).await,
    }
    .map_err(|e| thrown(COMMAND, &e))?;
    track(
        app,
        "calendar_google_disconnected",
        "disconnected",
        Some(count),
    );
    answer(COMMAND, &accounts, open, None).await
}

/// `refreshGoogle`: `errors:calendar.googleNotConnected` with no account connected here, else a
/// pass now. A refused Google call answers `success: false` with its text.
pub(super) async fn refresh(
    app: &AppHandle<Wry>,
    open: &OpenVault,
) -> Result<ProviderMutationView, CommandError> {
    const COMMAND: &str = "calendar_refresh_provider";
    let accounts = accounts(app)?;
    let Some(runner) = runner(app) else {
        return Err(CommandError::new(
            ErrorKind::Internal,
            "calendar_providers_unavailable",
            "calendar providers cannot run: no Google Calendar runner",
        ));
    };
    let sync = runner.sync();
    if !sync
        .connected(open)
        .await
        .map_err(|e| thrown(COMMAND, &e))?
    {
        let text = user_text(app, &GoogleError::User(GoogleMessage::NotConnectedHere));
        return answer(COMMAND, &accounts, open, Some(text)).await;
    }
    let error = match sync.sync_now(open).await {
        Ok(()) => {
            track(
                app,
                "calendar_google_sync_completed",
                "sync_completed",
                None,
            );
            None
        }
        Err(GoogleAccountError::Google(error)) => {
            tracing::warn!(scope = SCOPE, "Google Calendar refresh failed: {error}");
            Some(user_text(app, &error))
        }
        Err(error) => return Err(thrown(COMMAND, &error)),
    };
    answer(COMMAND, &accounts, open, error).await
}

/// `retryGoogleSource` (`google-provider.ts:347-371`): that calendar's pull now. A failure is
/// written to the row by the pull, tracked as `trackMainError('calendar', 'google_source_retry')`
/// and answered as its text: a refused Google call in the app's locale, anything else as is.
pub(super) async fn retry(
    app: &AppHandle<Wry>,
    open: &OpenVault,
    source_id: &str,
) -> Result<Option<String>, CommandError> {
    let Some(runner) = runner(app) else {
        return Err(CommandError::new(
            ErrorKind::Internal,
            "calendar_providers_unavailable",
            "calendar providers cannot run: no Google Calendar runner",
        ));
    };
    let Err(error) = runner.sync().retry_source(open, source_id).await else {
        return Ok(None);
    };
    tracing::warn!(
        scope = SCOPE,
        "Google Calendar source retry sync failed: {error}"
    );
    if let Some(telemetry) = services::telemetry(app) {
        let failure = Failure::new(Some(error.kind_and_code().1), error.to_string());
        telemetry.track_main_error("calendar", "google_source_retry", &failure);
    }
    Ok(Some(match error {
        GoogleAccountError::Google(error) => user_text(app, &error),
        other => other.to_string(),
    }))
}

/// Sign-out (`session-teardown.ts:61-75`, `teardownSession('logout')`): stop, forget every
/// Google token of the open vault, restart (`GoogleRunner::sign_out`).
pub async fn sign_out<R: Runtime>(app: &AppHandle<R>) {
    if let Some(runner) = app.try_state::<Arc<GoogleRunner>>() {
        runner.inner().clone().sign_out().await;
    }
}
