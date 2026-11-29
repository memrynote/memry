//! The Google pull applied for the desktop shell, which also needs the Memry events a pass wrote a
//! Google edit onto (`emitCalendarChanged({ entityType: 'calendar_event' })`). Not exported: the
//! phone keeps `google_apply_pull`.

use std::collections::HashMap;

use serde_json::Value;

use crate::api::calendar::VaultCalendar;
use crate::api::calendar_providers::CalendarFeedZones;
use crate::api::calendar_records::CalendarZone;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::google::{self, Pulled};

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
            google::apply_pull(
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
            )
        })
    }
}
