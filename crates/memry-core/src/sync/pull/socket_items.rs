//! Socket items (chapter 09 §9.13): the rows a `changes_available` frame carries, applied
//! through the pull's own apply and with none of the pull's failure state.

use serde_json::Value as Json;

use super::{PullError, PullLoop, PullReport, now_ms, still_open};
use crate::api::errors::StorageError;
use crate::storage::nested_tx;
use crate::sync::apply::{self, ApplyTotals};
use crate::sync::body_debt;
use crate::sync::driver::observer::{AppliedFeed, AppliedOutcome};

/// Items one frame applies (Electron's `SOCKET_APPLY_MAX_ITEMS`); the rest reach the device
/// through the wake pull.
pub const SOCKET_ITEMS_MAX: usize = 50;

/// What one frame's apply did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SocketApplied {
    /// Items that applied, a skip at an equal clock included.
    pub applied: usize,
    /// Items left to the pull: over the cap, quarantined, undecodable, refused, corrupt or failed.
    pub left_to_feed: usize,
    /// A merge re-queued a row, which a push sends back (chapter 06 §6.5.2 P3).
    pub pushes_back: bool,
}

impl PullLoop {
    /// Applies a frame's items as a page applies its own: decoded and signature-checked one by
    /// one, in §5.13's order, each with its body debt and conflict push-back in one savepoint,
    /// the observers told after the commit. It writes no failure state (no quarantine, corrupt
    /// mark or refused entry): an item that would is rolled back and left to the pull, which has
    /// the page context. It never moves the cursor. The caller holds the pass gate and checked
    /// that the frame is above the applied cursor.
    pub async fn apply_socket_items(
        &self,
        mut items: Vec<Json>,
    ) -> Result<SocketApplied, PullError> {
        let mut left_to_feed = items.len().saturating_sub(SOCKET_ITEMS_MAX);
        items.truncate(SOCKET_ITEMS_MAX);
        let offered = items.len();
        let items = self
            .skip_quarantined(items, &mut PullReport::default())
            .await?;
        let mut pending = Vec::with_capacity(items.len());
        for (_, decoded) in self.decode_batch(items).await? {
            match decoded {
                Ok(item) => pending.push(item),
                Err(error) => {
                    let _corrupt = error.into_corrupt()?;
                }
            }
        }
        left_to_feed += offered - pending.len();
        // §5.13, stable as the page's sort.
        pending.sort_by_key(|item| apply::apply_rank(item.item_type()));

        let owe_bodies = self.bodies.is_some();
        let clock_device = self.clock_device.clone();
        let vault_files = self.vault_files();
        let at_rest = self.at_rest.clone();
        let (applied, left, feed) = self
            .db
            .call(move |conn| {
                let now = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                let (mut applied, mut left) = (0, 0);
                let mut feed = AppliedFeed::default();
                for item in pending {
                    let savepoint = nested_tx::begin(&txn).map_err(sqlite_failed)?;
                    let owed = if owe_bodies {
                        body_debt::owe_page(&savepoint, std::slice::from_ref(&item))?
                    } else {
                        Vec::new()
                    };
                    let item_type = item.item_type().to_owned();
                    let mut totals = ApplyTotals::default();
                    let result = apply::apply_page_into(
                        &savepoint,
                        vec![item],
                        now,
                        clock_device.as_deref(),
                        vault_files.as_ref(),
                        &at_rest,
                        &mut totals,
                    );
                    let failed = match result {
                        Err(error) => Some(error.to_string()),
                        Ok(()) if totals.corrupt > 0 || !totals.refused.is_empty() => {
                            Some("corrupt or refused".to_owned())
                        }
                        Ok(()) => None,
                    };
                    if let Some(reason) = failed {
                        drop(savepoint);
                        // A failure SQLite answered by rolling back the whole transaction.
                        still_open(&txn)?;
                        eprintln!(
                            "memry-core: a {item_type} socket item is left to the pull: {reason}"
                        );
                        left += 1;
                        continue;
                    }
                    for doc_id in &owed {
                        if !totals.applied_documents.contains(doc_id) {
                            body_debt::settle(&savepoint, doc_id)?;
                        }
                    }
                    savepoint.commit().map_err(sqlite_failed)?;
                    applied += 1;
                    feed.records.extend(totals.feed.records);
                    feed.revived_notes.extend(totals.feed.revived_notes);
                    feed.downloads.extend(totals.feed.downloads);
                }
                still_open(&txn)?;
                txn.commit().map_err(sqlite_failed)?;
                Ok((applied, left, feed))
            })
            .await?;
        let pushes_back = feed
            .records
            .iter()
            .any(|record| record.outcome == AppliedOutcome::Merged);
        self.tell(feed).await;
        Ok(SocketApplied {
            applied,
            left_to_feed: left_to_feed + left,
            pushes_back,
        })
    }
}

fn sqlite_failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}
