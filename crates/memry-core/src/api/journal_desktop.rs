//! [`Journal`]'s desktop service (Step 13m, #3530), split from `journal.rs` for its line ceiling.

use serde_json::{Map, Value};

use super::{Journal, now_ms};
use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::domain::journal;
use crate::domain::journal_ops::{day_values, metadata, reads};
use crate::domain::properties;

/// Desktop's journal service (Step 13m, #3530). Not exported: iOS writes no day files.
#[doc(hidden)]
impl Journal {
    /// The live day's id, tags, instants and file path; `None` without a live day.
    pub fn stamp(&self, date: &str) -> Result<Option<reads::DayStamp>, StorageError> {
        let date = date.to_owned();
        self.db.read_blocking(move |conn| reads::stamp(conn, &date))
    }

    /// The property values the day `id`'s record holds, a pulled one included before the day's
    /// file has it (#5509); empty without a record.
    pub fn day_properties(&self, id: &str) -> Result<Map<String, Value>, StorageError> {
        let id = id.to_owned();
        self.db
            .read_blocking(move |conn| properties::values(conn, journal::ITEM_TYPE, &id))
    }

    /// [`reads::calendar_days`]: the live days in `from..=to`, oldest first.
    pub fn calendar_days(
        &self,
        from: &str,
        to: &str,
    ) -> Result<Vec<reads::CalendarDay>, CrdtError> {
        let (from, to) = (from.to_owned(), to.to_owned());
        self.db
            .read_blocking(move |conn| Ok(reads::calendar_days(conn, &from, &to)))
            .map_err(CrdtError::from)?
    }

    /// [`reads::same_day_calendar_days`]: the live days of other years on `date`, newest first.
    pub fn same_day_calendar_days(&self, date: &str) -> Result<Vec<reads::CalendarDay>, CrdtError> {
        let date = date.to_owned();
        self.db
            .read_blocking(move |conn| Ok(reads::same_day_calendar_days(conn, &date)))
            .map_err(CrdtError::from)?
    }

    /// [`day_values::day_values`]: every live day's property values, oldest first.
    pub fn day_values(&self) -> Result<Vec<day_values::DayValues>, StorageError> {
        self.db.read_blocking(day_values::day_values)
    }

    /// [`metadata::set_live_tags`]: the live day's tags replaced; no day is made or revived.
    pub fn set_live_tags(&self, date: &str, tags: &[String]) -> Result<Vec<String>, StorageError> {
        let (date, tags) = (date.to_owned(), tags.to_vec());
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            metadata::set_live_tags(conn, &date, &tags, &device_id, now_ms())
        })
    }

    /// [`metadata::open_with`]: the day opened for its first write, with what it holds after.
    pub fn open_with(
        &self,
        date: &str,
        tags: &[String],
        properties: &serde_json::Map<String, Value>,
    ) -> Result<metadata::OpenedWith, StorageError> {
        let (date, tags, properties) = (date.to_owned(), tags.to_vec(), properties.clone());
        let device_id = self.device_id.clone();
        self.db.call_blocking(move |conn| {
            metadata::open_with(conn, &date, &tags, &properties, &device_id, now_ms())
        })
    }
}
