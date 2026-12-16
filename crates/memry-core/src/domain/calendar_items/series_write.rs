//! Edits and deletes of one occurrence of a repeating memrynote event (#7731), in the three
//! scopes the calendar offers, each one transaction over [`super::write`]:
//!
//! - **This event**: an edit creates (or updates) the override row for the occurrence; a
//!   delete adds its original start to `recurrenceExceptions` and drops its override.
//! - **This and following**: the series ends just before the occurrence (`UNTIL`, or `COUNT`
//!   divided) and a new series starts there with the edit and the rest of the rule. Exceptions
//!   from the occurrence on move to the new series; overrides from it on are dropped (Google's
//!   semantics). At the first occurrence this is **All**.
//! - **All events**: field edits go to the series row; a move of the occurrence moves the
//!   series by the same days and to the same time of day, its weekdays, exceptions and
//!   overrides' original starts with it.
//!
//! Deleting a row ([`delete_event`]) keeps a series whole: an override's original start
//! becomes an exception, and a series takes its overrides with it. A series that writes to a
//! provider calendar takes no new override ([`super::series_push`]).

use rusqlite::{Connection, params};
use serde_json::{Map, Value, json};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;

use super::EVENT_TYPE;
use super::event_series::{self, Occurrence, Series, SeriesClock, SeriesZones, ZoneBook};
use super::projection::iso;
use super::write::{self, EventPatch};

/// How far an occurrence edit or delete reaches.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SeriesScope {
    This,
    Following,
    All,
}

/// The series fields an override or a split series starts from.
const COPIED: [&str; 11] = [
    "title",
    "description",
    "location",
    "timezone",
    "isAllDay",
    "attendees",
    "reminders",
    "visibility",
    "colorId",
    "conferenceData",
    "targetCalendarId",
];
const DAY: i64 = 86_400;

fn invalid(what: &str) -> StorageError {
    StorageError::Invalid {
        what: what.to_owned(),
    }
}

/// A live series row, read whole.
struct Loaded {
    id: String,
    payload: Map<String, Value>,
    rrule: String,
    start_at: String,
    end_at: Option<String>,
    is_all_day: bool,
    timezone: String,
    exceptions: Vec<String>,
}

impl Loaded {
    fn series(&self) -> Series<'_> {
        Series {
            start_at: &self.start_at,
            end_at: self.end_at.as_deref(),
            is_all_day: self.is_all_day,
            rrule: &self.rrule,
        }
    }

    fn zones<'b>(&self, book: &ZoneBook<'b>) -> SeriesZones<'b> {
        book.series(&self.timezone)
    }

    fn clock<'b>(&self, book: &ZoneBook<'b>) -> SeriesClock<'b> {
        SeriesClock::new(self.zones(book), self.is_all_day)
    }
}

fn load(conn: &Connection, id: &str) -> Result<Loaded, StorageError> {
    let payload =
        write::live_payload(conn, EVENT_TYPE, id)?.ok_or_else(|| StorageError::NotFound {
            what: format!("no calendar event {id}"),
        })?;
    let text = |key: &str| payload.get(key).and_then(Value::as_str).map(str::to_owned);
    let rrule = payload
        .get("recurrenceRule")
        .and_then(event_series::rule_text)
        .map(str::to_owned)
        .ok_or_else(|| invalid("that event does not repeat"))?;
    Ok(Loaded {
        id: id.to_owned(),
        rrule,
        start_at: text("startAt").unwrap_or_default(),
        end_at: text("endAt"),
        is_all_day: payload
            .get("isAllDay")
            .and_then(Value::as_bool)
            .unwrap_or(false),
        timezone: text("timezone").unwrap_or_default(),
        exceptions: payload
            .get("recurrenceExceptions")
            .and_then(Value::as_array)
            .map(|all| {
                all.iter()
                    .filter_map(Value::as_str)
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
        payload,
    })
}

/// The occurrence `original_start` names, and how many come before it.
fn occurrence(
    series: &Loaded,
    book: &ZoneBook<'_>,
    original_start: &str,
) -> Result<(u64, Occurrence), StorageError> {
    let not_one = || invalid("that time is not an occurrence of the event");
    let wall = series
        .clock(book)
        .wall_of(original_start)
        .ok_or_else(not_one)?;
    event_series::locate(&series.series(), series.zones(book), wall).ok_or_else(not_one)
}

/// Live overrides of a series: id and original start.
fn overrides(conn: &Connection, series_id: &str) -> Result<Vec<(String, String)>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, original_start_time FROM calendar_events
              WHERE parent_event_id = ?1 AND deleted_at IS NULL AND original_start_time IS NOT NULL",
        )
        .map_err(failed)?;
    stmt.query_map(params![series_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Tombstones the series' overrides from the wall key `from_wall` on (all of them when none).
fn drop_overrides(
    conn: &Connection,
    series: &Loaded,
    clock: &SeriesClock<'_>,
    from_wall: Option<i64>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    for (id, start) in overrides(conn, &series.id)? {
        let drop = match (from_wall, clock.wall_of(&start)) {
            (None, _) => true,
            (Some(from), Some(wall)) => wall >= from,
            (Some(_), None) => false,
        };
        if drop {
            write::delete_event(conn, &id, device_id, now_ms)?;
        }
    }
    Ok(())
}

fn strings(values: &[String]) -> Value {
    json!(values)
}

/// The patch without its rule: an occurrence edit keeps the series' repeat.
fn without_rule(patch: &EventPatch) -> EventPatch {
    EventPatch {
        recurrence_rule: None,
        recurrence_exceptions: None,
        original_start_time: None,
        ..patch.clone()
    }
}

/// Edits one occurrence of `series_id`. Returns the id of the row that now holds it: the
/// override, the new series, or the series.
#[allow(clippy::too_many_arguments)]
pub fn edit_occurrence(
    conn: &Connection,
    book: &ZoneBook<'_>,
    series_id: &str,
    original_start: &str,
    scope: SeriesScope,
    patch: &EventPatch,
    device_id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let series = load(&tx, series_id)?;
    let (index, at) = occurrence(&series, book, original_start)?;
    if scope == SeriesScope::This && super::series_push::writes_to_provider(&tx, series_id)? {
        return Err(invalid(
            "one occurrence of an event on a Google or CalDAV calendar cannot be changed on its own",
        ));
    }
    let id = match scope {
        SeriesScope::This => edit_this(&tx, book, &series, &at, patch, device_id, now_ms)?,
        SeriesScope::All => edit_all(&tx, book, &series, &at, patch, device_id, now_ms)?,
        SeriesScope::Following if index == 0 => {
            edit_all(&tx, book, &series, &at, patch, device_id, now_ms)?
        }
        SeriesScope::Following => {
            edit_following(&tx, book, &series, &at, patch, device_id, now_ms)?
        }
    };
    tx.commit().map_err(failed)?;
    Ok(id)
}

fn edit_this(
    tx: &Connection,
    book: &ZoneBook<'_>,
    series: &Loaded,
    at: &Occurrence,
    patch: &EventPatch,
    device_id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    let clock = series.clock(book);
    let existing = overrides(tx, &series.id)?
        .into_iter()
        .find(|(_, start)| clock.wall_of(start) == Some(at.wall));
    let id = match existing {
        Some((id, _)) => id,
        None => {
            let mut fields = copied(&series.payload);
            fields.insert("startAt".into(), json!(iso(at.start_ms)));
            fields.insert("endAt".into(), json!(at.end_ms.map(iso)));
            fields.insert("parentEventId".into(), json!(series.id));
            fields.insert(
                "originalStartTime".into(),
                json!(clock.original_start(at.wall)),
            );
            write::insert_event(tx, fields, device_id, now_ms)?
        }
    };
    write::update_event(tx, &id, &without_rule(patch), device_id, now_ms)?;
    Ok(id)
}

fn copied(payload: &Map<String, Value>) -> Map<String, Value> {
    COPIED
        .iter()
        .filter_map(|key| payload.get(*key).map(|v| ((*key).to_owned(), v.clone())))
        .collect()
}

/// Where the series lands when the occurrence `at` moves to the patch's start: the old wall
/// key of any occurrence to its new one.
struct Shift {
    days: i64,
    /// The new time of day, wall seconds; `None` keeps each value's own.
    time_of_day: Option<i64>,
}

impl Shift {
    fn wall(&self, wall: i64) -> i64 {
        let day = wall.div_euclid(DAY) + self.days;
        day * DAY + self.time_of_day.unwrap_or_else(|| wall.rem_euclid(DAY))
    }
}

fn edit_all(
    tx: &Connection,
    book: &ZoneBook<'_>,
    series: &Loaded,
    at: &Occurrence,
    patch: &EventPatch,
    device_id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    let mut series_patch = EventPatch {
        start_at: None,
        end_at: None,
        original_start_time: None,
        ..patch.clone()
    };
    if patch.start_at.is_some() || patch.end_at.is_some() {
        retime(
            tx,
            book,
            series,
            at,
            patch,
            &mut series_patch,
            device_id,
            now_ms,
        )?;
    }
    write::update_event(tx, &series.id, &series_patch, device_id, now_ms)?;
    Ok(series.id.clone())
}

/// The series' times for an occurrence `at` given the patch's start and end: the series moves
/// by the same days to the same time of day, and takes the occurrence's new length.
#[allow(clippy::too_many_arguments)]
fn retime(
    tx: &Connection,
    book: &ZoneBook<'_>,
    series: &Loaded,
    at: &Occurrence,
    patch: &EventPatch,
    series_patch: &mut EventPatch,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let old = series.clock(book);
    let all_day = patch.is_all_day.unwrap_or(series.is_all_day);
    let timezone = patch.timezone.as_deref().unwrap_or(&series.timezone);
    let new = SeriesClock::new(book.series(timezone), all_day);
    let start = patch.start_at.as_deref().and_then(|s| new.wall_of(s));
    let shift = Shift {
        days: start.map_or(0, |wall| wall.div_euclid(DAY) - at.wall.div_euclid(DAY)),
        time_of_day: match start {
            _ if all_day => (!series.is_all_day).then_some(0),
            Some(wall) if series.is_all_day || wall.rem_euclid(DAY) != at.wall.rem_euclid(DAY) => {
                Some(wall.rem_euclid(DAY))
            }
            _ => None,
        },
    };
    let series_start = shift.wall(old.wall_of(&series.start_at).unwrap_or(at.wall));
    let occurrence_start = shift.wall(at.wall);
    // The occurrence's new length: the patch's end, else its old one.
    let span = match &patch.end_at {
        Some(Some(end)) => new.wall_of(end).map(|end| end - occurrence_start),
        Some(None) => None,
        None => at.end_ms.map(|end| match (series.is_all_day, all_day) {
            (true, true) => (end - at.start_ms + 43_200_000).div_euclid(86_400_000) * DAY,
            (false, false) => (end - at.start_ms).div_euclid(1_000),
            (false, true) => DAY,
            (true, false) => 3_600,
        }),
    };
    let end = span.map(|span| {
        if all_day {
            iso(new.instant_of(series_start + span.max(0)))
        } else {
            iso(new.instant_of(series_start) + span.max(0) * 1_000)
        }
    });
    if end.as_deref() != series.end_at.as_deref() {
        series_patch.end_at = Some(end);
    }
    let moved = shift.days != 0 || shift.time_of_day.is_some() || all_day != series.is_all_day;
    if !moved {
        return Ok(());
    }
    series_patch.start_at = Some(iso(new.instant_of(series_start)));
    if patch.recurrence_rule.is_none() && shift.days != 0 {
        series_patch.recurrence_rule = Some(json!({
            "rrule": event_series::shift_weekdays(&series.rrule, shift.days)
        }));
    }
    let rekey = |value: &str| {
        old.wall_of(value)
            .map(|w| new.original_start(shift.wall(w)))
    };
    if !series.exceptions.is_empty() && patch.recurrence_exceptions.is_none() {
        let moved: Vec<String> = series.exceptions.iter().filter_map(|e| rekey(e)).collect();
        series_patch.recurrence_exceptions = Some(strings(&moved));
    }
    for (id, original) in overrides(tx, &series.id)? {
        if let Some(next) = rekey(&original) {
            let rekeyed = EventPatch {
                original_start_time: Some(next),
                ..EventPatch::default()
            };
            write::update_event(tx, &id, &rekeyed, device_id, now_ms)?;
        }
    }
    Ok(())
}

fn edit_following(
    tx: &Connection,
    book: &ZoneBook<'_>,
    series: &Loaded,
    at: &Occurrence,
    patch: &EventPatch,
    device_id: &str,
    now_ms: i64,
) -> Result<String, StorageError> {
    let split = event_series::split(&series.series(), series.zones(book), at.wall)
        .ok_or_else(|| invalid("the event cannot be split at that occurrence"))?;
    let clock = series.clock(book);
    let (before, after): (Vec<String>, Vec<String>) = series
        .exceptions
        .iter()
        .cloned()
        .partition(|e| clock.wall_of(e).is_none_or(|w| w < at.wall));
    let mut fields = copied(&series.payload);
    // The following series goes where the series went: a series a binding routes (no target
    // of its own) aims the new one at the bound calendar.
    if fields
        .get("targetCalendarId")
        .and_then(Value::as_str)
        .is_none_or(str::is_empty)
    {
        let target = super::providers::Target {
            source_type: "event".to_owned(),
            source_id: series.id.clone(),
        };
        if let Some((_, _, calendar)) = super::providers::live_binding(tx, &target)? {
            fields.insert("targetCalendarId".into(), json!(calendar));
        }
    }
    fields.insert("startAt".into(), json!(iso(at.start_ms)));
    fields.insert("endAt".into(), json!(at.end_ms.map(iso)));
    fields.insert("recurrenceRule".into(), json!({ "rrule": split.after }));
    fields.insert("recurrenceExceptions".into(), strings(&after));
    let new_id = write::insert_event(tx, fields, device_id, now_ms)?;
    end_before(
        tx,
        series,
        &clock,
        at.wall,
        &split.before,
        &before,
        device_id,
        now_ms,
    )?;
    let following = load(tx, &new_id)?;
    let (_, first) = occurrence(&following, book, &clock.original_start(at.wall))?;
    edit_all(tx, book, &following, &first, patch, device_id, now_ms)
}

/// Ends `series` before the occurrence at `wall`: its rule `before`, the exceptions before it,
/// and no overrides from it on.
#[allow(clippy::too_many_arguments)]
fn end_before(
    tx: &Connection,
    series: &Loaded,
    clock: &SeriesClock<'_>,
    wall: i64,
    before: &str,
    exceptions: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    drop_overrides(tx, series, clock, Some(wall), device_id, now_ms)?;
    let patch = EventPatch {
        recurrence_rule: Some(json!({ "rrule": before })),
        recurrence_exceptions: (exceptions.len() != series.exceptions.len())
            .then(|| strings(exceptions)),
        ..EventPatch::default()
    };
    write::update_event(tx, &series.id, &patch, device_id, now_ms)?;
    Ok(())
}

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
        .prepare(
            "SELECT DISTINCT timezone FROM calendar_events
              WHERE deleted_at IS NULL AND parent_event_id IS NULL AND timezone IS NOT NULL
                AND trim(coalesce(json_extract(recurrence_rule, '$.rrule'), '')) != ''",
        )
        .map_err(failed)?;
    stmt.query_map([], |row| row.get(0))
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}
