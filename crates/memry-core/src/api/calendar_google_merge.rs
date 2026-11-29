//! A Google update that met a 412 (`push-conflict-retry.ts`): the shell fetched the event Google
//! holds now, and the core merges it into the item before the shell retries.

use serde_json::Value;

use crate::api::calendar::VaultCalendar;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::{Target, google_conflict};

impl VaultCalendar {
    /// Merges `event_json`, Google's event resource for the item's binding, into the item
    /// ([`google_conflict::merge_remote`]). Answers the item's queue stamp afterwards, which the
    /// retry's `push_done` takes, or `None` when the item left the queue.
    pub fn google_merge_conflict(
        &self,
        source_type: String,
        source_id: String,
        event_json: String,
    ) -> Result<Option<i64>, StorageError> {
        let raw: Value = serde_json::from_str(&event_json).map_err(|e| StorageError::Invalid {
            what: e.to_string(),
        })?;
        let target = Target {
            source_type,
            source_id,
        };
        self.write(move |conn, device, now| {
            google_conflict::merge_remote(conn, &target, &raw, device, now)
        })
    }
}
