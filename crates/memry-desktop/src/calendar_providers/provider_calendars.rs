//! `calendar:list-provider-calendars` and `calendar:set-default-provider-calendar`
//! (`calendar-handlers.ts:506-532`): the calendars a provider can take the default write target
//! on, and choosing that target. CalDAV lists its own rows (`caldav-provider.ts:174-209`), Google
//! lists live (`google-provider.ts:380-397`, `onboarding.ts`); any other provider has no list and
//! refuses a default.

use std::collections::HashSet;

use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_core::domain::calendar_items::colors::display_hex;
use serde::Serialize;
use serde_json::{Map, Value, json};

use super::google::client::CalendarDescriptor;
use crate::session::OpenVault;
use crate::settings::{SettingsError, SettingsService};

const CALDAV: &str = "caldav";
const GOOGLE: &str = "google";
const TARGET: &str = "defaultWriteTarget";

/// `ProviderCalendarDescriptorRecord`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCalendar {
    pub id: String,
    pub title: String,
    pub timezone: Option<String>,
    pub color: Option<String>,
    pub is_primary: bool,
}

/// `ListProviderCalendarsResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ProviderCalendars {
    pub provider: String,
    pub calendars: Vec<ProviderCalendar>,
    pub primary: Option<ProviderCalendar>,
    pub current_default_id: Option<String>,
}

impl ProviderCalendars {
    /// A provider without `listCalendars`, or Google with no account.
    pub fn none(provider: &str) -> Self {
        Self {
            provider: provider.to_owned(),
            calendars: Vec::new(),
            primary: None,
            current_default_id: None,
        }
    }
}

/// `SetDefaultProviderCalendarResponse`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct SetDefaultView {
    pub success: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[specta(optional)]
    pub error: Option<String>,
}

/// CalDAV's `listCalendars`: each shown calendar of an account this device can write to (it holds
/// the password and the server has not refused it), with the default when it is one of CalDAV's.
pub fn caldav(
    sources: &[CalendarSourceRecord],
    writable_accounts: &HashSet<String>,
    default_target: Option<(String, String)>,
) -> ProviderCalendars {
    let calendars = sources
        .iter()
        .filter(|s| s.provider == CALDAV && s.kind == "calendar" && s.is_selected)
        .filter(|s| {
            s.account_id
                .as_ref()
                .is_some_and(|account| writable_accounts.contains(account))
        })
        .map(|s| ProviderCalendar {
            id: s.remote_id.clone(),
            title: s.title.clone(),
            timezone: s.timezone.clone(),
            color: s.color.clone(),
            is_primary: false,
        })
        .collect();
    ProviderCalendars {
        provider: CALDAV.to_owned(),
        calendars,
        primary: None,
        current_default_id: default_target
            .filter(|(provider, _)| provider == CALDAV)
            .map(|(_, remote)| remote),
    }
}

/// Google's `listCalendars` (`listGoogleCalendars`): the account's live list, its primary, and
/// `calendar.google.defaultTargetCalendarId`.
pub fn google(
    listed: Vec<CalendarDescriptor>,
    current_default_id: Option<String>,
) -> ProviderCalendars {
    let calendars: Vec<ProviderCalendar> = listed
        .into_iter()
        .map(|c| ProviderCalendar {
            color: display_hex(c.color.as_deref()),
            id: c.id,
            title: c.title,
            timezone: c.timezone,
            is_primary: c.is_primary,
        })
        .collect();
    ProviderCalendars {
        provider: GOOGLE.to_owned(),
        primary: calendars.iter().find(|c| c.is_primary).cloned(),
        calendars,
        current_default_id,
    }
}

fn target(provider: &str, calendar_id: &str) -> Value {
    json!({ "provider": provider, "remoteCalendarId": calendar_id })
}

fn write_target(
    settings: &SettingsService,
    vault: &OpenVault,
    value: Value,
) -> Result<(), SettingsError> {
    let patch = Map::from_iter([(TARGET.to_owned(), value)]);
    settings.write_group(Some(vault), "calendar", patch)?;
    Ok(())
}

/// The stored cross-provider target; `None` while no device has picked one.
fn stored_target(
    settings: &SettingsService,
    vault: &OpenVault,
) -> Result<Option<Value>, SettingsError> {
    settings.get_path(vault, &format!("calendar.{TARGET}"))
}

/// `setDefaultCalendar` of the provider. CalDAV writes or clears `calendar.defaultWriteTarget`
/// (`writeDefaultWriteTarget`, `clearDefaultWriteTargetFor`); Google writes `calendar.google`
/// and moves a stored cross-provider target along (`syncDefaultWriteTargetWithGoogle`).
pub fn set_default(
    settings: &SettingsService,
    vault: &OpenVault,
    provider: &str,
    calendar_id: Option<&str>,
    mark_onboarding_complete: bool,
) -> Result<SetDefaultView, SettingsError> {
    let chosen = calendar_id.filter(|id| !id.is_empty());
    match provider {
        CALDAV => match chosen {
            Some(id) => write_target(settings, vault, target(CALDAV, id))?,
            None => {
                let stored = stored_target(settings, vault)?;
                if stored.as_ref().and_then(|t| t.get("provider")) == Some(&json!(CALDAV)) {
                    write_target(settings, vault, Value::Null)?;
                }
            }
        },
        GOOGLE => {
            let mut patch = Map::from_iter([(
                "defaultTargetCalendarId".to_owned(),
                calendar_id.map_or(Value::Null, |id| json!(id)),
            )]);
            if mark_onboarding_complete {
                patch.insert("onboardingCompleted".to_owned(), json!(true));
            }
            settings.write_group(Some(vault), "calendar.google", patch)?;
            if stored_target(settings, vault)?.is_some() {
                write_target(
                    settings,
                    vault,
                    chosen.map_or(Value::Null, |id| target(GOOGLE, id)),
                )?;
            }
        }
        _ => {
            return Ok(SetDefaultView {
                success: false,
                error: Some(format!("Unsupported calendar provider: {provider}")),
            });
        }
    }
    Ok(SetDefaultView {
        success: true,
        error: None,
    })
}
