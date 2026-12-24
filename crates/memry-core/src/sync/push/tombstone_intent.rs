//! A queued `task` delete whose `sync_items` row is gone or not tombstoned at
//! send time (VERIFY-6586.3).
//!
//! A repair of a damaged `data.db` keeps the outbox and can lose the row. The
//! row held the payload and clock a delete is sealed from, so the wave has
//! nothing to send. Retiring the delete forgets it, and the next pull of the
//! server's live copy brings the item back. For a `task` the queued delete is
//! kept as the intent instead: the wave pulls the id, the apply deletes the
//! server's copy here with this device's tick ([`crate::domain::task_merge`]),
//! and the next iteration sends that tombstone as the ordinary delete a local
//! delete queues.
//!
//! The intent lasts until the row is tombstoned, not only while it is absent:
//! a by-id pull can leave a row that is not deleted (a copy that decodes
//! corrupt, one held for an unknown signer, one applied by a pull with no
//! clock device). The next wave pulls the id again rather than sealing a
//! delete from a live row, which the sealer refuses or the server acks as a
//! replay, either way dropping the delete.
//!
//! The delete retires only when the server answered and proved it holds no
//! copy: it named nothing for the id, or named it only through a purged
//! tombstone marker, the server's word that it deleted the item (§5.12.3).
//! Every other outcome holds it: no pull wired, a failed pull, an answer that
//! was not a pull envelope, an item that decoded corrupt or was skipped as
//! quarantined, an id listed in `blobMissing` (a live row whose payload the
//! server lost, never a delete, §5.12.4), or a pulled copy left live. Each
//! hold is logged, since the held row is the one record of the user's delete.
//!
//! A `project` is not kept (REVIEW-6655): its rowless delete retires as before.
//! See `task_merge::keep_queued_delete`.

use crate::domain::tasks;
use crate::storage::repositories::sync_items;
use crate::sync::outbox::{self, OutboxRow};
use crate::sync::pull::PullReport;

use super::{Built, PushCoordinator, PushError};

/// The hold at which a held delete is also logged once as an error. Holds go
/// on after it: the backoff (`answer.rs`) spaces them out to about 36 hours.
const HOLDS_BEFORE_ERROR: i64 = 8;

/// Whether `queued` is a delete kept as the intent while its row is not
/// tombstoned.
pub(super) fn keeps_intent(queued: &OutboxRow) -> bool {
    queued.op == outbox::OP_DELETE && queued.item_type == tasks::ITEM_TYPE
}

impl PushCoordinator {
    /// What the wave makes of `queued` when its row is gone or not
    /// tombstoned at send time.
    pub(super) async fn without_row(&self, queued: &OutboxRow) -> Result<Built, PushError> {
        // §6.5.2 P2 has no answer for a queued key whose row is gone: there is
        // nothing live to rebuild from, and inventing a payload is the freeze
        // the rule forbids.
        let gone = |why: &str| Built::Retired(format!("no live sync_items row at send time{why}"));
        if !keeps_intent(queued) {
            return Ok(gone(""));
        }
        let Some(pull) = &self.pull else {
            return Ok(held(queued, "no by-id pull is wired".to_owned()));
        };
        let (item_type, item_id) = (queued.item_type.clone(), queued.item_id.clone());
        let report = match pull.fetch_ids(std::slice::from_ref(&item_id)).await {
            Ok(report) => report,
            Err(error) => return Ok(held(queued, format!("the by-id pull failed: {error}"))),
        };
        let row = self
            .db
            .call(move |conn| sync_items::load(conn, &item_type, &item_id))
            .await?;
        Ok(match (row, holds_no_copy(&report)) {
            (Some(row), _) if row.deleted_at.is_some() => Built::Refetched,
            (None, Some(why)) => gone(why),
            // A copy that decoded corrupt, waits on an unknown signer, or was
            // pulled by a pull with no clock device.
            (Some(_), _) => held(
                queued,
                format!("the pulled copy is not deleted: {report:?}"),
            ),
            (None, None) => held(
                queued,
                format!("the by-id pull applied nothing: {report:?}"),
            ),
        })
    }
}

/// Why a by-id pull of one id proves the server holds no copy of it, or
/// `None`. The answer was a pull envelope (no dropped page), no item was
/// refused as corrupt or quarantined (which `uncovered` also counts), the id
/// was not in `blobMissing`, and the answer named nothing for the id
/// (`uncovered`) or only a purged tombstone marker (`marked`).
fn holds_no_copy(report: &PullReport) -> Option<&'static str> {
    let clean = report.dropped_pages == 0
        && report.corrupt == 0
        && report.skipped == 0
        && report.blob_missing == 0;
    match (clean, report.uncovered, report.marked) {
        (true, 1, 0) => Some(""),
        (true, 0, 1) => Some(": the server purged the item's tombstone"),
        _ => None,
    }
}

/// Holds `queued`, logged each time and once more as an error at the
/// [`HOLDS_BEFORE_ERROR`]th hold.
fn held(queued: &OutboxRow, why: String) -> Built {
    let (item_type, item_id) = (&queued.item_type, &queued.item_id);
    let attempt = queued.attempt_count;
    eprintln!(
        "memry-core: push: warn: {item_type}:{item_id} delete with no tombstoned row held (attempt {attempt}): {why}"
    );
    if attempt == HOLDS_BEFORE_ERROR {
        eprintln!(
            "memry-core: push: error: {item_type}:{item_id} delete with no tombstoned row held {HOLDS_BEFORE_ERROR} times and still queued: {why}"
        );
    }
    Built::Held(format!("a delete whose row is not tombstoned: {why}"))
}
