//! A queued delete whose `sync_items` row is gone at send time
//! (VERIFY-6586.3).
//!
//! A repair of a damaged `data.db` keeps the outbox and can lose the row. The
//! row held the payload and clock a delete is sealed from, so the wave has
//! nothing to send. Retiring the delete forgets it, and the next pull of the
//! server's live copy brings the item back. For `task` and `project` the queued
//! delete is kept as the intent instead: the wave pulls the id, the apply
//! deletes the server's copy here with this device's tick
//! ([`crate::domain::task_merge`]), and the next iteration sends that tombstone
//! as the ordinary delete a local delete queues. A delete the server holds no
//! copy of has nothing left to do and retires.

use crate::domain::task_merge::DELETE_INTENT_TYPES;
use crate::storage::repositories::sync_items;
use crate::sync::outbox::{self, Collapsed};

use super::{Built, PushCoordinator, PushError};

impl PushCoordinator {
    /// What the wave makes of `item` when its row is gone at send time.
    pub(super) async fn without_row(&self, item: &Collapsed) -> Result<Built, PushError> {
        // §6.5.2 P2 has no answer for a queued key whose row is gone: there is
        // nothing live to rebuild from, and inventing a payload is the freeze
        // the rule forbids.
        let gone = || Built::Retired("no live sync_items row at send time".to_owned());
        let (item_type, item_id) = (item.row.item_type.clone(), item.row.item_id.clone());
        if item.row.op != outbox::OP_DELETE || !DELETE_INTENT_TYPES.contains(&item_type.as_str()) {
            return Ok(gone());
        }
        let Some(pull) = &self.pull else {
            let reason = "a delete whose row is gone waits for a pull of its id";
            return Ok(Built::Held(reason.to_owned()));
        };
        if let Err(error) = pull.fetch_ids(std::slice::from_ref(&item_id)).await {
            let reason = format!("a delete whose row is gone could not pull its id: {error}");
            return Ok(Built::Held(reason));
        }
        let row = self
            .db
            .call(move |conn| sync_items::load(conn, &item_type, &item_id))
            .await?;
        // A row pulled live was applied by a pull with no clock device, which
        // cannot delete over it; the delete then retires as it always did.
        Ok(match row {
            Some(row) if row.deleted_at.is_some() => Built::Refetched,
            _ => gone(),
        })
    }
}
