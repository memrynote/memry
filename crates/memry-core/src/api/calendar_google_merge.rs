//! A Google update that met a 412 (`push-conflict-retry.ts`): the shell fetched the event Google
//! holds now, and the core merges it into the item before the shell retries. A push Google
//! refused for good takes Google's copy instead.

use std::collections::HashMap;

use serde_json::Value;

use crate::api::calendar::VaultCalendar;
use crate::api::calendar_providers::CalendarFeedZones;
use crate::api::calendar_records::CalendarZone;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::Target;
use crate::domain::calendar_items::providers::google_conflict::{self, Merged};

fn parse(event_json: &str) -> Result<Value, StorageError> {
    serde_json::from_str(event_json).map_err(|e| StorageError::Invalid {
        what: e.to_string(),
    })
}

impl VaultCalendar {
    /// Merges `event_json`, Google's event resource for the item's binding, into the item
    /// ([`google_conflict::merge_remote`]): the queue stamp the retry's `push_done` takes, and the
    /// body keys the retry leaves out. `posted_json`, the body of a recovered create, is the merge
    /// base in place of the binding's snapshot.
    pub fn google_merge_conflict(
        &self,
        source_type: String,
        source_id: String,
        event_json: String,
        posted_json: Option<String>,
    ) -> Result<Merged, StorageError> {
        let raw = parse(&event_json)?;
        let posted = posted_json.as_deref().map(parse).transpose()?;
        let target = Target {
            source_type,
            source_id,
        };
        self.write(move |conn, device, now| {
            google_conflict::merge_remote(conn, &target, &raw, posted.as_ref(), device, now)
        })
    }

    /// A push Google refused for good whose event Google answers 404 for: the item stays, its
    /// binding retires and it leaves the queue ([`google_conflict::unbind`]).
    pub fn google_unbind(
        &self,
        source_type: String,
        source_id: String,
    ) -> Result<(), StorageError> {
        let target = Target {
            source_type,
            source_id,
        };
        self.write(move |conn, device, now| google_conflict::unbind(conn, &target, device, now))
    }

    /// A push Google refused for good: `event_json`, Google's event resource for the item's
    /// binding, is written over the item and the item leaves the queue
    /// ([`google_conflict::take_remote`]).
    pub fn google_take_remote(
        &self,
        source_type: String,
        source_id: String,
        event_json: String,
        zones: CalendarFeedZones,
    ) -> Result<(), StorageError> {
        let raw = parse(&event_json)?;
        let target = Target {
            source_type,
            source_id,
        };
        self.write(move |conn, device, now| {
            let named: HashMap<String, CalendarZone> = zones
                .named
                .iter()
                .map(|z| (z.identifier.clone(), z.clone()))
                .collect();
            google_conflict::take_remote(
                conn,
                &target,
                &raw,
                &zones.local,
                &zones.local.identifier,
                &named,
                device,
                now,
            )
        })
    }
}
