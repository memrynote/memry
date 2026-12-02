//! The reminders a note's date pills arm: desktop's `syncNoteDateReminders`
//! (`apps/desktop/src/main/notes/note-date-reminders.ts`) and `computeRemindAt`
//! (`packages/shared/src/date-mention.ts`).
//!
//! A pill whose remind offset is not `none` owns one `note_date` reminder,
//! matched to it by the pill's anchor id. Every device derives the rows from
//! its own copy of the note, so a new row's id is the note's and the anchor's
//! ([`note_date_reminder_id`]): two devices that derive one pill write one row.
//! [`sync`] writes only what differs from the note's rows, so a run over an
//! unchanged note queues nothing, and a dismissed or snoozed reminder whose
//! pill did not move keeps its state.
//!
//! Two rules are this core's, not desktop's. A fire time already past arms
//! nothing: [`sync`] runs whenever a note is indexed, a whole vault on a
//! reindex, and a row armed for a past time fires at once, so an old pill
//! would ring now. Desktop derives only on a write, and writes the past time.
//! A pill whose date does not read keeps its row: desktop's `computeRemindAt`
//! throws on it and leaves the note's rows as they were, its other pills
//! included.

use std::collections::BTreeMap;

use rusqlite::Connection;

use crate::api::errors::StorageError;
use crate::crdt::inline_tokens::{DateMention, date_mentions};
use crate::domain::notes::iso;
use crate::domain::related_items::date_from_journal_id;
use crate::storage::repositories::{Change, instants};

use super::{NewReminder, NewTarget, ReminderUpdate, delete, edit, for_target, insert, update};

/// `targetType` of a reminder on a note's date pill.
pub const TARGET_NOTE_DATE: &str = "note_date";

const MINUTE_MS: i64 = 60_000;

/// The device's time zone. A pill's reminder fires at 09:00 on this device's
/// clock, as each device derives its own rows.
pub trait LocalZone {
    /// 09:00 local time on the local day `days_before` days before the one
    /// `instant_ms` falls on (desktop's `setHours(9, 0, 0, 0)`, then
    /// `setDate(getDate() - days_before)`), or `None` when no such instant is.
    fn nine_am(&self, instant_ms: i64, days_before: u32) -> Option<i64>;
}

/// What a [`sync`] wrote: the reminder ids it created, moved, gave the fire
/// time they lacked, and deleted.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct Synced {
    pub created: Vec<String>,
    pub moved: Vec<String>,
    pub filled: Vec<String>,
    pub deleted: Vec<String>,
}

/// `noteDateReminderId` (`packages/contracts/src/reminder-types.ts`).
pub fn note_date_reminder_id(note_id: &str, anchor_id: &str) -> String {
    format!("rem_nd_{note_id}_{anchor_id}")
}

/// `computeRemindAt`: the instant the pill's reminder fires, or `None` for a
/// pill that reminds of nothing or whose date does not read. A sub-day offset
/// counts back from the pill's time, or from 09:00 local of a pill with no
/// time; a day offset fires at 09:00 local that many days before.
pub fn remind_at_ms(pill: &DateMention, zone: &dyn LocalZone) -> Option<i64> {
    let minutes = match pill.remind.as_str() {
        "at" => Some(0),
        "5m" => Some(5),
        "10m" => Some(10),
        "15m" => Some(15),
        "30m" => Some(30),
        "1h" => Some(60),
        "2h" => Some(120),
        _ => None,
    };
    let days = match pill.remind.as_str() {
        "1d" => 1,
        "2d" => 2,
        "1w" => 7,
        _ if minutes.is_some() => 0,
        _ => return None,
    };
    let event = event_ms(&pill.date_iso)?;
    match minutes {
        Some(minutes) => {
            let base = if pill.has_time {
                event
            } else {
                zone.nine_am(event, 0)?
            };
            base.checked_sub(minutes * MINUTE_MS)
        }
        None => zone.nine_am(event, days),
    }
}

/// `Date.parse` of a pill's `dateISO`, which `toISOString` writes. A time with
/// no zone is local to `Date.parse` and UTC to [`instants::to_epoch_ms`], so
/// it does not read here.
fn event_ms(date_iso: &str) -> Option<i64> {
    let zoned = date_iso.len() == 10
        || date_iso.ends_with(['Z', 'z'])
        || date_iso
            .len()
            .checked_sub(6)
            .and_then(|at| date_iso.get(at..))
            .is_some_and(|offset| offset.starts_with(['+', '-']));
    zoned.then(|| instants::to_epoch_ms(date_iso)).flatten()
}

/// Brings `note_id`'s `note_date` reminders in line with the date pills of
/// `markdown`, its file's text: creates the row of a new reminding pill,
/// moves one whose fire time changed (pending again, as desktop's
/// `updateReminder`) and deletes one whose pill is gone or reminds of nothing.
/// A journal day arms none, as desktop's write-back derives none for one.
pub fn sync(
    conn: &Connection,
    note_id: &str,
    markdown: &str,
    zone: &dyn LocalZone,
    device_id: &str,
    now_ms: i64,
) -> Result<Synced, StorageError> {
    let mut synced = Synced::default();
    if date_from_journal_id(note_id).is_some() {
        return Ok(synced);
    }
    // By anchor, the last pill of an anchor winning, as desktop's `Map`.
    let mut wanted = BTreeMap::new();
    for pill in date_mentions(markdown) {
        if pill.remind != "none" && !pill.anchor_id.is_empty() {
            let at = remind_at_ms(&pill, zone);
            wanted.insert(pill.anchor_id, at);
        }
    }
    let held: BTreeMap<String, _> = for_target(conn, TARGET_NOTE_DATE, note_id, false)?
        .into_iter()
        .filter_map(|row| Some((row.anchor_id.clone().filter(|id| !id.is_empty())?, row)))
        .collect();

    for (anchor, row) in &held {
        if !wanted.contains_key(anchor) {
            delete(conn, &row.id, device_id, now_ms)?.acknowledge();
            synced.deleted.push(row.id.clone());
        }
    }
    for (anchor, at) in &wanted {
        let Some(at) = at.filter(|at| *at > now_ms) else {
            continue;
        };
        let remind_at = iso(at)?;
        match held.get(anchor) {
            None => {
                let id = note_date_reminder_id(note_id, anchor);
                let reminder = NewReminder {
                    id: Some(&id),
                    target: NewTarget::NoteDate {
                        note_id,
                        anchor_id: anchor,
                    },
                    remind_at: &remind_at,
                    title: None,
                    note: None,
                };
                // Over a tombstone: a pill deleted and put back (an undo)
                // takes its id again.
                insert(conn, &reminder, remind_at.clone(), true, device_id, now_ms)?.acknowledge();
                synced.created.push(id);
            }
            // Desktop keeps an anchored row's `remindAt` on the device and pushes the row
            // without it (`reminder-outbound.ts`), so a row a desktop peer wrote holds none
            // here. Its fire time is filled in, its dismissal or snooze kept: the pill did not
            // move.
            Some(row) if instants::to_epoch_ms(&row.remind_at).is_none() => {
                let fill = vec![("remindAt", Change::set(remind_at.as_str()))];
                edit(conn, &row.id, fill, device_id, now_ms)?.acknowledge();
                synced.filled.push(row.id.clone());
            }
            Some(row) if instants::to_epoch_ms(&row.remind_at) != Some(at) => {
                let edit = ReminderUpdate {
                    remind_at: Some(&remind_at),
                    ..ReminderUpdate::default()
                };
                update(conn, &row.id, &edit, device_id, now_ms)?.acknowledge();
                synced.moved.push(row.id.clone());
            }
            Some(_) => {}
        }
    }
    Ok(synced)
}
