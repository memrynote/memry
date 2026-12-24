//! Calendar event alert engine: evaluates native Memry events (including
//! recurring series) and, when opted in, mirrored external events to fire OS
//! and in-app alerts before event start.
//!
//! Device-local tracking lives in `calendar_event_alerts` (data migration 0055).
//! Calendar event alerts NEVER create Inbox items.

use std::collections::{BTreeSet, HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension as _, params, params_from_iter};
use serde_json::Value;

use crate::api::calendar_records::CalendarZone;
use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::repositories::instants;

use super::device_sources::ALL_SOURCES;
use super::event_series::{self, IS_SERIES_SQL, Series, SeriesClock, ZoneBook};
use super::projection::{iso, local_all_day_span};
use super::zone::LocalZone;

/// Maximum minutes-before accepted for a calendar event reminder (28 days).
pub const MAX_REMINDER_MINUTES: i32 = 40_320;
/// Safety cap on repeating an unacknowledged calendar alert (24 hours).
pub const REPEAT_MAX_AGE_MS: i64 = 86_400_000;
const DAY_MS: i64 = 86_400_000;
const DEFAULT_TIMED_DURATION_MS: i64 = 3_600_000;

/// One due or repeated calendar event alert ready to show the user.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CalendarEventAlert {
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

/// Evaluation inputs for [`process_due_alerts`].
pub struct AlertEvalOptions<'a> {
    pub now_ms: i64,
    pub default_event_reminder_minutes: Option<i32>,
    pub notify_external_events: bool,
    pub repeat_interval_ms: Option<i64>,
    pub zone: &'a dyn LocalZone,
    pub local_timezone: &'a str,
    pub named_zones: &'a HashMap<String, CalendarZone>,
}

struct EventCandidate {
    source_type: &'static str,
    event_id: String,
    title: String,
    location: Option<String>,
    start_at: String,
    end_at: Option<String>,
    is_all_day: bool,
    timezone: String,
    reminders_json: String,
    recurrence_rule: Option<String>,
    recurrence_exceptions: Option<String>,
}

/// Evaluates all active calendar events with reminders and returns every alert
/// that should notify now (first fire, snooze resurface, or repeat).
///
/// Updates `calendar_event_alerts` in place. Never creates Inbox items.
pub fn process_due_alerts(
    conn: &Connection,
    options: &AlertEvalOptions<'_>,
) -> Result<Vec<CalendarEventAlert>, StorageError> {
    let mut alerts = Vec::new();
    for alert in alert_occurrences(conn, options, options.now_ms)? {
        if alert.fire_at_ms > options.now_ms {
            continue;
        }
        let mut event = alert.event;
        if let Some(is_repeat) = should_notify_and_record(
            conn,
            &event.alert_key,
            &event.event_id,
            &event.source_type,
            options.now_ms,
            options.repeat_interval_ms,
        )? {
            event.is_repeat = is_repeat;
            alerts.push(event);
        }
    }

    alerts.sort_by(|a, b| {
        (a.start_at.as_str(), a.minutes_before, a.alert_key.as_str()).cmp(&(
            b.start_at.as_str(),
            b.minutes_before,
            b.alert_key.as_str(),
        ))
    });
    Ok(alerts)
}

/// Marks an alert dismissed so it will not repeat or resurface.
pub fn dismiss_alert(conn: &Connection, alert_key: &str, now_ms: i64) -> Result<(), StorageError> {
    conn.execute(
        "UPDATE calendar_event_alerts
            SET dismissed_at_ms = ?1, snoozed_until_ms = NULL
          WHERE alert_key = ?2",
        params![now_ms, alert_key],
    )
    .map_err(failed)?;
    Ok(())
}

/// Snoozes an alert until `snooze_until_ms`.
pub fn snooze_alert(
    conn: &Connection,
    alert_key: &str,
    snooze_until_ms: i64,
) -> Result<(), StorageError> {
    conn.execute(
        "UPDATE calendar_event_alerts
            SET snoozed_until_ms = ?1, dismissed_at_ms = NULL
          WHERE alert_key = ?2",
        params![snooze_until_ms, alert_key],
    )
    .map_err(failed)?;
    Ok(())
}

/// Clears all alert tracking rows for `event_id` (when an event's start time,
/// reminders, or recurrence changes, or when the event is deleted).
pub fn clear_event_alerts(conn: &Connection, event_id: &str) -> Result<(), StorageError> {
    conn.execute(
        "DELETE FROM calendar_event_alerts WHERE event_id = ?1",
        [event_id],
    )
    .map_err(failed)?;
    Ok(())
}

/// Clears tracked alerts for `event_id` when any timing or reminder field changed.
pub(super) fn clear_if_timing_changed(
    conn: &Connection,
    event_id: &str,
    changed: &[&str],
) -> Result<(), StorageError> {
    if changed.iter().any(|field| {
        matches!(
            *field,
            "startAt"
                | "endAt"
                | "isAllDay"
                | "recurrenceRule"
                | "recurrenceExceptions"
                | "reminders"
        )
    }) {
        clear_event_alerts(conn, event_id)?;
    }
    Ok(())
}

/// Extracts unique popup reminder offsets (minutes before start) from an event's
/// stored `reminders` JSON, falling back to `default_minutes` when
/// `useDefault == true` and `overrides` is empty.
pub(crate) fn popup_minutes(reminders_json: &str, default_minutes: Option<i32>) -> Vec<i32> {
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(reminders_json) else {
        return Vec::new();
    };
    let use_default = obj
        .get("useDefault")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let mut mins = BTreeSet::new();
    let mut override_count = 0usize;
    if let Some(Value::Array(overrides)) = obj.get("overrides") {
        override_count = overrides.len();
        for entry in overrides {
            let method = entry.get("method").and_then(Value::as_str);
            let minutes = entry
                .get("minutes")
                .and_then(Value::as_i64)
                .and_then(|m| i32::try_from(m).ok());
            if method == Some("popup")
                && let Some(m) = minutes
                && (0..=MAX_REMINDER_MINUTES).contains(&m)
            {
                mins.insert(m);
            }
        }
    }
    if override_count == 0
        && use_default
        && let Some(m) = default_minutes
        && (0..=MAX_REMINDER_MINUTES).contains(&m)
    {
        mins.insert(m);
    }
    mins.into_iter().collect()
}

pub(crate) struct AlertOccurrence {
    pub event: CalendarEventAlert,
    pub start_at_ms: i64,
    pub end_at_ms: i64,
    pub fire_at_ms: i64,
}

pub(crate) fn alert_occurrences(
    conn: &Connection,
    options: &AlertEvalOptions<'_>,
    through_ms: i64,
) -> Result<Vec<AlertOccurrence>, StorageError> {
    let mut candidates = load_native_events(conn)?;
    let series_ids: Vec<String> = candidates
        .iter()
        .filter(|event| event.recurrence_rule.is_some())
        .map(|event| event.event_id.clone())
        .collect();
    let overrides = overridden_starts(conn, &series_ids)?;
    if options.notify_external_events {
        candidates.extend(load_external_events(conn, options.local_timezone)?);
    }
    let book = ZoneBook {
        named: options.named_zones,
        device: options.zone,
        device_name: options.local_timezone,
    };
    let empty = HashMap::new();
    let mut occurrences = Vec::new();
    for candidate in &candidates {
        let starts = if candidate.source_type == "event" {
            &overrides
        } else {
            &empty
        };
        collect_occurrences(
            candidate,
            &book,
            starts,
            options,
            through_ms,
            &mut occurrences,
        );
    }
    Ok(occurrences)
}

fn collect_occurrences(
    candidate: &EventCandidate,
    book: &ZoneBook<'_>,
    overrides: &HashMap<String, Vec<String>>,
    options: &AlertEvalOptions<'_>,
    through_ms: i64,
    out: &mut Vec<AlertOccurrence>,
) {
    let offsets = popup_minutes(
        &candidate.reminders_json,
        options.default_event_reminder_minutes,
    );
    let Some(&max_minutes) = offsets.last() else {
        return;
    };
    let occurrences = expand_occurrences(
        candidate,
        book,
        overrides,
        options.now_ms,
        through_ms,
        max_minutes,
    );
    for (occ_start, occ_end) in occurrences {
        let (eff_start, eff_end) = if candidate.is_all_day {
            local_all_day_span(options.zone, occ_start, occ_end)
        } else {
            (occ_start, occ_end)
        };
        let Some(start_ms) = instants::to_epoch_ms(&eff_start) else {
            continue;
        };
        let end_ms = eff_end
            .as_deref()
            .and_then(instants::to_epoch_ms)
            .filter(|&e| e > start_ms)
            .unwrap_or_else(|| {
                if candidate.is_all_day {
                    start_ms + DAY_MS
                } else {
                    start_ms + DEFAULT_TIMED_DURATION_MS
                }
            });
        if options.now_ms >= end_ms {
            continue;
        }
        for &minutes_before in &offsets {
            let fire_at_ms = start_ms.saturating_sub(i64::from(minutes_before) * 60_000);
            if fire_at_ms > through_ms {
                continue;
            }
            out.push(AlertOccurrence {
                start_at_ms: start_ms,
                end_at_ms: end_ms,
                fire_at_ms,
                event: CalendarEventAlert {
                    alert_key: format!(
                        "{}:{}:{start_ms}:{minutes_before}",
                        candidate.source_type, candidate.event_id
                    ),
                    source_type: candidate.source_type.to_owned(),
                    event_id: candidate.event_id.clone(),
                    title: candidate.title.clone(),
                    start_at: eff_start.clone(),
                    end_at: eff_end.clone(),
                    is_all_day: candidate.is_all_day,
                    location: candidate.location.clone(),
                    minutes_before,
                    is_repeat: false,
                },
            });
        }
    }
}

/// Evaluates `calendar_event_alerts` state for one `alert_key`. Returns
/// `Some(is_repeat)` and persists the updated state if the alert should fire.
fn should_notify_and_record(
    conn: &Connection,
    alert_key: &str,
    event_id: &str,
    source_type: &str,
    now_ms: i64,
    repeat_interval_ms: Option<i64>,
) -> Result<Option<bool>, StorageError> {
    let existing: Option<(i64, i64, Option<i64>, Option<i64>)> = conn
        .query_row(
            "SELECT first_fired_at_ms, last_notified_at_ms, snoozed_until_ms, dismissed_at_ms
               FROM calendar_event_alerts WHERE alert_key = ?1",
            [alert_key],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .optional()
        .map_err(failed)?;

    match existing {
        None => {
            conn.execute(
                "INSERT INTO calendar_event_alerts
                   (alert_key, event_id, source_type, first_fired_at_ms, last_notified_at_ms,
                    snoozed_until_ms, dismissed_at_ms)
                 VALUES (?1, ?2, ?3, ?4, ?4, NULL, NULL)",
                params![alert_key, event_id, source_type, now_ms],
            )
            .map_err(failed)?;
            Ok(Some(false))
        }
        Some((_, _, _, Some(_))) => Ok(None),
        Some((_, _, Some(snoozed_until), None)) => {
            if now_ms < snoozed_until {
                return Ok(None);
            }
            conn.execute(
                "UPDATE calendar_event_alerts
                    SET snoozed_until_ms = NULL, last_notified_at_ms = ?1
                  WHERE alert_key = ?2",
                params![now_ms, alert_key],
            )
            .map_err(failed)?;
            Ok(Some(false))
        }
        Some((first_fired_at, last_notified_at, None, None)) => {
            let Some(interval_ms) = repeat_interval_ms.filter(|&ms| ms > 0) else {
                return Ok(None);
            };
            let age = now_ms.saturating_sub(first_fired_at);
            if !(0..REPEAT_MAX_AGE_MS).contains(&age) {
                return Ok(None);
            }
            if now_ms.saturating_sub(last_notified_at) < interval_ms {
                return Ok(None);
            }
            conn.execute(
                "UPDATE calendar_event_alerts
                    SET last_notified_at_ms = ?1
                  WHERE alert_key = ?2",
                params![now_ms, alert_key],
            )
            .map_err(failed)?;
            Ok(Some(true))
        }
    }
}

fn expand_occurrences(
    candidate: &EventCandidate,
    book: &ZoneBook<'_>,
    overrides: &HashMap<String, Vec<String>>,
    now_ms: i64,
    through_ms: i64,
    max_minutes: i32,
) -> Vec<(String, Option<String>)> {
    let rule_val: Option<Value> = candidate
        .recurrence_rule
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok());
    let Some(rrule) = rule_val.as_ref().and_then(event_series::rule_text) else {
        return vec![(candidate.start_at.clone(), candidate.end_at.clone())];
    };
    let series_zones = book.series(&candidate.timezone);
    let clock = SeriesClock::new(series_zones, candidate.is_all_day);
    let exceptions: Vec<String> = candidate
        .recurrence_exceptions
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default();
    let mut skip: HashSet<i64> =
        event_series::walls_of(&clock, exceptions.iter().map(String::as_str));
    if let Some(starts) = overrides.get(&candidate.event_id) {
        skip.extend(event_series::walls_of(
            &clock,
            starts.iter().map(String::as_str),
        ));
    }
    let pad = if candidate.is_all_day { DAY_MS } else { 0 };
    let from = now_ms.saturating_sub(DAY_MS + pad);
    let to = through_ms.saturating_add(i64::from(max_minutes) * 60_000 + DAY_MS + pad);
    let series = Series {
        start_at: &candidate.start_at,
        end_at: candidate.end_at.as_deref(),
        is_all_day: candidate.is_all_day,
        rrule,
    };
    let Some(expansion) = event_series::expand(&series, series_zones, &skip, from, to) else {
        return vec![(candidate.start_at.clone(), candidate.end_at.clone())];
    };
    expansion
        .occurrences
        .into_iter()
        .map(|occ| (iso(occ.start_ms), occ.end_ms.map(iso)))
        .collect()
}

fn load_native_events(conn: &Connection) -> Result<Vec<EventCandidate>, StorageError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT id, title, location, start_at, end_at, is_all_day, timezone,
                    reminders,
                    CASE WHEN {IS_SERIES_SQL} THEN recurrence_rule ELSE NULL END,
                    recurrence_exceptions
               FROM calendar_events
              WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL
              ORDER BY start_at, id"
        ))
        .map_err(failed)?;
    stmt.query_map([], |row| {
        Ok(EventCandidate {
            source_type: "event",
            event_id: row.get(0)?,
            title: row.get(1)?,
            location: row.get(2)?,
            start_at: row.get(3)?,
            end_at: row.get(4)?,
            is_all_day: row.get::<_, i64>(5)? != 0,
            timezone: row.get(6)?,
            reminders_json: row.get(7)?,
            recurrence_rule: row.get(8)?,
            recurrence_exceptions: row.get(9)?,
        })
    })
    .map_err(failed)?
    .collect::<Result<_, _>>()
    .map_err(failed)
}

fn load_external_events(
    conn: &Connection,
    local_timezone: &str,
) -> Result<Vec<EventCandidate>, StorageError> {
    let mut out = Vec::new();
    for (table, synced) in [
        ("calendar_external_events", true),
        ("calendar_local_events", false),
    ] {
        let sources = if synced {
            "calendar_sources"
        } else {
            ALL_SOURCES
        };
        let live = if synced {
            "e.deleted_at IS NULL AND e.archived_at IS NULL AND"
        } else {
            ""
        };
        let sql = format!(
            "SELECT e.id, e.title, e.location, e.start_at, e.end_at, e.is_all_day,
                    COALESCE(e.timezone, s.timezone, ?1), e.reminders
               FROM {table} e
               JOIN {sources} s ON s.id = e.source_id
              WHERE {live} s.deleted_at IS NULL AND s.archived_at IS NULL
                AND s.is_selected = 1
                AND e.status != 'cancelled'
                AND e.reminders IS NOT NULL
              ORDER BY e.start_at, e.id"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map([local_timezone], |row| {
                Ok(EventCandidate {
                    source_type: "external_event",
                    event_id: row.get(0)?,
                    title: row.get(1)?,
                    location: row.get(2)?,
                    start_at: row.get(3)?,
                    end_at: row.get(4)?,
                    is_all_day: row.get::<_, i64>(5)? != 0,
                    timezone: row.get(6)?,
                    reminders_json: row.get(7)?,
                    recurrence_rule: None,
                    recurrence_exceptions: None,
                })
            })
            .map_err(failed)?;
        for row in rows {
            out.push(row.map_err(failed)?);
        }
    }
    Ok(out)
}

fn overridden_starts(
    conn: &Connection,
    series_ids: &[String],
) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    if series_ids.is_empty() {
        return Ok(out);
    }
    let placeholders = vec!["?"; series_ids.len()].join(",");
    let mut stmt = conn
        .prepare(&format!(
            "SELECT parent_event_id, original_start_time FROM calendar_events
              WHERE deleted_at IS NULL AND original_start_time IS NOT NULL
                AND parent_event_id IN ({placeholders})"
        ))
        .map_err(failed)?;
    let rows = stmt
        .query_map(params_from_iter(series_ids.iter()), |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?;
    for row in rows {
        let (parent, start) = row.map_err(failed)?;
        out.entry(parent).or_default().push(start);
    }
    Ok(out)
}
