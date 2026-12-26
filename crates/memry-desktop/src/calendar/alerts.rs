//! Calendar event reminder payload validation and alert dismiss/snooze operations.

use memry_core::domain::calendar_items::alerts::MAX_REMINDER_MINUTES;
use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::service::{CalendarError, CalendarService, refused};
use crate::session::OpenVault;

/// `CalendarEventReminderOverrideSchema`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventReminderOverrideInput {
    pub method: String,
    pub minutes: i32,
}

/// `CalendarEventRemindersSchema`.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventRemindersInput {
    pub use_default: bool,
    pub overrides: Vec<CalendarEventReminderOverrideInput>,
}

/// Validates and serializes a calendar event's `reminders` payload for storage.
pub(super) fn reminders_value(
    reminders: Option<CalendarEventRemindersInput>,
) -> Result<Value, CalendarError> {
    let Some(reminders) = reminders else {
        return Ok(Value::Null);
    };
    for entry in &reminders.overrides {
        if !matches!(entry.method.as_str(), "email" | "popup") {
            return Err(CalendarError::Invalid(
                "reminder method must be email or popup".to_owned(),
            ));
        }
        if !(0..=MAX_REMINDER_MINUTES).contains(&entry.minutes) {
            return Err(CalendarError::Invalid(
                "reminder minutes must be between 0 and 40320".to_owned(),
            ));
        }
    }
    serde_json::to_value(reminders).map_err(|e| CalendarError::Invalid(e.to_string()))
}

impl CalendarService {
    /// Marks a calendar event alert dismissed so it will not repeat.
    pub fn dismiss_event_alert(
        &self,
        open: &OpenVault,
        alert_key: String,
    ) -> Result<(), CalendarError> {
        if alert_key.is_empty() {
            return Err(CalendarError::Invalid(
                "an alert key is required".to_owned(),
            ));
        }
        self.calendar(open)?
            .dismiss_event_alert(alert_key)
            .map_err(refused)
    }

    /// Snoozes a calendar event alert until `snooze_until_ms`.
    pub fn snooze_event_alert(
        &self,
        open: &OpenVault,
        alert_key: String,
        snooze_until_ms: i64,
    ) -> Result<(), CalendarError> {
        if alert_key.is_empty() {
            return Err(CalendarError::Invalid(
                "an alert key is required".to_owned(),
            ));
        }
        self.calendar(open)?
            .snooze_event_alert(alert_key, snooze_until_ms)
            .map_err(refused)
    }
}
