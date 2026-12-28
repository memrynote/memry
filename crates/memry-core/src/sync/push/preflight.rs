//! Batched SQLite pre-flight for `PushCoordinator::push_records`.
//!
//! Replaces 3–4 separate `self.db.call(...)` worker dispatches per record item
//! (300–400 hops per 100-item batch, including reading `unknown_signer::holds`
//! twice per upsert) with a single `self.db.call(...)` per batch.

use crate::crypto::agent_payload::{HELD_REASON, open_payload};
use crate::domain::notes::failed;
use crate::storage::nested_tx;
use crate::storage::repositories::projectors::agent::{CONVERSATION, MESSAGE, is_sealed_pending};
use crate::storage::repositories::sync_items;
use crate::sync::outbox::{self, Collapsed};
use crate::sync::{delete_wins, unknown_signer};

use super::{
    Built, PendingRecord, PushCoordinator, PushError, PushReport, now_ms, offline, operation_of,
    retry_at, settle, tombstone_intent,
};

enum PreFlightOutcome {
    Ready(Collapsed, Box<PendingRecord>),
    /// Rare path: row is missing or a kept task delete whose row is not
    /// tombstoned — needs async by-id pull via `without_row`.
    NeedsWithoutRow(Collapsed),
    /// Rare path: kept-marker check failed with a storage error; defer item.
    DeferUnsettled(Collapsed, String),
}

struct PreFlightBatch {
    outcomes: Vec<PreFlightOutcome>,
    deleted_locally: usize,
    held: usize,
    retired: usize,
}

impl PushCoordinator {
    /// Runs every local SQLite pre-flight check for a record batch in ONE
    /// worker call, returning the items ready to seal and send.
    pub(super) async fn preflight_records(
        &self,
        items: Vec<Collapsed>,
        report: &mut PushReport,
    ) -> Result<Vec<(Collapsed, PendingRecord)>, PushError> {
        let device = self.clock_device.clone();
        let at_rest = self.at_rest.clone();

        let batch = self
            .db
            .call(move |conn| {
                let unknown_holds = unknown_signer::waiting_set(conn)?;
                let kept_markers = delete_wins::kept_marker_keys(conn)?;
                let now = now_ms();

                let mut outcomes = Vec::with_capacity(items.len());
                let mut to_defer: Vec<(Vec<i64>, String, i64)> = Vec::new();
                let mut to_retire: Vec<(Vec<i64>, String)> = Vec::new();
                let mut deleted_locally = 0usize;
                let mut held_count = 0usize;
                let mut retired_count = 0usize;

                for item in items {
                    let key = (item.row.item_type.clone(), item.row.item_id.clone());
                    let is_upsert = item.row.op == outbox::OP_UPSERT;

                    if is_upsert && unknown_holds.contains(&key) {
                        let at = retry_at(now, item.row.attempt_count);
                        to_defer.push((
                            item.ids(),
                            "held: its last pulled record waits on an unknown signer".to_owned(),
                            at,
                        ));
                        continue;
                    }

                    if is_upsert && kept_markers.contains(&key) {
                        match delete_wins::apply_kept_marker(conn, &item, &device, &at_rest, now) {
                            Ok(true) => {
                                deleted_locally += 1;
                                continue;
                            }
                            Ok(false) => {}
                            Err(error) => {
                                outcomes.push(PreFlightOutcome::DeferUnsettled(
                                    item,
                                    error.to_string(),
                                ));
                                continue;
                            }
                        }
                    }

                    offline::rebind(conn, &item.row.item_type, &item.row.item_id, &device, now)?;
                    let Some(mut row) =
                        sync_items::load(conn, &item.row.item_type, &item.row.item_id)?
                    else {
                        outcomes.push(PreFlightOutcome::NeedsWithoutRow(item));
                        continue;
                    };

                    if row.deleted_at.is_some() && item.row.op != outbox::OP_DELETE {
                        let reason = "an edit of a row a verified delete removed";
                        eprintln!(
                            "memry-core: push: {}:{} retired: {reason}",
                            row.item_type, row.item_id
                        );
                        let ids = item.ids();
                        retired_count += ids.len();
                        to_retire.push((ids, reason.to_owned()));
                        continue;
                    }
                    if row.deleted_at.is_none() && tombstone_intent::keeps_intent(&item.row) {
                        outcomes.push(PreFlightOutcome::NeedsWithoutRow(item));
                        continue;
                    }

                    let Some(operation) = operation_of(&item.row) else {
                        let ids = item.ids();
                        retired_count += ids.len();
                        to_retire.push((ids, format!("unknown outbox op `{}`", item.row.op)));
                        continue;
                    };

                    let sealed_pending = if matches!(row.item_type.as_str(), CONVERSATION | MESSAGE)
                    {
                        is_sealed_pending(conn, &row.item_type, &row.item_id)?
                    } else {
                        false
                    };
                    if let Some(payload) = &row.payload {
                        match open_payload(&row.item_type, payload, sealed_pending, &at_rest) {
                            Ok(Some(opened)) => row.payload = Some(opened),
                            Ok(None) => {}
                            Err(error) => {
                                let ids = item.ids();
                                let at = retry_at(now, item.row.attempt_count);
                                held_count += ids.len();
                                to_defer.push((ids, format!("{HELD_REASON}: {error}"), at));
                                continue;
                            }
                        }
                    }

                    let pending = PendingRecord { operation, row };
                    if let Some(reason) = settle::undeletes(&pending) {
                        let ids = item.ids();
                        retired_count += ids.len();
                        to_retire.push((ids, reason));
                        continue;
                    }
                    outcomes.push(PreFlightOutcome::Ready(item, Box::new(pending)));
                }

                if !to_defer.is_empty() || !to_retire.is_empty() {
                    let tx = nested_tx::begin(conn).map_err(failed)?;
                    for (ids, reason, at) in &to_defer {
                        outbox::defer(&tx, ids, reason, Some(*at))?;
                    }
                    for (ids, reason) in &to_retire {
                        outbox::retire_in(&tx, ids, reason)?;
                    }
                    tx.commit().map_err(failed)?;
                }

                Ok(PreFlightBatch {
                    outcomes,
                    deleted_locally,
                    held: held_count,
                    retired: retired_count,
                })
            })
            .await?;

        report.deleted_locally += batch.deleted_locally;
        report.held += batch.held;
        report.retired += batch.retired;

        let mut ready = Vec::with_capacity(batch.outcomes.len());
        for outcome in batch.outcomes {
            match outcome {
                PreFlightOutcome::Ready(item, pending) => ready.push((item, *pending)),
                PreFlightOutcome::DeferUnsettled(item, error) => {
                    self.defer_unsettled(&item, &error).await?;
                    report.rejected += 1;
                }
                PreFlightOutcome::NeedsWithoutRow(item) => match self.without_row(&item.row).await?
                {
                    Built::Held(reason) => {
                        let ids = item.ids();
                        let attempts = item.row.attempt_count;
                        report.held += ids.len();
                        self.db
                            .call(move |conn| {
                                let at = retry_at(now_ms(), attempts);
                                outbox::defer(conn, &ids, &reason, Some(at))
                            })
                            .await?;
                    }
                    Built::Retired(reason) => self.retire(&item, reason, report).await?,
                    Built::Refetched => {}
                },
            }
        }
        Ok(ready)
    }
}
