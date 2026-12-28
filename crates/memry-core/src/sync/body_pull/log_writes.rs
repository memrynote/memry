//! The durable writes of [`BodyPull`]: updates and baselines land with their
//! cursors in one transaction per chunk (§7.9, #5231), and an empty log leaves
//! a cursor too. The local reads a pull starts from live here as well.
//!
//! Every write first checks, in its own transaction, that the body it fetched
//! for is still the document's body ([`HeldBody`], #5356).

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::crdt::epoch::{self, Epoch, Epochs, HeldBody};
use crate::crdt::update_log;
use crate::storage::nested_tx;
use crate::sync::{body_debt, outbox, store};

use super::{BodyPull, BodyPullError, BodyPullReport, crdt_cursor_scope, now_ms};

/// One document's verified body payload staged for a batched SQLite commit.
pub(super) struct DocCommit {
    pub(super) doc_id: String,
    pub(super) epoch: Epoch,
    /// Pre-commit cursor (`None` when the document held no cursor yet).
    pub(super) cursor: Option<i64>,
    pub(super) baseline: Option<StagedBaseline>,
    pub(super) updates: Vec<(i64, Vec<u8>)>,
    /// True when the document reached an empty head at cursor 0 (#4315).
    pub(super) mark_empty_cursor: bool,
    /// True when the document still needs follow-up pages (`hasMore` or
    /// revision change), so its debt is NOT settled by this chunk commit.
    pub(super) needs_extra_pages: bool,
    /// Per-document pull outcome for `body_debt::after_pull`.
    pub(super) outcome: BodyPullReport,
}

pub(super) struct StagedBaseline {
    pub(super) snapshot: Vec<u8>,
    pub(super) sequence_num: i64,
    pub(super) revision: Option<String>,
}

/// What [`BodyPull::commit_chunk`] persisted for one staged document.
pub(super) struct CommittedDoc {
    pub(super) doc_id: String,
    pub(super) stale_epoch: bool,
    pub(super) baselines: usize,
    pub(super) updates: usize,
    pub(super) notify_observer: bool,
}

/// One document's opened packed updates, in sequence order.
pub(super) type PackRun = (String, Vec<(i64, Vec<u8>)>);

/// One verified baseline from a pack, ready to store.
pub(super) struct Baseline {
    pub(super) doc_id: String,
    pub(super) snapshot: Vec<u8>,
    pub(super) sequence_num: i64,
    pub(super) revision: String,
}

/// Every document's epoch (§7.16) before a pack bootstrap fetched anything,
/// for the [`HeldBody`] check at each seed (#5356). Read
/// with [`BodyPull::body_epochs`].
#[derive(Debug, Clone)]
pub struct BodyEpochs(Epochs);

impl BodyEpochs {
    fn of(&self, doc_id: &str) -> Epoch {
        self.0.of(doc_id)
    }
}

impl BodyPull {
    /// One page's opened updates, in order, durable **with** the cursor of the
    /// last one. §7.9 asks that no cursor ever lead its rows; one transaction
    /// for the page keeps that and a kill mid-page leaves the cursor at the
    /// previous page, so the page is pulled again and no row is skipped.
    ///
    /// The log rows are stamped with **this device's** clock at apply time,
    /// not the server's `createdAt`: the search index's incremental watermark
    /// compares `yjs_updates.created_at` against its own epoch-ms stamps
    /// (`domain::search::maintenance`), and a server stamp (seconds, or a
    /// remote clock) sat below it, so a pulled body was never re-indexed and
    /// its links never became backlinks.
    ///
    /// Answers `false`, storing nothing, when the body moved off `epoch`.
    pub(super) async fn store_updates(
        &self,
        doc_id: &str,
        epoch: Epoch,
        updates: Vec<(i64, Vec<u8>)>,
    ) -> Result<bool, BodyPullError> {
        let Some(&(last, _)) = updates.last() else {
            return Ok(true);
        };
        let doc = doc_id.to_owned();
        let scope = crdt_cursor_scope(doc_id);
        let stored = self
            .db
            .call(move |conn| {
                // Stamped under the writer, not before waiting for it: a body entry's stamp is
                // then later than every read of the body that did not see it, which the
                // desktop write-back's stamp relies on (`domain::note_files::NoteFile::indexed_at`).
                let created_at = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                let Some(body) = held(&txn, &doc, epoch)? else {
                    return Ok(false);
                };
                for (sequence_num, update) in &updates {
                    body.append_server_update(*sequence_num, update, created_at)
                        .map_err(crdt_failed)?;
                }
                store::write_cursor(&txn, &scope, Some(&last.to_string()), created_at)?;
                outbox::release_parked(&txn, &doc, None)?;
                txn.commit().map_err(sqlite_failed)?;
                Ok(true)
            })
            .await?;
        Ok(stored)
    }

    /// §7.8: store the snapshot with its sequence number and revision, and
    /// advance the cursor **only if** the snapshot's sequence number is ahead.
    /// Answers `false`, storing nothing, when the body moved off `epoch`.
    pub(super) async fn store_baseline(
        &self,
        doc_id: &str,
        epoch: Epoch,
        snapshot: Vec<u8>,
        sequence_num: i64,
        revision: Option<String>,
        cursor: i64,
    ) -> Result<bool, BodyPullError> {
        let doc = doc_id.to_owned();
        let stored = self
            .db
            .call(move |conn| {
                // Under the writer, as `store_updates` stamps.
                let now = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                let Some(body) = held(&txn, &doc, epoch)? else {
                    return Ok(false);
                };
                put_baseline(
                    &body,
                    &snapshot,
                    sequence_num,
                    revision.as_deref(),
                    Some(cursor),
                    now,
                )?;
                txn.commit().map_err(sqlite_failed)?;
                Ok(true)
            })
            .await?;
        Ok(stored)
    }

    /// A pack chunk's verified baselines, each with its cursor, in one
    /// transaction. Freshness is checked again inside it, so a document that
    /// moved since the caller's read is left alone. Answers, per baseline,
    /// its freshness inside the transaction: `Fresh` was stored, and a body
    /// that moved off its epoch is `Stale`.
    pub(super) async fn store_baselines(
        &self,
        baselines: Vec<Baseline>,
        epochs: &BodyEpochs,
    ) -> Result<Vec<Freshness>, BodyPullError> {
        let epochs: Vec<Epoch> = baselines.iter().map(|b| epochs.of(&b.doc_id)).collect();
        let stored = self
            .db
            .call(move |conn| {
                // Under the writer, as `store_updates` stamps.
                let now = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                let mut stored = Vec::with_capacity(baselines.len());
                for (baseline, epoch) in baselines.iter().zip(epochs) {
                    let fresh = pack_freshness(
                        &txn,
                        baseline.sequence_num,
                        &baseline.doc_id,
                        &baseline.revision,
                    )?;
                    let Freshness::Fresh { cursor } = fresh else {
                        stored.push(fresh);
                        continue;
                    };
                    let Some(body) = held(&txn, &baseline.doc_id, epoch)? else {
                        stored.push(Freshness::Stale);
                        continue;
                    };
                    put_baseline(
                        &body,
                        &baseline.snapshot,
                        baseline.sequence_num,
                        Some(&baseline.revision),
                        cursor,
                        now,
                    )?;
                    stored.push(Freshness::Fresh { cursor });
                }
                txn.commit().map_err(sqlite_failed)?;
                Ok(stored)
            })
            .await?;
        Ok(stored)
    }

    /// Opened packed updates, one run per document in sequence order, each
    /// run stored with its cursor in one transaction for the chunk (§7.9).
    /// A run is stored only when its first update is the stored cursor plus
    /// one, the record is live and the body is the one in `epochs`, all read
    /// inside the transaction; answers the updates stored per run.
    pub(super) async fn store_pack_runs(
        &self,
        runs: Vec<PackRun>,
        epochs: &BodyEpochs,
    ) -> Result<Vec<usize>, BodyPullError> {
        let epochs: Vec<Epoch> = runs.iter().map(|(doc_id, _)| epochs.of(doc_id)).collect();
        let stored = self
            .db
            .call(move |conn| {
                // Under the writer, as `store_updates` says why.
                let now = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                let mut stored = Vec::with_capacity(runs.len());
                for ((doc_id, updates), epoch) in runs.iter().zip(epochs) {
                    let scope = crdt_cursor_scope(doc_id);
                    let cursor: i64 = store::read_cursor(&txn, &scope)?
                        .and_then(|text| text.parse().ok())
                        .unwrap_or(0);
                    let Some(&(last, _)) = updates.last() else {
                        stored.push(0);
                        continue;
                    };
                    let body = held(&txn, doc_id, epoch)?;
                    let Some(body) = body.filter(|_| updates[0].0 == cursor + 1) else {
                        stored.push(0);
                        continue;
                    };
                    if record_gone(&txn, doc_id)? {
                        stored.push(0);
                        continue;
                    }
                    for (sequence_num, update) in updates {
                        body.append_server_update(*sequence_num, update, now)
                            .map_err(crdt_failed)?;
                    }
                    store::write_cursor(&txn, &scope, Some(&last.to_string()), now)?;
                    outbox::release_parked(&txn, doc_id, None)?;
                    stored.push(updates.len());
                }
                txn.commit().map_err(sqlite_failed)?;
                Ok(stored)
            })
            .await?;
        Ok(stored)
    }

    /// Commits a verified chunk of up to 100 documents (baselines, updates,
    /// cursors, empty-body cursor `0`, and `body_debt::after_pull`) inside ONE
    /// `nested_tx::begin` SQLite transaction.
    ///
    /// Preserves every per-document invariant:
    /// - `#5356` epoch check (`HeldBody::check`) before writing each doc;
    /// - `#5849` stamp captured under the writer lock;
    /// - `#8114` server-namespace pruning inside `put_baseline`;
    /// - `§7.9` cursor moves only to the last staged update before any gap;
    /// - `body_debt::after_pull` lands atomically with the body write.
    pub(super) async fn commit_chunk(
        &self,
        commits: Vec<DocCommit>,
        settle_debts: bool,
    ) -> Result<Vec<CommittedDoc>, BodyPullError> {
        if commits.is_empty() {
            return Ok(Vec::new());
        }
        let committed = self
            .db
            .call(move |conn| {
                let now = now_ms();
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                let mut results = Vec::with_capacity(commits.len());
                for mut doc in commits {
                    let needs_write =
                        doc.baseline.is_some() || !doc.updates.is_empty() || doc.mark_empty_cursor;
                    let mut stale_epoch = false;
                    let mut baselines = 0usize;
                    let mut updates = 0usize;

                    if needs_write {
                        let Some(body) = held(&txn, &doc.doc_id, doc.epoch)? else {
                            stale_epoch = true;
                            doc.outcome.incomplete.push(doc.doc_id.clone());
                            if settle_debts && !doc.needs_extra_pages {
                                body_debt::after_pull(&txn, &doc.doc_id, &doc.outcome)?;
                            }
                            results.push(CommittedDoc {
                                doc_id: doc.doc_id,
                                stale_epoch,
                                baselines,
                                updates,
                                notify_observer: false,
                            });
                            continue;
                        };
                        if let Some(baseline) = &doc.baseline {
                            put_baseline(
                                &body,
                                &baseline.snapshot,
                                baseline.sequence_num,
                                baseline.revision.as_deref(),
                                doc.cursor,
                                now,
                            )?;
                            baselines = 1;
                        }
                        if let Some(&(last, _)) = doc.updates.last() {
                            for (sequence_num, update) in &doc.updates {
                                body.append_server_update(*sequence_num, update, now)
                                    .map_err(crdt_failed)?;
                            }
                            let scope = crdt_cursor_scope(&doc.doc_id);
                            store::write_cursor(&txn, &scope, Some(&last.to_string()), now)?;
                            outbox::release_parked(&txn, &doc.doc_id, None)?;
                            updates = doc.updates.len();
                        } else if doc.mark_empty_cursor {
                            let scope = crdt_cursor_scope(&doc.doc_id);
                            if store::read_cursor(&txn, &scope)?.is_none() {
                                store::write_cursor(&txn, &scope, Some("0"), now)?;
                            }
                        }
                    }

                    let mut settled_empty = false;
                    if settle_debts && !doc.needs_extra_pages {
                        body_debt::after_pull(&txn, &doc.doc_id, &doc.outcome)?;
                        // #5570: an empty settled body still needs an observer tell.
                        settled_empty = doc.outcome.merged() && baselines + updates == 0;
                    }
                    let notify_observer = baselines + updates > 0 || settled_empty;
                    results.push(CommittedDoc {
                        doc_id: doc.doc_id,
                        stale_epoch,
                        baselines,
                        updates,
                        notify_observer,
                    });
                }
                txn.commit().map_err(sqlite_failed)?;
                Ok(results)
            })
            .await?;
        Ok(committed)
    }

    /// A `crdt:<docId>` cursor of `0`, unless one is already stored or the
    /// body moved off `epoch`.
    pub(super) async fn hold_empty_body(
        &self,
        doc_id: &str,
        epoch: Epoch,
    ) -> Result<(), BodyPullError> {
        let doc = doc_id.to_owned();
        let scope = crdt_cursor_scope(doc_id);
        let now = now_ms();
        self.db
            .call(move |conn| {
                let txn = nested_tx::begin(conn).map_err(sqlite_failed)?;
                if held(&txn, &doc, epoch)?.is_some() && store::read_cursor(&txn, &scope)?.is_none()
                {
                    store::write_cursor(&txn, &scope, Some("0"), now)?;
                }
                txn.commit().map_err(sqlite_failed)
            })
            .await?;
        Ok(())
    }

    pub(super) async fn read_cursor(&self, doc_id: &str) -> Result<i64, BodyPullError> {
        Ok(self.stored_cursor(doc_id).await?.unwrap_or(0))
    }

    /// `None` when this device never pulled the document.
    pub(super) async fn stored_cursor(&self, doc_id: &str) -> Result<Option<i64>, BodyPullError> {
        let scope = crdt_cursor_scope(doc_id);
        let stored = self
            .db
            .call(move |conn| store::read_cursor(conn, &scope))
            .await?;
        Ok(stored.and_then(|text| text.parse().ok()))
    }

    /// `doc_id`'s epoch, read before a pull fetches anything for it.
    pub(super) async fn body_epoch(&self, doc_id: &str) -> Result<Epoch, BodyPullError> {
        let doc = doc_id.to_owned();
        let epoch = self
            .db
            .call(move |conn| epoch::capture(conn, &doc).map_err(crdt_failed))
            .await?;
        Ok(epoch)
    }

    /// Every document's epoch, read before a pack bootstrap fetches anything.
    pub async fn body_epochs(&self) -> Result<BodyEpochs, BodyPullError> {
        let epochs = self
            .db
            .call(|conn| epoch::capture_all(conn).map_err(crdt_failed))
            .await?;
        Ok(BodyEpochs(epochs))
    }
}

/// `doc_id`'s body when it is still at `epoch`, the capture before the fetch
/// (#5356). Not a record check: the journal day merge pulls a foreign id that
/// has no record row, and a delete applied here purges and moves the epoch.
fn held<'c>(
    conn: &'c Connection,
    doc_id: &'c str,
    epoch: Epoch,
) -> Result<Option<HeldBody<'c>>, StorageError> {
    HeldBody::check(conn, doc_id, epoch).map_err(crdt_failed)
}

/// Whether a packed snapshot still has anything to give this document.
pub(super) enum Freshness {
    Fresh {
        /// `None` when the document holds no cursor yet.
        cursor: Option<i64>,
    },
    /// The cursor already reaches the snapshot, or the stored revision is
    /// this one (§7.5, equality only).
    Stale,
    /// §7.15, §8.10: the record is a tombstone or absent, so the document's
    /// body is never resurrected.
    Deleted,
}

/// Desktop's `shouldApply` for a pack entry, plus the record check.
pub(super) fn pack_freshness(
    conn: &Connection,
    sequence_num: i64,
    doc_id: &str,
    revision: &str,
) -> Result<Freshness, StorageError> {
    if record_gone(conn, doc_id)? {
        return Ok(Freshness::Deleted);
    }
    // No cursor is no baseline: a snapshot at `sequenceNum` 0 (pushed before
    // any update row) is still the whole body.
    let cursor: Option<i64> =
        store::read_cursor(conn, &crdt_cursor_scope(doc_id))?.and_then(|text| text.parse().ok());
    if cursor.is_some_and(|cursor| cursor >= sequence_num) {
        return Ok(Freshness::Stale);
    }
    let stored = update_log::server_revision(conn, doc_id)?;
    if stored.as_deref() == Some(revision) {
        return Ok(Freshness::Stale);
    }
    Ok(Freshness::Fresh { cursor })
}

/// §7.15 and §8.10: a document whose record is a tombstone, or that has no
/// live note or journal record at all, takes no packed body.
fn record_gone(conn: &Connection, doc_id: &str) -> Result<bool, StorageError> {
    conn.prepare_cached(
        "SELECT COALESCE(MAX(CASE WHEN item_type IN ('note', 'journal')
                                       AND deleted_at IS NULL THEN 1 ELSE 0 END), 0) = 0
             OR COALESCE(MAX(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END), 0) = 1
           FROM sync_items
          WHERE item_type IN ('note', 'journal', ?2) AND item_id = ?1",
    )
    .and_then(|mut statement| {
        statement.query_row(params![doc_id, store::BARE_TOMBSTONE_ITEM_TYPE], |row| {
            row.get::<_, bool>(0)
        })
    })
    .map_err(sqlite_failed)
}

fn put_baseline(
    body: &HeldBody<'_>,
    snapshot: &[u8],
    sequence_num: i64,
    revision: Option<&str>,
    cursor: Option<i64>,
    now: i64,
) -> Result<(), StorageError> {
    body.put_server_snapshot(snapshot, sequence_num, revision, now)
        .map_err(crdt_failed)?;
    // Prune server rows the baseline already absorbed, preserving any
    // concurrent rows above `sequence_num`.
    body.conn()
        .execute(
            "DELETE FROM yjs_updates WHERE doc_id = ?1 AND seq <= ?2",
            params![
                update_log::Namespace::Server.row_id(body.doc_id()),
                sequence_num
            ],
        )
        .map_err(sqlite_failed)?;
    if cursor.is_none_or(|cursor| sequence_num > cursor) {
        let scope = crdt_cursor_scope(body.doc_id());
        store::write_cursor(body.conn(), &scope, Some(&sequence_num.to_string()), now)?;
    }
    outbox::release_parked(body.conn(), body.doc_id(), None)?;
    Ok(())
}

fn crdt_failed(error: crate::crdt::CrdtError) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

fn sqlite_failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}
