//! Which repeating memrynote events reach Google and CalDAV (#7731).
//!
//! A series pushes like any event: its rule as `RRULE`, its `recurrenceExceptions` as `EXDATE`s,
//! so a whole-series edit, a split ("this and following") and a deleted occurrence all round-trip
//! as series writes. An override row (`parentEventId` + `originalStartTime`) does not: neither
//! writer can send it as an exception instance (Google's push would name our parent id as its
//! `recurringEventId`), so overrides stay in memrynote ([`stays_local`]) and a series that
//! pushes refuses a new one ([`writes_to_provider`] gates "This event" edits).
//!
//! The pulls take nothing back into a pushed series ([`is_series`]): Google lists its instances
//! (`singleEvents=true`) and a CalDAV pull reads its first occurrence in the window, and either,
//! written back, would turn the series into one of its occurrences.

use rusqlite::{Connection, OptionalExtension, params};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

use super::providers::{self, CALDAV, GOOGLE, Target, google_memry};

const SERIES: &str = "parent_event_id IS NULL
    AND trim(coalesce(json_extract(recurrence_rule, '$.rrule'), '')) != ''";

/// Whether a write to the event goes out to a Google or CalDAV calendar: a binding, an event
/// or default target there, or (Google push on) the default account's memrynote calendar the
/// desktop drain falls back to. A device calendar or no target at all keeps it in memrynote.
pub fn writes_to_provider(conn: &Connection, id: &str) -> Result<bool, StorageError> {
    let route = providers::route(
        conn,
        &Target {
            source_type: "event".to_owned(),
            source_id: id.to_owned(),
        },
    )?;
    Ok(match route.provider.as_str() {
        CALDAV => route.remote_calendar_id.is_some(),
        GOOGLE if route.remote_calendar_id.is_some() => true,
        GOOGLE => google_push_on(conn)? && google_memry::target(conn)?.is_some(),
        _ => false,
    })
}

/// `calendar.google.pushEventsToGoogle`, on unless set to `false` (the desktop drain's reading).
fn google_push_on(conn: &Connection) -> Result<bool, StorageError> {
    Ok(
        crate::domain::settings::read(conn, "calendar.google.pushEventsToGoogle")?
            .is_none_or(|value| value != serde_json::Value::Bool(false)),
    )
}

/// Whether the push leaves the event alone: an override no provider holds yet. One another
/// build bound pushes as before.
pub fn stays_local(conn: &Connection, id: &str) -> Result<bool, StorageError> {
    let found: Option<bool> = conn
        .query_row(
            "SELECT e.parent_event_id IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM calendar_bindings b WHERE b.source_type = 'event'
                      AND b.source_id = e.id AND b.archived_at IS NULL AND b.deleted_at IS NULL)
               FROM calendar_events e WHERE e.id = ?1",
            params![id],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(found.unwrap_or(false))
}

/// Whether the event is a live series row.
pub fn is_series(conn: &Connection, id: &str) -> Result<bool, StorageError> {
    conn.query_row(
        &format!(
            "SELECT EXISTS(SELECT 1 FROM calendar_events
               WHERE id = ?1 AND deleted_at IS NULL AND {SERIES})"
        ),
        params![id],
        |row| row.get(0),
    )
    .map_err(failed)
}

/// An instance Google expanded (`singleEvents=true`) from a series memrynote pushed: the series
/// row holds every occurrence already, so the pull neither mirrors nor writes it back.
pub fn google_instance(
    conn: &Connection,
    calendar_id: &str,
    event: &serde_json::Value,
) -> Result<bool, StorageError> {
    let Some(series) = event["recurringEventId"].as_str() else {
        return Ok(false);
    };
    match providers::bindings::by_remote(conn, GOOGLE, calendar_id, series)? {
        Some(target) if target.source_type == "event" => is_series(conn, &target.source_id),
        _ => Ok(false),
    }
}
