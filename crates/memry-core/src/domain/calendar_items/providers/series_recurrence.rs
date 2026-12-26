//! A memrynote series' repeat as a provider holds it (#7731). The series pushes as a CalDAV
//! object's master or a Google event's `recurrence`: `RRULE` from `recurrenceRule`, one `EXDATE`
//! per `recurrenceExceptions` entry. What another client changes there comes back the same way,
//! field-clocked:
//!
//! - a pull takes the master's `RRULE` and `EXDATE`s into the series ([`pulled_patch`]), so an
//!   occurrence deleted in Apple Calendar stays deleted when the series pushes next;
//! - a 412 merge ([`merged_patch`], CalDAV and Google) takes the rule if the server changed it
//!   since the stored copy, and unions both sides' exceptions on occurrences
//!   the series still has: after a local move
//!   the server's exceptions name the old times, which must not come back as new ones. A rule
//!   changed here since the stored copy wins, with the series' start ([`rule_changed_here`]);
//! - an override (`RECURRENCE-ID`) the master no longer produces is dropped when the series
//!   pushes ([`drop_unplaced_overrides`]): after an "All events" move its old occurrence is
//!   gone, and an override left on it would show as an extra event in other clients.
//!
//! The occurrence itself is never written over the series; memrynote reads no override back.

use std::collections::BTreeSet;

use rusqlite::Connection;
use serde_json::{Value, json};

use crate::api::errors::StorageError;
use crate::domain::calendar_items::EVENT_TYPE;
use crate::domain::calendar_items::event_series::{
    self, Series, SeriesClock, SeriesZones, ZoneBook,
};
use crate::domain::calendar_items::ical::occurrence::ObjectTimes;
use crate::domain::calendar_items::ical::parse::{Component, parse_calendar, time_of, times_of};
use crate::domain::calendar_items::ical::{IcalWindow, IcalZones, expand_calendar_events};
use crate::domain::calendar_items::projection::iso;
use crate::domain::calendar_items::write::{EventPatch, live_payload};
use crate::domain::calendar_items::zone::LocalZone;
use crate::storage::repositories::instants::to_epoch_ms;

const DAY: i64 = 86_400;

/// A series' repeat as wall keys on its clock ([`SeriesClock`]).
#[derive(Debug, PartialEq, Eq)]
struct Repeat {
    rule: Option<String>,
    exceptions: BTreeSet<i64>,
}

/// The series row's repeat and the clock it reads in.
struct Local<'z> {
    repeat: Repeat,
    clock: SeriesClock<'z>,
    zones: SeriesZones<'z>,
    all_day: bool,
    start_at: String,
    end_at: Option<String>,
}

fn local<'z>(
    conn: &Connection,
    id: &str,
    book: &ZoneBook<'z>,
) -> Result<Option<Local<'z>>, StorageError> {
    let Some(row) = live_payload(conn, EVENT_TYPE, id)? else {
        return Ok(None);
    };
    let all_day = row.get("isAllDay").and_then(Value::as_bool) == Some(true);
    let zone = row.get("timezone").and_then(Value::as_str).unwrap_or("");
    let zones = book.series(zone);
    let clock = SeriesClock::new(zones, all_day);
    let text = |key: &str| row.get(key).and_then(Value::as_str).map(str::to_owned);
    let exceptions = row
        .get("recurrenceExceptions")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter_map(|e| clock.wall_of(e))
        .collect();
    let rule = row
        .get("recurrenceRule")
        .and_then(event_series::rule_text)
        .map(str::to_owned);
    Ok(Some(Local {
        repeat: Repeat { rule, exceptions },
        clock,
        zones,
        all_day,
        start_at: text("startAt").unwrap_or_default(),
        end_at: text("endAt"),
    }))
}

fn master(root: &Component) -> Option<&Component> {
    root.children
        .iter()
        .find(|c| c.name == "VEVENT" && !c.has("RECURRENCE-ID"))
}

/// The master's repeat on the series' clock. An all-day series keys an exception by its date.
fn remote(
    root: &Component,
    zones: &IcalZones,
    clock: &SeriesClock<'_>,
    all_day: bool,
) -> Option<Repeat> {
    let master = master(root)?;
    let times = ObjectTimes::new(root, zones);
    let exceptions = master
        .all("EXDATE")
        .flat_map(times_of)
        .filter_map(|time| {
            if all_day {
                Some(time.date.days_since_epoch() * DAY)
            } else {
                clock.wall_of(&iso(times.instant_ms(&time)))
            }
        })
        .collect();
    let rule = master
        .first("RRULE")
        .map(|p| p.value.trim().to_owned())
        .filter(|r| !r.is_empty());
    Some(Repeat { rule, exceptions })
}

/// What the series takes from `object` given the copy both sides last agreed on (`base`; `None`
/// reads as the local row, so the server wins). The patch is empty when nothing changed; the
/// note says what could not be taken.
fn patch_from(
    conn: &Connection,
    id: &str,
    object: &Component,
    base: Option<&Component>,
    zones: &IcalZones,
    book: &ZoneBook<'_>,
) -> Result<(EventPatch, Option<String>), StorageError> {
    let mut patch = EventPatch::default();
    let Some(local) = local(conn, id, book)? else {
        return Ok((patch, None));
    };
    let all_day = local.all_day;
    let Some(server) = remote(object, zones, &local.clock, all_day) else {
        return Ok((patch, None));
    };
    let mut candidates = server.exceptions.clone();
    if base.is_some() {
        candidates.extend(&local.repeat.exceptions);
    }
    let base = base
        .and_then(|b| remote(b, zones, &local.clock, all_day))
        .unwrap_or_else(|| Repeat {
            rule: local.repeat.rule.clone(),
            exceptions: local.repeat.exceptions.clone(),
        });
    let mut note = None;
    // A rule changed here since `base` (a local move) is the series' own: its start moved with
    // it, and the server's rule would read against the wrong one.
    if server.rule != base.rule
        && server.rule != local.repeat.rule
        && base.rule == local.repeat.rule
    {
        match &server.rule {
            None => patch.recurrence_rule = Some(json!({})),
            Some(rule) if event_series::rule_reads(rule) => {
                patch.recurrence_rule = Some(json!({ "rrule": rule }));
            }
            Some(_) => {
                note = Some(format!(
                    "memrynote event {id}: the server's repeat rule cannot be read; the event keeps its own"
                ));
            }
        }
    }
    // The rule the series has after this patch, from its own start.
    let rule = match &patch.recurrence_rule {
        Some(rule) => event_series::rule_text(rule).map(str::to_owned),
        None => local.repeat.rule.clone(),
    };
    let generated = |wall: &&i64| {
        rule.as_deref().is_some_and(|rrule| {
            let series = Series {
                start_at: &local.start_at,
                end_at: local.end_at.as_deref(),
                is_all_day: local.all_day,
                rrule,
            };
            event_series::locate(&series, local.zones, **wall).is_some()
        })
    };
    let exceptions: BTreeSet<i64> = candidates.iter().filter(generated).copied().collect();
    let ends = patch
        .recurrence_rule
        .as_ref()
        .is_some_and(|r| event_series::rule_text(r).is_none());
    if exceptions != local.repeat.exceptions && !ends {
        let values: Vec<String> = exceptions
            .iter()
            .map(|wall| local.clock.original_start(*wall))
            .collect();
        patch.recurrence_exceptions = Some(json!(values));
    }
    Ok((patch, note))
}

/// The series' repeat as a pull reads it from `root`: the server's rule and exceptions.
pub fn pulled_patch(
    conn: &Connection,
    id: &str,
    root: &Component,
    zones: &IcalZones,
    book: &ZoneBook<'_>,
) -> Result<(EventPatch, Option<String>), StorageError> {
    patch_from(conn, id, root, None, zones, book)
}

/// The series' repeat after a 412: the server's changes since `stored` merged into the local
/// ones (every change the server's, without a stored copy).
pub fn merged_patch(
    conn: &Connection,
    id: &str,
    server: &str,
    stored: Option<&str>,
    zones: &IcalZones,
    book: &ZoneBook<'_>,
) -> Result<EventPatch, StorageError> {
    let Ok(server) = parse_calendar(server) else {
        return Ok(EventPatch::default());
    };
    let base = stored.and_then(|s| parse_calendar(s).ok());
    Ok(patch_from(conn, id, &server, base.as_ref(), zones, book)?.0)
}

/// Whether the series' rule changed here since `stored`, the copy both sides last agreed on.
/// A 412 merge then keeps the series' start too: the two moved together.
pub fn rule_changed_here(
    conn: &Connection,
    id: &str,
    stored: Option<&str>,
    zones: &IcalZones,
    book: &ZoneBook<'_>,
) -> Result<bool, StorageError> {
    let Some(base) = stored.and_then(|s| parse_calendar(s).ok()) else {
        return Ok(false);
    };
    let Some(local) = local(conn, id, book)? else {
        return Ok(false);
    };
    Ok(remote(&base, zones, &local.clock, local.all_day)
        .is_some_and(|base| base.rule != local.repeat.rule))
}

/// A Google event's `recurrence` lines as the master of an iCalendar object, for
/// [`merged_patch`]. Lines that are not RRULE, EXDATE or RDATE are left out.
pub fn object_of_lines(lines: &Value) -> String {
    let body: String = lines
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .filter(|line| {
            let upper = line.to_ascii_uppercase();
            ["RRULE", "EXDATE", "RDATE"]
                .iter()
                .any(|name| upper.starts_with(name))
        })
        .map(|line| format!("{line}\r\n"))
        .collect();
    format!("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n{body}END:VEVENT\r\nEND:VCALENDAR\r\n")
}

/// `text` (an object about to be written whole) without the overrides its master no longer
/// produces, and how many went. Only an object memrynote wrote (its master names the item),
/// whose repeat memrynote owns.
pub fn drop_unplaced_overrides(text: &str, zones: &IcalZones) -> (String, usize) {
    let Ok(mut root) = parse_calendar(text) else {
        return (text.to_owned(), 0);
    };
    if !master(&root).is_some_and(|m| m.has(super::ical_write::MEMRY_SOURCE)) {
        return (text.to_owned(), 0);
    }
    let times = ObjectTimes::new(&root, zones);
    let mut series_only = root.clone();
    series_only
        .children
        .retain(|c| c.name != "VEVENT" || !c.has("RECURRENCE-ID"));
    let calendar_zone = root.text("X-WR-TIMEZONE");
    let placed = |rid_ms: i64| {
        let window = IcalWindow {
            start_ms: rid_ms,
            end_ms: rid_ms + 1,
        };
        let key = |_: &str, _: Option<&str>| String::new();
        expand_calendar_events(&series_only, window, calendar_zone.as_deref(), &key, zones)
            .is_ok_and(|all| all.iter().any(|i| to_epoch_ms(&i.start_at) == Some(rid_ms)))
    };
    let before = root.children.len();
    root.children.retain(|c| {
        if c.name != "VEVENT" || !c.has("RECURRENCE-ID") {
            return true;
        }
        c.first("RECURRENCE-ID")
            .and_then(time_of)
            .is_some_and(|rid| placed(times.instant_ms(&rid)))
    });
    let dropped = before - root.children.len();
    if dropped == 0 {
        return (text.to_owned(), 0);
    }
    (root.to_text(), dropped)
}

/// The zones a series reads in, from what a CalDAV pass has.
pub fn book<'z>(
    zones: &'z IcalZones,
    device: &'z dyn LocalZone,
    device_name: &'z str,
) -> ZoneBook<'z> {
    ZoneBook {
        named: &zones.named,
        device,
        device_name,
    }
}
