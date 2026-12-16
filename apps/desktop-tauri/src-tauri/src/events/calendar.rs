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
