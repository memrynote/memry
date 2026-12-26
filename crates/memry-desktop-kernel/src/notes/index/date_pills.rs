//! The reminders a note's date pills arm, from each text an index pass reads (Electron's
//! `syncNoteDateReminders`).

use chrono::{Days, Local, TimeZone as _};
use memry_core::domain::note_stats::Unindexed;
use memry_core::domain::reminders::note_dates::{self, LocalZone};

use super::pass::Indexer;
use crate::vault::consumer::rows::now_ms;
use crate::vault::note_file::{NoteFileError, read_note};

impl Indexer {
    /// The reminders the date pills of each file arm (Electron's `syncNoteDateReminders`, which
    /// runs on a note's write and on a pulled body): every new text of a note reaches a pass, an
    /// edit in the app, a pulled body and an outside edit alike, a large file's included
    /// (`crdt-writeback.ts:791-802`). A failure is logged, and the note's next read tries again.
    pub(super) fn arm_date_pills(&self, notes: &[(&str, &str)]) {
        let device = match self.vault.notes_writer(self.store.clone()) {
            Ok(writer) => writer.device_id(),
            Err(error) => {
                tracing::warn!(
                    scope = "note_index",
                    "date pill reminders not synced, no device identity: {error}"
                );
                return;
            }
        };
        let now = now_ms();
        let synced = self.vault.db_handle().call_blocking(|conn| {
            let synced = note_dates::sync(conn, notes, &SystemZone, &device, now)?;
            for ((note_id, _), synced) in notes.iter().zip(synced) {
                match synced {
                    Ok(synced) if synced != note_dates::Synced::default() => {
                        tracing::debug!(scope = "note_index", note_id, ?synced, "date pills");
                    }
                    Ok(_) => {}
                    Err(error) => tracing::warn!(
                        scope = "note_index",
                        note_id,
                        "date pill reminders not synced: {error}"
                    ),
                }
            }
            Ok(())
        });
        if let Err(error) = synced {
            tracing::warn!(
                scope = "note_index",
                "date pill reminders not synced: {error}"
            );
        }
    }

    /// A large file's text, which only its date pills read; `None` past the read cap, as no
    /// reader of a note takes one, or when it did not read, which the next scan retries.
    pub(super) fn large_text(&self, note: &Unindexed) -> Option<String> {
        match read_note(&self.root, &note.path) {
            Ok(file) => file.map(|file| file.raw),
            Err(NoteFileError::TooLarge) => None,
            Err(error) => {
                tracing::warn!(
                    scope = "note_index",
                    note_id = note.note_id,
                    "large file not read, its date pills wait: {error}"
                );
                None
            }
        }
    }
}

/// The device's zone, which Electron's `Date` reads a pill's 09:00 in.
struct SystemZone;

impl LocalZone for SystemZone {
    fn nine_am(&self, instant_ms: i64, days_before: u32) -> Option<i64> {
        let day = Local
            .timestamp_millis_opt(instant_ms)
            .single()?
            .date_naive()
            .checked_sub_days(Days::new(days_before.into()))?;
        let at = Local.from_local_datetime(&day.and_hms_opt(9, 0, 0)?);
        at.earliest().map(|at| at.timestamp_millis())
    }
}
