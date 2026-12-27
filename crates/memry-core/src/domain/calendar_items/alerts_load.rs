//! SQL candidate loaders for [`super::alerts`], split to stay under the 600-line ceiling.

use std::collections::HashMap;

use rusqlite::{Connection, params, params_from_iter};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

use super::device_sources::ALL_SOURCES;
use super::event_series::IS_SERIES_SQL;

pub(super) struct EventCandidate {
    pub(super) source_type: &'static str,
    pub(super) event_id: String,
    pub(super) title: String,
    pub(super) location: Option<String>,
    pub(super) start_at: String,
    pub(super) end_at: Option<String>,
    pub(super) is_all_day: bool,
    pub(super) timezone: String,
    pub(super) reminders_json: String,
    pub(super) recurrence_rule: Option<String>,
    pub(super) recurrence_exceptions: Option<String>,
}

pub(super) fn load_native_events(
    conn: &Connection,
    lower_iso: Option<&str>,
    upper_iso: Option<&str>,
) -> Result<Vec<EventCandidate>, StorageError> {
    let upper_clause = if upper_iso.is_some() {
        "AND start_at <= ?1"
    } else {
        "AND ?1 IS NULL"
    };
    let mut stmt = conn
        .prepare(&format!(
            "SELECT id, title, location, start_at, end_at, is_all_day, timezone,
                    reminders,
                    CASE WHEN {IS_SERIES_SQL} THEN recurrence_rule ELSE NULL END,
                    recurrence_exceptions
               FROM calendar_events
              WHERE deleted_at IS NULL AND archived_at IS NULL AND reminders IS NOT NULL
                {upper_clause}
                AND (?2 IS NULL OR start_at >= ?2 OR end_at >= ?2 OR {IS_SERIES_SQL})"
        ))
        .map_err(failed)?;
    stmt.query_map(params![upper_iso, lower_iso], |row| {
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

pub(super) fn load_external_events(
    conn: &Connection,
    local_timezone: &str,
    lower_iso: Option<&str>,
    upper_iso: Option<&str>,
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
                AND (?2 IS NULL OR e.start_at <= ?2)
                AND (?3 IS NULL OR e.start_at >= ?3 OR e.end_at >= ?3)"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map(params![local_timezone, upper_iso, lower_iso], |row| {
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

pub(super) fn overridden_starts(
    conn: &Connection,
    series_ids: &[String],
) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut out: HashMap<String, Vec<String>> = HashMap::new();
    for chunk in series_ids.chunks(500) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let mut stmt = conn
            .prepare(&format!(
                "SELECT parent_event_id, original_start_time FROM calendar_events
                  WHERE deleted_at IS NULL AND original_start_time IS NOT NULL
                    AND parent_event_id IN ({placeholders})"
            ))
            .map_err(failed)?;
        let rows = stmt
            .query_map(params_from_iter(chunk.iter()), |row| {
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
