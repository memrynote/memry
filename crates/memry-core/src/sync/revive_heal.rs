//! The heal of a document re-created on a build before #5351 (#5354).
//!
//! Such a build cleared the tombstone of a deleted journal day (or note) and
//! authored the new text on top of the deleted body. The server had purged
//! that body (chapter 07 §7.15), so it holds only the new updates, whose
//! parents are gone: every fresh device keeps them pending and shows the
//! document empty. Only the author still holds the parents.
//!
//! The author re-pushes its full state once, as one update on the ordinary
//! update route. It integrates everywhere, including on a device that already
//! holds the pending updates, and it brings the deleted text back beside the
//! new text: the accepted price of not losing the new text.
//!
//! A candidate is cheap to find: a live note or journal with a recorded
//! tombstone and no purge on this device (a revive since #5351 and every
//! applied tombstone purge the body and move it to a new epoch, §7.16), with
//! nothing of it still queued, and not judged before. Judging it reads the
//! server's body into a scratch document. Each verdict is kept under
//! `sync.revive_heal:<id>`, so a document is read and pushed at most once. A
//! read that reaches no verdict stamps `sync.revive_heal_tried:<id>`, and the
//! document waits behind those not yet read.

use std::sync::Arc;

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;
use crate::crdt::errors::CrdtError;
use crate::crdt::registry::{Document, DocumentRegistry, UpdateSink};
use crate::crdt::update_log;
use crate::storage::{Db, nested_tx};

use super::body_pull::{BodyPull, BodyPullError};
use super::body_step::{BODY_REQUEST_BUDGET, ends_the_step};
use super::first_sync_store::write_meta;
use super::outbox::{self, Change};

const MARKER_PREFIX: &str = "sync.revive_heal:";
const TRIED_PREFIX: &str = "sync.revive_heal_tried:";

/// What the heal decided for one document, kept as its marker's value.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Verdict {
    /// The server's body integrates on a fresh device: nothing to push.
    Healthy,
    /// The full state was queued for the push.
    Healed,
    /// Even the full state leaves the server's body pending, so pushing it
    /// would not help. Kept so the document is not read every pass.
    Unhealable,
}

impl Verdict {
    fn marker(self) -> &'static str {
        match self {
            Verdict::Healthy => "healthy",
            Verdict::Healed => "healed",
            Verdict::Unhealable => "unhealable",
        }
    }
}

const CANDIDATES_SQL: &str = "SELECT item.item_type, item.item_id
 FROM sync_tombstone_clocks AS t
 CROSS JOIN sync_items AS item
   ON item.item_type = t.item_type AND item.item_id = t.item_id
 LEFT JOIN meta AS tried ON tried.key = ?2 || item.item_id
 WHERE t.item_type IN ('note', 'journal')
   AND item.deleted_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM yjs_doc_epochs AS e
                   WHERE e.doc_id = item.item_id AND e.epoch > 0)
   AND NOT EXISTS (SELECT 1 FROM outbox AS o
                   WHERE o.item_type IN ('note', 'journal')
                     AND o.item_id = item.item_id)
   AND NOT EXISTS (SELECT 1 FROM meta AS m WHERE m.key = ?1 || item.item_id)
 ORDER BY COALESCE(CAST(tried.value AS INTEGER), 0), item.item_id";

const IS_CANDIDATE_SQL: &str = "SELECT EXISTS (
   SELECT 1
   FROM sync_tombstone_clocks AS t
   CROSS JOIN sync_items AS item
     ON item.item_type = t.item_type AND item.item_id = t.item_id
   WHERE t.item_type IN ('note', 'journal')
     AND t.item_id = ?1
     AND item.deleted_at IS NULL
     AND NOT EXISTS (SELECT 1 FROM yjs_doc_epochs AS e
                     WHERE e.doc_id = item.item_id AND e.epoch > 0)
     AND NOT EXISTS (SELECT 1 FROM outbox AS o
                     WHERE o.item_type IN ('note', 'journal')
                       AND o.item_id = item.item_id)
     AND NOT EXISTS (SELECT 1 FROM meta AS m WHERE m.key = ?2 || item.item_id)
 )";

/// Every candidate as `(item_type, id)`, the ones never read first, then the
/// longest unread.
pub fn candidates(conn: &Connection) -> Result<Vec<(String, String)>, StorageError> {
    let mut statement = conn.prepare_cached(CANDIDATES_SQL).map_err(failed)?;
    statement
        .query_map(params![MARKER_PREFIX, TRIED_PREFIX], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)
}

fn is_candidate(conn: &Connection, doc_id: &str) -> Result<bool, StorageError> {
    conn.prepare_cached(IS_CANDIDATE_SQL)
        .and_then(|mut statement| {
            statement.query_row(params![doc_id, MARKER_PREFIX], |row| row.get(0))
        })
        .map_err(failed)
}

/// Judges every candidate within [`BODY_REQUEST_BUDGET`] requests and queues
/// the full state of each the server holds pending. Answers how many it
/// queued. A request failure leaves the document for a later pass behind the
/// others, and a failure every later request would repeat ends the step;
/// neither stops the push that follows.
pub async fn run(db: &Db, body_pull: &BodyPull) -> Result<usize, StorageError> {
    let due = db.call(|conn| candidates(conn)).await?;
    let mut requests = 0;
    let mut healed = 0;
    for (item_type, doc_id) in due {
        if requests >= BODY_REQUEST_BUDGET {
            break;
        }
        let server = match body_pull.read_server_body(&doc_id, &mut requests).await {
            Ok(Some(server)) => server,
            Err(BodyPullError::Storage { source }) => return Err(source),
            Err(BodyPullError::Api { source }) if ends_the_step(&source) => break,
            Ok(None) | Err(BodyPullError::Api { .. }) => {
                db.call(move |conn| mark_tried(conn, &doc_id, now_ms()))
                    .await?;
                continue;
            }
        };
        let verdict = db
            .call(move |conn| {
                settle(
                    conn,
                    &item_type,
                    &doc_id,
                    |txn| judge(txn, &doc_id, &server),
                    now_ms(),
                )
            })
            .await?;
        if verdict == Some(Verdict::Healed) {
            healed += 1;
        }
    }
    Ok(healed)
}

/// Decides one document against the server body read for it, in one
/// transaction. `None` when it stopped being a candidate during the read, or
/// when it could not be judged now.
fn settle(
    conn: &Connection,
    item_type: &str,
    doc_id: &str,
    judge: impl FnOnce(&Connection) -> Result<(Verdict, Vec<u8>), CrdtError>,
    now_ms: i64,
) -> Result<Option<Verdict>, StorageError> {
    let txn = nested_tx::begin(conn).map_err(failed)?;
    if !is_candidate(&txn, doc_id)? {
        return Ok(None);
    }
    let verdict = match judge(&txn) {
        Ok((verdict, full)) => {
            if verdict == Verdict::Healed {
                outbox::enqueue(&txn, &Change::crdt_update(item_type, doc_id, full), now_ms)?;
            }
            verdict
        }
        Err(CrdtError::Storage { source }) => return Err(source),
        // Bytes that do not decode or apply cannot be judged; a push of
        // them would not help either.
        Err(CrdtError::Undecodable { .. } | CrdtError::NotApplicable { .. }) => Verdict::Unhealable,
        // Transient (`DocumentBusy`), or a note its owner made read-only, which
        // takes no heal until unlocked: a later pass judges it.
        #[cfg(feature = "markdown")]
        Err(CrdtError::Locked { .. }) => {
            mark_tried(&txn, doc_id, now_ms)?;
            txn.commit().map_err(failed)?;
            return Ok(None);
        }
        Err(CrdtError::DocumentBusy { .. }) => {
            mark_tried(&txn, doc_id, now_ms)?;
            txn.commit().map_err(failed)?;
            return Ok(None);
        }
    };
    write_meta(&txn, &format!("{MARKER_PREFIX}{doc_id}"), verdict.marker())?;
    txn.execute(
        "DELETE FROM meta WHERE key = ?1",
        params![format!("{TRIED_PREFIX}{doc_id}")],
    )
    .map_err(failed)?;
    txn.commit().map_err(failed)?;
    Ok(Some(verdict))
}

fn mark_tried(conn: &Connection, doc_id: &str, now_ms: i64) -> Result<(), StorageError> {
    write_meta(
        conn,
        &format!("{TRIED_PREFIX}{doc_id}"),
        &now_ms.to_string(),
    )
}

/// The verdict, with the local full state to push when it is `Healed`.
fn judge(
    conn: &Connection,
    doc_id: &str,
    server: &[Vec<u8>],
) -> Result<(Verdict, Vec<u8>), CrdtError> {
    let on_server = scratch(doc_id, server.iter().map(Vec::as_slice))?;
    if !on_server.has_missing_updates()? {
        return Ok((Verdict::Healthy, Vec::new()));
    }
    let plan = update_log::load_plan(conn, doc_id)?;
    let full = scratch(doc_id, plan.blobs().into_iter())?.encode_state()?;
    on_server.apply_durable_update(&full)?;
    if on_server.has_missing_updates()? {
        return Ok((Verdict::Unhealable, Vec::new()));
    }
    Ok((Verdict::Healed, full))
}

fn scratch<'a>(
    doc_id: &str,
    blobs: impl Iterator<Item = &'a [u8]>,
) -> Result<Arc<Document>, CrdtError> {
    let sink: UpdateSink = Arc::new(|_, _| {});
    let document = DocumentRegistry::new("revive-heal", sink).get_or_open(doc_id)?;
    document.apply_durable_updates(blobs)?;
    Ok(document)
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default()
}

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crdt::body_edit::BlockEdit;
    use crate::domain::journal;
    use crate::domain::journal_ops::body;
    use crate::storage::open_data;
    use crate::sync::first_sync_store::read_meta;

    #[test]
    fn a_busy_document_is_stamped_tried_without_a_verdict() {
        let dir = std::env::temp_dir().join(format!("memry-revive-busy-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let db = open_data(&dir.join("data.db")).unwrap();
        db.call_blocking(|c| {
            let edit = BlockEdit::InsertParagraph {
                after_block_id: None,
                text: "Words.".into(),
                new_block_id: "b-1".into(),
            };
            body::edit_day(c, "2099-06-15", &edit, "device-b", 1).unwrap();
            assert!(journal::delete_day(c, "2099-06-15", "device-b", 2).unwrap());
            c.execute("DELETE FROM outbox", []).unwrap();
            c.execute("UPDATE sync_items SET deleted_at = NULL", [])
                .unwrap();
            let id = "j2099-06-15";
            let busy = |_: &Connection| {
                Err(CrdtError::DocumentBusy {
                    doc_id: id.into(),
                    what: "held".into(),
                })
            };
            assert_eq!(settle(c, "journal", id, busy, 42).unwrap(), None);
            assert_eq!(read_meta(c, &format!("{MARKER_PREFIX}{id}")).unwrap(), None);
            assert_eq!(
                read_meta(c, &format!("{TRIED_PREFIX}{id}"))
                    .unwrap()
                    .as_deref(),
                Some("42")
            );
            assert_eq!(candidates(c).unwrap().len(), 1, "a later pass judges it");
            Ok(())
        })
        .unwrap();
    }

    fn seed_revive_row(
        conn: &Connection,
        item_type: &str,
        item_id: &str,
        deleted_at: Option<i64>,
        with_tombstone: bool,
    ) {
        conn.execute(
            "INSERT INTO sync_items
               (item_type, item_id, payload, payload_state, updated_at, deleted_at)
             VALUES (?1, ?2, '{}', 'full', 1, ?3)",
            params![item_type, item_id, deleted_at],
        )
        .expect("insert sync_items");
        if with_tombstone {
            conn.execute(
                "INSERT INTO sync_tombstone_clocks (item_type, item_id, clock, updated_at)
                 VALUES (?1, ?2, '{\"d\":1}', 1)",
                params![item_type, item_id],
            )
            .expect("insert sync_tombstone_clocks");
        }
    }

    fn test_db(label: &str) -> (Db, crate::storage::test_support::TempDir) {
        let dir = crate::storage::test_support::temp_dir(label);
        let db = open_data(&dir.path().join("data.db")).expect("db");
        (db, dir)
    }

    #[test]
    fn candidates_filters_types_outbox_epochs_markers_and_orders_tried_last() {
        let (db, _dir) = test_db("revive-parity");
        db.call_blocking(|conn| {
            assert!(candidates(conn)?.is_empty());

            // Live without tombstone -> excluded.
            seed_revive_row(conn, "note", "no-tomb", None, false);
            // Still deleted with tombstone -> excluded.
            seed_revive_row(conn, "note", "still-deleted", Some(10), true);
            // Non-document item with tombstone -> excluded.
            seed_revive_row(conn, "task", "task-revived", None, true);
            // Purged epoch > 0 -> excluded.
            seed_revive_row(conn, "note", "epoch-one", None, true);
            conn.execute(
                "INSERT INTO yjs_doc_epochs (doc_id, epoch) VALUES ('epoch-one', 1)",
                [],
            )
            .unwrap();
            // Epoch == 0 -> still a candidate.
            seed_revive_row(conn, "note", "epoch-zero", None, true);
            conn.execute(
                "INSERT INTO yjs_doc_epochs (doc_id, epoch) VALUES ('epoch-zero', 0)",
                [],
            )
            .unwrap();
            // Already judged -> excluded.
            seed_revive_row(conn, "journal", "judged", None, true);
            write_meta(conn, &format!("{MARKER_PREFIX}judged"), "healthy")?;

            // Pending outbox of unrelated item_type sharing item_id does NOT block.
            seed_revive_row(conn, "note", "shared-with-task", None, true);
            conn.execute(
                "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
                 VALUES ('task', 'shared-with-task', 'upsert', 1)",
                [],
            )
            .unwrap();

            // Pending outbox of matching doc type or dual-carrier ('note' for 'journal') DOES block.
            seed_revive_row(conn, "journal", "dual-carrier-queued", None, true);
            conn.execute(
                "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
                 VALUES ('note', 'dual-carrier-queued', 'upsert', 1)",
                [],
            )
            .unwrap();

            // Tried ordering: untried first (id asc), then oldest tried timestamp first.
            seed_revive_row(conn, "journal", "tried-newer", None, true);
            write_meta(conn, &format!("{TRIED_PREFIX}tried-newer"), "200")?;
            seed_revive_row(conn, "note", "tried-older", None, true);
            write_meta(conn, &format!("{TRIED_PREFIX}tried-older"), "100")?;

            let found = candidates(conn)?;
            assert_eq!(
                found,
                vec![
                    ("note".to_owned(), "epoch-zero".to_owned()),
                    ("note".to_owned(), "shared-with-task".to_owned()),
                    ("note".to_owned(), "tried-older".to_owned()),
                    ("journal".to_owned(), "tried-newer".to_owned()),
                ]
            );

            for (_, id) in &found {
                assert!(is_candidate(conn, id)?, "expected candidate: {id}");
            }
            for excluded in [
                "no-tomb",
                "still-deleted",
                "task-revived",
                "epoch-one",
                "judged",
                "dual-carrier-queued",
            ] {
                assert!(
                    !is_candidate(conn, excluded)?,
                    "expected excluded: {excluded}"
                );
            }
            Ok(())
        })
        .expect("candidates parity");
    }

    #[test]
    fn candidates_and_is_candidate_plans_avoid_scans_pre_and_post_analyze() {
        let (db, _dir) = test_db("revive-plans");
        db.call_blocking(|conn| {
            let tx = conn.unchecked_transaction().expect("tx");
            {
                let mut item_stmt = tx
                    .prepare(
                        "INSERT INTO sync_items
                           (item_type, item_id, payload, payload_state, updated_at)
                         VALUES ('note', ?1, '{}', 'full', 1)",
                    )
                    .expect("prepare");
                for i in 0..2_000 {
                    item_stmt
                        .execute(params![format!("n-{i:05}")])
                        .expect("insert");
                }
                let mut tomb_stmt = tx
                    .prepare(
                        "INSERT INTO sync_tombstone_clocks (item_type, item_id, clock, updated_at)
                         VALUES (?1, ?2, '{\"d\":1}', 1)",
                    )
                    .expect("prepare");
                for i in 0..10 {
                    tomb_stmt
                        .execute(params!["note", format!("n-{i:05}")])
                        .expect("insert");
                }
                for i in 0..200 {
                    tomb_stmt
                        .execute(params!["task", format!("t-{i:05}")])
                        .expect("insert");
                }
                let mut outbox_stmt = tx
                    .prepare(
                        "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
                         VALUES ('task', ?1, 'upsert', 1)",
                    )
                    .expect("prepare");
                for i in 0..200 {
                    outbox_stmt
                        .execute(params![format!("t-{i:05}")])
                        .expect("insert");
                }
            }
            tx.commit().expect("commit");

            for phase in ["pre-ANALYZE", "post-ANALYZE"] {
                if phase == "post-ANALYZE" {
                    conn.execute_batch("ANALYZE").expect("analyze");
                }
                let mut stmt = conn
                    .prepare(&format!("EXPLAIN QUERY PLAN {CANDIDATES_SQL}"))
                    .expect("explain candidates");
                let plan: Vec<String> = stmt
                    .query_map(params![MARKER_PREFIX, TRIED_PREFIX], |row| row.get(3))
                    .expect("plan")
                    .collect::<Result<_, _>>()
                    .expect("collect");
                assert!(
                    !plan.iter().any(|l| l.contains("SCAN sync_items")
                        || l.contains("SCAN item")
                        || l.contains("SCAN outbox")
                        || l.contains("SCAN o")),
                    "{phase}: unexpected scan in candidates plan: {plan:?}"
                );
                assert!(
                    plan.iter().any(|l| {
                        l.contains("SEARCH item USING INDEX sqlite_autoindex_sync_items_1")
                    }),
                    "{phase}: expected PK probe on sync_items from tombstones: {plan:?}"
                );
                assert!(
                    plan.iter()
                        .any(|l| l.contains("sqlite_autoindex_sync_tombstone_clocks_1")),
                    "{phase}: expected tombstone index drive with mixed types: {plan:?}"
                );
                assert!(
                    plan.iter()
                        .any(|l| l.contains("USING COVERING INDEX outbox_item")),
                    "{phase}: expected outbox_item covering index: {plan:?}"
                );

                let mut single = conn
                    .prepare(&format!("EXPLAIN QUERY PLAN {IS_CANDIDATE_SQL}"))
                    .expect("explain is_candidate");
                let single_plan: Vec<String> = single
                    .query_map(params!["n-00001", MARKER_PREFIX], |row| row.get(3))
                    .expect("plan")
                    .collect::<Result<_, _>>()
                    .expect("collect");
                assert!(
                    !single_plan
                        .iter()
                        .any(|l| l.contains("SCAN ") && l != "SCAN CONSTANT ROW"),
                    "{phase}: unexpected scan in is_candidate plan: {single_plan:?}"
                );
                assert!(
                    single_plan
                        .iter()
                        .any(|l| l.contains("item_type=? AND item_id=?")),
                    "{phase}: expected PK lookup in is_candidate plan: {single_plan:?}"
                );
            }
            Ok(())
        })
        .expect("query plan");
    }
}
