//! What a Google calendar's sync token has proven (desktop
//! `google/incremental-sync-state.ts`), kept in the source's synced `metadata`
//! under two optional keys:
//!
//! - `cursorUnproven`: the stored token came from a full listing and no
//!   incremental request has used it yet.
//! - `incrementalUnsupportedUntil`: Google refused such a token, as it does for
//!   a public holiday calendar (#4018). Until this instant the calendar is
//!   listed in full each pass and no token is kept, so a pass does not pay for
//!   a refused request first.
//!
//! A token that worked and is later refused is an ordinary expiry: one full
//! listing, nothing suspended. A row without the keys (every row an older
//! build or the phone wrote) reads as an ordinary calendar, and every other
//! metadata key rides along.

use std::collections::HashMap;

use rusqlite::{Connection, params};
use serde_json::{Value, json};

use super::google::{Pulled, apply_events};
use crate::api::calendar_records::CalendarZone;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::SOURCE_TYPE;
use crate::domain::calendar_items::write::live_payload;
use crate::domain::calendar_items::zone::LocalZone;
use crate::domain::notes::{failed, iso, next_clock};
use crate::storage::nested_tx;
use crate::storage::repositories::instants::to_epoch_ms;
use crate::storage::repositories::{Change, sync_items};
use crate::sync::outbox;

/// `UNSUPPORTED_RETRY_MS`: how long a refused unproven token suspends
/// incremental requests.
pub const RETRY_MS: i64 = 7 * 24 * 60 * 60 * 1000;
const UNPROVEN: &str = "cursorUnproven";
const UNSUPPORTED_UNTIL: &str = "incrementalUnsupportedUntil";

/// How a pass listed the calendar.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Listing {
    /// With the stored token.
    Incremental,
    /// Without a token: the first pass, or the one after a refused token.
    Full,
    /// Without a token while incremental requests are suspended: the answer's
    /// token is not kept and the record is left as it is.
    Suspended,
}

/// `isIncrementalSuspended`.
pub fn suspended(metadata: &Value, now_ms: i64) -> bool {
    metadata
        .get(UNSUPPORTED_UNTIL)
        .and_then(Value::as_str)
        .and_then(to_epoch_ms)
        .is_some_and(|until| until > now_ms)
}

/// `withKeys`: `None` drops the key; an object left empty is `null`.
fn with_keys(metadata: &Value, keys: Vec<(&str, Option<Value>)>) -> Value {
    let mut next = metadata.as_object().cloned().unwrap_or_default();
    for (key, value) in keys {
        match value {
            Some(value) => next.insert(key.to_owned(), value),
            None => next.remove(key),
        };
    }
    if next.is_empty() {
        Value::Null
    } else {
        Value::Object(next)
    }
}

/// `afterFullListing`: whatever token the listing stored is untried.
pub fn after_full_listing(metadata: &Value, stored_cursor: bool) -> Value {
    with_keys(
        metadata,
        vec![
            (UNPROVEN, stored_cursor.then_some(Value::Bool(true))),
            (UNSUPPORTED_UNTIL, None),
        ],
    )
}

/// `afterIncrementalPass`: Google answered the token with a new one.
pub fn after_incremental_pass(metadata: &Value) -> Value {
    with_keys(metadata, vec![(UNPROVEN, None)])
}

/// `afterCursorRefused`: the record and whether the refused token had never
/// worked, which suspends incremental requests for [`RETRY_MS`].
pub fn after_cursor_refused(metadata: &Value, now_ms: i64) -> Result<(Value, bool), StorageError> {
    let unsupported = metadata.get(UNPROVEN) == Some(&Value::Bool(true));
    let until = if unsupported {
        Some(json!(iso(now_ms + RETRY_MS)?))
    } else {
        None
    };
    Ok((
        with_keys(metadata, vec![(UNPROVEN, None), (UNSUPPORTED_UNTIL, until)]),
        unsupported,
    ))
}

#[allow(clippy::too_many_arguments)]
/// `syncGoogleCalendarSourceInner` after the list call, with the token's
/// record: every event, then the source's cursor, record, status and time. A
/// source disconnected, or turned off meanwhile when it was on before the pull
/// (`selected_before`), takes nothing.
pub fn apply_listing(
    conn: &Connection,
    source_id: &str,
    selected_before: bool,
    calendar_id: &str,
    raw_events: &[Value],
    next_cursor: Option<&str>,
    listing: Listing,
    zone: &dyn LocalZone,
    zone_id: &str,
    named: &HashMap<String, CalendarZone>,
    device_id: &str,
    now_ms: i64,
) -> Result<Pulled, StorageError> {
    if !syncable(conn, source_id, selected_before)? {
        return Ok(Pulled::default());
    }
    let pulled = apply_events(
        conn,
        source_id,
        calendar_id,
        raw_events,
        zone,
        zone_id,
        named,
        device_id,
        now_ms,
    )?;
    let cursor = match listing {
        Listing::Suspended => None,
        Listing::Incremental | Listing::Full => next_cursor,
    };
    let at = iso(now_ms)?;
    write_source(conn, source_id, device_id, now_ms, |metadata| {
        let next = match listing {
            Listing::Incremental => after_incremental_pass(metadata),
            Listing::Full => after_full_listing(metadata, cursor.is_some()),
            Listing::Suspended => metadata.clone(),
        };
        let changes = vec![
            ("syncCursor", Change::Set(json!(cursor))),
            ("syncStatus", Change::Set(json!("ok"))),
            ("lastSyncedAt", Change::Set(json!(at))),
            // `lastError: null` (`sync-service.ts:651`): a pull that landed clears the failure.
            ("lastError", Change::Set(Value::Null)),
        ];
        Ok((changes, next, ()))
    })?;
    Ok(pulled)
}

/// `restartAfterRefusedCursor`'s write: Google refused the stored token, or
/// answered an incremental request without a new one. The token goes, the row
/// reads `pending` until the full listing that follows lands, and the record
/// says whether incremental requests are now suspended. `None` for a source
/// disconnected, or turned off meanwhile when it was on before (`selected_before`), which is
/// not listed again.
pub fn cursor_refused(
    conn: &Connection,
    source_id: &str,
    selected_before: bool,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<bool>, StorageError> {
    if !syncable(conn, source_id, selected_before)? {
        return Ok(None);
    }
    write_source(conn, source_id, device_id, now_ms, |metadata| {
        let (next, unsupported) = after_cursor_refused(metadata, now_ms)?;
        let changes = vec![
            ("syncCursor", Change::Set(Value::Null)),
            ("syncStatus", Change::Set(json!("pending"))),
        ];
        Ok((changes, next, unsupported))
    })
}

/// The synced source row's cursor, status, time and `lastError` (`saveSource` /
/// `recordSyncError`: `null` after a pull that landed, the failure's text after one that failed).
/// `last_error` `None` leaves `lastError` as it is.
pub fn set_source_cursor(
    conn: &Connection,
    source_id: &str,
    cursor: Option<&str>,
    status: &str,
    last_error: Option<Option<&str>>,
    device_id: &str,
    now_ms: i64,
) -> Result<(), StorageError> {
    let at = iso(now_ms)?;
    write_source(conn, source_id, device_id, now_ms, |metadata| {
        let mut changes = vec![
            ("syncCursor", Change::Set(json!(cursor))),
            ("syncStatus", Change::Set(json!(status))),
            ("lastSyncedAt", Change::Set(json!(at))),
        ];
        if let Some(last_error) = last_error {
            changes.push(("lastError", Change::Set(json!(last_error))));
        }
        Ok((changes, metadata.clone(), ()))
    })?;
    Ok(())
}

/// One local edit of the synced source row: `edit` gets the stored `metadata`
/// and names the other keys; the record is written only when it changed.
fn write_source<T>(
    conn: &Connection,
    source_id: &str,
    device_id: &str,
    now_ms: i64,
    edit: impl FnOnce(&Value) -> Result<(Vec<(&'static str, Change)>, Value, T), StorageError>,
) -> Result<Option<T>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let Some(stored) = live_payload(&tx, SOURCE_TYPE, source_id)? else {
        return Ok(None);
    };
    let metadata = stored.get("metadata").cloned().unwrap_or(Value::Null);
    let (mut changes, next, out) = edit(&metadata)?;
    if next != metadata {
        changes.push(("metadata", Change::Set(next)));
    }
    changes.push(("modifiedAt", Change::Set(json!(iso(now_ms)?))));
    changes.push(("clock", Change::Set(next_clock(&stored, device_id)?)));
    sync_items::apply_local_edit_in(&tx, SOURCE_TYPE, source_id, &changes, now_ms)?;
    outbox::enqueue(&tx, &outbox::Change::upsert(SOURCE_TYPE, source_id), now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Some(out))
}

/// `rereadSyncableSource`: still here and, if selected before the pull, still selected.
pub(super) fn syncable(
    conn: &Connection,
    source_id: &str,
    selected_before: bool,
) -> Result<bool, StorageError> {
    conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM calendar_sources WHERE id = ?1 AND archived_at IS NULL AND deleted_at IS NULL AND (is_selected = 1 OR ?2 = 0))",
        params![source_id, selected_before],
        |row| row.get(0),
    )
    .map_err(failed)
}

#[cfg(test)]
#[path = "google_incremental_tests.rs"]
mod tests;

#[allow(clippy::too_many_arguments)]
/// `syncGoogleCalendarSourceInner` after the list call: every event, then the source's cursor,
/// status and time. A source disconnected or turned off meanwhile takes nothing (reread).
pub fn apply_pull(
    conn: &Connection,
    source_id: &str,
    calendar_id: &str,
    raw_events: &[Value],
    next_cursor: Option<&str>,
    zone: &dyn LocalZone,
    zone_id: &str,
    named: &HashMap<String, CalendarZone>,
    device_id: &str,
    now_ms: i64,
) -> Result<Pulled, StorageError> {
    if !syncable(conn, source_id, true)? {
        return Ok(Pulled::default());
    }
    let pulled = apply_events(
        conn,
        source_id,
        calendar_id,
        raw_events,
        zone,
        zone_id,
        named,
        device_id,
        now_ms,
    )?;
    set_source_cursor(
        conn,
        source_id,
        next_cursor,
        "ok",
        Some(None),
        device_id,
        now_ms,
    )?;
    Ok(pulled)
}
