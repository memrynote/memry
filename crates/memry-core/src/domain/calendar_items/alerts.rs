//! Calendar event reminders validation and upcoming alert computation.
//!
//! Computes upcoming popup alert instances over `[now_ms, now_ms + horizon_ms]`
//! for native `calendar_events` (single and recurring) and, when
//! `calendar.notifyExternalEvents` is enabled, mirrored external calendar events
//! (`calendar_external_events` and `calendar_local_events`).

use std::collections::{BTreeSet, HashMap, HashSet};

use rusqlite::Connection;
use serde_json::Value;

use crate::api::calendar_records::UpcomingCalendarAlert;
use crate::api::errors::StorageError;
use crate::api::notification_settings::{MAX_EVENT_REMINDER_MINUTES, calendar_notifications_from};
use crate::domain::calendar::CivilDate;
use crate::domain::notes::failed;
use crate::domain::settings;
use crate::storage::repositories::instants;

use super::ical::rrule::{Occurrences, Until, parse_rule};
use super::projection::{iso, local_day_of};
use super::zone::{LocalZone, local_to_utc};

const MAX_REMINDER_OVERRIDES: usize = 5;
const DAY_MS: i64 = 24 * 60 * 60 * 1_000;
const DEFAULT_TIMED_DURATION_MS: i64 = 15 * 60_000;
const MAX_RECURRENCE_STEPS: usize = 50_000;
const MAX_OCCURRENCES: usize = 5_000;

fn invalid(what: String) -> StorageError {
    StorageError::Invalid { what }
}

/// Validates and parses a calendar event `reminders` JSON string matching
/// desktop's `CalendarEventRemindersSchema`:
/// `{ "useDefault": bool, "overrides": [{ "method": "email" | "popup", "minutes": 0..=40320 }] }`
/// with at most 5 overrides.
pub fn parse_reminders_json(raw: &str) -> Result<Value, StorageError> {
    let value: Value = serde_json::from_str(raw)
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
            .and_then(|v| u32::try_from(v).ok())
            .filter(|m| *m <= MAX_EVENT_REMINDER_MINUTES)
            .ok_or_else(|| {
                invalid(format!(
                    "event reminder minutes must be an integer between 0 and {MAX_EVENT_REMINDER_MINUTES}"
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

/// Resolves effective popup reminder lead times (in minutes, sorted unique)
/// for an event's stored `reminders` JSON and the synced default lead time.
pub fn resolve_effective_popup_minutes(
    reminders_json: Option<&str>,
    default_event_reminder_minutes: Option<u32>,
) -> Vec<u32> {
    let Some(raw) = reminders_json else {
        return Vec::new();
    };
    let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(raw) else {
        return Vec::new();
    };
    let use_default = obj
        .get("useDefault")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let overrides = obj
        .get("overrides")
        .and_then(Value::as_array)
        .map(Vec::as_slice)
        .unwrap_or(&[]);
    if use_default && overrides.is_empty() {
        return default_event_reminder_minutes.into_iter().collect();
    }
    let mut seen = BTreeSet::new();
    for entry in overrides {
        let Some(map) = entry.as_object() else {
            continue;
        };
        let method = map.get("method").and_then(Value::as_str).unwrap_or("popup");
        if method != "popup" {
            continue;
        }
        if let Some(minutes) = map
            .get("minutes")
            .and_then(Value::as_u64)
            .and_then(|v| u32::try_from(v).ok())
            .filter(|m| *m <= MAX_EVENT_REMINDER_MINUTES)
        {
            seen.insert(minutes);
        }
    }
    seen.into_iter().collect()
}

struct EventRow {
    id: String,
    title: String,
    start_at: String,
    end_at: Option<String>,
    is_all_day: bool,
    recurrence_rule: Option<String>,
    recurrence_exceptions: Option<String>,
    reminders: Option<String>,
}

struct OccurrenceBounds {
    start_at: String,
    start_at_ms: i64,
    end_at_ms: i64,
}

fn series_rrule(recurrence_rule_json: Option<&str>) -> Option<String> {
    let raw = recurrence_rule_json?;
    let Value::Object(obj) = serde_json::from_str::<Value>(raw).ok()? else {
        return None;
    };
    let body = obj
        .get("rrule")
        .and_then(Value::as_str)?
        .trim()
        .strip_prefix("RRULE:")
        .or_else(|| obj.get("rrule").and_then(Value::as_str).map(str::trim))?
        .trim();
    (!body.is_empty()).then(|| body.to_owned())
}

fn occurrence_key(is_all_day: bool, zone: &dyn LocalZone, raw: &str) -> Option<String> {
    if is_all_day {
        Some(local_day_of(zone, raw)?.key())
    } else {
        Some(instants::to_epoch_ms(raw)?.to_string())
    }
}

fn wall_to_utc_ms(zone: &dyn LocalZone, wall_sec: i64) -> i64 {
    let date = CivilDate::from_days_since_epoch(wall_sec.div_euclid(86_400));
    let rest = wall_sec.rem_euclid(86_400);
    let hour = u32::try_from(rest / 3_600).unwrap_or(0);
    let minute = u32::try_from(rest % 3_600 / 60).unwrap_or(0);
    local_to_utc(zone, date, hour, minute) + (rest % 60) * 1_000
}

fn parse_until(is_all_day: bool, raw: &str) -> Option<Until> {
    let trimmed = raw.trim();
    if let Some(date) = CivilDate::parse_key(trimmed) {
        return Some(Until::Date(date));
    }
    if let Some(ms) = instants::to_epoch_ms(trimmed) {
        return Some(if is_all_day {
            Until::Date(CivilDate::from_days_since_epoch(ms.div_euclid(DAY_MS)))
        } else {
            Until::Instant(ms.div_euclid(1_000))
        });
    }
    let date = CivilDate::new(
        trimmed.get(..4)?.parse().ok()?,
        trimmed.get(4..6)?.parse().ok()?,
        trimmed.get(6..8)?.parse().ok()?,
    )?;
    if trimmed.len() <= 8 || is_all_day {
        return Some(Until::Date(date));
    }
    let clock = trimmed.get(9..15)?;
    let seconds = date.days_since_epoch() * 86_400
        + clock.get(..2)?.parse::<i64>().ok()? * 3_600
        + clock.get(2..4)?.parse::<i64>().ok()? * 60
        + clock.get(4..6)?.parse::<i64>().ok()?;
    Some(if trimmed.ends_with(['Z', 'z']) {
        Until::Instant(seconds)
    } else {
        Until::Wall(seconds)
    })
}

fn single_bounds(
    zone: &dyn LocalZone,
    start_at: &str,
    end_at: Option<&str>,
    is_all_day: bool,
) -> Option<OccurrenceBounds> {
    if is_all_day {
        let start_date = local_day_of(zone, start_at)?;
        let start_ms = local_to_utc(zone, start_date, 0, 0);
        let end_date = end_at
            .and_then(|e| local_day_of(zone, e))
            .filter(|d| d.days_since_epoch() > start_date.days_since_epoch())
            .unwrap_or_else(|| start_date.add_days(1));
        let end_ms = local_to_utc(zone, end_date, 0, 0).max(start_ms + DAY_MS);
        return Some(OccurrenceBounds {
            start_at: iso(start_ms),
            start_at_ms: start_ms,
            end_at_ms: end_ms,
        });
    }
    let start_ms = instants::to_epoch_ms(start_at)?;
    let parsed_end = end_at.and_then(instants::to_epoch_ms);
    let end_ms = parsed_end
        .filter(|e| *e > start_ms)
        .unwrap_or(start_ms + DEFAULT_TIMED_DURATION_MS);
    Some(OccurrenceBounds {
        start_at: iso(start_ms),
        start_at_ms: start_ms,
        end_at_ms: end_ms,
    })
}

fn expand_event_occurrences(
    row: &EventRow,
    zone: &dyn LocalZone,
    window_start_ms: i64,
    window_end_ms: i64,
    overridden: &HashSet<String>,
) -> Vec<OccurrenceBounds> {
    let Some(rrule_body) = series_rrule(row.recurrence_rule.as_deref()) else {
        return single_bounds(zone, &row.start_at, row.end_at.as_deref(), row.is_all_day)
            .into_iter()
            .collect();
    };
    let Some(rule) = parse_rule(&rrule_body, |raw| parse_until(row.is_all_day, raw)) else {
        return single_bounds(zone, &row.start_at, row.end_at.as_deref(), row.is_all_day)
            .into_iter()
            .collect();
    };
    let mut excluded = overridden.clone();
    if let Some(raw) = row.recurrence_exceptions.as_deref()
        && let Ok(Value::Array(items)) = serde_json::from_str::<Value>(raw)
    {
        for item in items {
            if let Some(s) = item.as_str()
                && let Some(key) = occurrence_key(row.is_all_day, zone, s)
            {
                excluded.insert(key);
            }
        }
    }
    let Some(base) = single_bounds(zone, &row.start_at, row.end_at.as_deref(), row.is_all_day)
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    if row.is_all_day {
        let Some(start_date) = local_day_of(zone, &row.start_at) else {
            return out;
        };
        let end_date = row
            .end_at
            .as_deref()
            .and_then(|e| local_day_of(zone, e))
            .filter(|d| d.days_since_epoch() > start_date.days_since_epoch())
            .unwrap_or_else(|| start_date.add_days(1));
        let span_days = (end_date.days_since_epoch() - start_date.days_since_epoch()).max(1);
        let start_wall = start_date.days_since_epoch() * 86_400;
        let to_utc_sec = |wall: i64| {
            let date = CivilDate::from_days_since_epoch(wall.div_euclid(86_400));
            local_to_utc(zone, date, 0, 0).div_euclid(1_000)
        };
        for wall in Occurrences::new(&rule, start_wall, &to_utc_sec).take(MAX_RECURRENCE_STEPS) {
            let occ_date = CivilDate::from_days_since_epoch(wall.div_euclid(86_400));
            let occ_start_ms = local_to_utc(zone, occ_date, 0, 0);
            if occ_start_ms > window_end_ms {
                break;
            }
            let occ_end_ms =
                local_to_utc(zone, occ_date.add_days(span_days), 0, 0).max(occ_start_ms + DAY_MS);
            if occ_end_ms < window_start_ms {
                continue;
            }
            if excluded.contains(&occ_date.key()) {
                continue;
            }
            out.push(OccurrenceBounds {
                start_at: iso(occ_start_ms),
                start_at_ms: occ_start_ms,
                end_at_ms: occ_end_ms,
            });
            if out.len() >= MAX_OCCURRENCES {
                break;
            }
        }
    } else {
        let duration_ms = (base.end_at_ms - base.start_at_ms).max(DEFAULT_TIMED_DURATION_MS);
        let start_wall = (base.start_at_ms + zone.offset_ms(base.start_at_ms)).div_euclid(1_000);
        let to_utc_sec = |wall: i64| wall_to_utc_ms(zone, wall).div_euclid(1_000);
        for wall in Occurrences::new(&rule, start_wall, &to_utc_sec).take(MAX_RECURRENCE_STEPS) {
            let occ_start_ms = wall_to_utc_ms(zone, wall);
            if occ_start_ms > window_end_ms {
                break;
            }
            let occ_end_ms = occ_start_ms + duration_ms;
            if occ_end_ms < window_start_ms {
                continue;
            }
            if excluded.contains(&occ_start_ms.to_string()) {
                continue;
            }
            out.push(OccurrenceBounds {
                start_at: iso(occ_start_ms),
                start_at_ms: occ_start_ms,
                end_at_ms: occ_end_ms,
            });
            if out.len() >= MAX_OCCURRENCES {
                break;
            }
        }
    }
    out
}

fn load_native_overrides(
    conn: &Connection,
    zone: &dyn LocalZone,
) -> Result<HashMap<String, HashSet<String>>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT parent_event_id, original_start_time, is_all_day
               FROM calendar_events
              WHERE deleted_at IS NULL AND archived_at IS NULL
                AND parent_event_id IS NOT NULL AND original_start_time IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, i64>(2)? != 0,
            ))
        })
        .map_err(failed)?;
    let mut map: HashMap<String, HashSet<String>> = HashMap::new();
    for row in rows {
        let (parent_id, orig, is_all_day) = row.map_err(failed)?;
        if let Some(key) = occurrence_key(is_all_day, zone, &orig) {
            map.entry(parent_id).or_default().insert(key);
        }
    }
    Ok(map)
}

fn load_native_events(conn: &Connection) -> Result<Vec<EventRow>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, title, start_at, end_at, is_all_day, recurrence_rule,
                    recurrence_exceptions, reminders
               FROM calendar_events
              WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(EventRow {
                id: row.get(0)?,
                title: row.get(1)?,
                start_at: row.get(2)?,
                end_at: row.get(3)?,
                is_all_day: row.get::<_, i64>(4)? != 0,
                recurrence_rule: row.get(5)?,
                recurrence_exceptions: row.get(6)?,
                reminders: row.get(7)?,
            })
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(rows)
}

fn load_external_events(conn: &Connection) -> Result<Vec<EventRow>, StorageError> {
    let mut out = Vec::new();
    for table in ["calendar_external_events", "calendar_local_events"] {
        let live = if table == "calendar_external_events" {
            "e.deleted_at IS NULL AND e.archived_at IS NULL AND"
        } else {
            ""
        };
        let sql = format!(
            "SELECT e.id, e.title, e.start_at, e.end_at, e.is_all_day, e.reminders
               FROM {table} e
               JOIN calendar_sources s ON s.id = e.source_id
              WHERE {live} s.deleted_at IS NULL AND s.archived_at IS NULL
                AND s.is_selected = 1
                AND e.status != 'cancelled'
                AND e.reminders IS NOT NULL"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map([], |row| {
                Ok(EventRow {
                    id: row.get(0)?,
                    title: row.get(1)?,
                    start_at: row.get(2)?,
                    end_at: row.get(3)?,
                    is_all_day: row.get::<_, i64>(4)? != 0,
                    recurrence_rule: None,
                    recurrence_exceptions: None,
                    reminders: row.get(5)?,
                })
            })
            .map_err(failed)?;
        for row in rows {
            out.push(row.map_err(failed)?);
        }
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
fn collect_alerts(
    source_type: &str,
    row: &EventRow,
    popup_minutes: &[u32],
    zone: &dyn LocalZone,
    now_ms: i64,
    horizon_end_ms: i64,
    overridden: &HashSet<String>,
    seen_ids: &mut HashSet<String>,
    out: &mut Vec<UpcomingCalendarAlert>,
) {
    let max_lead_ms = popup_minutes
        .iter()
        .copied()
        .max()
        .map_or(0, |m| i64::from(m) * 60_000);
    let expand_end_ms = horizon_end_ms.saturating_add(max_lead_ms);
    let occurrences =
        expand_event_occurrences(row, zone, now_ms - DAY_MS, expand_end_ms, overridden);
    let title = if row.title.trim().is_empty() {
        "Untitled event".to_owned()
    } else {
        row.title.clone()
    };
    for occ in occurrences {
        if occ.end_at_ms <= now_ms {
            continue;
        }
        for &minutes_before in popup_minutes {
            let fire_at_ms = occ.start_at_ms - i64::from(minutes_before) * 60_000;
            if fire_at_ms <= now_ms || fire_at_ms > horizon_end_ms {
                continue;
            }
            let alert_id = format!(
                "{source_type}:{}:{}:{minutes_before}",
                row.id, occ.start_at_ms
            );
            if !seen_ids.insert(alert_id.clone()) {
                continue;
            }
            out.push(UpcomingCalendarAlert {
                alert_id,
                source_type: source_type.to_owned(),
                event_id: row.id.clone(),
                title: title.clone(),
                start_at: occ.start_at.clone(),
                start_at_ms: occ.start_at_ms,
                end_at_ms: occ.end_at_ms,
                fire_at_ms,
                is_all_day: row.is_all_day,
                minutes_before,
            });
        }
    }
}

/// Computes upcoming calendar alert instances whose fire time falls inside
/// `(now_ms, now_ms + horizon_ms]` and whose event has not yet ended.
pub fn upcoming_alerts(
    conn: &Connection,
    now_ms: i64,
    horizon_ms: i64,
    zone: &dyn LocalZone,
) -> Result<Vec<UpcomingCalendarAlert>, StorageError> {
    if horizon_ms <= 0 {
        return Ok(Vec::new());
    }
    let cal_settings = calendar_notifications_from(&settings::all(conn)?);
    let horizon_end_ms = now_ms.saturating_add(horizon_ms);
    let overrides_map = load_native_overrides(conn, zone)?;
    let empty_set = HashSet::new();

    let mut seen_ids = HashSet::new();
    let mut alerts = Vec::new();

    for row in load_native_events(conn)? {
        let popup_minutes = resolve_effective_popup_minutes(
            row.reminders.as_deref(),
            cal_settings.default_event_reminder_minutes,
        );
        if popup_minutes.is_empty() {
            continue;
        }
        let overridden = overrides_map.get(&row.id).unwrap_or(&empty_set);
        collect_alerts(
            "event",
            &row,
            &popup_minutes,
            zone,
            now_ms,
            horizon_end_ms,
            overridden,
            &mut seen_ids,
            &mut alerts,
        );
    }

    if cal_settings.notify_external_events {
        for row in load_external_events(conn)? {
            let popup_minutes = resolve_effective_popup_minutes(
                row.reminders.as_deref(),
                cal_settings.default_event_reminder_minutes,
            );
            if popup_minutes.is_empty() {
                continue;
            }
            collect_alerts(
                "external_event",
                &row,
                &popup_minutes,
                zone,
                now_ms,
                horizon_end_ms,
                &empty_set,
                &mut seen_ids,
                &mut alerts,
            );
        }
    }

    alerts.sort_by(|a, b| {
        a.fire_at_ms
            .cmp(&b.fire_at_ms)
            .then_with(|| a.start_at_ms.cmp(&b.start_at_ms))
            .then_with(|| a.alert_id.cmp(&b.alert_id))
    });
    Ok(alerts)
}
