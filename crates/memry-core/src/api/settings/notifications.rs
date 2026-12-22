//! Typed mobile views of the shared notification preferences.

use rusqlite::Connection;
use serde_json::{Map, Value};

use super::Settings;
use crate::domain::app_settings::AppSettings;

use crate::api::errors::StorageError;
use crate::domain::app_settings::{read_group_in, value_ok};
use crate::domain::calendar_items::alerts::MAX_REMINDER_MINUTES;

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ReminderNotificationSettings {
    pub notifications_enabled: bool,
    pub repeat_interval_minutes: Option<u32>,
}

impl ReminderNotificationSettings {
    pub(crate) fn read(conn: &Connection) -> Result<Self, StorageError> {
        let group = read_group_in(conn, "reminders")?;
        Ok(Self {
            notifications_enabled: group["notificationsEnabled"].as_bool().unwrap_or(true),
            repeat_interval_minutes: group
                .get("repeatIntervalMinutes")
                .filter(|value| value_ok("reminders", "repeatIntervalMinutes", value))
                .and_then(Value::as_u64)
                .and_then(|value| u32::try_from(value).ok()),
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CalendarNotificationSettings {
    pub default_event_reminder_minutes: Option<u32>,
    pub notify_external_events: bool,
}

impl CalendarNotificationSettings {
    pub(crate) fn read(conn: &Connection) -> Result<Self, StorageError> {
        let group = read_group_in(conn, "calendar")?;
        Ok(Self {
            default_event_reminder_minutes: group["defaultEventReminderMinutes"]
                .as_u64()
                .filter(|&m| m <= MAX_REMINDER_MINUTES as u64)
                .map(|m| m as u32),
            notify_external_events: group["notifyExternalEvents"].as_bool().unwrap_or(false),
        })
    }
}

impl Settings {
    fn notification_settings(&self) -> AppSettings {
        AppSettings::with_device_id(self.db.clone(), self.device_id.clone())
    }
}

#[uniffi::export]
impl Settings {
    pub fn reminder_notifications(&self) -> Result<ReminderNotificationSettings, StorageError> {
        self.db.read_blocking(ReminderNotificationSettings::read)
    }

    pub fn set_reminder_notifications(
        &self,
        notifications_enabled: bool,
        repeat_interval_minutes: Option<u32>,
    ) -> Result<ReminderNotificationSettings, StorageError> {
        self.notification_settings().set_group(
            "reminders",
            Map::from_iter([
                (
                    "notificationsEnabled".to_owned(),
                    Value::from(notifications_enabled),
                ),
                (
                    "repeatIntervalMinutes".to_owned(),
                    Value::from(repeat_interval_minutes),
                ),
            ]),
        )?;
        self.reminder_notifications()
    }

    pub fn calendar_notifications(&self) -> Result<CalendarNotificationSettings, StorageError> {
        self.db.read_blocking(CalendarNotificationSettings::read)
    }

    pub fn set_calendar_notifications(
        &self,
        default_event_reminder_minutes: Option<u32>,
        notify_external_events: bool,
    ) -> Result<CalendarNotificationSettings, StorageError> {
        if default_event_reminder_minutes
            .is_some_and(|m| m > crate::domain::calendar_items::alerts::MAX_REMINDER_MINUTES as u32)
        {
            return Err(StorageError::Invalid {
                what: "calendar reminder lead exceeds 40320 minutes".into(),
            });
        }
        self.notification_settings().set_group(
            "calendar",
            Map::from_iter([
                (
                    "defaultEventReminderMinutes".to_owned(),
                    Value::from(default_event_reminder_minutes),
                ),
                (
                    "notifyExternalEvents".to_owned(),
                    Value::from(notify_external_events),
                ),
            ]),
        )?;
        self.calendar_notifications()
    }
}
