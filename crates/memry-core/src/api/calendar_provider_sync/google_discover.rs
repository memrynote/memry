//! The calendar list of every desktop Google pass (`syncGoogleCalendarNow` :671-683) and its
//! Memry-managed calendar (:689-697). Not exported: the phone has no Google pass.

use super::CalendarGoogleCalendar;
use crate::api::calendar::VaultCalendar;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::{google_discover, google_memry};

impl VaultCalendar {
    /// `calendarList`'s answer for `email` written onto its calendar rows. Returns the ids of
    /// the rows written; none when the account was disconnected meanwhile.
    pub fn google_discover(
        &self,
        email: String,
        calendars: Vec<CalendarGoogleCalendar>,
        device_zone_id: String,
    ) -> Result<Vec<String>, StorageError> {
        self.write(move |conn, device, now| {
            let calendars: Vec<_> = calendars.into_iter().map(Into::into).collect();
            google_discover::discover(conn, &email, &calendars, &device_zone_id, device, now)
        })
    }
}

impl VaultCalendar {
    /// The Memry-managed calendar a desktop pass found or created in `email`'s Google account
    /// (`ensureMemryCalendarSource`), written as its synced row. Returns the row's id; none when
    /// the account was disconnected meanwhile or already has one.
    pub fn google_memry_provision(
        &self,
        email: String,
        calendar: CalendarGoogleCalendar,
        device_zone_id: String,
    ) -> Result<Option<String>, StorageError> {
        self.write(move |conn, device, now| {
            google_memry::provision(conn, &email, &calendar.into(), &device_zone_id, device, now)
        })
    }
}
