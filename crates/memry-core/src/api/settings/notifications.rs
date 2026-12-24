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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::settings::SETTINGS_ITEM_TYPE;
    use crate::storage::repositories::projectors::settings::SETTINGS_ITEM_ID;
    use crate::storage::repositories::{InboundRecord, sync_items};
    use crate::storage::{open_data, test_support::temp_dir};
    use serde_json::json;

    fn open(label: &str, seed: Option<&str>) -> (Settings, crate::storage::test_support::TempDir) {
        let dir = temp_dir(label);
        let db = open_data(&dir.path().join("data.db")).expect("open");
        if let Some(seed) = seed {
            db.call_blocking(|conn| {
                sync_items::apply_remote(
                    conn,
                    &InboundRecord {
                        item_type: SETTINGS_ITEM_TYPE.to_owned(),
                        item_id: SETTINGS_ITEM_ID.to_owned(),
                        payload_json: seed.to_owned(),
                        server_cursor: Some(1),
                        signer_device_id: Some("desk".to_owned()),
                        updated_at: 1,
                        deleted_at: None,
                    },
                    1,
                )?;
                Ok(())
            })
            .expect("seed");
        }
        (Settings::for_test(db, "phone"), dir)
    }

    fn payload(s: &Settings) -> Value {
        serde_json::from_str(&s.snapshot().expect("snapshot")).expect("json")
    }

    #[test]
    fn reminder_notifications_defaults_validation_and_null_clear() {
        let (s, _d) = open("rem-notif-crud", None);
        assert_eq!(
            s.reminder_notifications().expect("defaults"),
            ReminderNotificationSettings {
                notifications_enabled: true,
                repeat_interval_minutes: None,
            }
        );

        assert!(s.set_reminder_notifications(true, Some(7)).is_err());
        assert!(s.set_reminder_notifications(true, Some(0)).is_err());
        assert!(s.set_reminder_notifications(true, Some(120)).is_err());

        for valid in [5, 10, 15, 30, 60] {
            let got = s
                .set_reminder_notifications(true, Some(valid))
                .expect("valid repeat");
            assert_eq!(got.repeat_interval_minutes, Some(valid));
        }

        let cleared = s.set_reminder_notifications(false, None).expect("clear");
        assert_eq!(
            cleared,
            ReminderNotificationSettings {
                notifications_enabled: false,
                repeat_interval_minutes: None,
            }
        );
        // Explicit null persisted for §13.4 sync clear semantics.
        assert_eq!(
            s.get("reminders.repeatIntervalMinutes".into())
                .expect("get"),
            Some("null".into())
        );
        let p = payload(&s);
        assert_eq!(p["reminders"]["notificationsEnabled"], json!(false));
        assert_eq!(p["reminders"]["repeatIntervalMinutes"], Value::Null);
    }

    #[test]
    fn reminder_notifications_sanitizes_unknown_future_values() {
        let seed = concat!(
            r#"{"settings":{"reminders":{"notificationsEnabled":"bad","repeatIntervalMinutes":99,"futureKey":true}},"#,
            r#""fieldClocks":{"reminders.repeatIntervalMinutes":{"desk":1}}}"#
        );
        let (s, _d) = open("rem-notif-future", Some(seed));
        assert_eq!(
            s.reminder_notifications().expect("read"),
            ReminderNotificationSettings {
                notifications_enabled: true,
                repeat_interval_minutes: None,
            }
        );
    }

    #[test]
    fn calendar_notifications_defaults_validation_and_null_clear() {
        let (s, _d) = open("cal-notif-crud", None);
        assert_eq!(
            s.calendar_notifications().expect("defaults"),
            CalendarNotificationSettings {
                default_event_reminder_minutes: None,
                notify_external_events: false,
            }
        );

        assert!(s.set_calendar_notifications(Some(40_321), false).is_err());

        let zero = s
            .set_calendar_notifications(Some(0), true)
            .expect("zero minutes valid");
        assert_eq!(zero.default_event_reminder_minutes, Some(0));
        assert!(zero.notify_external_events);

        let max = s
            .set_calendar_notifications(Some(40_320), false)
            .expect("max minutes valid");
        assert_eq!(max.default_event_reminder_minutes, Some(40_320));
        assert!(!max.notify_external_events);

        let cleared = s.set_calendar_notifications(None, true).expect("clear");
        assert_eq!(cleared.default_event_reminder_minutes, None);
        assert!(cleared.notify_external_events);
        assert_eq!(
            s.get("calendar.defaultEventReminderMinutes".into())
                .expect("get"),
            Some("null".into())
        );
        let p = payload(&s);
        assert_eq!(p["calendar"]["defaultEventReminderMinutes"], Value::Null);
        assert_eq!(p["calendar"]["notifyExternalEvents"], json!(true));
    }

    #[test]
    fn calendar_notifications_sanitizes_unknown_future_values() {
        let seed = concat!(
            r#"{"settings":{"calendar":{"defaultEventReminderMinutes":99999,"notifyExternalEvents":"yes","weekStartDay":"sunday"}},"#,
            r#""fieldClocks":{"calendar.weekStartDay":{"desk":1}}}"#
        );
        let (s, _d) = open("cal-notif-future", Some(seed));
        assert_eq!(
            s.calendar_notifications().expect("read"),
            CalendarNotificationSettings {
                default_event_reminder_minutes: None,
                notify_external_events: false,
            }
        );
        // Writing notification fields preserves sibling calendar keys.
        s.set_calendar_notifications(Some(15), true).expect("set");
        let p = payload(&s);
        assert_eq!(p["calendar"]["weekStartDay"], json!("sunday"));
        assert_eq!(p["calendar"]["defaultEventReminderMinutes"], json!(15));
        assert_eq!(p["calendar"]["notifyExternalEvents"], json!(true));
    }
}
