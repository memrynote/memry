//! The Memry-managed Google calendar (desktop `google/sync-service.ts`
//! `ensureMemryCalendarSource` :90-133, `getMemryManagedGoogleSource`
//! :197-210): the synced row of the `memrynote` calendar a desktop pass found
//! or created in the account, and the push target of an item that no binding,
//! event target or default write target routes (`resolveTargetCalendarId`).

use rusqlite::{Connection, OptionalExtension};
use serde_json::json;

use super::GOOGLE;
use super::google::{GoogleCalendar, upsert};
use super::google_discover::disconnected;
use crate::api::errors::StorageError;
use crate::domain::notes::{failed, iso};
use crate::storage::nested_tx;

/// The calendar's name, found by it in the account's list before one is
/// created (:101-104).
pub const TITLE: &str = "memrynote";

/// Writes the Memry row for `calendar` (:107-128): selected, Memry-managed,
/// no cursor, `ok`. Returns its id; `None` when the account was disconnected
/// meanwhile or already has a live Memry row, so a race never leaves two.
pub fn provision(
    conn: &Connection,
    email: &str,
    calendar: &GoogleCalendar,
    device_zone_id: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<Option<String>, StorageError> {
    let tx = nested_tx::begin(conn).map_err(failed)?;
    if disconnected(&tx, email)? || calendar_of(&tx, email)?.is_some() {
        return Ok(None);
    }
    let id = format!("google-calendar:{}", calendar.id);
    let timezone = calendar.timezone.as_deref().unwrap_or(device_zone_id);
    let fields = json!({
        "provider": GOOGLE, "kind": "calendar", "accountId": email, "remoteId": calendar.id,
        "title": calendar.title, "timezone": timezone, "color": calendar.color,
        "isPrimary": calendar.is_primary, "isSelected": true, "isMemryManaged": true,
        "syncCursor": null, "syncStatus": "ok", "lastSyncedAt": iso(now_ms)?, "metadata": null,
        "archivedAt": null,
    });
    upsert(&tx, &id, fields, None, device_id, now_ms)?;
    tx.commit().map_err(failed)?;
    Ok(Some(id))
}

/// `getMemryManagedGoogleSource(db, accountId)`: the live Memry calendar's
/// remote id.
fn calendar_of(conn: &Connection, email: &str) -> Result<Option<String>, StorageError> {
    conn.query_row(
        "SELECT remote_id FROM calendar_sources
          WHERE provider = 'google' AND kind = 'calendar' AND is_memry_managed = 1
            AND account_id = ?1 AND archived_at IS NULL AND deleted_at IS NULL
          ORDER BY id LIMIT 1",
        [email],
        |row| row.get(0),
    )
    .optional()
    .map_err(failed)
}

/// The last resort of a push routed to Google with no calendar: the Memry
/// calendar of the default account (`resolveDefaultGoogleAccountId`, the
/// first live account row by title). `None` until a desktop pass provisioned
/// it; the item waits.
pub fn target(conn: &Connection) -> Result<Option<String>, StorageError> {
    let account: Option<String> = conn
        .query_row(
            "SELECT account_id FROM calendar_sources
              WHERE provider = 'google' AND kind = 'account' AND account_id IS NOT NULL
                AND account_id != '' AND archived_at IS NULL AND deleted_at IS NULL
              ORDER BY title, id LIMIT 1",
            [],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    account.map_or(Ok(None), |email| calendar_of(conn, &email))
}
