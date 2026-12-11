//! Stage 36d2: `reminders` and `saved_filters`. Each row becomes the record its handler pushes:
//! the drizzle row, key for key in schema order (`filter-handler.ts:96-105`), a reminder through
//! `toOutboundReminderPayload` (`reminder-outbound.ts:55-65`), which drops the device-local
//! `triggeredAt`, sends `triggered` as `pending` and leaves out the `remindAt` of an anchored
//! date-pill reminder.
//!
//! What that leaves out stays on this device as the core keeps it: a `triggered` reminder (this
//! device showed it, `lib/reminders.ts:882-905`) becomes `reminder_fires` rows, so the core,
//! which reads the imported row as `pending`, does not show it again; an anchored reminder keeps
//! the fire time Electron derived here (the projection leaves it empty, `projectors/reminders.rs`).

use memry_core::storage::import::{ImportLocalFireTime, ImportRecord, ImportReminderFire};
use memry_core::storage::repositories::instants::to_epoch_ms;
use serde_json::Value;

use super::inbox::{Columns, Kind, payload, payload_records, select};
use super::records::{records, text};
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
    let (fires, unreadable) = fires(ctx)?;
    let times = local_fire_times(ctx)?;
    ctx.writer.put_reminder_state(&fires, &times)?;
    if unreadable > 0 {
        stats
            .notices
            .push(("triggeredRemindersWithoutInstant", unreadable));
    }
    Ok(stats)
}

pub fn saved_filters(ctx: &mut TableCtx<'_>) -> Result<TableStats, ImportError> {
    refuse_if_owed(ctx, &SAVED_FILTERS)?;
    payload_records(ctx, "saved_filters", "filter", FILTER_COLUMNS, "")
}

/// The fires of each `triggered` reminder: its `remindAt`, the instant the core reads for the
/// `pending` it imports as, and its `snoozedUntil` when set, the instant a snoozed reminder
/// fired for (the fire keeps it, `lib/reminders.ts:888-895`). `fired_at` is `triggeredAt`, else
/// the import's time. Also the count of triggered rows with neither instant readable, which the
/// core can never fire.
fn fires(ctx: &TableCtx<'_>) -> Result<(Vec<ImportReminderFire>, u64), ImportError> {
    let mut stmt = ctx
        .source
        .prepare(
            "SELECT id, remind_at, snoozed_until, triggered_at FROM reminders
              WHERE status = 'triggered' ORDER BY rowid",
        )
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let (mut fires, mut unreadable) = (Vec::new(), 0);
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        let id = read_source_id(row, SourceDb::Data, "reminders", "id")?;
        let instant =
            |column| Ok::<_, ImportError>(text(row, column)?.and_then(|t| to_epoch_ms(&t)));
        let fired_at_ms = instant("triggered_at")?.unwrap_or(ctx.now_ms);
        let mut instants = vec![instant("remind_at")?, instant("snoozed_until")?];
        instants.dedup();
        let before = fires.len();
        fires.extend(
            instants
                .into_iter()
                .flatten()
                .map(|fired_for_ms| ImportReminderFire {
                    reminder_id: id.clone(),
                    fired_for_ms,
                    fired_at_ms,
                }),
        );
        if fires.len() == before {
            unreadable += 1;
        }
    }
    Ok((fires, unreadable))
}

fn local_fire_times(ctx: &TableCtx<'_>) -> Result<Vec<ImportLocalFireTime>, ImportError> {
    let mut stmt = ctx
        .source
        .prepare(&format!(
            "SELECT id, remind_at FROM reminders WHERE {ANCHORED} ORDER BY rowid"
        ))
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut rows = stmt
        .query([])
        .map_err(|e| source_error(SourceDb::Data, e))?;
    let mut times = Vec::new();
    while let Some(row) = rows.next().map_err(|e| source_error(SourceDb::Data, e))? {
        if let Some(remind_at) = text(row, "remind_at")? {
            times.push(ImportLocalFireTime {
                reminder_id: read_source_id(row, SourceDb::Data, "reminders", "id")?,
                remind_at,
            });
        }
    }
    Ok(times)
}
