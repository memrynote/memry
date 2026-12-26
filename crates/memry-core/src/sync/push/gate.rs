//! Rows the push neither seals nor sends, though their outbox op is current.

use crate::storage::repositories::sync_items::SyncItemRow;
use crate::sync::outbox::{self, OutboxRow};
use crate::sync::unknown_signer;

use super::{Built, PushCoordinator, PushError, tombstone_intent};

impl PushCoordinator {
    /// - An edit of a row a verified delete removed retires: sealed from the
    ///   deleted row it is an `update` carrying `deletedAt`, which the server
    ///   applies as a write and so brings the item back (#5413, #5427).
    /// - An edit of a row whose last pulled record waits on an unknown signer
    ///   is held ([`unknown_signer::held`]).
    /// - A kept `task` delete whose row is not tombstoned pulls its id first
    ///   ([`tombstone_intent`]): sealed from a live row it drops the delete.
    pub(super) async fn gate(
        &self,
        queued: &OutboxRow,
        row: &SyncItemRow,
    ) -> Result<Option<Built>, PushError> {
        if row.deleted_at.is_some() && queued.op != outbox::OP_DELETE {
            let reason = "an edit of a row a verified delete removed";
            eprintln!(
                "memry-core: push: {}:{} retired: {reason}",
                row.item_type, row.item_id
            );
            return Ok(Some(Built::Retired(reason.to_owned())));
        }
        if let Some(held) = unknown_signer::held(&self.db, queued).await? {
            return Ok(Some(Built::Held(held)));
        }
        if row.deleted_at.is_none() && tombstone_intent::keeps_intent(queued) {
            return self.without_row(queued).await.map(Some);
        }
        Ok(None)
    }
}
