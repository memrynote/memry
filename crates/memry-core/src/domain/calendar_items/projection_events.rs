//! memrynote's own events in the range projection (split from [`super::projection`] at the
//! 600-line ceiling): single events and overrides as stored, and with
//! [`RangeInput::event_zones`] set, each repeating event expanded into its occurrences
//! ([`super::event_series`]).

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, params_from_iter};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

use super::colors::display_hex;
use super::event_series::{self, IS_SERIES_SQL as IS_SERIES, Series, SeriesClock, ZoneBook};
use super::projection::{
    Editability, EventOccurrence, ProjectionItem, RangeInput, bindings_by_source,
    description_preview, event_colors, iso, local_all_day_span, matches_search, native_source,
    overlaps_range,
};
use super::projection_sources::own_response_status;
use super::zone::LocalZone;

/// `loadGoogleCalendarColors`: display hex per Google calendar remote id.
fn google_calendar_colors(conn: &Connection) -> Result<HashMap<String, String>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT remote_id, color FROM calendar_sources
              WHERE deleted_at IS NULL AND provider = 'google' AND kind = 'calendar'
                AND archived_at IS NULL",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
        })
        .map_err(failed)?;
    let mut out = HashMap::new();
    for row in rows {
        let (remote, color) = row.map_err(failed)?;
        if let Some(hex) = display_hex(color.as_deref()) {
            out.insert(remote, hex);
        }
    }
    Ok(out)
}

/// One event row as the projection reads it.
struct EventRow {
    id: String,
    title: String,
    description: Option<String>,
    start_at: String,
    end_at: Option<String>,
    is_all_day: bool,
    timezone: String,
    color_id: Option<String>,
    target_calendar_id: Option<String>,
    attendees: Option<String>,
    recurrence_rule: Option<String>,
    recurrence_exceptions: Option<String>,
}

const EVENT_SELECT: &str = "SELECT id, title, description, start_at, end_at, is_all_day, timezone,
        color_id, target_calendar_id, attendees, recurrence_rule, recurrence_exceptions
   FROM calendar_events";

fn event_rows(
    conn: &Connection,
    filter: &str,
    values: &[&str],
) -> Result<Vec<EventRow>, StorageError> {
    let mut stmt = conn
        .prepare(&format!("{EVENT_SELECT} WHERE {filter}"))
        .map_err(failed)?;
    stmt.query_map(params_from_iter(values.iter()), |row| {
        Ok(EventRow {
            id: row.get(0)?,
            title: row.get(1)?,
            description: row.get(2)?,
            start_at: row.get(3)?,
            end_at: row.get(4)?,
            is_all_day: row.get::<_, i64>(5)? != 0,
            timezone: row.get(6)?,
            color_id: row.get(7)?,
            target_calendar_id: row.get(8)?,
            attendees: row.get(9)?,
            recurrence_rule: row.get(10)?,
            recurrence_exceptions: row.get(11)?,
        })
    })
    .map_err(failed)?
    .collect::<Result<_, _>>()
    .map_err(failed)
}

/// One expanded occurrence of a series: `(start_at, end_at, occurrence)`.
type ProjectedOccurrence = (String, Option<String>, EventOccurrence);

pub(super) fn memry_events(
    conn: &Connection,
    zone: &dyn LocalZone,
    input: &RangeInput,
    search_needle: Option<&str>,
) -> Result<Vec<ProjectionItem>, StorageError> {
    let live = "deleted_at IS NULL AND archived_at IS NULL";
    let in_range = "start_at < ?1 AND coalesce(end_at, start_at) >= ?2";
    let range = [input.end_at.as_str(), input.start_at.as_str()];
    let mut rows = match &input.event_zones {
        // Older readers (and the vectors) take a series as its first occurrence.
        None => event_rows(conn, &format!("{live} AND {in_range}"), &range)?,
        Some(_) => event_rows(
            conn,
            &format!("{live} AND {in_range} AND NOT {IS_SERIES}"),
            &range,
        )?,
    };
    let mut series = match &input.event_zones {
        Some(_) => event_rows(
            conn,
            &format!(
                "{live} AND recurrence_rule IS NOT NULL AND recurrence_rule <> '' AND start_at < ?1 AND {IS_SERIES}"
            ),
            &[&input.end_at],
        )?,
        None => Vec::new(),
    };
    if let Some(needle) = search_needle {
        let row_matches = |row: &EventRow| {
            let preview = description_preview(row.description.as_deref());
            matches_search(&row.title, preview.as_deref(), needle)
        };
        rows.retain(row_matches);
        series.retain(row_matches);
    }
    let ids: Vec<String> = rows.iter().chain(&series).map(|r| r.id.clone()).collect();
    let bindings = bindings_by_source(conn, "event", &ids)?;
    let colors = if ids.is_empty() {
        HashMap::new()
    } else {
        google_calendar_colors(conn)?
    };
    let item = |row: &EventRow, start: String, end: Option<String>, occurrence| {
        let binding = bindings.get(&row.id).cloned();
        let calendar_key = binding
            .as_ref()
            .map(|b| b.remote_calendar_id.clone())
            .or_else(|| row.target_calendar_id.clone())
            .unwrap_or_default();
        let (color, display_color) =
            event_colors(row.color_id.as_deref(), colors.get(&calendar_key));
        let (start, end) = if row.is_all_day {
            local_all_day_span(zone, start, end)
        } else {
            (start, end)
        };
        ProjectionItem {
            projection_id: match &occurrence {
                Some(EventOccurrence {
                    original_start_time,
                    ..
                }) => {
                    format!("event:{}:{original_start_time}", row.id)
                }
                None => format!("event:{}", row.id),
            },
            source_type: "event".to_owned(),
            source_id: row.id.clone(),
            title: row.title.clone(),
            description_preview: description_preview(row.description.as_deref()),
            start_at: start,
            end_at: end,
            is_all_day: row.is_all_day,
            timezone: row.timezone.clone(),
            visual_type: "event".to_owned(),
            editability: Editability::ALL,
            source: native_source("memrynote"),
            binding,
            snooze_offset_minutes: None,
            color,
            display_color,
            tags: Vec::new(),
            project_ids: Vec::new(),
            response_status: own_response_status(row.attendees.as_deref()),
            note_id: None,
            anchor_id: None,
            is_triggered: None,
            is_occurrence: false,
            task: None,
            occurrence,
        }
    };
    let mut items: Vec<ProjectionItem> = rows
        .iter()
        .map(|row| item(row, row.start_at.clone(), row.end_at.clone(), None))
        .filter(|item| overlaps_range(item, input))
        .collect();
    if let Some(zones) = &input.event_zones {
        let overrides = overridden_starts(conn, &series)?;
        let book = ZoneBook {
            named: zones,
            device: zone,
            device_name: &input.local_timezone,
        };
        let mut active_series: Vec<(&str, Option<&str>)> = Vec::new();
        let mut expanded: Vec<(&EventRow, Vec<ProjectedOccurrence>)> = Vec::new();
        for row in &series {
            let occs = occurrences(row, &book, &overrides, input);
            if !occs.is_empty() {
                active_series.push((row.id.as_str(), row.target_calendar_id.as_deref()));
                expanded.push((row, occs));
            }
        }
        let pushes_map = super::series_push::writes_to_provider_batch(conn, &active_series)?;
        for (row, occs) in expanded {
            let pushes = pushes_map.get(&row.id).copied().unwrap_or(false);
            for (start, end, mut occurrence) in occs {
                occurrence.writes_to_provider = pushes;
                let item = item(row, start, end, Some(occurrence));
                if overlaps_range(&item, input) {
                    items.push(item);
                }
            }
        }
    }
    Ok(items)
}

/// The original starts each series' overrides replace, by series id.
fn overridden_starts(
    conn: &Connection,
    series: &[EventRow],
) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for chunk in series.chunks(500) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let mut stmt = conn
            .prepare(&format!(
                "SELECT parent_event_id, original_start_time FROM calendar_events
                  WHERE deleted_at IS NULL AND original_start_time IS NOT NULL
                    AND parent_event_id IN ({placeholders})"
            ))
            .map_err(failed)?;
        let rows = stmt
            .query_map(params_from_iter(chunk.iter().map(|r| &r.id)), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (parent, start) = row.map_err(failed)?;
            out.entry(parent).or_default().push(start);
        }
    }
    Ok(out)
}

/// One series' occurrences in the range as `(start, end, occurrence)`.
fn occurrences(
    row: &EventRow,
    book: &ZoneBook<'_>,
    overrides: &HashMap<String, Vec<String>>,
    input: &RangeInput,
) -> Vec<ProjectedOccurrence> {
    let rule: Option<Value> = row
        .recurrence_rule
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok());
    let Some(rrule) = rule.as_ref().and_then(event_series::rule_text) else {
        return Vec::new();
    };
    let series_zones = book.series(&row.timezone);
    let clock = SeriesClock::new(series_zones, row.is_all_day);
    let exceptions: Vec<String> = row
        .recurrence_exceptions
        .as_deref()
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default();
    let mut skip: HashSet<i64> =
        event_series::walls_of(&clock, exceptions.iter().map(String::as_str));
    if let Some(starts) = overrides.get(&row.id) {
        skip.extend(event_series::walls_of(
            &clock,
            starts.iter().map(String::as_str),
        ));
    }
    let window = |value: &str| crate::storage::repositories::instants::to_epoch_ms(value);
    let (Some(from), Some(to)) = (window(&input.start_at), window(&input.end_at)) else {
        return Vec::new();
    };
    let series = Series {
        start_at: &row.start_at,
        end_at: row.end_at.as_deref(),
        is_all_day: row.is_all_day,
        rrule,
    };
    // An all-day occurrence can sit a day either side of the range in UTC; `overlaps_range`
    // drops it once its span is local.
    let pad = if row.is_all_day { 86_400_000 } else { 0 };
    let Some(expansion) = event_series::expand(&series, series_zones, &skip, from - pad, to + pad)
    else {
        return Vec::new();
    };
    expansion
        .occurrences
        .into_iter()
        .map(|occurrence| {
            (
                iso(occurrence.start_ms),
                occurrence.end_ms.map(iso),
                EventOccurrence {
                    series_id: row.id.clone(),
                    original_start_time: clock.original_start(occurrence.wall),
                    capped: expansion.capped,
                    writes_to_provider: false,
                },
            )
        })
        .collect()
}
