//! The helper's wire shapes (`eventkit-types.ts`) and their parsing, as `eventkit-bridge.ts`
//! reads them: an unknown status reads as denied, a calendar without an id or an event without a
//! calendar id is dropped, and missing fields take Electron's defaults.

use serde::Serialize;
use serde_json::Value;

/// `EKAuthorizationStatus` for events. `write_only` (macOS 14+) cannot read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
// Electron's name in the generated bindings.
#[serde(rename = "EventKitAuthorizationStatus", rename_all = "snake_case")]
pub enum AuthorizationStatus {
    NotDetermined,
    Restricted,
    Denied,
    WriteOnly,
    FullAccess,
}

impl AuthorizationStatus {
    /// `toStatus`: an answer the bridge does not know reads as denied.
    pub(super) fn parse(value: &Value) -> Self {
        match value.as_str() {
            Some("not_determined") => Self::NotDetermined,
            Some("restricted") => Self::Restricted,
            Some("write_only") => Self::WriteOnly,
            Some("full_access") => Self::FullAccess,
            _ => Self::Denied,
        }
    }
}

/// An `EKCalendar`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub id: String,
    pub title: String,
    /// `#rrggbb` in sRGB.
    pub color: Option<String>,
    /// `local`, `caldav`, `exchange`, `subscription`, `birthday`.
    pub r#type: String,
    pub allows_modifications: bool,
    pub source_id: Option<String>,
    pub source_title: Option<String>,
    pub source_type: Option<String>,
}

/// An `EKParticipant`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Participant {
    pub name: Option<String>,
    pub email: Option<String>,
    pub status: String,
    pub role: String,
    pub r#type: String,
    pub is_current_user: bool,
}

/// One occurrence of an `EKEvent`.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Event {
    pub calendar_id: String,
    pub event_id: Option<String>,
    pub external_id: Option<String>,
    pub title: String,
    pub location: Option<String>,
    pub notes: Option<String>,
    pub url: Option<String>,
    pub is_all_day: bool,
    pub start: Option<String>,
    pub end: Option<String>,
    pub time_zone: Option<String>,
    pub start_date: Option<String>,
    pub last_date: Option<String>,
    /// `none`, `confirmed`, `tentative`, `canceled`.
    pub status: String,
    pub availability: String,
    pub is_recurring: bool,
    pub last_modified: Option<String>,
    pub occurrence_start: Option<String>,
    pub attendees: Vec<Participant>,
    pub organizer: Option<Participant>,
    pub alarm_minutes: Vec<f64>,
    pub recurrence_rule: Option<String>,
}

pub(super) fn records(value: &Value) -> impl Iterator<Item = &Value> {
    value
        .as_array()
        .into_iter()
        .flatten()
        .filter(|item| item.is_object())
}

fn text(raw: &Value, key: &str) -> Option<String> {
    raw.get(key)
        .and_then(Value::as_str)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
}

fn flag(raw: &Value, key: &str) -> bool {
    raw.get(key).and_then(Value::as_bool) == Some(true)
}

pub(super) fn calendar(raw: &Value) -> Option<Calendar> {
    let id = text(raw, "id")?;
    Some(Calendar {
        title: text(raw, "title").unwrap_or_else(|| id.clone()),
        color: text(raw, "color"),
        r#type: text(raw, "type").unwrap_or_else(|| "unknown".to_owned()),
        allows_modifications: flag(raw, "allowsModifications"),
        source_id: text(raw, "sourceId"),
        source_title: text(raw, "sourceTitle"),
        source_type: text(raw, "sourceType"),
        id,
    })
}

fn participant(raw: &Value) -> Participant {
    Participant {
        name: text(raw, "name"),
        email: text(raw, "email"),
        status: text(raw, "status").unwrap_or_else(|| "pending".to_owned()),
        role: text(raw, "role").unwrap_or_else(|| "unknown".to_owned()),
        r#type: text(raw, "type").unwrap_or_else(|| "unknown".to_owned()),
        is_current_user: flag(raw, "isCurrentUser"),
    }
}

pub(super) fn event(raw: &Value) -> Option<Event> {
    const STATUSES: [&str; 4] = ["none", "confirmed", "tentative", "canceled"];
    let status = raw
        .get("status")
        .and_then(Value::as_str)
        .filter(|status| STATUSES.contains(status))
        .unwrap_or("none");
    Some(Event {
        calendar_id: text(raw, "calendarId")?,
        event_id: text(raw, "eventId"),
        external_id: text(raw, "externalId"),
        title: raw
            .get("title")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
        location: text(raw, "location"),
        notes: text(raw, "notes"),
        url: text(raw, "url"),
        is_all_day: flag(raw, "isAllDay"),
        start: text(raw, "start"),
        end: text(raw, "end"),
        time_zone: text(raw, "timeZone"),
        start_date: text(raw, "startDate"),
        last_date: text(raw, "lastDate"),
        status: status.to_owned(),
        availability: text(raw, "availability").unwrap_or_else(|| "not_supported".to_owned()),
        is_recurring: flag(raw, "isRecurring"),
        last_modified: text(raw, "lastModified"),
        occurrence_start: text(raw, "occurrenceStart"),
        attendees: records(raw.get("attendees").unwrap_or(&Value::Null))
            .map(participant)
            .collect(),
        organizer: raw
            .get("organizer")
            .filter(|organizer| organizer.is_object())
            .map(participant),
        alarm_minutes: raw
            .get("alarmMinutes")
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .filter_map(Value::as_f64)
            .collect(),
        recurrence_rule: text(raw, "recurrenceRule"),
    })
}
