//! The macOS Calendar mirror (`eventkit-mirror.ts`) over the core's device-local sources
//! (`VaultCalendar::device_*`, migration 0053). Everything here stays on this device: the account
//! row, the calendar rows and their events never reach `sync_items` or the outbox, so no other
//! device ever receives them (`DEVICE_LOCAL_CALENDAR_PROVIDERS`).

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Duration, NaiveDate, SecondsFormat, Utc};
use memry_core::api::calendar::VaultCalendar;
use memry_core::api::calendar_records::CalendarSourceRecord;
use memry_core::api::errors::StorageError;
use memry_core::domain::calendar_items::device_sources::{DeviceEvent, DeviceSource};
use serde_json::{Map, Value, json};

use super::details;
use super::{AuthorizationStatus, Calendar, Event};

pub const PROVIDER: &str = "apple-eventkit";
/// The one "This Mac" connection; macOS owns the accounts behind it.
pub const ACCOUNT_ID: &str = "this-mac";
pub const ACCOUNT_SOURCE_ID: &str = "apple-eventkit-account:this-mac";
/// The span the Google and ICS mirrors read; EventKit truncates a predicate over four years.
const WINDOW_PAST_DAYS: i64 = 90;
const WINDOW_FUTURE_DAYS: i64 = 365;

/// `appleCalendarSourceId`.
pub fn calendar_source_id(calendar_identifier: &str) -> String {
    format!("{PROVIDER}:{calendar_identifier}")
}

/// `toISOString`.
pub(super) fn iso(at: DateTime<Utc>) -> String {
    at.to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// `eventKitWindow`: `[start, end)` as ISO times.
pub(super) fn window(now: DateTime<Utc>) -> (String, String) {
    (
        iso(now - Duration::days(WINDOW_PAST_DAYS)),
        iso(now + Duration::days(WINDOW_FUTURE_DAYS)),
    )
}

pub(super) fn status_name(status: AuthorizationStatus) -> &'static str {
    match status {
        AuthorizationStatus::NotDetermined => "not_determined",
        AuthorizationStatus::Restricted => "restricted",
        AuthorizationStatus::Denied => "denied",
        AuthorizationStatus::WriteOnly => "write_only",
        AuthorizationStatus::FullAccess => "full_access",
    }
}

/// `permissionErrorCode`: the `lastError` code the settings panel localizes.
pub fn permission_error_code(status: AuthorizationStatus) -> Option<String> {
    (status != AuthorizationStatus::FullAccess)
        .then(|| format!("permission_{}", status_name(status)))
}

fn metadata(json: Option<&str>) -> Map<String, Value> {
    match json.and_then(|m| serde_json::from_str(m).ok()) {
        Some(Value::Object(map)) => map,
        _ => Map::new(),
    }
}

/// `appleAccountPermission`: the last status this device saw.
pub fn account_permission(account: &DeviceSource) -> Option<String> {
    metadata(account.metadata_json.as_deref())
        .get("permission")
        .and_then(Value::as_str)
        .map(str::to_owned)
}

/// The account row a connect creates (`recordAppleAccountState`'s `create`).
pub(super) fn account_seed(now_ms: i64) -> DeviceSource {
    DeviceSource {
        id: ACCOUNT_SOURCE_ID.to_owned(),
        provider: PROVIDER.to_owned(),
        kind: "account".to_owned(),
        account_id: Some(ACCOUNT_ID.to_owned()),
        remote_id: ACCOUNT_ID.to_owned(),
        title: "This Mac".to_owned(),
        timezone: None,
        color: None,
        is_primary: false,
        is_selected: true,
        is_memry_managed: false,
        sync_status: "ok".to_owned(),
        last_synced_at: None,
        last_error: None,
        metadata_json: None,
        archived_at: None,
        created_at: now_ms,
        modified_at: now_ms,
    }
}

/// `directlyConnectedIdentities`: the identities of Google and CalDAV accounts connected here,
/// by provider. A Calendar.app calendar whose `EKSource` title matches one would show every
/// event twice, so it starts hidden.
pub(super) fn directly_connected(sources: &[CalendarSourceRecord]) -> HashMap<String, String> {
    let mut identities = HashMap::new();
    let direct = sources.iter().filter(|s| {
        s.kind == "account"
            && s.archived_at.is_none()
            && ["google", "caldav"].contains(&s.provider.as_str())
    });
    for account in direct {
        let meta = metadata(account.metadata_json.as_deref());
        let text = |key: &str| meta.get(key).and_then(Value::as_str).map(str::to_owned);
        for value in [text("email"), text("username"), Some(account.title.clone())]
            .into_iter()
            .flatten()
        {
            if value.contains('@') {
                identities.insert(value.trim().to_lowercase(), account.provider.clone());
            }
        }
        // Calendar.app names an iCloud account "iCloud", not by its Apple ID.
        let host = text("serverUrl")
            .and_then(|url| url::Url::parse(&url).ok())
            .and_then(|url| url.host_str().map(str::to_lowercase))
            .unwrap_or_default();
        if text("preset").as_deref() == Some("icloud")
            || host == "icloud.com"
            || host.ends_with(".icloud.com")
        {
            identities.insert("icloud".to_owned(), account.provider.clone());
        }
    }
    identities
}

fn calendar_metadata(calendar: &Calendar, connected_via: Option<&str>) -> Value {
    json!({
        "sourceId": calendar.source_id,
        "sourceTitle": calendar.source_title,
        "sourceType": calendar.source_type,
        "calendarType": calendar.r#type,
        "connectedVia": connected_via,
    })
}

/// The source ids a reconcile wrote or removed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Reconciled {
    pub added: Vec<String>,
    pub changed: Vec<String>,
    pub removed: Vec<String>,
}

/// `reconcileAppleCalendars`: this device's calendar rows made equal to what EventKit reports.
/// A new calendar is shown unless its account is connected directly; one gone from Calendar.app
/// loses its row and events; an existing row keeps the user's show/hide choice.
pub(super) fn reconcile(
    calendar: &VaultCalendar,
    calendars: &[Calendar],
    identities: &HashMap<String, String>,
    now_ms: i64,
) -> Result<Reconciled, StorageError> {
    let existing: HashMap<String, DeviceSource> = calendar
        .device_sources(PROVIDER.to_owned())?
        .into_iter()
        .filter(|row| row.kind == "calendar")
        .map(|row| (row.remote_id.clone(), row))
        .collect();
    let mut result = Reconciled::default();
    let mut seen = HashSet::new();
    for item in calendars {
        if !seen.insert(item.id.clone()) {
            continue;
        }
        let previous = existing.get(&item.id);
        // The overlap is decided when a calendar first appears; afterwards the user's choice
        // stands and the label only records why it started off.
        let connected_via = match previous {
            Some(row) => metadata(row.metadata_json.as_deref())
                .get("connectedVia")
                .and_then(Value::as_str)
                .map(str::to_owned),
            None => item
                .source_title
                .as_deref()
                .map(|title| title.trim().to_lowercase())
                .filter(|title| !title.is_empty())
                .and_then(|title| identities.get(&title).cloned()),
        };
        let meta = calendar_metadata(item, connected_via.as_deref());
        if let Some(row) = previous
            && row.title == item.title
            && row.color == item.color
            && row
                .metadata_json
                .as_deref()
                .and_then(|m| serde_json::from_str::<Value>(m).ok())
                == Some(meta.clone())
        {
            continue;
        }
        let id = calendar_source_id(&item.id);
        calendar.device_source_upsert(DeviceSource {
            id: id.clone(),
            provider: PROVIDER.to_owned(),
            kind: "calendar".to_owned(),
            account_id: Some(ACCOUNT_ID.to_owned()),
            remote_id: item.id.clone(),
            title: item.title.clone(),
            timezone: None,
            color: item.color.clone(),
            is_primary: false,
            is_selected: previous.map_or(connected_via.is_none(), |row| row.is_selected),
            is_memry_managed: false,
            sync_status: previous.map_or_else(|| "idle".to_owned(), |row| row.sync_status.clone()),
            last_synced_at: previous.and_then(|row| row.last_synced_at.clone()),
            last_error: previous.and_then(|row| row.last_error.clone()),
            metadata_json: Some(meta.to_string()),
            archived_at: None,
            created_at: previous.map_or(now_ms, |row| row.created_at),
            modified_at: now_ms,
        })?;
        if previous.is_some() {
            result.changed.push(id);
        } else {
            result.added.push(id);
        }
    }
    let stale: Vec<String> = existing
        .values()
        .filter(|row| !seen.contains(&row.remote_id))
        .map(|row| row.id.clone())
        .collect();
    if !stale.is_empty() {
        calendar.device_source_remove(stale.clone())?;
        result.removed = stale;
    }
    Ok(result)
}

/// `isoOrNull`.
fn iso_or_none(value: Option<&str>) -> Option<String> {
    let parsed = DateTime::parse_from_rfc3339(value?).ok()?;
    Some(iso(parsed.with_timezone(&Utc)))
}

/// `dateOnlyToIso`.
fn date_only(date: &str, add_days: i64) -> Option<String> {
    let day = NaiveDate::parse_from_str(date, "%Y-%m-%d").ok()? + Duration::days(add_days);
    Some(iso(day.and_hms_opt(0, 0, 0)?.and_utc()))
}

/// `toEventKitInstance`: one occurrence as a mirror row. An all-day event runs from UTC midnight
/// of its first date to UTC midnight after its last, as every provider stores it; a cancelled one
/// is dropped. The key is `<identity>::<occurrence start>`, the identity being
/// `calendarItemExternalIdentifier` when EventKit has one (stable across re-syncs), else
/// `eventIdentifier`.
pub(super) fn device_event(event: &Event) -> Option<DeviceEvent> {
    if event.status == "canceled" {
        return None;
    }
    let identity = event.external_id.as_ref().or(event.event_id.as_ref())?;
    let (start_at, end_at) = if event.is_all_day {
        (
            event.start_date.as_deref().and_then(|d| date_only(d, 0)),
            event.last_date.as_deref().and_then(|d| date_only(d, 1)),
        )
    } else {
        (
            iso_or_none(event.start.as_deref()),
            iso_or_none(event.end.as_deref()),
        )
    };
    let start_at = start_at?;
    let occurrence = if event.is_all_day {
        start_at.clone()
    } else {
        iso_or_none(event.occurrence_start.as_deref()).unwrap_or_else(|| start_at.clone())
    };
    let mut raw = json!({
        "idKind": if event.external_id.is_some() { "external" } else { "event" },
        "availability": event.availability,
        "isRecurring": event.is_recurring,
    });
    if let Some(url) = &event.url {
        raw["url"] = json!(url);
    }
    // Where ICS keeps it: `calendar_local_events` has no column for it.
    if let Some(at) = iso_or_none(event.last_modified.as_deref()) {
        raw["remoteUpdatedAt"] = json!(at);
    }
    let title = event.title.trim();
    let text = |value: Option<Value>| value.map(|v| v.to_string());
    Some(DeviceEvent {
        remote_event_id: format!("{identity}::{occurrence}"),
        title: if title.is_empty() {
            "Untitled event"
        } else {
            title
        }
        .to_owned(),
        description: event.notes.clone(),
        location: event.location.clone(),
        end_at: end_at.filter(|end| *end > start_at),
        start_at,
        timezone: if event.is_all_day {
            None
        } else {
            event.time_zone.clone()
        },
        is_all_day: event.is_all_day,
        status: if event.status == "tentative" {
            "tentative"
        } else {
            "confirmed"
        }
        .to_owned(),
        recurrence_rule_json: text(details::recurrence(event)),
        attendees_json: text(details::attendees(event)),
        reminders_json: text(details::reminders(event)),
        conference_data_json: text(details::conference(event)),
        raw_payload_json: Some(raw.to_string()),
    })
}

#[cfg(test)]
mod tests;
