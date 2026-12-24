//! macOS Calendar (#3546 29h): the permission step of Electron's `connectApple`
//! (`calendar/eventkit/eventkit-provider.ts`), over
//! `memry_desktop::calendar_providers::eventkit::EventKit`, and the `apple-eventkit` branch of the
//! provider commands (connect, refresh, disconnect, retry) over
//! `memry_desktop::calendar_providers::eventkit::apple::AppleCalendar`. The macOS dialog appears
//! only when the user has never answered. On Windows and Linux every call answers
//! `unsupported_platform` and spawns nothing. Its sources and events stay on this device.

use std::sync::Arc;

use memry_desktop::calendar::views::CalendarSourceView;
use memry_desktop::calendar_providers::caldav_discover::ConnectCode;
use memry_desktop::calendar_providers::eventkit::apple::AppleCalendar;
use memry_desktop::calendar_providers::eventkit::{AccessError, AuthorizationStatus, EventKit};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::{OpenVault, Session};
use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime, Wry};
use tauri_plugin_opener::OpenerExt;

use super::calendar_google::on_calendar_changed;
use super::calendar_providers::ProviderMutationView;
use super::error::{CommandError, ErrorKind, log_failure};

const SCOPE: &str = "calendar_eventkit";
pub(super) use memry_desktop::calendar_providers::eventkit::mirror::PROVIDER as EVENTKIT;

/// The macOS Calendars privacy pane: a fixed deep link, never user input, so it bypasses the
/// web-link allowlist as Electron's does (`ipc/calendar-handlers.ts:567`).
const CALENDAR_PRIVACY_PANE: &str =
    "x-apple.systempreferences:com.apple.preference.security?Privacy_Calendars";

#[derive(Debug, Clone, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OpenCalendarSettingsResult {
    pub success: bool,
}

/// `calendar:open-os-calendar-settings`: `success: false` off macOS, where no pane exists.
#[tauri::command]
#[specta::specta]
pub async fn calendar_open_os_settings(
    app: AppHandle<Wry>,
) -> Result<OpenCalendarSettingsResult, CommandError> {
    if !cfg!(target_os = "macos") {
        return Ok(OpenCalendarSettingsResult { success: false });
    }
    #[cfg(feature = "e2e")]
    if crate::e2e::record_os_open(&app, &format!("url {CALENDAR_PRIVACY_PANE}")) {
        return Ok(OpenCalendarSettingsResult { success: true });
    }
    app.opener()
        .open_url(CALENDAR_PRIVACY_PANE, None::<&str>)
        .map_err(|error| {
            let error = CommandError::new(ErrorKind::Internal, "open_failed", error.to_string());
            log_failure("calendar_open_os_settings", &error);
            error
        })?;
    Ok(OpenCalendarSettingsResult { success: true })
}

/// `calendar_eventkit_request_access`: the status after the request; a failure throws its code
/// (`unsupported_platform`, `unavailable`, `permission_denied`, `sync_failed`).
#[tauri::command]
#[specta::specta]
pub async fn calendar_eventkit_request_access(
    app: AppHandle<Wry>,
) -> Result<AuthorizationStatus, CommandError> {
    const COMMAND: &str = "calendar_eventkit_request_access";
    let eventkit = eventkit(&app).inspect_err(|error| log_failure(COMMAND, error))?;
    eventkit.request_access().await.map_err(|code| {
        let kind = match code {
            AccessError::UnsupportedPlatform => ErrorKind::Invalid,
            AccessError::PermissionDenied => ErrorKind::Auth,
            AccessError::Unavailable | AccessError::Failed => ErrorKind::Internal,
        };
        let error = CommandError::new(kind, code.as_str(), code.as_str());
        log_failure(COMMAND, &error);
        error
    })
}

/// The app's one bridge, made on first use; the helper sits beside the app binary.
fn eventkit<R: Runtime>(app: &AppHandle<R>) -> Result<Arc<EventKit>, CommandError> {
    if let Some(eventkit) = app.try_state::<Arc<EventKit>>() {
        return Ok(eventkit.inner().clone());
    }
    let exe = std::env::current_exe().map_err(|error| {
        CommandError::new(
            ErrorKind::Internal,
            "unavailable",
            format!("cannot locate the app binary: {error}"),
        )
    })?;
    app.manage(Arc::new(EventKit::new(
        std::env::consts::OS,
        EventKit::beside(&exe),
    )));
    // A concurrent first call may have managed its own first; both use the one that won.
    Ok(app.state::<Arc<EventKit>>().inner().clone())
}

/// The provider over the app's one bridge, made on first use.
pub(super) fn apple<R: Runtime>(app: &AppHandle<R>) -> Result<Arc<AppleCalendar>, CommandError> {
    if let Some(apple) = app.try_state::<Arc<AppleCalendar>>() {
        return Ok(apple.inner().clone());
    }
    let identity = app
        .try_state::<Arc<DeviceIdentityStore>>()
        .ok_or_else(|| {
            CommandError::new(
                ErrorKind::Internal,
                "calendar_providers_unavailable",
                "calendar providers cannot run: no device identity",
            )
        })?
        .inner()
        .clone();
    app.manage(AppleCalendar::new(
        eventkit(app)?,
        identity,
        on_calendar_changed(app.clone()),
        tauri::async_runtime::handle().inner().clone(),
    ));
    Ok(app.state::<Arc<AppleCalendar>>().inner().clone())
}

/// `startAppleCalendarRunner`: macOS only, so the runner hangs on the session there alone.
pub fn register(app: &AppHandle<Wry>, session: &Session) {
    match apple(app) {
        Ok(apple) => apple.register(session),
        Err(error) => tracing::error!(scope = SCOPE, "macOS Calendar does not run: {}", error.code),
    }
}

fn thrown(command: &str, error: &impl std::fmt::Display) -> CommandError {
    let error = CommandError::new(
        ErrorKind::Internal,
        "calendar_eventkit_failed",
        error.to_string(),
    );
    log_failure(command, &error);
    error
}

async fn answer(
    command: &str,
    apple: &AppleCalendar,
    open: &OpenVault,
    failure: Option<String>,
) -> Result<ProviderMutationView, CommandError> {
    let status = apple.status(open).await.map_err(|e| thrown(command, &e))?;
    if let Some(code) = &failure {
        tracing::warn!(
            scope = SCOPE,
            code = code.as_str(),
            "{command} answered a failure"
        );
    }
    Ok(ProviderMutationView {
        success: failure.is_none(),
        status,
        error_code: failure.as_deref().map(ConnectCode::from_eventkit),
        error: failure,
    })
}

pub(super) async fn connect<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
) -> Result<ProviderMutationView, CommandError> {
    const COMMAND: &str = "calendar_connect_provider";
    let apple = apple(app)?;
    let failure = apple.connect(open).await.map_err(|e| thrown(COMMAND, &e))?;
    answer(COMMAND, &apple, open, failure).await
}

pub(super) async fn refresh<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
) -> Result<ProviderMutationView, CommandError> {
    const COMMAND: &str = "calendar_refresh_provider";
    let apple = apple(app)?;
    let failure = apple.refresh(open).await.map_err(|e| thrown(COMMAND, &e))?;
    answer(COMMAND, &apple, open, failure).await
}

pub(super) async fn disconnect<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
) -> Result<ProviderMutationView, CommandError> {
    const COMMAND: &str = "calendar_disconnect_provider";
    let apple = apple(app)?;
    apple
        .disconnect(open)
        .await
        .map_err(|e| thrown(COMMAND, &e))?;
    answer(COMMAND, &apple, open, None).await
}

pub(super) async fn status<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
) -> Result<memry_desktop::calendar_providers::provider_status::ProviderStatus, CommandError> {
    apple(app)?
        .status(open)
        .await
        .map_err(|e| thrown("calendar_get_provider_status", &e))
}

/// `retrySource`, and `onSelectionChanged` when a hidden calendar is shown again: that one
/// calendar's read now. The error code, if any.
pub(super) async fn sync_source<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
    source_id: &str,
) -> Result<Option<String>, CommandError> {
    Ok(apple(app)?.sync_source(open, source_id).await)
}

/// `onSelectionChanged`: a macOS calendar shown again is read now, without holding up the answer
/// (the core already dropped a hidden one's events).
pub(super) fn on_selection<R: Runtime>(
    app: &AppHandle<R>,
    open: &OpenVault,
    source: CalendarSourceView,
) -> CalendarSourceView {
    if source.provider != EVENTKIT || !source.is_selected {
        return source;
    }
    let (app, open, id) = (app.clone(), open.clone(), source.id.clone());
    tauri::async_runtime::spawn(async move {
        match sync_source(&app, &open, &id).await {
            Ok(None) => {}
            Ok(Some(code)) => {
                tracing::warn!(scope = SCOPE, code, "reading a shown macOS calendar failed")
            }
            Err(error) => tracing::warn!(
                scope = SCOPE,
                code = error.code,
                "reading a shown macOS calendar failed"
            ),
        }
    });
    source
}
