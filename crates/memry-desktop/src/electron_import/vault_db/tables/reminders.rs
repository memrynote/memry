//! Stage 36d2: `reminders` and `saved_filters`. Each row becomes the record its handler pushes:
//! the drizzle row, key for key in schema order (`filter-handler.ts:96-105`), a reminder through
//! `toOutboundReminderPayload` (`reminder-outbound.ts:55-65`), which drops the device-local
//! `triggeredAt`, sends `triggered` as `pending` and leaves out the `remindAt` of an anchored
//! date-pill reminder.
//!
//! What that leaves out stays on this device as the core keeps it: a reminder this device showed
//! (`lib/reminders.ts:882-905`) becomes `reminder_fires` rows ([`fires`]), so the core, which
//! reads a `triggered` row as `pending`, does not show it again and a dismissed or snoozed one
//! keeps its fired state; an anchored reminder keeps
//! the fire time Electron derived here (the projection leaves it empty, `projectors/reminders.rs`).

use memry_core::storage::import::{ImportLocalFireTime, ImportRecord, ImportReminderFire};
use memry_core::storage::repositories::instants::to_epoch_ms;
use rusqlite::Row;
use rusqlite::types::ValueRef;
use serde_json::Value;

use super::inbox::{Columns, Kind, payload, payload_records, select};
use super::records::records;
use super::replay::never_synced::{REMINDERS, SAVED_FILTERS, refuse_if_owed};
use super::row_dumps::synced_at;
use super::{SourceDb, TableStats, js_json};
use crate::electron_import::vault_db::source::source_error;
use crate::electron_import::vault_db::{ImportError, TableCtx, read_source_id};

/// `packages/db-schema/src/schema/reminders.ts`, `triggeredAt` left out.
const REMINDER_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("targetType", "target_type", Kind::Plain),
    ("targetId", "target_id", Kind::Plain),
    ("remindAt", "remind_at", Kind::Plain),
    ("highlightText", "highlight_text", Kind::Plain),
    ("highlightStart", "highlight_start", Kind::Plain),
    ("highlightEnd", "highlight_end", Kind::Plain),
    ("anchorId", "anchor_id", Kind::Plain),
    ("title", "title", Kind::Plain),
    ("note", "note", Kind::Plain),
    ("status", "status", Kind::Plain),
    ("dismissedAt", "dismissed_at", Kind::Plain),
    ("snoozedUntil", "snoozed_until", Kind::Plain),
    ("createdAt", "created_at", Kind::Plain),
    ("modifiedAt", "modified_at", Kind::Plain),
    ("clock", "clock", Kind::Json),
    ("syncedAt", "synced_at", Kind::Plain),
];

/// `packages/db-schema/src/schema/settings.ts` `savedFilters`.
const FILTER_COLUMNS: Columns = &[
    ("id", "id", Kind::Plain),
    ("name", "name", Kind::Plain),
    ("config", "config", Kind::Json),
    ("expression", "expression", Kind::Json),
    ("position", "position", Kind::Plain),
    ("createdAt", "created_at", Kind::Plain),
    ("clock", "clock", Kind::Json),
    ("syncedAt", "synced_at", Kind::Plain),
];

/// An anchored date-pill reminder (`payload.anchorId` truthy): its fire time is this device's.
const ANCHORED: &str = "target_type = 'note_date' AND anchor_id IS NOT NULL AND anchor_id <> ''";

pub fn reminders(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    const TABLE: &str = "reminders";
    refuse_if_owed(ctx, &REMINDERS)?;
    let mut stats = records(ctx, &select(TABLE, REMINDER_COLUMNS, ""), |row, rowid| {
        let mut payload = payload(row, REMINDER_COLUMNS, TABLE, rowid)?;
        if payload.get("status") == Some(&Value::from("triggered")) {
            payload.insert("status".into(), Value::from("pending"));
        }
        let anchored = payload.get("targetType") == Some(&Value::from("note_date"))
            && payload
                .get("anchorId")
                .and_then(Value::as_str)
                .is_some_and(|id| !id.is_empty());
        if anchored {
            payload.shift_remove("remindAt");
        }
        Ok(ImportRecord {
            item_type: "reminder",
            item_id: read_source_id(row, SourceDb::Data, TABLE, "id")?,
            payload: js_json::stringify(&Value::Object(payload)),
            synced_at: synced_at(row, TABLE, rowid)?,
        })
    })?;
    let (fires, unreadable_fires) = fires(ctx)?;
    let (times, unreadable_times) = local_fire_times(ctx)?;
    ctx.writer.put_reminder_state(&fires, &times)?;
    for (reason, count) in [
        ("reminderFireTimesUnreadable", unreadable_fires),
        ("reminderLocalTimesUnreadable", unreadable_times),
    ] {
        if count > 0 {
            stats.notices.push((reason, count));
        }
    }
    Ok(stats)
}

pub fn saved_filters(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    refuse_if_owed(ctx, &SAVED_FILTERS)?;
    payload_records(ctx, "saved_filters", "filter", FILTER_COLUMNS, "")
}

/// The fires Electron showed. A `triggered` reminder fired for its `remindAt`, the instant the
/// core reads for the `pending` it imports as, and for its `snoozedUntil` when set, the instant a
/// snoozed reminder fired for (the fire keeps it, `lib/reminders.ts:888-895`). A `dismissed` or
/// `snoozed` reminder with a `triggeredAt` fired before the user acted on it, and a dismiss or
/// snooze keeps `triggeredAt` (`:734-748`, `:768-782`): it fired for its `remindAt`, which the
/// core reads as its fired state (`triggeredAt`, the red date pill). Its `snoozedUntil` is not
/// recorded: for a snoozed row that is the next fire, and recording it would swallow it.
/// `fired_at` is `triggeredAt`, else the import's time.
///
/// Fires are device-local and never sync, so a row whose times do not read keeps its record and
/// loses only what did not read; the count of such rows is returned beside the fires.
fn fires(ctx: &TableCtx<'_>) -> Result<(Vec<ImportReminderFire>, u64), ImportError> {
    let mut stmt = ctx
        .source
        .prepare(
            "SELECT id, status, remind_at, snoozed_until, triggered_at FROM reminders
              WHERE status = 'triggered'
                 OR (status IN ('dismissed', 'snoozed') AND triggered_at IS NOT NULL)
              ORDER BY rowid",
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let (mut fires, mut unreadable) = (Vec::new(), 0);
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let id = read_source_id(row, SourceDb::Data, "reminders", "id")?;
        let triggered = matches!(row.get_ref("status"), Ok(ValueRef::Text(b"triggered")));
        let mut bad = false;
        let mut read = |column| match instant(row, column) {
            Ok(ms) => ms,
            Err(()) => {
                bad = true;
                None
            }
        };
        let fired_at = read("triggered_at");
        let mut fired_for = vec![read("remind_at")];
        if triggered {
            fired_for.push(read("snoozed_until"));
        }
        fired_for.dedup();
        let fired_for: Vec<i64> = fired_for.into_iter().flatten().collect();
        if bad || fired_for.is_empty() {
            unreadable += 1;
        }
        let fired_at_ms = fired_at.unwrap_or(ctx.now_ms);
        fires.extend(
            fired_for
                .into_iter()
                .map(|fired_for_ms| ImportReminderFire {
                    reminder_id: id.clone(),
                    fired_for_ms,
                    fired_at_ms,
                }),
        );
    }
    Ok((fires, unreadable))
}

/// A column's ISO instant in epoch ms: `Ok(None)` for `NULL`, `Err` for any value that is no
/// ISO instant.
fn instant(row: &Row<'_>, column: &str) -> Result<Option<i64>, ()> {
    match row.get_ref(column).map_err(|_| ())? {
        ValueRef::Null => Ok(None),
        ValueRef::Text(bytes) => std::str::from_utf8(bytes)
            .ok()
            .and_then(to_epoch_ms)
            .map(Some)
            .ok_or(()),
        _ => Err(()),
    }
}

/// The fire time of each anchored reminder whose `remind_at` reads as an instant, and the count
/// of those whose does not: the core derives theirs again from the note (`note_dates::sync`).
fn local_fire_times(ctx: &TableCtx<'_>) -> Result<(Vec<ImportLocalFireTime>, u64), ImportError> {
    let mut stmt = ctx
        .source
        .prepare(&format!(
            "SELECT id, remind_at FROM reminders WHERE {ANCHORED} ORDER BY rowid"
        ))
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let (mut times, mut unreadable) = (Vec::new(), 0);
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let Ok(Some(_)) = instant(row, "remind_at") else {
            unreadable += 1;
            continue;
        };
        let Ok(ValueRef::Text(remind_at)) = row.get_ref("remind_at") else {
            unreadable += 1;
            continue;
        };
        times.push(ImportLocalFireTime {
            remind_at: String::from_utf8_lossy(remind_at).into_owned(),
            reminder_id: read_source_id(row, SourceDb::Data, "reminders", "id")?,
        });
    }
    Ok((times, unreadable))
}
