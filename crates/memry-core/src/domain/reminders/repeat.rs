//! Repeat notifications for already-fired reminders that the user has not
//! dismissed, snoozed, or handled in Inbox.
//!
//! Device-local only: repeat timestamps live in `reminder_fire_repeats` (data
//! migration 0055), falling back to `reminder_fires.fired_at_ms` for fires
//! recorded before migration 0055. Repeats never create duplicate inbox items
//! and stop after [`REPEAT_MAX_AGE_MS`] (24 hours).

use rusqlite::{Connection, OptionalExtension as _, params};

use crate::api::errors::StorageError;
use crate::domain::inbox;
use crate::storage::repositories::{instants, sync_items};

use super::fire::inbox_id;
use super::queries::{failed, fire_instant, get, target_of};
use super::{DueReminder, STATUS_PENDING, STATUS_SNOOZED};

/// Safety cap: stop repeating a fired reminder once 24 hours have elapsed
/// since it originally fired.
pub const REPEAT_MAX_AGE_MS: i64 = 86_400_000;

/// Already-fired reminders due for a repeat notification at `now_ms`.
///
/// A reminder repeats only when:
/// - it is live and still `pending` or `snoozed` (not dismissed or deleted),
/// - the recorded `fired_for_ms` still matches its current fire instant (not
///   re-snoozed or rescheduled to a newer instant),
/// - `now_ms - fired_at_ms < REPEAT_MAX_AGE_MS`,
/// - `now_ms - COALESCE(last_notified_at_ms, fired_at_ms) >= repeat_interval_ms`,
/// - its linked inbox item (`inbox_rem_<id>_<fired_for_ms>`), if present, has
///   not been deleted, archived, filed, or snoozed.
pub fn due_repeats(
    conn: &Connection,
    now_ms: i64,
    repeat_interval_ms: i64,
) -> Result<Vec<DueReminder>, StorageError> {
    if repeat_interval_ms <= 0 {
        return Ok(Vec::new());
    }
    let mut stmt = conn
        .prepare(
            "SELECT f.reminder_id, f.fired_for_ms, f.fired_at_ms,
                    COALESCE(rfr.last_notified_at_ms, f.fired_at_ms),
                    r.status, r.remind_at, r.snoozed_until
               FROM reminder_fires f
               JOIN reminders r ON r.id = f.reminder_id
               LEFT JOIN reminder_fire_repeats rfr
                 ON rfr.reminder_id = f.reminder_id AND rfr.fired_for_ms = f.fired_for_ms
              WHERE r.deleted_at IS NULL AND r.status IN (?1, ?2)
              ORDER BY f.fired_for_ms, f.reminder_id",
        )
        .map_err(failed)?;
    let rows = stmt
        .query_map(params![STATUS_PENDING, STATUS_SNOOZED], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, i64>(1)?,
                row.get::<_, i64>(2)?,
                row.get::<_, i64>(3)?,
                row.get::<_, String>(4)?,
                row.get::<_, String>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;

    let mut due = Vec::new();
    for (
        reminder_id,
        fired_for_ms,
        fired_at_ms,
        last_notified_ms,
        status,
        remind_at,
        snoozed_until,
    ) in rows
    {
        if fire_instant(&status, &remind_at, snoozed_until.as_deref()) != Some(fired_for_ms) {
            continue;
        }
        let age = now_ms.saturating_sub(fired_at_ms);
        if !(0..REPEAT_MAX_AGE_MS).contains(&age) {
            continue;
        }
        if now_ms.saturating_sub(last_notified_ms) < repeat_interval_ms {
            continue;
        }
        if linked_inbox_handled(conn, &reminder_id, fired_for_ms)? {
            continue;
        }
        let Some(reminder) = get(conn, &reminder_id)? else {
            continue;
        };
        let Some(fire_at) = instants::to_iso8601(fired_for_ms) else {
            continue;
        };
        let target = target_of(conn, &reminder)?;
        due.push(DueReminder {
            reminder,
            fire_at,
            fire_at_ms: fired_for_ms,
            target_title: target.title,
            target_exists: target.exists,
            target_completed: target.completed,
            target_due_date: target.due_date,
            target_due_time: target.due_time,
            target_project: target.project_name,
        });
    }
    Ok(due)
}

/// Records that a repeat notification was sent at `now_ms`.
pub fn mark_repeat_notified(
    conn: &Connection,
    reminder_id: &str,
    fired_for_ms: i64,
    now_ms: i64,
) -> Result<(), StorageError> {
    conn.execute(
        "INSERT INTO reminder_fire_repeats (reminder_id, fired_for_ms, last_notified_at_ms)
         VALUES (?1, ?2, ?3)
         ON CONFLICT (reminder_id, fired_for_ms)
         DO UPDATE SET last_notified_at_ms = excluded.last_notified_at_ms",
        params![reminder_id, fired_for_ms, now_ms],
    )
    .map_err(failed)?;
    Ok(())
}

/// True when the fired reminder's inbox item exists and has been deleted,
/// archived, filed, or snoozed (so the user already acted on it in Inbox).
fn linked_inbox_handled(
    conn: &Connection,
    reminder_id: &str,
    fired_for_ms: i64,
) -> Result<bool, StorageError> {
    let id = inbox_id(reminder_id, fired_for_ms);
    if let Some(item) = sync_items::load(conn, inbox::ITEM_TYPE, &id)?
        && item.deleted_at.is_some()
    {
        return Ok(true);
    }
    let handled: Option<bool> = conn
        .query_row(
            "SELECT deleted_at, archived_at, filed_at, snoozed_until
               FROM inbox_items WHERE id = ?1",
            [&id],
            |row| {
                let deleted: Option<i64> = row.get(0)?;
                let archived: Option<i64> = row.get(1)?;
                let filed: Option<i64> = row.get(2)?;
                let snoozed: Option<i64> = row.get(3)?;
                Ok(deleted.is_some() || archived.is_some() || filed.is_some() || snoozed.is_some())
            },
        )
        .optional()
        .map_err(failed)?;
    Ok(handled.unwrap_or(false))
}
