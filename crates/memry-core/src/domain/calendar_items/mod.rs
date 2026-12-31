//! The calendar on the phone (spec 007): the four synced calendar record
//! types, their merge rules, the range projection desktop's
//! `apps/desktop/src/main/calendar/projection.ts` computes, and the record
//! writes desktop's calendar IPC handlers make.
//!
//! Named `calendar_items` because [`crate::domain::calendar`] is the civil
//! date arithmetic the task rules share.

pub mod merge;

/// `calendar_source` (§5 F1).
pub const SOURCE_TYPE: &str = "calendar_source";
/// `calendar_event`.
pub const EVENT_TYPE: &str = "calendar_event";
/// `calendar_external_event`.
pub const EXTERNAL_TYPE: &str = "calendar_external_event";
/// `calendar_binding`.
pub const BINDING_TYPE: &str = "calendar_binding";

/// Whether an item type is one of the four.
pub fn is_calendar_type(item_type: &str) -> bool {
    matches!(
        item_type,
        SOURCE_TYPE | EVENT_TYPE | EXTERNAL_TYPE | BINDING_TYPE
    )
}

pub mod alerts;
mod alerts_load;
pub mod colors;
pub mod device_sources;
pub mod event_search;
pub mod event_series;
pub mod facets;
pub mod ical;
pub mod ics;
pub(crate) mod ics_url;
pub mod linked_notes;
pub mod projection;
mod projection_events;
mod projection_notes;
pub mod projection_sources;
pub mod providers;
pub mod reads;
pub mod rows;
pub mod selection;
pub mod series_delete;
pub mod series_push;
pub mod series_write;
mod task_occurrences;
pub mod writer_compat;
pub mod zone;

use std::cmp::Ordering;

const PUNCTUATION: &str = "_-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

const fn build_ascii_primary() -> [u16; 128] {
    let mut table = [0u16; 128];
    let punct = PUNCTUATION.as_bytes();
    let mut b = 0usize;
    while b < 128 {
        let mut idx = 0usize;
        let mut found = None;
        while idx < punct.len() {
            if punct[idx] as usize == b {
                found = Some(idx);
                break;
            }
            idx += 1;
        }
        table[b] = if let Some(p) = found {
            p as u16
        } else if (b as u8).is_ascii_digit() {
            (1u16 << 8) | (b as u16)
        } else if (b as u8).is_ascii_alphabetic() {
            (2u16 << 8) | ((b as u8).to_ascii_lowercase() as u16)
        } else {
            (3u16 << 8) | (b as u16)
        };
        b += 1;
    }
    table
}

const ASCII_PRIMARY: [u16; 128] = build_ascii_primary();

#[inline]
fn primary(c: char) -> (u8, u32) {
    let code = c as u32;
    if code < 128 {
        let entry = ASCII_PRIMARY[code as usize];
        ((entry >> 8) as u8, u32::from(entry & 0xff))
    } else if c.is_alphabetic() {
        (2, c.to_lowercase().next().unwrap_or(c) as u32)
    } else {
        (3, code)
    }
}

/// `String.prototype.localeCompare` for the ids and ISO strings the calendar
/// sorts (ICU root collation, reduced to what those strings contain):
/// punctuation before digits before letters, letters compared without case
/// first, and at a full tie lowercase before uppercase.
pub fn locale_compare(left: &str, right: &str) -> Ordering {
    let lb = left.as_bytes();
    let rb = right.as_bytes();
    let min_len = lb.len().min(rb.len());
    let mut i = 0usize;
    while i < min_len && lb[i] == rb[i] {
        i += 1;
    }
    if i == min_len {
        return lb.len().cmp(&rb.len());
    }
    let a = lb[i];
    let b = rb[i];
    if a < 128 && b < 128 {
        let pa = ASCII_PRIMARY[a as usize];
        let pb = ASCII_PRIMARY[b as usize];
        if pa != pb {
            return pa.cmp(&pb);
        }
    }
    while i > 0 && !left.is_char_boundary(i) {
        i -= 1;
    }
    let mut lc = left[i..].chars();
    let mut rc = right[i..].chars();
    let mut first_tertiary = Ordering::Equal;
    loop {
        match (lc.next(), rc.next()) {
            (Some(l), Some(r)) => {
                if l == r {
                    continue;
                }
                let cmp = primary(l).cmp(&primary(r));
                if cmp != Ordering::Equal {
                    return cmp;
                }
                if first_tertiary == Ordering::Equal {
                    first_tertiary = l.is_uppercase().cmp(&r.is_uppercase());
                }
            }
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (None, None) => return first_tertiary,
        }
    }
}
pub mod write;
