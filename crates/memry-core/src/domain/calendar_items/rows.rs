//! Whole imported-event and binding rows, every column Electron's tables held, for the command
//! line's `calendar external list|get` and `calendar bindings list|get`
//! (`packages/app-core/src/calendar.ts` `toExternalEvent`, `toBinding`). Rich fields stay JSON
//! text and times epoch milliseconds, as stored.

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;

/// One imported event: a synced mirror, or this device's subscribed-calendar mirror
/// (`calendar_local_events`, which Electron kept in `calendar_external_events`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExternalEventRow {
    pub id: String,
    pub source_id: String,
    pub remote_event_id: String,
    pub remote_etag: Option<String>,
    pub remote_updated_at: Option<String>,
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
    pub visibility: Option<String>,
    pub color_id: Option<String>,
    pub conference_data_json: Option<String>,
    pub raw_payload_json: Option<String>,
    pub archived_at: Option<String>,
    pub synced_at: Option<i64>,
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
}

/// Every live imported event, archived ones included, by start.
pub fn external_events(conn: &Connection) -> Result<Vec<ExternalEventRow>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, source_id, remote_event_id, remote_etag, remote_updated_at, title,
                    description, location, start_at, end_at, timezone, is_all_day, status,
                    recurrence_rule, attendees, reminders, visibility, color_id, conference_data,
                    raw_payload, archived_at, synced_at, created_at, modified_at
               FROM calendar_external_events WHERE deleted_at IS NULL
             UNION ALL
             SELECT id, source_id, remote_event_id, NULL, NULL, title, description, location,
                    start_at, end_at, timezone, is_all_day, status, recurrence_rule, attendees,
                    reminders, NULL, NULL, conference_data, raw_payload, NULL, NULL, NULL,
                    modified_at
               FROM calendar_local_events
              ORDER BY start_at",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(ExternalEventRow {
                id: row.get(0)?,
                source_id: row.get(1)?,
                remote_event_id: row.get(2)?,
                remote_etag: row.get(3)?,
                remote_updated_at: row.get(4)?,
                title: row.get(5)?,
                description: row.get(6)?,
                location: row.get(7)?,
                start_at: row.get(8)?,
                end_at: row.get(9)?,
                timezone: row.get(10)?,
                is_all_day: row.get::<_, i64>(11)? != 0,
                status: row.get(12)?,
                recurrence_rule_json: row.get(13)?,
                attendees_json: row.get(14)?,
                reminders_json: row.get(15)?,
                visibility: row.get(16)?,
                color_id: row.get(17)?,
                conference_data_json: row.get(18)?,
                raw_payload_json: row.get(19)?,
                archived_at: row.get(20)?,
                synced_at: row.get(21)?,
                created_at: row.get(22)?,
                modified_at: row.get(23)?,
            })
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// One binding of a memrynote item to a provider's event.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BindingRow {
    pub id: String,
    pub source_type: String,
    pub source_id: String,
    pub provider: String,
    pub remote_calendar_id: String,
    pub remote_event_id: String,
    pub ownership_mode: String,
    pub writeback_mode: String,
    pub remote_version: Option<String>,
    pub last_local_snapshot_json: Option<String>,
    pub archived_at: Option<String>,
    pub synced_at: Option<i64>,
    /// The `createdAt` text the record carried, when it carried one.
    pub created_at_raw: Option<String>,
    pub created_at: Option<i64>,
    pub modified_at: Option<i64>,
}

/// Every live binding, archived ones included, oldest first (`findLiveBinding`'s order).
pub fn bindings(conn: &Connection) -> Result<Vec<BindingRow>, StorageError> {
    let mut stmt = conn
        .prepare(
            "SELECT id, source_type, source_id, provider, remote_calendar_id, remote_event_id,
                    ownership_mode, writeback_mode, remote_version, last_local_snapshot,
                    archived_at, synced_at, created_at_raw, created_at, modified_at
               FROM calendar_bindings WHERE deleted_at IS NULL
              ORDER BY created_at_raw, id",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map([], |row| {
            Ok(BindingRow {
                id: row.get(0)?,
                source_type: row.get(1)?,
                source_id: row.get(2)?,
                provider: row.get(3)?,
                remote_calendar_id: row.get(4)?,
                remote_event_id: row.get(5)?,
                ownership_mode: row.get(6)?,
                writeback_mode: row.get(7)?,
                remote_version: row.get(8)?,
                last_local_snapshot_json: row.get(9)?,
                archived_at: row.get(10)?,
                synced_at: row.get(11)?,
                created_at_raw: row.get(12)?,
                created_at: row.get(13)?,
                modified_at: row.get(14)?,
            })
        })
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}
