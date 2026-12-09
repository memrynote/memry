//! A pulled page changed a calendar item that is already on a provider (#3546, #7340): the pulled
//! value may be on no provider yet (a merge, or an edit from a device that holds no account for
//! it), so it queues the item's update as a local change does. An item with no live binding
//! queues nothing: its create belongs to the device that made it, and a third device would
//! otherwise create a second provider event.

use rusqlite::{OptionalExtension, params};

use crate::api::calendar::VaultCalendar;
use crate::api::errors::StorageError;
use crate::domain::calendar_items::providers::{Target, live_binding};
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::sync::calendar_push::queue_source;

impl VaultCalendar {
    /// Queues the push of each pulled `(item_type, item_id)` that has a live binding: a
    /// `calendar_event`, `task`, `reminder` or `inbox` queues itself (the outbox's
    /// `CalendarSyncSourceType`s), a `calendar_binding` the item it binds. Other types queue
    /// nothing. How many pushes were queued.
    pub fn queue_pulled_pushes(
        &self,
        pulled: Vec<(String, String)>,
    ) -> Result<usize, StorageError> {
        self.write(move |conn, _, now| {
            let tx = nested_tx::begin(conn).map_err(failed)?;
            let mut queued = 0;
            for (item_type, item_id) in &pulled {
                let itself = |source_type: &str| {
                    Some(Target {
                        source_type: source_type.to_owned(),
                        source_id: item_id.clone(),
                    })
                };
                let source = match item_type.as_str() {
                    "calendar_event" => itself("event"),
                    "task" => itself("task"),
                    "reminder" => itself("reminder"),
                    "inbox" => itself("inbox_snooze"),
                    "calendar_binding" => tx
                        .query_row(
                            "SELECT source_type, source_id FROM calendar_bindings
                          WHERE id = ?1 AND archived_at IS NULL AND deleted_at IS NULL",
                            params![item_id],
                            |row| {
                                Ok(Target {
                                    source_type: row.get(0)?,
                                    source_id: row.get(1)?,
                                })
                            },
                        )
                        .optional()
                        .map_err(failed)?,
                    _ => None,
                };
                let Some(target) = source else { continue };
                if live_binding(&tx, &target)?.is_none() {
                    continue;
                }
                queue_source(&tx, &target.source_type, &target.source_id, now)?;
                queued += 1;
            }
            tx.commit().map_err(failed)?;
            Ok(queued)
        })
    }
}
