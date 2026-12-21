//! Desktop's repeating-event writes over one vault (#7731), each one transaction in
//! [`series_write`]. Not on the FFI surface: the iOS shell reads a series as its first
//! occurrence and edits whole rows.

use std::collections::HashMap;

use crate::api::calendar::VaultCalendar;
use crate::api::calendar_records::{CalendarEventRecord, CalendarZone};
use crate::api::errors::StorageError;
use crate::domain::calendar_items::event_series::ZoneBook;
use crate::domain::calendar_items::reads;
use crate::domain::calendar_items::series_delete;
use crate::domain::calendar_items::series_write::{self, SeriesScope};
use crate::domain::calendar_items::write::{self, EventPatch, NewEvent};

/// The zones a series write reads wall clocks in: the device's and each series' own.
#[derive(Debug, Clone)]
pub struct SeriesZoneTables {
    pub device: CalendarZone,
    pub named: HashMap<String, CalendarZone>,
}

impl SeriesZoneTables {
    fn book(&self) -> ZoneBook<'_> {
        ZoneBook {
            named: &self.named,
            device: &self.device,
            device_name: &self.device.identifier,
        }
    }
}

fn read_back(conn: &rusqlite::Connection, id: &str) -> Result<CalendarEventRecord, StorageError> {
    reads::event(conn, id)?.ok_or_else(|| StorageError::Invalid {
        what: "the event could not be read back".to_owned(),
    })
}

impl VaultCalendar {
    /// `CREATE_EVENT` with every field desktop's schema takes, a repeat included.
    pub fn create_event_full(&self, event: NewEvent) -> Result<CalendarEventRecord, StorageError> {
        self.write(move |conn, device, now| {
            let id = write::create_event(conn, &event, device, now)?;
            read_back(conn, &id)
        })
    }

    /// `UPDATE_EVENT` of a whole row, a repeat included: the record and the fields that changed.
    pub fn update_event_patch(
        &self,
        id: String,
        patch: EventPatch,
    ) -> Result<(CalendarEventRecord, Vec<String>), StorageError> {
        self.write(move |conn, device, now| {
            let changed = write::update_event(conn, &id, &patch, device, now)?;
            Ok((read_back(conn, &id)?, changed))
        })
    }

    /// Edits one occurrence of a series in `scope`; the record of the row that now holds it.
    pub fn edit_occurrence(
        &self,
        series_id: String,
        original_start: String,
        scope: SeriesScope,
        patch: EventPatch,
        zones: SeriesZoneTables,
    ) -> Result<CalendarEventRecord, StorageError> {
        self.write(move |conn, device, now| {
            let id = series_write::edit_occurrence(
                conn,
                &zones.book(),
                &series_id,
                &original_start,
                scope,
                &patch,
                device,
                now,
            )?;
            read_back(conn, &id)
        })
    }

    /// Deletes one occurrence of a series in `scope`.
    pub fn delete_occurrence(
        &self,
        series_id: String,
        original_start: String,
        scope: SeriesScope,
        zones: SeriesZoneTables,
    ) -> Result<(), StorageError> {
        self.write(move |conn, device, now| {
            series_delete::delete_occurrence(
                conn,
                &zones.book(),
                &series_id,
                &original_start,
                scope,
                device,
                now,
            )
        })
    }

    /// `DELETE_EVENT` read in the shell's zones ([`series_delete::delete_event`]).
    pub fn delete_event_in(&self, id: String, zones: SeriesZoneTables) -> Result<(), StorageError> {
        self.write(move |conn, device, now| {
            series_delete::delete_event(conn, &zones.book(), &id, device, now)
        })
    }

    /// The time zones of live series, for the shell to resolve.
    pub fn series_timezones(&self) -> Result<Vec<String>, StorageError> {
        self.db.read_blocking(series_delete::series_timezones)
    }
}
