//! Read-only calendar alert scheduling through UniFFI.

use std::collections::HashSet;

use rusqlite::Connection;
use serde_json::Value;

use crate::api::calendar_series::SeriesZoneTables;
use crate::api::errors::StorageError;
use crate::api::settings::notifications::{
    CalendarNotificationSettings, ReminderNotificationSettings,
};
use crate::domain::calendar_items::alerts::{
    AlertEvalOptions, MAX_REMINDER_MINUTES, alert_occurrences,
};

#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct UpcomingCalendarAlert {
    pub alert_id: String,
    pub source_type: String,
    pub event_id: String,
    pub title: String,
    pub start_at: String,
    pub start_at_ms: i64,
    pub end_at_ms: i64,
    pub fire_at_ms: i64,
    pub is_all_day: bool,
    pub minutes_before: u32,
}

#[derive(Debug, Clone, Default, uniffi::Record)]
pub struct CalendarAlertWindow {
    pub alerts: Vec<UpcomingCalendarAlert>,
    pub notify_external_events: bool,
}

pub(crate) fn schedule(
    conn: &Connection,
    now_ms: i64,
    horizon_ms: i64,
    zones: &SeriesZoneTables,
    include_elapsed: bool,
) -> Result<CalendarAlertWindow, StorageError> {
    const MAX_HORIZON_MS: i64 = 28 * 86_400_000;
    if horizon_ms <= 0 || !ReminderNotificationSettings::read(conn)?.notifications_enabled {
        return Ok(CalendarAlertWindow::default());
    }
    let settings = CalendarNotificationSettings::read(conn)?;
    let through_ms = now_ms.saturating_add(horizon_ms.min(MAX_HORIZON_MS));
    let options = AlertEvalOptions {
        now_ms,
        default_event_reminder_minutes: settings.default_event_reminder_minutes.map(|m| m as i32),
        notify_external_events: settings.notify_external_events,
        repeat_interval_ms: None,
        zone: &zones.device,
        local_timezone: &zones.device.identifier,
        named_zones: &zones.named,
    };
    let mut seen = HashSet::new();
    let mut alerts: Vec<_> = alert_occurrences(conn, &options, through_ms)?
        .into_iter()
        .filter(|alert| {
            (include_elapsed || alert.fire_at_ms > now_ms)
                && seen.insert(alert.event.alert_key.clone())
        })
        .map(|alert| UpcomingCalendarAlert {
            alert_id: alert.event.alert_key,
            source_type: alert.event.source_type,
            event_id: alert.event.event_id,
            title: alert.event.title,
            start_at: alert.event.start_at,
            start_at_ms: alert.start_at_ms,
            end_at_ms: alert.end_at_ms,
            fire_at_ms: alert.fire_at_ms,
            is_all_day: alert.event.is_all_day,
            minutes_before: alert.event.minutes_before as u32,
        })
        .collect();
    alerts.sort_by(|a, b| (a.fire_at_ms, &a.alert_id).cmp(&(b.fire_at_ms, &b.alert_id)));
    Ok(CalendarAlertWindow {
        alerts,
        notify_external_events: settings.notify_external_events,
    })
}

const MAX_REMINDER_OVERRIDES: usize = 5;

fn invalid(what: String) -> StorageError {
    StorageError::Invalid { what }
}

/// Validates and parses a calendar event `reminders` JSON string matching
/// desktop's `CalendarEventRemindersSchema`:
/// `{ "useDefault": bool, "overrides": [{ "method": "email" | "popup", "minutes": 0..=40320 }] }`
/// with at most 5 overrides.
pub(crate) fn parse_reminders(raw: Option<String>) -> Result<Value, StorageError> {
    let Some(raw) = raw else {
        return Ok(Value::Null);
    };
    let value: Value = serde_json::from_str(&raw)
        .map_err(|error| invalid(format!("invalid event reminders JSON: {error}")))?;
    let obj = value
        .as_object()
        .ok_or_else(|| invalid("event reminders must be a JSON object".to_owned()))?;
    let use_default = obj
        .get("useDefault")
        .and_then(Value::as_bool)
        .ok_or_else(|| invalid("event reminders requires boolean `useDefault`".to_owned()))?;
    let overrides = obj
        .get("overrides")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid("event reminders requires array `overrides`".to_owned()))?;
    if overrides.len() > MAX_REMINDER_OVERRIDES {
        return Err(invalid(format!(
            "event reminders may have at most {MAX_REMINDER_OVERRIDES} overrides"
        )));
    }
    let mut normalized = Vec::with_capacity(overrides.len());
    for entry in overrides {
        let map = entry
            .as_object()
            .ok_or_else(|| invalid("event reminder override must be an object".to_owned()))?;
        let method = match map.get("method") {
            None => "popup",
            Some(v) => v
                .as_str()
                .filter(|m| matches!(*m, "email" | "popup"))
                .ok_or_else(|| {
                    invalid("event reminder override method must be `email` or `popup`".to_owned())
                })?,
        };
        let minutes = map
            .get("minutes")
            .and_then(Value::as_u64)
            .and_then(|v| i32::try_from(v).ok())
            .filter(|m| *m <= MAX_REMINDER_MINUTES)
            .ok_or_else(|| {
                invalid(format!(
                    "event reminder minutes must be an integer between 0 and {MAX_REMINDER_MINUTES}"
                ))
            })?;
        normalized.push(serde_json::json!({
            "method": method,
            "minutes": minutes,
        }));
    }
    Ok(serde_json::json!({
        "useDefault": use_default,
        "overrides": normalized,
    }))
}
