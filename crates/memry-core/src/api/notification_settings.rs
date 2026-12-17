//! Synced notification settings for reminders and calendar events (§13.7.13).
//!
//! Wire paths match desktop (`packages/contracts/src/settings-schemas.ts` and
//! `settings-sync.ts`):
//! - `reminders.notificationsEnabled` (`bool`, default `true`)
//! - `reminders.repeatIntervalMinutes` (`null | 5 | 10 | 15 | 30 | 60`, default `null`)
//! - `calendar.defaultEventReminderMinutes` (`null | 0..=40320`, default `null`)
//! - `calendar.notifyExternalEvents` (`bool`, default `false`)

use rusqlite::Connection;
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::settings;

/// Desktop's `REMINDER_REPEAT_INTERVAL_OPTIONS`.
pub const REMINDER_REPEAT_INTERVAL_OPTIONS: [u32; 5] = [5, 10, 15, 30, 60];

/// Desktop's max calendar event lead time (4 weeks in minutes).
pub const MAX_EVENT_REMINDER_MINUTES: u32 = 40_320;

/// Synced reminder notification preferences (`reminders` group).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct ReminderNotificationSettings {
    pub notifications_enabled: bool,
    pub repeat_interval_minutes: Option<u32>,
}

/// Synced calendar event alert preferences (`calendar` group).
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct CalendarNotificationSettings {
    pub default_event_reminder_minutes: Option<u32>,
    pub notify_external_events: bool,
}

fn invalid(what: String) -> StorageError {
    StorageError::Invalid { what }
}

/// Reads and sanitizes the `reminders` group from the raw settings map.
/// Unknown or out-of-range values fall back to safe defaults so payloads from
/// newer builds never break reads.
pub(crate) fn reminder_notifications_from(
    all: &Map<String, Value>,
) -> ReminderNotificationSettings {
    let group = all.get("reminders").and_then(Value::as_object);
    let notifications_enabled = group
        .and_then(|g| g.get("notificationsEnabled"))
        .and_then(Value::as_bool)
        .unwrap_or(true);
    let repeat_interval_minutes = group
        .and_then(|g| g.get("repeatIntervalMinutes"))
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|minutes| REMINDER_REPEAT_INTERVAL_OPTIONS.contains(minutes));
    ReminderNotificationSettings {
        notifications_enabled,
        repeat_interval_minutes,
    }
}

/// Reads and sanitizes calendar alert preferences from the `calendar` group.
pub(crate) fn calendar_notifications_from(
    all: &Map<String, Value>,
) -> CalendarNotificationSettings {
    let group = all.get("calendar").and_then(Value::as_object);
    let default_event_reminder_minutes = group
        .and_then(|g| g.get("defaultEventReminderMinutes"))
        .and_then(Value::as_u64)
        .and_then(|value| u32::try_from(value).ok())
        .filter(|minutes| *minutes <= MAX_EVENT_REMINDER_MINUTES);
    let notify_external_events = group
        .and_then(|g| g.get("notifyExternalEvents"))
        .and_then(Value::as_bool)
        .unwrap_or(false);
    CalendarNotificationSettings {
        default_event_reminder_minutes,
        notify_external_events,
    }
}

pub(crate) fn validate_repeat_interval(minutes: Option<u32>) -> Result<(), StorageError> {
    if let Some(m) = minutes
        && !REMINDER_REPEAT_INTERVAL_OPTIONS.contains(&m)
    {
        return Err(invalid(format!(
            "repeatIntervalMinutes `{m}` must be one of 5, 10, 15, 30, 60"
        )));
    }
    Ok(())
}

pub(crate) fn validate_default_event_reminder(minutes: Option<u32>) -> Result<(), StorageError> {
    if let Some(m) = minutes
        && m > MAX_EVENT_REMINDER_MINUTES
    {
        return Err(invalid(format!(
            "defaultEventReminderMinutes `{m}` exceeds {MAX_EVENT_REMINDER_MINUTES}"
        )));
    }
    Ok(())
}

pub(crate) fn write_reminder_notifications(
    conn: &Connection,
    notifications_enabled: bool,
    repeat_interval_minutes: Option<u32>,
    device: &str,
    now: i64,
) -> Result<ReminderNotificationSettings, StorageError> {
    validate_repeat_interval(repeat_interval_minutes)?;
    settings::set(
        conn,
        "reminders.notificationsEnabled",
        Value::from(notifications_enabled),
        device,
        now,
    )?;
    match repeat_interval_minutes {
        Some(minutes) => settings::set(
            conn,
            "reminders.repeatIntervalMinutes",
            Value::from(minutes),
            device,
            now,
        )?,
        None => settings::clear(conn, "reminders.repeatIntervalMinutes", device, now)?,
    };
    Ok(reminder_notifications_from(&settings::all(conn)?))
}

pub(crate) fn write_calendar_notifications(
    conn: &Connection,
    default_event_reminder_minutes: Option<u32>,
    notify_external_events: bool,
    device: &str,
    now: i64,
) -> Result<CalendarNotificationSettings, StorageError> {
    validate_default_event_reminder(default_event_reminder_minutes)?;
    match default_event_reminder_minutes {
        Some(minutes) => settings::set(
            conn,
            "calendar.defaultEventReminderMinutes",
            Value::from(minutes),
            device,
            now,
        )?,
        None => settings::clear(conn, "calendar.defaultEventReminderMinutes", device, now)?,
    };
    settings::set(
        conn,
        "calendar.notifyExternalEvents",
        Value::from(notify_external_events),
        device,
        now,
    )?;
    Ok(calendar_notifications_from(&settings::all(conn)?))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::settings::Settings;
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

        for valid in REMINDER_REPEAT_INTERVAL_OPTIONS {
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
