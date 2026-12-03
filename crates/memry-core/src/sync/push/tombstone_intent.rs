//! A queued delete whose `sync_items` row is gone at send time
//! (VERIFY-6586.3).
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
//! The delete retires only when the server answered and named no copy of the
//! id. Every other outcome holds it: no pull wired, a failed pull, an answer
//! that was not a pull envelope, an item that decoded corrupt or was skipped as
//! quarantined, or a pulled copy left live. Each hold is logged, since the
//! held row is the one record of the user's delete.
//!
//! A `project` is not kept (REVIEW-6655): its rowless delete retires as before.
//! See `task_merge::keep_queued_delete`.

use crate::domain::tasks;
use crate::storage::repositories::sync_items;
use crate::sync::outbox::{self, Collapsed};
use crate::sync::pull::PullReport;

use super::{Built, PushCoordinator, PushError};

/// The hold at which a held delete is also logged once as an error. Holds go
/// on after it: the backoff (`answer.rs`) spaces them out to about 36 hours.
const HOLDS_BEFORE_ERROR: i64 = 8;

impl PushCoordinator {
    /// What the wave makes of `item` when its row is gone at send time.
    pub(super) async fn without_row(&self, item: &Collapsed) -> Result<Built, PushError> {
        // §6.5.2 P2 has no answer for a queued key whose row is gone: there is
        // nothing live to rebuild from, and inventing a payload is the freeze
        // the rule forbids.
        let gone = || Built::Retired("no live sync_items row at send time".to_owned());
        let (item_type, item_id) = (item.row.item_type.clone(), item.row.item_id.clone());
        if item.row.op != outbox::OP_DELETE || item_type != tasks::ITEM_TYPE {
            return Ok(gone());
        }
        let Some(pull) = &self.pull else {
            return Ok(held(item, "no by-id pull is wired".to_owned()));
        };
        let report = match pull.fetch_ids(std::slice::from_ref(&item_id)).await {
            Ok(report) => report,
            Err(error) => return Ok(held(item, format!("the by-id pull failed: {error}"))),
        };
        let row = self
            .db
            .call(move |conn| sync_items::load(conn, &item_type, &item_id))
            .await?;
        Ok(match row {
            Some(row) if row.deleted_at.is_some() => Built::Refetched,
            None if holds_no_copy(&report) => gone(),
            // A copy pulled by a pull with no clock device stays live.
            Some(_) => held(item, "the pulled copy stayed live".to_owned()),
            None => held(item, format!("the by-id pull applied nothing: {report:?}")),
        })
    }
}

/// Whether a by-id pull of one id proves the server holds no copy of it: the
/// answer was a pull envelope (no dropped page) that named nothing for the id
/// (`uncovered`), and no item was refused as corrupt or quarantined, which
/// `uncovered` also counts.
fn holds_no_copy(report: &PullReport) -> bool {
    report.uncovered == 1 && report.dropped_pages == 0 && report.corrupt == 0 && report.skipped == 0
}

/// Holds `item`, logged each time and once more as an error at the
/// [`HOLDS_BEFORE_ERROR`]th hold.
fn held(item: &Collapsed, why: String) -> Built {
    let (item_type, item_id) = (&item.row.item_type, &item.row.item_id);
    let attempt = item.row.attempt_count;
    eprintln!(
        "memry-core: push: warn: {item_type}:{item_id} delete with no row held (attempt {attempt}): {why}"
    );
    if attempt == HOLDS_BEFORE_ERROR {
        eprintln!(
            "memry-core: push: error: {item_type}:{item_id} delete with no row held {HOLDS_BEFORE_ERROR} times and still queued: {why}"
        );
    }
    Built::Held(format!("a delete whose row is gone: {why}"))
}
