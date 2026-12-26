//! The device-local reminder state of the import, written after the reminder records: the fires
//! Electron showed (`reminder_fires`, through [`fire::record_fire`]) and the fire time of each
//! anchored date-pill reminder, which Electron derived on this device and never pushes
//! ([`set_local_fire_time`]). Nothing here syncs.

use super::{ImportWriter, failed};
use crate::api::errors::StorageError;
use crate::domain::reminders::{fire, set_local_fire_time};
use crate::storage::nested_tx;

/// One fire Electron showed: instants in epoch ms.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportReminderFire {
    pub reminder_id: String,
    pub fired_for_ms: i64,
    pub fired_at_ms: i64,
}

/// The fire time an anchored `note_date` reminder holds on this device, ISO text as stored.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ImportLocalFireTime {
    pub reminder_id: String,
    pub remind_at: String,
}

impl ImportWriter {
    /// Records `fires` and writes `times` over the staged reminders, in one transaction.
    pub fn put_reminder_state(
        &mut self,
        fires: &[ImportReminderFire],
        times: &[ImportLocalFireTime],
    ) -> Result<(), StorageError> {
        let tx = nested_tx::begin(&self.data).map_err(failed)?;
        for f in fires {
            fire::record_fire(&tx, &f.reminder_id, f.fired_for_ms, f.fired_at_ms)?;
        }
        for t in times {
            set_local_fire_time(&tx, &t.reminder_id, &t.remind_at)?;
        }
        tx.commit().map_err(failed)
    }
}
