//! Deletes of a repeating memrynote event's occurrences and rows (#7731), split from
//! [`super::series_write`]: "This event" adds the occurrence's original start to
//! `recurrenceExceptions` and drops its override, "This and following" ends the series before
//! it, "All events" deletes the series. Deleting a row ([`delete_event`]) keeps a series whole:
//! an override's original start becomes an exception, and a series takes its overrides with it.

use rusqlite::Connection;
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;

use super::EVENT_TYPE;
use super::event_series::{self, SeriesClock, ZoneBook};
use super::series_write::{
    Loaded, SeriesScope, drop_overrides, end_before, invalid, load, occurrence, overrides, strings,
};
use super::write::{self, EventPatch};

/// Deletes one occurrence of `series_id` in `scope`.
pub fn delete_occurrence(
    conn: &Connection,
    book: &ZoneBook<'_>,
    series_id: &str,
    original_start: &str,
    scope: SeriesScope,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let series = load(&tx, series_id)?;
    let (index, at) = occurrence(&series, book, original_start)?;
    let clock = series.clock(book);
    match scope {
        SeriesScope::This => {
            for (id, start) in overrides(&tx, &series.id)? {
                if clock.wall_of(&start) == Some(at.wall) {
                    write::delete_event(&tx, &id, device_id, now_ms)?;
                }
            }
            add_exception(&tx, &series, &clock, at.wall, device_id, now_ms)?;
        }
        SeriesScope::Following if index > 0 => {
            let split = event_series::split(&series.series(), series.zones(book), at.wall)
                .ok_or_else(|| invalid("the event cannot be split at that occurrence"))?;
            let before: Vec<String> = series
                .exceptions
                .iter()
                .filter(|e| clock.wall_of(e).is_none_or(|w| w < at.wall))
                .cloned()
                .collect();
            end_before(
                &tx,
                &series,
                &clock,
                at.wall,
                &split.before,
                &before,
                device_id,
                now_ms,
            )?;
        }
        SeriesScope::Following | SeriesScope::All => {
            drop_overrides(&tx, &series, &clock, None, device_id, now_ms)?;
            write::delete_event(&tx, &series.id, device_id, now_ms)?;
        }
    }
    tx.commit().map_err(failed)
}

fn add_exception(
    tx: &Connection,
    series: &Loaded,
    clock: &SeriesClock<'_>,
    wall: i64,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    if series
        .exceptions
        .iter()
        .any(|e| clock.wall_of(e) == Some(wall))
    {
        return Ok(());
    }
    let mut exceptions = series.exceptions.clone();
    exceptions.push(clock.original_start(wall));
    let patch = EventPatch {
        recurrence_exceptions: Some(strings(&exceptions)),
        ..EventPatch::default()
    };
    write::update_event(tx, &series.id, &patch, device_id, now_ms)?;
    Ok(())
}

/// `DELETE_EVENT` for any memrynote event: an override's original start becomes an exception
/// of its series, so the occurrence does not come back; a series goes with its overrides.
pub fn delete_event(
    conn: &Connection,
    book: &ZoneBook<'_>,
    id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let row = write::live_payload(&tx, EVENT_TYPE, id)?;
    let text = |key: &str| {
        row.as_ref()
            .and_then(|r| r.get(key))
            .and_then(Value::as_str)
            .map(str::to_owned)
    };
    if let (Some(parent), Some(original)) = (text("parentEventId"), text("originalStartTime")) {
        // A series gone or no longer repeating has nothing to keep the occurrence out of.
        if let Ok(series) = load(&tx, &parent) {
            let clock = series.clock(book);
            if let Some(wall) = clock.wall_of(&original) {
                add_exception(&tx, &series, &clock, wall, device_id, now_ms)?;
            }
        }
    }
    if let Ok(series) = load(&tx, id) {
        drop_overrides(&tx, &series, &series.clock(book), None, device_id, now_ms)?;
    }
    write::delete_event(&tx, id, device_id, now_ms)?;
    tx.commit().map_err(failed)
}

/// The time zones of live series rows, so a shell can resolve each one's wall clock.
pub fn series_timezones(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT DISTINCT timezone FROM calendar_events
              WHERE deleted_at IS NULL AND timezone IS NOT NULL AND {}",
            event_series::IS_SERIES_SQL
        ))
        .map_err(failed)?;
    stmt.query_map([], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}
