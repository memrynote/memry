//! The provider list, a provider's status, its calendars and the default write target
//! (`ipc/calendar-handlers.ts:451-532`): `calendar:list-providers`, `get-provider-status`,
//! `list-provider-calendars` and `set-default-provider-calendar`. The table is
//! `memry_desktop::calendar_providers::capabilities`; the status and the calendars come from the
//! provider's accounts service (Google's or CalDAV's, which also answers every other provider);
//! the default target is written through [`SettingsService`]. A failure throws.

use memry_desktop::calendar_providers::caldav_accounts::non_empty;
use memry_desktop::calendar_providers::capabilities::{self, Platform, ProviderDescriptor};
use memry_desktop::calendar_providers::google::auth::PROVIDER as GOOGLE;
use memry_desktop::calendar_providers::provider_calendars::{
    self, ProviderCalendars, SetDefaultView,
};
use memry_desktop::calendar_providers::provider_status::ProviderStatus;
use memry_desktop::error::CoreError;
use memry_desktop::settings::SettingsService;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::blocking;
use super::calendar_eventkit;
use super::calendar_google;
use super::calendar_providers::{self, ProviderRequestInput};
use super::error::{CommandError, log_failure};
use super::notes::open_vault;
use super::settings::map_error;

const CALDAV: &str = "caldav";

fn thrown(command: &str, error: &impl CoreError) -> CommandError {
    let error = CommandError::from_core(error);
    log_failure(command, &error);
    error
}

/// `ListCalendarProvidersResponse`.
#[derive(Debug, Serialize, specta::Type)]
pub struct ProvidersView {
    pub providers: Vec<ProviderDescriptor>,
}

/// `ListProviderCalendarsSchema`.
#[derive(Deserialize, specta::Type)]
pub struct ProviderCalendarsInput {
    pub provider: String,
}

/// `SetDefaultProviderCalendarSchema`.
#[derive(Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SetDefaultProviderInput {
    pub provider: String,
    pub calendar_id: Option<String>,
    /// The schema's default is `true`.
    #[serde(default)]
    #[specta(optional)]
    pub mark_onboarding_complete: Option<bool>,
}

/// `calendar:list-providers`: every provider this OS offers, in registration order.
#[tauri::command]
#[specta::specta]
pub async fn calendar_list_providers() -> Result<ProvidersView, CommandError> {
    Ok(ProvidersView {
        providers: capabilities::listed(Platform::current()),
    })
}

/// `calendar:get-provider-status` (`buildProviderStatus`), with the provider's capabilities when
/// `includeCapabilities` asks and this OS offers it.
#[tauri::command]
#[specta::specta]
pub async fn calendar_get_provider_status<R: Runtime>(
    app: AppHandle<R>,
    input: ProviderRequestInput,
) -> Result<ProviderStatus, CommandError> {
    const COMMAND: &str = "calendar_get_provider_status";
    let include_capabilities = input.include_capabilities == Some(true);
    let (provider, _, _) = calendar_providers::request(input).map_err(|e| thrown(COMMAND, &e))?;
    let open = open_vault(&app)?;
    let mut status = if provider == GOOGLE {
        let accounts = calendar_google::accounts(&app)?;
        accounts
            .status(&open)
            .await
            .map_err(|e| thrown(COMMAND, &e))?
    } else if provider == calendar_eventkit::EVENTKIT {
        calendar_eventkit::status(&app, &open).await?
    } else {
        let accounts = calendar_providers::accounts(&app)?;
        accounts
            .status(&open, &provider)
            .await
            .map_err(|e| thrown(COMMAND, &e))?
    };
    if include_capabilities {
        status.capabilities = capabilities::available(&provider, Platform::current());
    }
    Ok(status)
}

/// `calendar:list-provider-calendars`: CalDAV's writable calendars, Google's live list, and an
/// empty list for any other provider.
#[tauri::command]
#[specta::specta]
pub async fn calendar_list_provider_calendars<R: Runtime>(
    app: AppHandle<R>,
    input: ProviderCalendarsInput,
) -> Result<ProviderCalendars, CommandError> {
    const COMMAND: &str = "calendar_list_provider_calendars";
    non_empty("provider", &input.provider).map_err(|e| thrown(COMMAND, &e))?;
    let open = open_vault(&app)?;
    match input.provider.as_str() {
        CALDAV => calendar_providers::accounts(&app)?
            .writable_calendars(&open)
            .await
            .map_err(|e| thrown(COMMAND, &e)),
        GOOGLE => {
            let listed = calendar_google::accounts(&app)?
                .default_account_calendars(&open)
                .await
                .map_err(|e| thrown(COMMAND, &e))?;
            let Some(listed) = listed else {
                return Ok(ProviderCalendars::none(GOOGLE));
            };
            let settings = app.state::<SettingsService>().inner().clone();
            let current = blocking(COMMAND, move || {
                settings
                    .get_path(&open, "calendar.google.defaultTargetCalendarId")
                    .map_err(map_error)
            })
            .await?;
            let current = current.as_ref().and_then(Value::as_str).map(str::to_owned);
            Ok(provider_calendars::google(listed, current))
        }
        other => Ok(ProviderCalendars::none(other)),
    }
}

/// `calendar:set-default-provider-calendar` ([`provider_calendars::set_default`]).
#[tauri::command]
#[specta::specta]
pub async fn calendar_set_default_provider_calendar<R: Runtime>(
    app: AppHandle<R>,
    input: SetDefaultProviderInput,
) -> Result<SetDefaultView, CommandError> {
    const COMMAND: &str = "calendar_set_default_provider_calendar";
    non_empty("provider", &input.provider).map_err(|e| thrown(COMMAND, &e))?;
    let open = open_vault(&app)?;
    let settings = app.state::<SettingsService>().inner().clone();
    blocking(COMMAND, move || {
        provider_calendars::set_default(
            &settings,
            &open,
            &input.provider,
            input.calendar_id.as_deref(),
            input.mark_onboarding_complete != Some(false),
        )
        .map_err(map_error)
    })
    .await
}
