//! The calendar's change event (`calendar:changed`).

use serde::{Deserialize, Serialize};

/// `CalendarChangeEntityType`: what kind of record changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum CalendarChangeEntityType {
    CalendarEvent,
    CalendarSource,
    CalendarBinding,
    CalendarExternalEvent,
    Projection,
}

/// A calendar record changed (`calendar:changed`): the calendar views refetch their range.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct CalendarChangedEvent {
    pub entity_type: CalendarChangeEntityType,
    pub id: String,
}

/// A calendar provider refused a write for good (`calendar:write-failed`, #7367), such as one to a
/// calendar the account can only read: the renderer tells the user, with `message` in the app's
/// locale.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct CalendarWriteFailedEvent {
    pub source_type: String,
    pub source_id: String,
    pub message: String,
}

/// One due or repeated calendar event alert sent to the renderer.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventAlertView {
    pub alert_key: String,
    pub source_type: String,
    pub event_id: String,
    pub title: String,
    pub start_at: String,
    pub end_at: Option<String>,
    pub is_all_day: bool,
    pub location: Option<String>,
    pub minutes_before: i32,
    pub is_repeat: bool,
}

/// One scheduler tick produced due or repeated calendar event alerts.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventAlertDueEvent {
    pub alerts: Vec<CalendarEventAlertView>,
}

/// The user clicked a calendar event alert desktop notification.
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type, tauri_specta::Event)]
#[serde(rename_all = "camelCase")]
pub struct CalendarEventAlertClickedEvent {
    pub alert_key: String,
    pub source_type: String,
    pub event_id: String,
    pub start_at: String,
}
