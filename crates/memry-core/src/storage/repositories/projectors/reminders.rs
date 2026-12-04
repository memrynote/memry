//! `reminder` (chapter 13 §13.7.12, data-model §A.4).
//!
//! `triggeredAt` is deliberately absent from the payload and from the row: each
//! device shows its own notification, so a synced value would suppress it on a
//! device that never displayed it. Scheduling bookkeeping lives in
//! `local_notifications`, which is device-local and never synced. **Dismiss and
//! snooze state does sync** and lives here.
//!
//! `remind_at`, `dismissed_at` and `snoozed_until` stay TEXT: they are
//! wall-clock values on the wire and converting them would invent a timezone
//! (§A.6).
//!
//! An anchored `note_date` row's `remind_at` is device-local ([`local_fire_time`]):
//! the projection holds this device's own value and an inbound payload's
//! `remindAt` is ignored for it.
//!
//! Null tolerance in the field table below follows [`super`]'s rule: an
//! optional field is `opt_null`, because a projector substitutes and never
//! refuses (§13.3, §A.4, spec-defect 53).

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;

use super::super::schema::{Field, Kind, Object, ProjectionError, read_fields};
use super::{ItemContext, clock_text, failed, instant, number, text, text_or_default};

const REMINDER_FIELDS: &[Field] = &[
    Field::opt_null("targetType", Kind::Text),
    Field::opt_null("targetId", Kind::Text),
    Field::opt_null("remindAt", Kind::Text),
    Field::opt_null("anchorId", Kind::Text),
    Field::opt_null("highlightText", Kind::Text),
    Field::opt_null("highlightStart", Kind::Number),
    Field::opt_null("highlightEnd", Kind::Number),
    Field::opt_null("title", Kind::Text),
    Field::opt_null("note", Kind::Text),
    Field::opt_null("status", Kind::Text),
    Field::opt_null("dismissedAt", Kind::Text),
    Field::opt_null("snoozedUntil", Kind::Text),
    Field::opt_null("clock", Kind::Clock),
    Field::opt_null("createdAt", Kind::Text),
    Field::opt_null("modifiedAt", Kind::Text),
];

/// Whether a reminder's fire time is this device's own, not the payload's.
///
/// An anchored `note_date` row's `remindAt` is derived on each device from the
/// note's date pill at 09:00 local time (`note_dates::sync`), so two devices in
/// different zones hold different instants. Desktop never pushes it and ignores
/// it on apply (`packages/sync-client/src/reminder-outbound.ts:63`,
/// `item-handlers/reminder-handler.ts:59-82`): a synced value would move the
/// other device's time, and its next derive would reset its dismissal. An
/// unanchored `note_date` row holds a time the user set, and it syncs.
pub(crate) fn local_fire_time(target_type: &str, anchor_id: Option<&str>) -> bool {
    target_type == "note_date" && anchor_id.is_some_and(|id| !id.is_empty())
}

pub fn read_reminder(parsed: &Object) -> Result<Object, ProjectionError> {
    read_fields("reminder", parsed, REMINDER_FIELDS)
}

pub fn project_reminder(
    conn: &Connection,
    item: ItemContext<'_>,
    view: &Object,
) -> Result<(), StorageError> {
    let target_type = text_or_default(view, "targetType", "");
    let anchor_id = text(view, "anchorId");
    // A local fire time keeps the row's own value; a new row has none until
    // `note_dates::sync` derives it. An older payload's `remindAt` is ignored.
    let local = local_fire_time(&target_type, anchor_id.as_deref());
    let remind_at = if local {
        String::new()
    } else {
        text_or_default(view, "remindAt", "")
    };
    conn.execute(
        "INSERT INTO reminders (
             id, target_type, target_id, remind_at, anchor_id, highlight_text,
             highlight_start, highlight_end, title, note, status, dismissed_at,
             snoozed_until, created_at, modified_at, clock, synced_at, deleted_at
         ) VALUES (
             ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
             ?16, ?17, ?18
         )
         ON CONFLICT(id) DO UPDATE SET
             target_type = excluded.target_type,
             target_id = excluded.target_id,
             remind_at = CASE WHEN ?19 THEN reminders.remind_at ELSE excluded.remind_at END,
             anchor_id = excluded.anchor_id,
             highlight_text = excluded.highlight_text,
             highlight_start = excluded.highlight_start,
             highlight_end = excluded.highlight_end,
             title = excluded.title,
             note = excluded.note,
             status = excluded.status,
             dismissed_at = excluded.dismissed_at,
             snoozed_until = excluded.snoozed_until,
             created_at = excluded.created_at,
             modified_at = excluded.modified_at,
             clock = excluded.clock,
             synced_at = excluded.synced_at,
             deleted_at = excluded.deleted_at",
        params![
            item.item_id,
            target_type,
            text_or_default(view, "targetId", ""),
            remind_at,
            anchor_id,
            text(view, "highlightText"),
            number(view, "highlightStart"),
            number(view, "highlightEnd"),
            text(view, "title"),
            text(view, "note"),
            text_or_default(view, "status", "pending"),
            text(view, "dismissedAt"),
            text(view, "snoozedUntil"),
            instant(view, "createdAt"),
            instant(view, "modifiedAt"),
            clock_text(view),
            item.synced_at,
            item.deleted_at,
            local,
        ],
    )
    .map_err(failed)?;
    Ok(())
}
