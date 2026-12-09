//! A pulled page merged a calendar item (#3546): the merged value is on no provider yet, since
//! each device pushed only its own side, so it queues the item's push as a local change does.

use rusqlite::{OptionalExtension, params};

use crate::api::calendar::VaultCalendar;
use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::sync::calendar_push::queue_source;

impl VaultCalendar {
    /// Queues the push of each `(item_type, item_id)` a pulled page merged: a `calendar_event`
    /// queues itself, a `calendar_binding` the live item it binds. Other types queue nothing.
    /// How many pushes were queued.
    pub fn queue_merged_pushes(
        &self,
        merged: Vec<(String, String)>,
    ) -> Result<usize, StorageError> {
        self.write(move |conn, _, now| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            let mut queued = 0;
            for (item_type, item_id) in &merged {
                let source = match item_type.as_str() {
                    "calendar_event" => Some(("event".to_owned(), item_id.clone())),
                    "calendar_binding" => tx
                        .query_row(
                            "SELECT source_type, source_id FROM calendar_bindings
                              WHERE id = ?1 AND archived_at IS NULL AND deleted_at IS NULL",
                            params![item_id],
                            |row| Ok((row.get(0)?, row.get(1)?)),
                        )
                        .optional()
                        .map_err(failed)?,
                    _ => None,
                };
                if let Some((source_type, source_id)) = source {
                    queue_source(&tx, &source_type, &source_id, now)?;
                    queued += 1;
                }
            }
            tx.commit().map_err(failed)?;
            Ok(queued)
        })
    }
}
