//! Reminder notification settings commands (`reminders` synced group) and on-demand test banner.

use std::sync::Arc;

use memry_desktop::locale::LocaleService;
use memry_desktop::session::{OpenVault, Session};
use memry_desktop::settings::SettingsService;
use memry_desktop::tasks::reminders::{TEST_REMINDER_KEY, test_reminder_notice_text};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{Map, Value};
use tauri::{AppHandle, Manager, Wry};

use super::blocking;
use super::error::CommandError;
use super::notes::open_vault;
use super::settings::{InboxReviewTestResult, announce, map_error};
use crate::notifications::{NotificationRequest, NotificationRoute, NotificationService};

fn current(app: &AppHandle<Wry>) -> Option<OpenVault> {
    app.state::<Session>().current()
}

fn service(app: &AppHandle<Wry>) -> SettingsService {
    app.state::<SettingsService>().inner().clone()
}

/// Reminder notification settings (`reminders` synced group).
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettingsView {
    pub notifications_enabled: bool,
    pub repeat_interval_minutes: Option<i32>,
}

fn present_opt<'de, D: Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error> {
    Option::<T>::deserialize(deserializer).map(Some)
}

/// Partial update to reminder notification settings (`null` clears `repeatIntervalMinutes`).
#[derive(Debug, Clone, Default, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ReminderSettingsPatch {
    #[serde(default)]
    pub notifications_enabled: Option<bool>,
    #[serde(default, deserialize_with = "present_opt")]
    #[specta(type = Option<i32>)]
    pub repeat_interval_minutes: Option<Option<i32>>,
}

/// Reads the `reminders` settings group for the open vault, or defaults when none is open.
#[tauri::command]
#[specta::specta]
pub async fn settings_get_reminder_settings(
    app: AppHandle<Wry>,
) -> Result<ReminderSettingsView, CommandError> {
    let (service, vault) = (service(&app), current(&app));
    blocking("settings_get_reminder_settings", move || {
        let read = service
            .read_group(vault.as_ref(), "reminders")
            .map_err(map_error)?;
        let notifications_enabled = read
            .value
            .get("notificationsEnabled")
            .and_then(Value::as_bool)
            .unwrap_or(true);
        let repeat_interval_minutes = read
            .value
            .get("repeatIntervalMinutes")
            .and_then(Value::as_i64)
            .and_then(|n| i32::try_from(n).ok());
        Ok(ReminderSettingsView {
            notifications_enabled,
            repeat_interval_minutes,
        })
    })
    .await
}

/// Updates the `reminders` settings group for the open vault and broadcasts `settings-changed`.
#[tauri::command]
#[specta::specta]
pub async fn settings_set_reminder_settings(
    app: AppHandle<Wry>,
    patch: ReminderSettingsPatch,
) -> Result<(), CommandError> {
    let (service, vault) = (service(&app), open_vault(&app)?);
    let mut map = Map::new();
    if let Some(enabled) = patch.notifications_enabled {
        map.insert("notificationsEnabled".to_owned(), Value::Bool(enabled));
    }
    if let Some(interval) = patch.repeat_interval_minutes {
        map.insert(
            "repeatIntervalMinutes".to_owned(),
            interval.map_or(Value::Null, Value::from),
        );
    }
    let change = blocking("settings_set_reminder_settings", move || {
        service
            .write_group(Some(&vault), "reminders", map)
            .map_err(map_error)
    })
    .await?;
    announce(&app, &change.group, change.fields)
}

/// Sends a real test OS notification for reminders (Settings > General > Notifications).
#[tauri::command]
#[specta::specta]
pub async fn settings_send_test_reminder_notification(
    app: AppHandle<Wry>,
) -> Result<InboxReviewTestResult, CommandError> {
    let supported = blocking("settings_send_test_reminder_notification", || {
        Ok(crate::notifications::supported())
    })
    .await?;
    if !supported {
        return Ok(InboxReviewTestResult { supported: false });
    }
    let locale = app.state::<Arc<LocaleService>>().get();
    let (title, body) = test_reminder_notice_text(locale);
    let request = NotificationRequest {
        key: TEST_REMINDER_KEY.to_owned(),
        title,
        body,
        silent: false,
        route: NotificationRoute::Focus,
    };
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(error) = handle
            .state::<NotificationService>()
            .show(&handle, request)
            .await
        {
            tracing::warn!(
                scope = "Reminders",
                "test reminder notification failed: {error}"
            );
        }
    });
    Ok(InboxReviewTestResult { supported: true })
}
