use std::cell::Cell;

use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, params};

use super::*;
use crate::storage::migrations::{DATA_MIGRATIONS, run};
use crate::storage::{Db, nested_tx};
use crate::sync::store::BARE_TOMBSTONE_ITEM_TYPE;

thread_local! {
    static STMT_COUNT: Cell<usize> = const { Cell::new(0) };
}

fn on_stmt(event: TraceEvent<'_>) {
    if matches!(event, TraceEvent::Stmt(_, sql) if !sql.starts_with("-- ")) {
        STMT_COUNT.with(|c| c.set(c.get() + 1));
    }
}

fn count_stmts<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, usize) {
    STMT_COUNT.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, STMT_COUNT.with(Cell::get))
}

fn reference_documents_with_body_state(conn: &Connection) -> Result<Vec<String>, StorageError> {
    let mut statement = conn
        .prepare(
            "SELECT id FROM (
               SELECT substr(scope, 6) AS id FROM sync_cursors WHERE scope LIKE 'crdt:%'
               UNION SELECT doc_id FROM yjs_updates UNION SELECT doc_id FROM yjs_snapshots
             )
             WHERE id NOT LIKE 'local.%'
             UNION
             SELECT id FROM (
               SELECT substr(doc_id, 7) AS id FROM yjs_updates WHERE doc_id LIKE 'local.%'
               UNION
               SELECT substr(doc_id, 7) AS id FROM yjs_snapshots WHERE doc_id LIKE 'local.%'
             ) AS local_only
             WHERE NOT (
               EXISTS (SELECT 1 FROM meta fm
                        WHERE fm.key = 'sync.fresh_body:' || local_only.id)
               AND NOT EXISTS (SELECT 1 FROM sync_items si
                                WHERE si.item_type = 'note' AND si.item_id = local_only.id
                                  AND si.server_cursor IS NOT NULL)
               AND NOT EXISTS (SELECT 1 FROM sync_cursors c
                                WHERE c.scope = 'crdt:' || local_only.id)
               AND NOT EXISTS (SELECT 1 FROM yjs_updates u WHERE u.doc_id = local_only.id)
               AND NOT EXISTS (SELECT 1 FROM yjs_snapshots s WHERE s.doc_id = local_only.id)
               AND NOT EXISTS (SELECT 1 FROM note_body_sync nbs
                                WHERE nbs.note_id = local_only.id
                                  AND (nbs.last_sent_at IS NOT NULL
                                       OR nbs.last_confirmed_at IS NOT NULL
                                       OR nbs.last_snapshot_at IS NOT NULL))
             )
             ORDER BY 1",
        )
        .map_err(sqlite_failed)?;
    let ids = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(sqlite_failed)?
        .collect::<Result<Vec<String>, _>>()
        .map_err(sqlite_failed)?;
    let mut live = Vec::with_capacity(ids.len());
    for id in ids {
        if !body_debt::is_deleted_document(conn, &id)? {
            live.push(id);
        }
    }
    Ok(live)
}

#[test]
fn documents_with_body_state_matches_reference_in_one_statement_and_uses_deleted_index() {
    let db = Db::open_in_memory().expect("open");
    db.call_blocking(|conn| {
        run(conn, DATA_MIGRATIONS)?;
        let tx = nested_tx::begin(conn).map_err(sqlite_failed)?;
        for i in 0..600i64 {
            let id = format!("doc-{i:04}");
            tx.execute(
                "INSERT INTO sync_cursors (scope, cursor, updated_at) VALUES (?1, '1', 100)",
                params![format!("crdt:{id}")],
            )
            .map_err(sqlite_failed)?;
            // Mix of live note, deleted note, deleted journal, bare tombstone,
            // deleted task sharing an id with a live note, and missing sync_items row.
            match i % 10 {
                0 => {
                    tx.execute(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES ('note', ?1, '{}', 'full', 100, 200)",
                        params![id],
                    )
                    .map_err(sqlite_failed)?;
                }
                1 => {
                    tx.execute(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES ('journal', ?1, '{}', 'full', 100, 200)",
                        params![id],
                    )
                    .map_err(sqlite_failed)?;
                }
                2 => {
                    tx.execute(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES (?1, ?2, '{}', 'full', 100, 200)",
                        params![BARE_TOMBSTONE_ITEM_TYPE, id],
                    )
                    .map_err(sqlite_failed)?;
                }
                3 => {
                    // Deleted task with same item_id must NOT hide a live document.
                    tx.execute(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES ('task', ?1, '{}', 'full', 100, 200)",
                        params![id],
                    )
                    .map_err(sqlite_failed)?;
                    tx.execute(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES ('note', ?1, '{}', 'full', 100, NULL)",
                        params![id],
                    )
                    .map_err(sqlite_failed)?;
                }
                4 => {
                    // Missing sync_items row entirely: still live.
                }
                _ => {
                    tx.execute(
                        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                         VALUES ('note', ?1, '{}', 'full', 100, NULL)",
                        params![id],
                    )
                    .map_err(sqlite_failed)?;
                }
            }
        }
        // Local-only fresh body (excluded) vs local-only with push history (included).
        tx.execute(
            "INSERT INTO yjs_updates (doc_id, seq, update_blob, created_at)
             VALUES ('local.fresh-1', 1, X'00', 100), ('local.sent-1', 1, X'00', 100)",
            [],
        )
        .map_err(sqlite_failed)?;
        tx.execute(
            "INSERT INTO meta (key, value) VALUES ('sync.fresh_body:fresh-1', '1'), ('sync.fresh_body:sent-1', '1')",
            [],
        )
        .map_err(sqlite_failed)?;
        tx.execute(
            "INSERT INTO note_body_sync (note_id, last_sent_at, updated_at) VALUES ('sent-1', 100, 100)",
            [],
        )
        .map_err(sqlite_failed)?;
        tx.commit().map_err(sqlite_failed)?;

        let expected = reference_documents_with_body_state(conn)?;
        let (actual, stmts) = count_stmts(conn, || documents_with_body_state(conn));
        let actual = actual?;
        assert_eq!(actual, expected);
        assert_eq!(stmts, 1, "expected 1 SQL statement, got {stmts}");
        assert!(!actual.iter().any(|id| id == "fresh-1"));
        assert!(actual.iter().any(|id| id == "sent-1"));
        assert!(actual.iter().any(|id| id == "doc-0003"));
        assert!(actual.iter().any(|id| id == "doc-0004"));
        assert!(!actual.iter().any(|id| id == "doc-0000"));
        assert!(!actual.iter().any(|id| id == "doc-0001"));
        assert!(!actual.iter().any(|id| id == "doc-0002"));

        // Verify EXCEPT branch uses partial `sync_items_deleted_at` both pre- and post-ANALYZE.
        let eqp_sql = "EXPLAIN QUERY PLAN
            SELECT item_id FROM sync_items
             WHERE deleted_at IS NOT NULL
               AND +item_type IN ('note', 'journal', ?1)";
        for phase in ["pre-ANALYZE", "post-ANALYZE"] {
            let mut stmt = conn.prepare(eqp_sql).map_err(sqlite_failed)?;
            let details: Vec<String> = stmt
                .query_map(params![BARE_TOMBSTONE_ITEM_TYPE], |row| row.get(3))
                .map_err(sqlite_failed)?
                .collect::<Result<_, _>>()
                .map_err(sqlite_failed)?;
            assert!(
                details
                    .iter()
                    .any(|line| line.contains("sync_items_deleted_at")),
                "[{phase}] expected sync_items_deleted_at in plan, got {details:#?}"
            );
            conn.execute_batch("ANALYZE").map_err(sqlite_failed)?;
        }
        Ok(())
    })
    .expect("documents_with_body_state parity & plan");
}
