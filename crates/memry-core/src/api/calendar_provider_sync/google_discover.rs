//! The calendar list of every desktop Google pass (`syncGoogleCalendarNow` :671-683), its
//! Memry-managed calendar (:689-697) and the drain's plan that pushes into it. Not exported: the
//! phone has no Google pass, and its `push_plan` leaves that calendar to desktop.

use super::{CalendarGoogleCalendar, CalendarPushPlan, target};
use crate::api::calendar::VaultCalendar;
use crate::api::calendar_providers::CalendarFeedZones;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::{GOOGLE, google_discover, google_memry};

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

impl VaultCalendar {
    /// `push_plan` for the desktop Google drain. With `push_enabled` (the drain's
    /// `calendar.google.pushEventsToGoogle`), an item no binding, event target or default write
    /// target routes goes to the default account's Memry calendar (`resolveTargetCalendarId`
    /// :336-342); off, it waits as on the phone (Electron pushes nothing then, :410).
    pub fn google_push_plan(
        &self,
        source_type: String,
        source_id: String,
        zones: CalendarFeedZones,
        push_enabled: bool,
    ) -> Result<CalendarPushPlan, StorageError> {
        let held = vec![GOOGLE.to_owned()];
        self.plan_push(
            target(source_type, source_id),
            held,
            zones,
            None,
            push_enabled,
            std::sync::Arc::default(),
        )
    }
}
