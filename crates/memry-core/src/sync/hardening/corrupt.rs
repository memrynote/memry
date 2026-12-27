//! The corrupt-row refetch (Step 17 L3a, #3534): Electron's
//! `CorruptItemTracker` (`apps/desktop/src/main/sync/engine/
//! corrupt-item-tracker.ts`), over the `sync_items.corrupt_reason` and
//! `corrupt_at` the pull already writes (§5.14, chapter 13 §13.2 rule 5).
//!
//! The record cursor moves past a corrupt item, so without a refetch a row
//! that failed once (a key the directory did not hold yet, a server blob since
//! repaired) stays corrupt for good. At the start of a run the pull asks for
//! every row marked corrupt more than [`RETRY_COOLDOWN_MS`] ago, through the
//! refused-items refetch ([`crate::sync::pull::PullLoop::pull_first_page`]):
//! one mechanism for both ledgers. Taking a row stamps `corrupt_at`, so one
//! that fails again, or that the server no longer returns, waits another hour.
//! A permanently quarantined item ([`super::quarantine`]) is left out.
//!
//! Only a pull built [`crate::sync::pull::PullLoop::with_hardening`] runs it
//! (decision K2: iOS's `sync_now` is unchanged).

use rusqlite::{Connection, params};

use crate::api::errors::StorageError;

use super::quarantine::{ENTRY_TTL_MS, MAX_ATTEMPTS};

/// `CORRUPT_ITEM_COOLDOWN_MS` (`sync-context.ts:261`): 1 hour.
pub const RETRY_COOLDOWN_MS: i64 = 3_600_000;

/// `MAX_CORRUPT_ITEMS` (`sync-context.ts:273`): the most rows one run
/// refetches, oldest first; the rest wait for the next run.
pub const MAX_PER_RUN: i64 = 5_000;

fn failed(error: rusqlite::Error) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

const TAKE_RETRYABLE_SQL: &str = "UPDATE sync_items SET corrupt_at = ?2
 WHERE rowid IN (
   SELECT item.rowid FROM sync_items AS item
   WHERE item.corrupt_at IS NOT NULL AND item.corrupt_at <= ?1
     AND NOT EXISTS (
       SELECT 1 FROM sync_quarantine AS q
       WHERE q.item_type = item.item_type AND q.item_id = item.item_id
         AND q.attempt_count >= ?3 AND q.failed_at > ?4)
   ORDER BY item.corrupt_at, item.item_type, item.item_id
   LIMIT ?5)
 RETURNING item_type, item_id";

/// The `(type, id)` of every row marked corrupt at or before `now_ms -`
/// [`RETRY_COOLDOWN_MS`] and not permanently quarantined, oldest first, at
/// most [`MAX_PER_RUN`], each stamped as tried at `now_ms`.
pub(crate) fn take_retryable(
    conn: &Connection,
    now_ms: i64,
) -> Result<Vec<(String, String)>, StorageError> {
    let mut statement = conn.prepare_cached(TAKE_RETRYABLE_SQL).map_err(failed)?;
    let mut pairs = statement
        .query_map(
            params![
                now_ms - RETRY_COOLDOWN_MS,
                now_ms,
                MAX_ATTEMPTS,
                now_ms - ENTRY_TTL_MS,
                MAX_PER_RUN
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(failed)?
        .collect::<Result<Vec<(String, String)>, _>>()
        .map_err(failed)?;
    pairs.sort();
    Ok(pairs)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::{open_data, test_support::temp_dir};

    fn test_db(label: &str) -> (crate::storage::Db, crate::storage::test_support::TempDir) {
        let dir = temp_dir(label);
        let db = open_data(&dir.path().join("data.db")).expect("db");
        (db, dir)
    }

    fn insert_item(conn: &Connection, item_type: &str, item_id: &str, corrupt_at: Option<i64>) {
        let reason = corrupt_at.map(|_| "malformed envelope: truncated");
        conn.execute(
            "INSERT INTO sync_items
               (item_type, item_id, payload, payload_state, updated_at, corrupt_reason, corrupt_at)
             VALUES (?1, ?2, '{}', 'full', 1, ?3, ?4)",
            params![item_type, item_id, reason, corrupt_at],
        )
        .expect("insert sync_items");
    }

    fn insert_quarantine(
        conn: &Connection,
        item_type: &str,
        item_id: &str,
        attempt_count: i64,
        failed_at: i64,
    ) {
        conn.execute(
            "INSERT INTO sync_quarantine
               (item_type, item_id, signer_device_id, failed_at, attempt_count, last_error)
             VALUES (?1, ?2, 'dev-1', ?3, ?4, 'bad sig')",
            params![item_type, item_id, failed_at, attempt_count],
        )
        .expect("insert sync_quarantine");
    }

    fn corrupt_at_of(conn: &Connection, item_type: &str, item_id: &str) -> Option<i64> {
        conn.query_row(
            "SELECT corrupt_at FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
            params![item_type, item_id],
            |row| row.get(0),
        )
        .expect("read corrupt_at")
    }

    fn explain(conn: &Connection, now_ms: i64) -> Vec<String> {
        let mut stmt = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {TAKE_RETRYABLE_SQL}"))
            .expect("explain");
        stmt.query_map(
            params![
                now_ms - RETRY_COOLDOWN_MS,
                now_ms,
                MAX_ATTEMPTS,
                now_ms - ENTRY_TTL_MS,
                MAX_PER_RUN
            ],
            |row| row.get::<_, String>(3),
        )
        .expect("query plan")
        .collect::<Result<Vec<_>, _>>()
        .expect("collect plan")
    }

    #[test]
    fn take_retryable_respects_cooldown_quarantine_types_and_restamps() {
        let (db, _dir) = test_db("corrupt-parity");
        let now = 100 * ENTRY_TTL_MS;
        let due_boundary = now - RETRY_COOLDOWN_MS;
        let ttl_boundary = now - ENTRY_TTL_MS;

        db.call_blocking(|conn| {
            // Healthy rows untouched.
            insert_item(conn, "note", "healthy-1", None);
            assert!(take_retryable(conn, now)?.is_empty());

            // Cooldown boundary: exact equality is due, +1 ms is not.
            insert_item(conn, "note", "due-exact", Some(due_boundary));
            insert_item(conn, "note", "due-older", Some(due_boundary - 500));
            insert_item(conn, "note", "cooling", Some(due_boundary + 1));

            // Same item_id across two item_types: only the quarantined type is excluded.
            insert_item(conn, "note", "shared-id", Some(due_boundary - 10));
            insert_item(conn, "task", "shared-id", Some(due_boundary - 10));
            insert_quarantine(conn, "note", "shared-id", MAX_ATTEMPTS, ttl_boundary + 1);

            // Partial quarantine (< MAX_ATTEMPTS) is still retryable.
            insert_item(conn, "note", "partial-q", Some(due_boundary - 20));
            insert_quarantine(
                conn,
                "note",
                "partial-q",
                MAX_ATTEMPTS - 1,
                ttl_boundary + 1,
            );

            // Expired permanent quarantine (failed_at <= now - ENTRY_TTL_MS) is retryable again.
            insert_item(conn, "note", "expired-q", Some(due_boundary - 30));
            insert_quarantine(conn, "note", "expired-q", MAX_ATTEMPTS, ttl_boundary);

            let taken = take_retryable(conn, now)?;
            assert_eq!(
                taken,
                vec![
                    ("note".to_owned(), "due-exact".to_owned()),
                    ("note".to_owned(), "due-older".to_owned()),
                    ("note".to_owned(), "expired-q".to_owned()),
                    ("note".to_owned(), "partial-q".to_owned()),
                    ("task".to_owned(), "shared-id".to_owned()),
                ]
            );

            // Taken rows are stamped to `now`; untouched rows keep their prior timestamp.
            for (t, id) in &taken {
                assert_eq!(corrupt_at_of(conn, t, id), Some(now));
            }
            assert_eq!(corrupt_at_of(conn, "note", "healthy-1"), None);
            assert_eq!(
                corrupt_at_of(conn, "note", "cooling"),
                Some(due_boundary + 1)
            );
            assert_eq!(
                corrupt_at_of(conn, "note", "shared-id"),
                Some(due_boundary - 10)
            );

            // Immediate retry sees nothing due because taken rows were re-stamped.
            assert!(take_retryable(conn, now)?.is_empty());
            Ok(())
        })
        .expect("take_retryable parity");
    }

    #[test]
    fn take_retryable_caps_at_max_per_run_oldest_first() {
        let (db, _dir) = test_db("corrupt-parity");
        let now = 10 * RETRY_COOLDOWN_MS;
        let total = MAX_PER_RUN + 5;

        db.call_blocking(|conn| {
            let tx = crate::storage::nested_tx::begin(conn).expect("tx");
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO sync_items
                           (item_type, item_id, payload, payload_state, updated_at, corrupt_reason, corrupt_at)
                         VALUES ('note', ?1, '{}', 'full', 1, 'bad', ?2)",
                    )
                    .expect("prepare");
                for i in 0..total {
                    stmt.execute(params![format!("n-{i:05}"), i + 1])
                        .expect("insert");
                }
            }
            tx.commit().expect("commit");

            let first = take_retryable(conn, now)?;
            assert_eq!(first.len(), MAX_PER_RUN as usize);
            assert_eq!(first[0].1, "n-00000");
            assert_eq!(first.last().unwrap().1, format!("n-{:05}", MAX_PER_RUN - 1));

            let rest = take_retryable(conn, now)?;
            assert_eq!(rest.len(), 5);
            assert_eq!(rest[0].1, format!("n-{MAX_PER_RUN:05}"));
            Ok(())
        })
        .expect("max per run");
    }

    #[test]
    fn take_retryable_plan_uses_rowid_and_partial_index_pre_and_post_analyze() {
        let (db, _dir) = test_db("corrupt-parity");
        let now = 10 * RETRY_COOLDOWN_MS;

        db.call_blocking(|conn| {
            let tx = crate::storage::nested_tx::begin(conn).expect("tx");
            {
                let mut stmt = tx
                    .prepare(
                        "INSERT INTO sync_items
                           (item_type, item_id, payload, payload_state, updated_at)
                         VALUES ('note', ?1, '{}', 'full', 1)",
                    )
                    .expect("prepare");
                for i in 0..2_000 {
                    stmt.execute(params![format!("live-{i:05}")])
                        .expect("insert");
                }
            }
            tx.commit().expect("commit");

            for phase in ["pre-ANALYZE", "post-ANALYZE"] {
                if phase == "post-ANALYZE" {
                    conn.execute_batch("ANALYZE").expect("analyze");
                }
                let plan = explain(conn, now);
                assert!(
                    !plan.iter().any(|line| line.contains("SCAN sync_items")),
                    "{phase}: unexpected full table scan in plan: {plan:?}"
                );
                assert!(
                    plan.iter()
                        .any(|line| line.contains("INTEGER PRIMARY KEY (rowid=?)")),
                    "{phase}: expected rowid seek on outer UPDATE: {plan:?}"
                );
                assert!(
                    plan.iter()
                        .any(|line| line.contains("USING INDEX sync_items_corrupt_at")),
                    "{phase}: expected partial index on corrupt_at: {plan:?}"
                );
            }
            Ok(())
        })
        .expect("query plan");
    }
}
