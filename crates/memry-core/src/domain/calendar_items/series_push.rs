//! Which repeating memrynote events reach Google and CalDAV (#7731).
//!
//! A series pushes like any event: its rule as `RRULE`, its `recurrenceExceptions` as `EXDATE`s,
//! so a whole-series edit, a split ("this and following") and a deleted occurrence all round-trip
//! as series writes. An override row (`parentEventId` + `originalStartTime`) does not: neither
//! writer can send it as an exception instance (Google's push would name our parent id as its
//! `recurringEventId`), so overrides stay in memrynote ([`stays_local`]) and a series that
//! pushes refuses a new one ([`writes_to_provider`] gates "This event" edits).
//!
//! The pulls take a pushed series' changes back as series changes, never as one occurrence
//! written over the series: Google's instances (`singleEvents=true`) in
//! [`super::providers::google_series`], a CalDAV object's master in
//! [`super::providers::series_recurrence`].

use std::collections::{HashMap, HashSet};

use rusqlite::{Connection, OptionalExtension, params, params_from_iter};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

use super::event_series::IS_SERIES_SQL as SERIES;
use super::providers::{self, CALDAV, GOOGLE, Target, google_memry};

const SQL_IN_CHUNK: usize = 500;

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

/// Batched [`writes_to_provider`] for many series `(id, target_calendar_id)` pairs in O(1) SQL
/// queries per chunk, matching [`writes_to_provider`] for every id (oldest live binding first,
/// then event target calendar with Google winning collisions, then default target / legacy Google).
pub(crate) fn writes_to_provider_batch(
    conn: &Connection,
    series: &[(&str, Option<&str>)],
) -> Result<HashMap<String, bool>, StorageError> {
    let mut out = HashMap::with_capacity(series.len());
    if series.is_empty() {
        return Ok(out);
    }

    // 1. Oldest live binding per event id (`ORDER BY created_at_raw, id`, first wins).
    let mut binding_provider: HashMap<String, String> = HashMap::new();
    for chunk in series.chunks(SQL_IN_CHUNK) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!(
            "SELECT source_id, provider FROM calendar_bindings
              WHERE source_type = 'event' AND archived_at IS NULL AND deleted_at IS NULL
                AND source_id IN ({placeholders})
              ORDER BY created_at_raw, id"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map(params_from_iter(chunk.iter().map(|(id, _)| *id)), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (source_id, provider) = row.map_err(failed)?;
            binding_provider.entry(source_id).or_insert(provider);
        }
    }

    // 2. Collect distinct non-empty target_calendar_ids for unbound series, and check whether
    //    any series needs the vault-wide default / legacy-Google fallback.
    let mut remote_ids: Vec<&str> = Vec::new();
    let mut seen_remotes: HashSet<&str> = HashSet::new();
    let mut needs_fallback = false;
    for &(id, target_calendar_id) in series {
        if binding_provider.contains_key(id) {
            continue;
        }
        if let Some(remote) = target_calendar_id.filter(|t| !t.is_empty()) {
            if seen_remotes.insert(remote) {
                remote_ids.push(remote);
            }
        } else {
            needs_fallback = true;
        }
    }

    // 3. Batch-resolve provider for all referenced remote calendar ids (Google wins collisions).
    // Numbered placeholders `?1..?n` reuse the same bound values across all three branches so the
    // total bind-parameter count stays at most `SQL_IN_CHUNK` (500 < SQLite's 999 convention).
    let mut provider_by_remote: HashMap<String, String> = HashMap::new();
    for chunk in remote_ids.chunks(SQL_IN_CHUNK) {
        let placeholders = (1..=chunk.len())
            .map(|idx| format!("?{idx}"))
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT remote_id, provider FROM calendar_sources
              WHERE kind = 'calendar' AND remote_id IN ({placeholders})
                AND archived_at IS NULL AND deleted_at IS NULL
             UNION ALL
             SELECT remote_id, provider FROM calendar_device_sources
              WHERE kind = 'calendar' AND remote_id IN ({placeholders})
                AND archived_at IS NULL
             UNION ALL
             SELECT remote_id, provider FROM calendar_device_calendars
              WHERE remote_id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql).map_err(failed)?;
        let rows = stmt
            .query_map(params_from_iter(chunk.iter()), |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (remote_id, provider) = row.map_err(failed)?;
            provider_by_remote
                .entry(remote_id)
                .and_modify(|existing| {
                    if provider == GOOGLE {
                        *existing = GOOGLE.to_owned();
                    }
                })
                .or_insert(provider);
        }
    }

    // 4. Compute vault-wide default / legacy-Google fallback once when needed.
    let fallback_writes = if needs_fallback {
        match providers::default_target(conn)? {
            Some((provider, _)) => matches!(provider.as_str(), CALDAV | GOOGLE),
            None => google_push_on(conn)? && google_memry::target(conn)?.is_some(),
        }
    } else {
        false
    };

    for &(id, target_calendar_id) in series {
        let writes = if let Some(provider) = binding_provider.get(id) {
            matches!(provider.as_str(), CALDAV | GOOGLE)
        } else if let Some(remote) = target_calendar_id.filter(|t| !t.is_empty()) {
            let provider = provider_by_remote
                .get(remote)
                .map(String::as_str)
                .unwrap_or(GOOGLE);
            matches!(provider, CALDAV | GOOGLE)
        } else {
            fallback_writes
        };
        out.insert(id.to_owned(), writes);
    }

    Ok(out)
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
