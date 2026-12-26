//! The Google pull applied for the desktop shell, which also needs the Memry events a pass wrote a
//! Google edit onto (`emitCalendarChanged({ entityType: 'calendar_event' })`) and keeps the record
//! of what the calendar's sync token has proven (`google_incremental`). Not exported: the phone
//! keeps `google_apply_pull`.

use std::collections::HashMap;

use serde_json::Value;

use crate::api::calendar::VaultCalendar;
use crate::api::calendar_providers::CalendarFeedZones;
use crate::api::calendar_records::CalendarZone;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::google::Pulled;
use crate::domain::calendar_items::providers::google_incremental::{self, Listing};

impl VaultCalendar {
    /// One `events.list` answer (every page) applied. `events_json` is the array of Google event
    /// resources.
    pub fn google_pull(
        &self,
        source_id: String,
        calendar_id: String,
        events_json: String,
        next_cursor: Option<String>,
        zones: CalendarFeedZones,
    ) -> Result<Pulled, StorageError> {
        self.pull(
            source_id,
            calendar_id,
            events_json,
            next_cursor,
            None,
            zones,
        )
    }

    /// [`Self::google_pull`] for the desktop, which keeps the record of what the token has
    /// proven: it follows how the calendar was listed. A calendar turned off during the pull takes
    /// nothing, unless it was off before (`selected_before`), as on a Retry.
    #[allow(clippy::too_many_arguments)]
    pub fn google_pull_listed(
        &self,
        source_id: String,
        calendar_id: String,
        events_json: String,
        next_cursor: Option<String>,
        listing: Listing,
        selected_before: bool,
        zones: CalendarFeedZones,
    ) -> Result<Pulled, StorageError> {
        self.pull(
            source_id,
            calendar_id,
            events_json,
            next_cursor,
            Some((listing, selected_before)),
            zones,
        )
    }

    /// `None` (the phone) stores `next_cursor` and leaves the record alone.
    fn pull(
        &self,
        source_id: String,
        calendar_id: String,
        events_json: String,
        next_cursor: Option<String>,
        listing: Option<(Listing, bool)>,
        zones: CalendarFeedZones,
    ) -> Result<Pulled, StorageError> {
        let events: Vec<Value> =
            serde_json::from_str(&events_json).map_err(|e| StorageError::Invalid {
                what: e.to_string(),
            })?;
        self.write(move |conn, device, now| {
            let zone_id = zones.local.identifier.clone();
            let named: HashMap<String, CalendarZone> = zones
                .named
                .iter()
                .map(|z| (z.identifier.clone(), z.clone()))
                .collect();
            let Some((listing, selected_before)) = listing else {
                return google_incremental::apply_pull(
                    conn,
                    &source_id,
                    &calendar_id,
                    &events,
                    next_cursor.as_deref(),
                    &zones.local,
                    &zone_id,
                    &named,
                    device,
                    now,
                );
            };
            google_incremental::apply_listing(
                conn,
                &source_id,
                selected_before,
                &calendar_id,
                &events,
                next_cursor.as_deref(),
                listing,
                &zones.local,
                &zone_id,
                &named,
                device,
                now,
            )
        })
    }

    /// Google refused the source's sync token (`restartAfterRefusedCursor`): the token goes and
    /// the row reads `pending` until the full listing that follows. Whether incremental requests
    /// are now suspended; `None` for a source disconnected, or turned off meanwhile when it was on
    /// before (`selected_before`), which is not listed again.
    pub fn google_cursor_refused(
        &self,
        source_id: String,
        selected_before: bool,
    ) -> Result<Option<bool>, StorageError> {
        self.write(move |conn, device, now| {
            google_incremental::cursor_refused(conn, &source_id, selected_before, device, now)
        })
    }
}
