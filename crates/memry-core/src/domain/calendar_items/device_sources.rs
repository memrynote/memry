//! Device-local calendar sources (migration 0053): the macOS Calendar "This Mac" account and its
//! calendars, which desktop keeps as `calendar_sources` rows it never enqueues
//! (`eventkit-mirror.ts:33-39`). Here they live in `calendar_device_sources`, outside the
//! `sync_items` projection, so a projection rebuild leaves them alone, and nothing in this module
//! writes `sync_items` or the outbox. Their events are this device's mirror in
//! `calendar_local_events`, written like an ICS feed's (`ics::apply_feed`).

use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;

/// `DEVICE_LOCAL_CALENDAR_PROVIDERS.sources` (`packages/contracts/src/calendar-api.ts`).
pub const DEVICE_PROVIDERS: &[&str] = &["apple-eventkit"];

/// Every calendar source, synced and device-local, as one relation with the `calendar_sources`
/// columns the readers use. A device row whose id a synced row also holds is left out: device ids
/// never sync (`DEVICE_LOCAL_CALENDAR_PROVIDERS`), so the synced row wins the impossible collision
/// instead of doubling its events.
pub const ALL_SOURCES: &str = "(
    SELECT id, provider, kind, account_id, remote_id, title, timezone, color, is_primary,
           is_selected, is_memry_managed, metadata, archived_at, deleted_at
      FROM calendar_sources
    UNION ALL
    SELECT id, provider, kind, account_id, remote_id, title, timezone, color, is_primary,
           is_selected, is_memry_managed, metadata, archived_at, NULL
      FROM calendar_device_sources
     WHERE id NOT IN (SELECT id FROM calendar_sources))";

/// One `calendar_device_sources` row. `created_at` and `modified_at` are epoch milliseconds.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceSource {
    pub id: String,
    pub provider: String,
    pub kind: String,
    pub account_id: Option<String>,
    pub remote_id: String,
    pub title: String,
    pub timezone: Option<String>,
    pub color: Option<String>,
    pub is_primary: bool,
    pub is_selected: bool,
    pub is_memry_managed: bool,
    pub sync_status: String,
    pub last_synced_at: Option<String>,
    pub last_error: Option<String>,
    pub metadata_json: Option<String>,
    pub archived_at: Option<String>,
    pub created_at: i64,
    pub modified_at: i64,
}

/// One occurrence of a device calendar's event, as the shell read it. JSON fields are JSON text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceEvent {
    pub remote_event_id: String,
    pub title: String,
    pub description: Option<String>,
    pub location: Option<String>,
    pub start_at: String,
    pub end_at: Option<String>,
    pub timezone: Option<String>,
    pub is_all_day: bool,
    pub status: String,
    pub recurrence_rule_json: Option<String>,
    pub attendees_json: Option<String>,
    pub reminders_json: Option<String>,
    pub conference_data_json: Option<String>,
    pub raw_payload_json: Option<String>,
}

/// What a device last saw of an account (`recordAppleAccountState`).
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct AccountState {
    /// `None` when it could not be read: the last known one stays.
    pub permission: Option<String>,
    /// `None`: derived from the permission. `Some(None)`: readable.
    pub error: Option<Option<String>>,
    pub synced_at: Option<String>,
    /// The row to create when none exists (connect). Without it, a disconnected device stays
    /// disconnected.
    pub create: Option<DeviceSource>,
}

fn invalid(what: String) -> StorageError {
    StorageError::Invalid { what }
}

const COLUMNS: &str = "id, provider, kind, account_id, remote_id, title, timezone, color,
    is_primary, is_selected, is_memry_managed, sync_status, last_synced_at, last_error, metadata,
    archived_at, created_at, modified_at";

fn row(row: &rusqlite::Row<'_>) -> rusqlite::Result<DeviceSource> {
    Ok(DeviceSource {
        id: row.get(0)?,
        provider: row.get(1)?,
        kind: row.get(2)?,
        account_id: row.get(3)?,
        remote_id: row.get(4)?,
        title: row.get(5)?,
        timezone: row.get(6)?,
        color: row.get(7)?,
        is_primary: row.get(8)?,
        is_selected: row.get(9)?,
        is_memry_managed: row.get(10)?,
        sync_status: row.get(11)?,
        last_synced_at: row.get(12)?,
        last_error: row.get(13)?,
        metadata_json: row.get(14)?,
        archived_at: row.get(15)?,
        created_at: row.get::<_, Option<i64>>(16)?.unwrap_or(0),
        modified_at: row.get::<_, Option<i64>>(17)?.unwrap_or(0),
    })
}

/// One device source by id.
pub fn get(conn: &Connection, id: &str) -> Result<Option<DeviceSource>, StorageError> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM calendar_device_sources WHERE id = ?1"),
        [id],
        row,
    )
    .optional()
    .map_err(failed)
}

/// Every device source of `provider`, by id.
pub fn list(conn: &Connection, provider: &str) -> Result<Vec<DeviceSource>, StorageError> {
    let mut stmt = conn
        .prepare(&format!(
            "SELECT {COLUMNS} FROM calendar_device_sources WHERE provider = ?1 ORDER BY id"
        ))
        .map_err(failed)?;
    stmt.query_map([provider], row)
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)
}

/// Writes `source` whole (`upsertCalendarSource` for a device-local provider). A row that exists
/// keeps its `created_at`. Refused for a provider that syncs its sources, and for an id a synced
/// source holds.
pub fn upsert(conn: &Connection, source: &DeviceSource) -> Result<(), StorageError> {
    if !DEVICE_PROVIDERS.contains(&source.provider.as_str()) {
        return Err(invalid(format!(
            "{} calendars are synced, not device-local",
            source.provider
        )));
    }
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let synced: bool = tx
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM calendar_sources WHERE id = ?1)",
            [&source.id],
            |r| r.get(0),
        )
        .map_err(failed)?;
    if synced {
        return Err(invalid(format!(
            "calendar source {} is a synced source",
            source.id
        )));
    }
    tx.execute(
        &format!(
            "INSERT INTO calendar_device_sources ({COLUMNS})
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18)
             ON CONFLICT(id) DO UPDATE SET provider = excluded.provider, kind = excluded.kind,
               account_id = excluded.account_id, remote_id = excluded.remote_id,
               title = excluded.title, timezone = excluded.timezone, color = excluded.color,
               is_primary = excluded.is_primary, is_selected = excluded.is_selected,
               is_memry_managed = excluded.is_memry_managed, sync_status = excluded.sync_status,
               last_synced_at = excluded.last_synced_at, last_error = excluded.last_error,
               metadata = excluded.metadata, archived_at = excluded.archived_at,
               modified_at = excluded.modified_at"
        ),
        params![
            source.id,
            source.provider,
            source.kind,
            source.account_id,
            source.remote_id,
            source.title,
            source.timezone,
            source.color,
            source.is_primary,
            source.is_selected,
            source.is_memry_managed,
            source.sync_status,
            source.last_synced_at,
            source.last_error,
            source.metadata_json,
            source.archived_at,
            source.created_at,
            source.modified_at,
        ],
    )
    .map_err(failed)?;
    tx.commit().map_err(failed)
}

/// Deletes the sources `ids` names with their events (`removeAppleCalendarData`, and
/// `reconcileAppleCalendars`' stale rows), and the routing rows the Electron import left for their
/// calendars (`calendar_device_calendars`), so no event is routed to a calendar that is gone.
/// Returns how many sources went.
pub fn remove(conn: &Connection, ids: &[String]) -> Result<usize, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut removed = 0;
    for id in ids {
        tx.execute(
            "DELETE FROM calendar_device_calendars WHERE (provider, remote_id) IN
               (SELECT provider, remote_id FROM calendar_device_sources
                 WHERE id = ?1 AND kind = 'calendar')",
            [id],
        )
        .map_err(failed)?;
        tx.execute(
            "DELETE FROM calendar_local_events WHERE source_id = ?1
               AND source_id IN (SELECT id FROM calendar_device_sources)",
            [id],
        )
        .map_err(failed)?;
        removed += tx
            .execute("DELETE FROM calendar_device_sources WHERE id = ?1", [id])
            .map_err(failed)?;
    }
    tx.commit().map_err(failed)?;
    Ok(removed)
}

/// `recordAppleCalendarRead`: one calendar's read outcome, `Ok(at)` or `Err(code)`. Returns whether
/// the row exists.
pub fn record_read(
    conn: &Connection,
    id: &str,
    outcome: Result<&str, &str>,
    now_ms: i64,
) -> Result<bool, StorageError> {
    let updated = match outcome {
        Ok(at) => conn.execute(
            "UPDATE calendar_device_sources SET sync_status = 'ok', last_synced_at = ?2,
               last_error = NULL, modified_at = ?3 WHERE id = ?1",
            params![id, at, now_ms],
        ),
        Err(code) => conn.execute(
            "UPDATE calendar_device_sources SET sync_status = 'error', last_error = ?2,
               modified_at = ?3 WHERE id = ?1",
            params![id, code, now_ms],
        ),
    }
    .map_err(failed)?;
    Ok(updated > 0)
}

/// `permissionErrorCode`: the `lastError` code the settings panel localizes.
fn permission_error(permission: &str) -> Option<String> {
    (permission != "full_access").then(|| format!("permission_{permission}"))
}

fn metadata_object(json: Option<&str>) -> Map<String, Value> {
    json.and_then(|m| serde_json::from_str::<Value>(m).ok())
        .and_then(|m| match m {
            Value::Object(map) => Some(map),
            _ => None,
        })
        .unwrap_or_default()
}

/// `recordAppleAccountState`: the account row `id` with what this device last saw. Creates it
/// only from `state.create`; writes nothing when nothing changed. Returns the row and whether it
/// was written, or `None` for a device with no such account.
pub fn record_account_state(
    conn: &Connection,
    id: &str,
    state: AccountState,
    now_ms: i64,
) -> Result<Option<(DeviceSource, bool)>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let existing = get(&tx, id)?;
    let Some(base) = existing.clone().or(state.create) else {
        return Ok(None);
    };
    let mut metadata = metadata_object(base.metadata_json.as_deref());
    let permission = state
        .permission
        .or_else(|| {
            existing.as_ref().and_then(|row| {
                metadata_object(row.metadata_json.as_deref())
                    .get("permission")
                    .and_then(Value::as_str)
                    .map(str::to_owned)
            })
        })
        .unwrap_or_else(|| "not_determined".to_owned());
    let error = state.error.unwrap_or_else(|| permission_error(&permission));
    metadata.insert("permission".to_owned(), Value::String(permission));
    let next = DeviceSource {
        sync_status: if error.is_some() { "error" } else { "ok" }.to_owned(),
        last_error: error,
        last_synced_at: state.synced_at.or(base.last_synced_at.clone()),
        metadata_json: Some(Value::Object(metadata).to_string()),
        modified_at: now_ms,
        ..base
    };
    if let Some(row) = existing
        && row.sync_status == next.sync_status
        && row.last_error == next.last_error
        && row.last_synced_at == next.last_synced_at
        && metadata_object(row.metadata_json.as_deref())
            == metadata_object(next.metadata_json.as_deref())
    {
        return Ok(Some((row, false)));
    }
    upsert(&tx, &next)?;
    tx.commit().map_err(failed)?;
    Ok(Some((next, true)))
}

/// `applyEventKitEvents`: the source's mirror equals `events` inside the window that starts at
/// `window_start`; rows that ended before it stay, as for every mirror. Returns how many rows
/// changed, or `None` when `source_id` is not a device source.
pub fn apply_events(
    conn: &Connection,
    source_id: &str,
    events: &[DeviceEvent],
    window_start: &str,
    now_ms: i64,
) -> Result<Option<usize>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if get(&tx, source_id)?.is_none() {
        return Ok(None);
    }
    let existing: Vec<(String, String, Option<String>)> = {
        let mut stmt = tx
            .prepare("SELECT id, start_at, end_at FROM calendar_local_events WHERE source_id = ?1")
            .map_err(failed)?;
        stmt.query_map([source_id], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .map_err(failed)?
            .collect::<Result<_, _>>()
            .map_err(failed)?
    };
    let mut seen = std::collections::HashSet::new();
    let mut changed = 0;
    for event in events {
        let id = format!(
            "calendar_external_event:{source_id}:{}",
            event.remote_event_id
        );
        if !seen.insert(id.clone()) {
            continue;
        }
        changed += tx
            .execute(
                "INSERT INTO calendar_local_events (id, source_id, remote_event_id, title,
                   description, location, start_at, end_at, timezone, is_all_day, status,
                   recurrence_rule, attendees, reminders, conference_data, raw_payload, modified_at)
                 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17)
                 ON CONFLICT(id) DO UPDATE SET title = excluded.title,
                   description = excluded.description, location = excluded.location,
                   start_at = excluded.start_at, end_at = excluded.end_at,
                   timezone = excluded.timezone, is_all_day = excluded.is_all_day,
                   status = excluded.status, recurrence_rule = excluded.recurrence_rule,
                   attendees = excluded.attendees, reminders = excluded.reminders,
                   conference_data = excluded.conference_data,
                   raw_payload = excluded.raw_payload, modified_at = excluded.modified_at
                 WHERE calendar_local_events.title IS NOT excluded.title
                   OR calendar_local_events.description IS NOT excluded.description
                   OR calendar_local_events.location IS NOT excluded.location
                   OR calendar_local_events.start_at IS NOT excluded.start_at
                   OR calendar_local_events.end_at IS NOT excluded.end_at
                   OR calendar_local_events.timezone IS NOT excluded.timezone
                   OR calendar_local_events.is_all_day IS NOT excluded.is_all_day
                   OR calendar_local_events.status IS NOT excluded.status
                   OR calendar_local_events.recurrence_rule IS NOT excluded.recurrence_rule
                   OR calendar_local_events.attendees IS NOT excluded.attendees
                   OR calendar_local_events.reminders IS NOT excluded.reminders
                   OR calendar_local_events.conference_data IS NOT excluded.conference_data
                   OR calendar_local_events.raw_payload IS NOT excluded.raw_payload",
                params![
                    id,
                    source_id,
                    event.remote_event_id,
                    event.title,
                    event.description,
                    event.location,
                    event.start_at,
                    event.end_at,
                    event.timezone,
                    event.is_all_day,
                    event.status,
                    event.recurrence_rule_json,
                    event.attendees_json,
                    event.reminders_json,
                    event.conference_data_json,
                    event.raw_payload_json,
                    now_ms,
                ],
            )
            .map_err(failed)?;
    }
    for (id, start, end) in existing {
        if seen.contains(&id) || end.as_deref().unwrap_or(&start) < window_start {
            continue;
        }
        tx.execute("DELETE FROM calendar_local_events WHERE id = ?1", [&id])
            .map_err(failed)?;
        changed += 1;
    }
    tx.commit().map_err(failed)?;
    Ok(Some(changed))
}

/// `purgeAppleCalendarEvents`: drops the mirrored events of the device sources `ids` names.
/// Returns how many went.
pub fn purge_events(conn: &Connection, ids: &[String]) -> Result<usize, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    let mut purged = 0;
    for id in ids {
        purged += tx
            .execute(
                "DELETE FROM calendar_local_events WHERE source_id = ?1
                   AND source_id IN (SELECT id FROM calendar_device_sources)",
                [id],
            )
            .map_err(failed)?;
    }
    tx.commit().map_err(failed)?;
    Ok(purged)
}
