//! Deterministic query-plan, complexity, and edge-case regression tests for the
//! core sync client O(N²) query fixes and paginated manifest reconcile.
//!
//! Every complexity guard counts SQLite query plans, statement counts, or VM
//! steps — never wall-clock time (`scripts/check-test-timing.mjs`).

use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::{ApiError, StorageError, TransportError};
use memry_core::protocol::envelope::EnvelopeError;
use memry_core::protocol::http::{ClientIdentity, HttpClient};
use memry_core::protocol::types::Declaration;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::storage::migrations::{self, DATA_MIGRATIONS};
use memry_core::sync::body_debt;
use memry_core::sync::body_heal;
use memry_core::sync::body_pull::{BodyPull, CrdtCipher, PackEntrySeed, PackSeed, PackedUpdate};
use memry_core::sync::first_sync::{
    FirstSync, FirstSyncError, FirstSyncLimits, META_FIRST_SYNC_COMPLETED,
    META_FIRST_SYNC_RECONCILED,
};
use memry_core::sync::first_sync_store::read_meta;
use memry_core::sync::outbox::{self, Change};
use memry_core::sync::pull::{PullError, PullLoop, RecordCipher};
use memry_core::sync::store::BARE_TOMBSTONE_ITEM_TYPE;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use rusqlite::{Connection, StatementStatus, params};
use serde_json::{Value as Json, json};

use crate::support::scratch_data_db;

const NOW_MS: i64 = 1_798_286_400_000;

thread_local! {
    static STMT_COUNT: Cell<usize> = const { Cell::new(0) };
    static VM_STEPS: Cell<i64> = const { Cell::new(0) };
    static CAPTURED_SQL: RefCell<Vec<String>> = const { RefCell::new(Vec::new()) };
}

fn on_stmt(event: TraceEvent<'_>) {
    STMT_COUNT.with(|c| c.set(c.get() + 1));
    if let TraceEvent::Stmt(stmt, _) = event
        && let Some(expanded) = stmt.expanded_sql()
    {
        let trimmed = expanded.trim().to_owned();
        if trimmed.starts_with("SELECT") {
            CAPTURED_SQL.with(|v| {
                let mut list = v.borrow_mut();
                if !list.iter().any(|s| s == &trimmed) {
                    list.push(trimmed);
                }
            });
        }
    }
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(stmt, _) = event {
        let steps = i64::from(stmt.get_status(StatementStatus::VmStep));
        VM_STEPS.with(|c| c.set(c.get() + steps));
    }
}

fn capture_select_plans<T>(
    conn: &Connection,
    f: impl FnOnce() -> T,
) -> (T, Vec<(String, Vec<String>)>) {
    CAPTURED_SQL.with(|v| v.borrow_mut().clear());
    STMT_COUNT.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    let sqls = CAPTURED_SQL.with(|v| v.borrow().clone());
    let plans = sqls
        .into_iter()
        .map(|sql| {
            let mut st = conn
                .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                .expect("prepare EQP");
            let plan = st
                .query_map([], |row| row.get::<_, String>(3))
                .expect("query EQP")
                .collect::<Result<Vec<_>, _>>()
                .expect("collect EQP");
            (sql, plan)
        })
        .collect();
    (out, plans)
}

fn count_vm_steps<T>(conn: &Connection, f: impl FnOnce() -> T) -> (T, i64) {
    conn.set_prepared_statement_cache_capacity(0);
    VM_STEPS.with(|c| c.set(0));
    conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
    let out = f();
    conn.trace_v2(TraceEventCodes::empty(), None);
    (out, VM_STEPS.with(Cell::get))
}

fn open_migrated() -> Connection {
    let mut conn = Connection::open_in_memory().expect("open");
    migrations::run(&mut conn, DATA_MIGRATIONS).expect("migrate");
    conn
}

fn sf(error: impl std::fmt::Display) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

#[test]
fn crdt_docs_without_delete_uses_outbox_item_index_and_scopes_by_item_type() {
    let conn = open_migrated();
    let n = 1_500usize;
    {
        let tx = conn.unchecked_transaction().expect("tx");
        for i in 0..n {
            let id = format!("note_{i:04}");
            outbox::enqueue(&tx, &Change::create("note", &id), NOW_MS).expect("create");
            outbox::enqueue(&tx, &Change::crdt_update("note", &id, vec![1, 2]), NOW_MS)
                .expect("crdt");
        }
        // Deleted note and deleted journal must be excluded; deleted task sharing a
        // live note's id must NOT exclude the live note; duplicate CRDT rows dedup.
        outbox::enqueue(&tx, &Change::delete("note", "note_0000"), NOW_MS).expect("del note");
        outbox::enqueue(
            &tx,
            &Change::crdt_update("note", "note_0001", vec![3, 4]),
            NOW_MS,
        )
        .expect("dup crdt");
        outbox::enqueue(&tx, &Change::delete("task", "note_0002"), NOW_MS).expect("del task");
        outbox::enqueue(
            &tx,
            &Change::crdt_update("journal", "j2026-01-01", vec![5]),
            NOW_MS,
        )
        .expect("crdt journal live");
        outbox::enqueue(
            &tx,
            &Change::crdt_update("journal", "j2026-01-02", vec![6]),
            NOW_MS,
        )
        .expect("crdt journal dead");
        outbox::enqueue(&tx, &Change::delete("journal", "j2026-01-02"), NOW_MS)
            .expect("del journal");
        // Dual-carrier journal days (#5730): cross-spelling note/journal deletes must also
        // exclude the document so a delete can never overtake its body updates (§A.2).
        outbox::enqueue(
            &tx,
            &Change::crdt_update("note", "j2026-01-03", vec![7]),
            NOW_MS,
        )
        .expect("crdt note on dual-carrier day");
        outbox::enqueue(&tx, &Change::delete("journal", "j2026-01-03"), NOW_MS)
            .expect("del journal on dual-carrier day");
        outbox::enqueue(
            &tx,
            &Change::crdt_update("journal", "j2026-01-04", vec![8]),
            NOW_MS,
        )
        .expect("crdt journal on dual-carrier day");
        outbox::enqueue(&tx, &Change::delete("note", "j2026-01-04"), NOW_MS)
            .expect("del note on dual-carrier day");
        tx.commit().expect("commit");
    }

    for stage in ["pre-ANALYZE", "post-ANALYZE"] {
        if stage == "post-ANALYZE" {
            conn.execute_batch("ANALYZE;").expect("analyze");
        }
        let (docs, plans) = capture_select_plans(&conn, || {
            outbox::crdt_docs_without_delete(&conn).expect("crdt_docs_without_delete")
        });
        assert_eq!(docs.len(), n); // (n - 1) live notes + 1 live journal
        assert!(
            !docs.iter().any(|id| id == "note_0000"),
            "deleted note excluded"
        );
        assert!(
            docs.iter().any(|id| id == "note_0002"),
            "unrelated task delete ignored"
        );
        assert!(
            docs.iter().any(|id| id == "j2026-01-01"),
            "live journal included"
        );
        assert!(
            !docs.iter().any(|id| id == "j2026-01-02"),
            "deleted journal excluded"
        );
        assert!(
            !docs.iter().any(|id| id == "j2026-01-03"),
            "dual-carrier note CRDT + journal delete excluded (#5730)"
        );
        assert!(
            !docs.iter().any(|id| id == "j2026-01-04"),
            "dual-carrier journal CRDT + note delete excluded (#5730)"
        );

        let plan = &plans[0].1;
        assert!(
            plan.iter()
                .any(|s| s.contains("SEARCH gone USING INDEX outbox_item")),
            "{stage}: expected indexed SEARCH on gone, got {plan:?}"
        );
        assert!(
            !plan.iter().any(|s| s.contains("SCAN gone")),
            "{stage}: correlated SCAN gone regressed: {plan:?}"
        );
    }

    let (_, steps) = count_vm_steps(&conn, || {
        outbox::crdt_docs_without_delete(&conn).expect("vm steps")
    });
    assert!(
        steps <= 250 * (n as i64 * 2),
        "crdt_docs_without_delete took {steps} VM steps (expected linear, not O(N²))"
    );

    // Empty outbox sanity.
    let empty = open_migrated();
    assert!(
        outbox::crdt_docs_without_delete(&empty)
            .expect("empty")
            .is_empty()
    );
}

#[test]
fn claim_fresh_crdt_docs_uses_outbox_item_index_on_both_queries_and_handles_edge_cases() {
    let conn = open_migrated();
    let n = 1_500usize;
    {
        let tx = conn.unchecked_transaction().expect("tx");
        for i in 0..n {
            let id = format!("fresh_{i:04}");
            tx.execute(
                "INSERT INTO meta (key, value) VALUES (?1, '1')",
                params![format!("sync.fresh_body:{id}")],
            )
            .expect("fresh marker");
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
                 VALUES ('note', ?1, 'create', NULL, ?2)",
                params![id, NOW_MS],
            )
            .expect("create");
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
                 VALUES ('note', ?1, 'crdt-update', X'0102', ?2)",
                params![id, NOW_MS],
            )
            .expect("crdt");
        }
        // Poison NULL payload on fresh_0000 and deferred future row on fresh_0001 must exclude both.
        tx.execute(
            "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
             VALUES ('note', 'fresh_0000', 'crdt-update', NULL, ?1)",
            params![NOW_MS],
        )
        .expect("poison null");
        tx.execute(
            "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at, next_attempt_at)
             VALUES ('note', 'fresh_0001', 'crdt-update', X'03', ?1, ?2)",
            params![NOW_MS, NOW_MS + 60_000],
        )
        .expect("deferred");
        // A journal row sharing fresh_0002's id must not leak into Query 2's claimed rows.
        tx.execute(
            "INSERT INTO outbox (item_type, item_id, op, payload, enqueued_at)
             VALUES ('journal', 'fresh_0002', 'crdt-update', X'09', ?1)",
            params![NOW_MS],
        )
        .expect("journal same id");
        tx.commit().expect("commit");
    }

    for stage in ["pre-ANALYZE", "post-ANALYZE"] {
        if stage == "post-ANALYZE" {
            conn.execute_batch("ANALYZE;").expect("analyze");
        }
        let skip = vec!["fresh_0003".to_owned()];
        let (claimed, plans) = capture_select_plans(&conn, || {
            outbox::claim_fresh_crdt_docs(&conn, NOW_MS, 50, &skip).expect("claim_fresh")
        });
        assert_eq!(claimed.len(), 50);
        let ids: Vec<&str> = claimed.iter().map(|(id, _)| id.as_str()).collect();
        assert!(!ids.contains(&"fresh_0000"), "NULL payload doc excluded");
        assert!(!ids.contains(&"fresh_0001"), "deferred doc excluded");
        assert!(!ids.contains(&"fresh_0003"), "skipped doc excluded");
        let fresh_0002 = claimed
            .iter()
            .find(|(id, _)| id == "fresh_0002")
            .expect("fresh_0002 claimed");
        assert!(
            fresh_0002.1.iter().all(|row| row.item_type == "note"),
            "journal row with same id must not leak into note batch"
        );

        assert_eq!(plans.len(), 2, "{stage}: expected 2 SELECT queries");
        let q1 = &plans[0].1;
        let q2 = &plans[1].1;
        assert!(
            q1.iter()
                .any(|s| s.contains("SEARCH bad USING INDEX outbox_item")),
            "{stage}: Q1 expected SEARCH bad USING INDEX outbox_item, got {q1:?}"
        );
        assert!(
            !q1.iter().any(|s| s.contains("SCAN bad")),
            "{stage}: Q1 correlated SCAN bad regressed: {q1:?}"
        );
        assert!(
            q2.iter()
                .any(|s| s.contains("SEARCH outbox USING INDEX outbox_item")),
            "{stage}: Q2 expected SEARCH outbox USING INDEX outbox_item, got {q2:?}"
        );
        assert!(
            !q2.iter().any(|s| s.contains("SCAN outbox")),
            "{stage}: Q2 full SCAN outbox regressed: {q2:?}"
        );
    }

    let (_, steps) = count_vm_steps(&conn, || {
        outbox::claim_fresh_crdt_docs(&conn, NOW_MS, 50, &[]).expect("vm steps")
    });
    assert!(
        steps <= 40_000,
        "claim_fresh_crdt_docs(50) took {steps} VM steps over {n} notes (expected O(limit log N))"
    );
    assert!(
        outbox::claim_fresh_crdt_docs(&conn, NOW_MS, 0, &[])
            .expect("zero cap")
            .is_empty()
    );
}

#[test]
fn body_heal_uses_outbox_item_index_and_ignores_unrelated_item_types() {
    let conn = open_migrated();
    let n = 1_000usize;
    {
        let tx = conn.unchecked_transaction().expect("tx");
        for i in 0..n {
            let id = format!("local_{i:04}");
            tx.execute(
                "INSERT INTO notes (id, title, folder_path, file_type, created_at, modified_at)
                 VALUES (?1, 't', 'Notes', 'markdown', ?2, ?2)",
                params![id, NOW_MS],
            )
            .expect("note");
            tx.execute(
                "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
                 VALUES ('note', ?1, 'create', ?2)",
                params![id, NOW_MS],
            )
            .expect("outbox note");
        }
        // Live note sharing an id with a queued `task` must STILL be owed (not masked by task).
        tx.execute(
            "INSERT INTO notes (id, title, folder_path, file_type, created_at, modified_at)
             VALUES ('shared_id', 't', 'Notes', 'markdown', ?1, ?1)",
            params![NOW_MS],
        )
        .expect("shared note");
        tx.execute(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
             VALUES ('task', 'shared_id', 'create', ?1)",
            params![NOW_MS],
        )
        .expect("shared task");
        // Live journal with no outbox row must be owed; local journal create must NOT be owed.
        tx.execute(
            "INSERT INTO journal_entries (id, date, created_at, modified_at)
             VALUES ('j2026-05-01', '2026-05-01', ?1, ?1)",
            params![NOW_MS],
        )
        .expect("journal owed");
        tx.execute(
            "INSERT INTO journal_entries (id, date, created_at, modified_at)
             VALUES ('j2026-05-02', '2026-05-02', ?1, ?1)",
            params![NOW_MS],
        )
        .expect("journal local");
        tx.execute(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at)
             VALUES ('journal', 'j2026-05-02', 'create', ?1)",
            params![NOW_MS],
        )
        .expect("outbox journal");
        tx.commit().expect("commit");
    }

    for stage in ["pre-ANALYZE", "post-ANALYZE"] {
        if stage == "post-ANALYZE" {
            conn.execute_batch("ANALYZE;").expect("analyze");
        }
        conn.execute("DELETE FROM meta WHERE key IN ('sync.body_heal', 'sync.body_owed:shared_id', 'sync.body_owed:j2026-05-01')", [])
            .expect("reset");
        let (count, plans) = capture_select_plans(&conn, || {
            body_heal::owe_unread_documents(&conn).expect("body_heal")
        });
        assert_eq!(count, 2);
        assert_eq!(
            body_debt::owed(&conn).expect("owed"),
            vec!["j2026-05-01", "shared_id"]
        );

        let heal_plan = &plans
            .iter()
            .find(|(sql, _)| sql.contains("FROM notes"))
            .expect("heal query")
            .1;
        assert!(
            heal_plan
                .iter()
                .any(|s| s.contains("SEARCH outbox USING COVERING INDEX outbox_item")),
            "{stage}: expected SEARCH outbox USING COVERING INDEX outbox_item, got {heal_plan:?}"
        );
        assert!(
            !heal_plan.iter().any(|s| s.contains("SCAN outbox")),
            "{stage}: correlated SCAN outbox regressed: {heal_plan:?}"
        );
    }

    conn.execute("DELETE FROM meta WHERE key = 'sync.body_heal'", [])
        .expect("reset");
    let (_, steps) = count_vm_steps(&conn, || {
        body_heal::owe_unread_documents(&conn).expect("vm steps")
    });
    assert!(
        steps <= 400 * n as i64,
        "body_heal took {steps} VM steps over {n} notes (expected O(N log N))"
    );
}

struct DummyTransport;
#[async_trait::async_trait]
impl Transport for DummyTransport {
    async fn send(&self, _req: HttpRequest) -> Result<HttpResponse, TransportError> {
        panic!("no network expected")
    }
    fn open_socket(
        &self,
        _req: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "unused".into(),
        })
    }
}

struct DummyCrdtCipher;
impl CrdtCipher for DummyCrdtCipher {
    fn open(&self, update: &PackedUpdate<'_>) -> Result<Vec<u8>, EnvelopeError> {
        Ok(update.packed.to_vec())
    }
    fn signer_candidates(&self) -> Vec<String> {
        vec!["dev-1".into()]
    }
}

#[tokio::test]
async fn body_pull_record_gone_uses_sync_items_pk_and_handles_all_tombstone_shapes() {
    let db = scratch_data_db("record-gone-plan");
    db.call_blocking(|conn| {
        let tx = conn.unchecked_transaction().map_err(sf)?;
        for i in 0..500usize {
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, server_cursor, updated_at, deleted_at)
                 VALUES ('note', ?1, NULL, 'full', ?2, ?3, ?3)",
                params![format!("tomb_{i:04}"), (i + 1) as i64, NOW_MS],
            )
            .map_err(sf)?;
        }
        // Live note, live journal, deleted note, live note + bare tombstone, live note + deleted task.
        let rows = [
            ("note", "live_note", None),
            ("journal", "live_journal", None),
            ("note", "dead_note", Some(NOW_MS)),
            ("note", "bare_killed", None),
            (BARE_TOMBSTONE_ITEM_TYPE, "bare_killed", Some(NOW_MS)),
            ("note", "task_deleted_same_id", None),
            ("task", "task_deleted_same_id", Some(NOW_MS)),
        ];
        for (idx, (t, id, del)) in rows.into_iter().enumerate() {
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, server_cursor, updated_at, deleted_at)
                 VALUES (?1, ?2, '{}', 'full', ?3, ?4, ?5)",
                params![t, id, (1000 + idx) as i64, NOW_MS, del],
            )
            .map_err(sf)?;
        }
        tx.commit().map_err(sf)?;
        Ok(())
    })
    .expect("seed");

    let http = Arc::new(HttpClient::new(
        Arc::new(DummyTransport),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("id"),
    ));
    let pull = BodyPull::new(
        http,
        db.clone(),
        Declaration::subscribed(),
        Arc::new(DummyCrdtCipher),
    );
    let epochs = pull.body_epochs().await.expect("epochs");

    static RECORD_GONE_SQLS: Mutex<Vec<String>> = Mutex::new(Vec::new());
    RECORD_GONE_SQLS.lock().unwrap().clear();
    db.call_blocking(|conn| {
        fn cb(ev: TraceEvent<'_>) {
            if let TraceEvent::Stmt(stmt, _) = ev
                && let Some(sql) = stmt.expanded_sql()
                && sql.contains("FROM sync_items")
                && sql.contains("deleted_at")
            {
                let mut list = RECORD_GONE_SQLS.lock().unwrap();
                if !list.iter().any(|s| s == &sql) {
                    list.push(sql);
                }
            }
        }
        conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(cb));
        Ok(())
    })
    .expect("trace");

    let entries = [
        PackEntrySeed {
            doc_id: "live_note",
            packed: &[1],
            sequence_num: 1,
            revision: "r1",
        },
        PackEntrySeed {
            doc_id: "live_journal",
            packed: &[1],
            sequence_num: 1,
            revision: "r2",
        },
        PackEntrySeed {
            doc_id: "dead_note",
            packed: &[1],
            sequence_num: 1,
            revision: "r3",
        },
        PackEntrySeed {
            doc_id: "bare_killed",
            packed: &[1],
            sequence_num: 1,
            revision: "r4",
        },
        PackEntrySeed {
            doc_id: "absent_doc",
            packed: &[1],
            sequence_num: 1,
            revision: "r5",
        },
        PackEntrySeed {
            doc_id: "task_deleted_same_id",
            packed: &[1],
            sequence_num: 1,
            revision: "r6",
        },
    ];
    let outcomes = pull
        .seed_pack_chunk(&entries, &epochs)
        .await
        .expect("seed_pack_chunk");
    assert_eq!(
        outcomes,
        vec![
            PackSeed::Applied,
            PackSeed::Applied,
            PackSeed::Deleted,
            PackSeed::Deleted,
            PackSeed::Deleted,
            PackSeed::Applied,
        ]
    );

    let sqls = RECORD_GONE_SQLS.lock().unwrap().clone();
    assert!(!sqls.is_empty(), "captured record_gone SQL");
    db.call_blocking(move |conn| {
        conn.trace_v2(TraceEventCodes::empty(), None);
        for stage in ["pre-ANALYZE", "post-ANALYZE"] {
            if stage == "post-ANALYZE" {
                conn.execute_batch("ANALYZE;").map_err(sf)?;
            }
            for sql in &sqls {
                let mut st = conn
                    .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
                    .map_err(sf)?;
                let plan: Vec<String> = st
                    .query_map([], |r| r.get::<_, String>(3))
                    .map_err(sf)?
                    .collect::<Result<_, _>>()
                    .map_err(sf)?;
                assert!(
                    plan.iter().any(|s| s
                        .contains("SEARCH sync_items USING INDEX sqlite_autoindex_sync_items_1")),
                    "{stage}: expected PK lookup on sync_items, got {plan:?}"
                );
                assert!(
                    !plan
                        .iter()
                        .any(|s| s.contains("sync_items_deleted_at")
                            || s.contains("SCAN sync_items")),
                    "{stage}: tombstone scan regressed: {plan:?}"
                );
            }
        }
        Ok(())
    })
    .expect("verify record_gone plan");
}

#[test]
fn body_debt_uses_meta_pk_range_scan_and_handles_special_chars_and_tombstones() {
    let conn = open_migrated();
    {
        let tx = conn.unchecked_transaction().expect("tx");
        for i in 0..2_000usize {
            tx.execute(
                "INSERT INTO meta (key, value) VALUES (?1, '1')",
                params![format!("sync.fresh_body:note_{i:04}")],
            )
            .expect("meta");
        }
        // Boundary neighbors right before and after `sync.body_owed:` must NEVER match.
        for neighbor in [
            "sync.body_owed",
            "sync.body_owed;",
            "sync.body_owed;note",
            "sync.body_owe:z",
            "sync.body_owee:a",
        ] {
            tx.execute(
                "INSERT INTO meta (key, value) VALUES (?1, '0:0')",
                params![neighbor],
            )
            .expect("neighbor");
        }
        tx.commit().expect("commit");
    }

    // Idle (0 owed) over 2,005 meta rows must take O(1) VM steps.
    let (empty_due, idle_steps) = count_vm_steps(&conn, || body_debt::due(&conn).expect("due"));
    assert!(empty_due.is_empty());
    assert!(
        idle_steps < 250,
        "idle body_debt::due took {idle_steps} VM steps over 2k meta rows"
    );

    // Special chars, non-ASCII UTF-8, SQL wildcards, and mixed tombstones.
    let special_ids = [
        "%wild_card*",
        "colon:semi;quote'",
        "日本語-🚀",
        "bare_dead",
        "task_dead_same",
    ];
    for id in special_ids {
        body_debt::owe(&conn, id).expect("owe");
    }
    conn.execute(
        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
         VALUES (?1, 'bare_dead', NULL, 'full', ?2, ?2)",
        params![BARE_TOMBSTONE_ITEM_TYPE, NOW_MS],
    )
    .expect("bare tombstone");
    conn.execute(
        "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
         VALUES ('task', 'task_dead_same', NULL, 'full', ?1, ?1)",
        params![NOW_MS],
    )
    .expect("task tombstone");
    // Seed realistic sync_items cardinality so ANALYZE reflects real vault scale.
    {
        let tx = conn.unchecked_transaction().expect("tx");
        for i in 0..500usize {
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at, deleted_at)
                 VALUES ('note', ?1, '{}', 'full', ?2, ?3)",
                params![format!("bg_note_{i:04}"), NOW_MS, (i < 100).then_some(NOW_MS)],
            )
            .expect("bg sync_item");
        }
        tx.commit().expect("commit");
    }

    for stage in ["pre-ANALYZE", "post-ANALYZE"] {
        if stage == "post-ANALYZE" {
            conn.execute_batch("ANALYZE;").expect("analyze");
        }
        let (listed_debts, debt_plans) =
            capture_select_plans(&conn, || body_debt::debts(&conn).expect("debts"));
        assert!(listed_debts.iter().any(|d| d.doc_id == "日本語-🚀"));
        assert!(listed_debts.iter().any(|d| d.doc_id == "%wild_card*"));
        assert!(listed_debts.iter().any(|d| d.doc_id == "colon:semi;quote'"));
        assert!(
            debt_plans[0]
                .1
                .iter()
                .any(|s| s.contains("SEARCH meta USING INDEX sqlite_autoindex_meta_1")),
            "{stage}: stored() must use meta PK range scan, got {:?}",
            debt_plans[0].1
        );

        let (live, due_plans) =
            capture_select_plans(&conn, || body_debt::owed(&conn).expect("owed"));
        assert_eq!(
            live,
            vec![
                "%wild_card*",
                "colon:semi;quote'",
                "task_dead_same",
                "日本語-🚀"
            ]
        );
        assert!(!body_debt::is_owed(&conn, "bare_dead").expect("settled"));
        assert_eq!(
            due_plans.len(),
            1,
            "{stage}: owed() must execute 1 SELECT, not N+1"
        );
        let plan = &due_plans[0].1;
        assert!(
            plan.iter()
                .any(|s| s.contains("SEARCH m USING INDEX sqlite_autoindex_meta_1")),
            "{stage}: owed_with_state must use meta PK range scan, got {plan:?}"
        );
        assert!(
            plan.iter()
                .any(|s| s.contains("SEARCH si USING INDEX sqlite_autoindex_sync_items_1")),
            "{stage}: owed_with_state must use sync_items PK lookup, got {plan:?}"
        );
        assert!(
            !plan
                .iter()
                .any(|s| s.contains("SCAN meta") || s.contains("SCAN m ")),
            "{stage}: full meta scan regressed: {plan:?}"
        );
    }
}

struct DummyRecordCipher;
impl RecordCipher for DummyRecordCipher {
    fn open(
        &self,
        _env: &memry_core::protocol::envelope::RecordEnvelope,
    ) -> Result<Vec<u8>, EnvelopeError> {
        Ok(b"{}".to_vec())
    }
}

#[derive(Clone, Copy)]
enum ManifestMode {
    PaginatedWithCrossPageUpdate,
    LegacySinglePageNoNextCursor,
    StalledCursor,
    MalformedNonIntegerNextCursor,
    InfiniteAdvancingCursor,
}

struct ManifestReconcileTransport {
    mode: Mutex<ManifestMode>,
    urls: Mutex<Vec<String>>,
    pulled_ids: Mutex<Vec<String>>,
}

#[async_trait::async_trait]
impl Transport for ManifestReconcileTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        self.urls.lock().unwrap().push(request.url.clone());
        if request.url.contains("/sync/changes") {
            return Ok(json_ok(&json!({
                "items": [], "deleted": [], "hasMore": false, "nextCursor": 2500
            })));
        }
        if request.url.contains("/sync/pull") {
            let body: Json =
                serde_json::from_slice(request.body.as_deref().unwrap_or(b"{}")).unwrap();
            let ids: Vec<String> = body["itemIds"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect();
            self.pulled_ids.lock().unwrap().extend(ids);
            return Ok(json_ok(&json!({ "items": [] })));
        }
        if request.url.contains("/sync/manifest") {
            let query = request.url.split('?').nth(1).unwrap_or("");
            let cursor: i64 = query
                .split('&')
                .find_map(|p| p.strip_prefix("cursor="))
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            let mode = *self.mode.lock().unwrap();
            let resp = match mode {
                ManifestMode::PaginatedWithCrossPageUpdate => match cursor {
                    0 => {
                        let items: Vec<Json> = (1..=1000)
                            .map(|c| json!({"id": format!("n{c}"), "type": "note", "version": 1, "modifiedAt": c, "serverCursor": c}))
                            .collect();
                        json!({ "items": items, "serverTime": 1, "nextCursor": 1000 })
                    }
                    1000 => {
                        // n5 was updated between pages (new cursor 2005 > 5).
                        let mut items: Vec<Json> = (1001..=2000)
                            .map(|c| json!({"id": format!("n{c}"), "type": "note", "version": 1, "modifiedAt": c, "serverCursor": c}))
                            .collect();
                        items.push(json!({"id": "n5", "type": "note", "version": 2, "modifiedAt": 2005, "serverCursor": 2005}));
                        json!({ "items": items, "serverTime": 1 })
                    }
                    other => panic!("unexpected cursor {other}"),
                },
                ManifestMode::LegacySinglePageNoNextCursor => {
                    let items: Vec<Json> = (1..=3)
                        .map(|c| json!({"id": format!("n{c}"), "type": "note", "version": 1, "modifiedAt": c, "serverCursor": c}))
                        .collect();
                    json!({ "items": items, "serverTime": 1 })
                }
                ManifestMode::StalledCursor => {
                    let items = vec![
                        json!({"id": "n1", "type": "note", "version": 1, "modifiedAt": 1, "serverCursor": 1}),
                    ];
                    json!({ "items": items, "serverTime": 1, "nextCursor": 0 })
                }
                ManifestMode::MalformedNonIntegerNextCursor => {
                    let items = vec![
                        json!({"id": "n1", "type": "note", "version": 1, "modifiedAt": 1, "serverCursor": 1}),
                    ];
                    json!({ "items": items, "serverTime": 1, "nextCursor": "not-an-int" })
                }
                ManifestMode::InfiniteAdvancingCursor => {
                    json!({ "items": [], "serverTime": 1, "nextCursor": cursor + 1 })
                }
            };
            return Ok(json_ok(&resp));
        }
        panic!("unexpected url {}", request.url);
    }

    fn open_socket(
        &self,
        _req: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "unused".into(),
        })
    }
}

fn json_ok(body: &Json) -> HttpResponse {
    HttpResponse {
        status: 200,
        headers: HashMap::from([("content-type".into(), "application/json".into())]),
        body: serde_json::to_vec(body).unwrap(),
    }
}

fn build_reconcile_fixture(
    mode: ManifestMode,
    held_count: usize,
    extra_held: &[(&str, i64)],
) -> (
    crate::support::ScratchDb,
    Arc<ManifestReconcileTransport>,
    FirstSync,
) {
    let db = scratch_data_db("reconcile-paginated");
    let extras: Vec<(String, i64)> = extra_held
        .iter()
        .map(|(id, c)| ((*id).to_owned(), *c))
        .collect();
    db.call_blocking(move |conn| {
        let tx = conn.unchecked_transaction().map_err(sf)?;
        for c in 1..=held_count {
            let id = format!("n{c}");
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, server_cursor, updated_at)
                 VALUES ('note', ?1, '{\"title\":\"x\"}', 'full', ?2, ?3)",
                params![id, c as i64, NOW_MS],
            )
            .map_err(sf)?;
            tx.execute(
                "INSERT INTO notes (id, title, folder_path, file_type, created_at, modified_at)
                 VALUES (?1, 'x', 'Notes', 'markdown', ?2, ?2)",
                params![id, NOW_MS],
            )
            .map_err(sf)?;
        }
        for (id, c) in &extras {
            tx.execute(
                "INSERT INTO sync_items (item_type, item_id, payload, payload_state, server_cursor, updated_at)
                 VALUES ('note', ?1, '{\"title\":\"x\"}', 'full', ?2, ?3)",
                params![id, c, NOW_MS],
            )
            .map_err(sf)?;
        }
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_sync.record_packs', '1')",
            [],
        )
        .map_err(sf)?;
        tx.execute(
            "INSERT OR REPLACE INTO meta (key, value) VALUES ('first_sync.body_packs', '1')",
            [],
        )
        .map_err(sf)?;
        tx.execute(
            "INSERT OR REPLACE INTO sync_cursors (scope, cursor, updated_at) VALUES ('record', '2500', ?1)",
            params![NOW_MS],
        )
        .map_err(sf)?;
        tx.commit().map_err(sf)?;
        Ok(())
    })
    .expect("seed held");

    let transport = Arc::new(ManifestReconcileTransport {
        mode: Mutex::new(mode),
        urls: Mutex::new(Vec::new()),
        pulled_ids: Mutex::new(Vec::new()),
    });
    let http = Arc::new(HttpClient::new(
        transport.clone(),
        "https://sync.example",
        ClientIdentity::new("desktop", "1.0.0").expect("id"),
    ));
    let pull = Arc::new(PullLoop::new(
        Arc::clone(&http),
        db.clone(),
        Declaration::subscribed(),
        Arc::new(DummyRecordCipher),
    ));
    let bodies = Arc::new(BodyPull::new(
        http,
        db.clone(),
        Declaration::subscribed(),
        Arc::new(DummyCrdtCipher),
    ));
    let fs = FirstSync::new(pull, bodies, db.clone()).with_limits(FirstSyncLimits::ALL);
    (db, transport, fs)
}

#[tokio::test]
async fn reconcile_paginates_manifest_dedups_cross_page_updates_and_fails_closed_on_bad_cursors() {
    // 1. Multi-page with cross-page update of n5 (cursor 5 -> 2005): only n5 must be pulled.
    let (db, transport, fs) =
        build_reconcile_fixture(ManifestMode::PaginatedWithCrossPageUpdate, 2000, &[]);
    let report = fs.run(NOW_MS).await.expect("paginated reconcile");
    let urls = transport.urls.lock().unwrap().clone();
    let manifest_urls: Vec<&String> = urls
        .iter()
        .filter(|u| u.contains("/sync/manifest"))
        .collect();
    assert_eq!(manifest_urls.len(), 2);
    assert!(manifest_urls[0].ends_with("/sync/manifest?limit=1000&cursor=0"));
    assert!(manifest_urls[1].ends_with("/sync/manifest?limit=1000&cursor=1000"));
    assert_eq!(*transport.pulled_ids.lock().unwrap(), vec!["n5"]);
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_RECONCILED))
            .unwrap()
            .as_deref(),
        Some("1")
    );
    assert!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_COMPLETED))
            .unwrap()
            .is_some()
    );
    assert_eq!(report.reconcile_requests, 3); // 2 manifest pages + 1 pull for n5

    // 2. Legacy server omitting nextCursor finishes in 1 page with zero pulls.
    let (db, transport, fs) =
        build_reconcile_fixture(ManifestMode::LegacySinglePageNoNextCursor, 3, &[]);
    let report = fs.run(NOW_MS).await.expect("legacy reconcile");
    let manifest_count = transport
        .urls
        .lock()
        .unwrap()
        .iter()
        .filter(|u| u.contains("/sync/manifest"))
        .count();
    assert_eq!(manifest_count, 1);
    assert!(transport.pulled_ids.lock().unwrap().is_empty());
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_RECONCILED))
            .unwrap()
            .as_deref(),
        Some("1")
    );
    assert_eq!(report.reconcile_requests, 1);

    // 3. Stalled cursor fails closed: neither META_FIRST_SYNC_RECONCILED nor
    //    META_FIRST_SYNC_COMPLETED is written, and a resumed run completes cleanly.
    let (db, transport, fs) =
        build_reconcile_fixture(ManifestMode::StalledCursor, 3, &[("unseen_pack_row", 99)]);
    let err = fs.run(NOW_MS).await.expect_err("stalled cursor must fail");
    assert!(
        matches!(
            err,
            FirstSyncError::Pull {
                source: PullError::Api {
                    source: ApiError::MalformedResponse { .. }
                }
            }
        ),
        "expected MalformedResponse, got {err:?}"
    );
    assert!(transport.pulled_ids.lock().unwrap().is_empty());
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_RECONCILED))
            .unwrap(),
        None,
        "reconcile must stay due after stalled cursor"
    );
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_COMPLETED))
            .unwrap(),
        None,
        "first sync must NOT mark completed after stalled manifest"
    );
    // Once server recovers, resuming first sync retries reconcile and completes.
    *transport.mode.lock().unwrap() = ManifestMode::LegacySinglePageNoNextCursor;
    fs.run(NOW_MS).await.expect("resumed reconcile succeeds");
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_RECONCILED))
            .unwrap()
            .as_deref(),
        Some("1")
    );
    assert!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_COMPLETED))
            .unwrap()
            .is_some()
    );

    // 4. Malformed non-integer nextCursor fails closed without marking completed.
    let (db, _transport, fs) =
        build_reconcile_fixture(ManifestMode::MalformedNonIntegerNextCursor, 1, &[]);
    let err = fs
        .run(NOW_MS)
        .await
        .expect_err("malformed nextCursor must fail");
    assert!(
        matches!(
            err,
            FirstSyncError::Pull {
                source: PullError::Api {
                    source: ApiError::MalformedResponse { .. }
                }
            }
        ),
        "expected MalformedResponse, got {err:?}"
    );
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_COMPLETED))
            .unwrap(),
        None
    );

    // 5. Never-ending advancing cursor hits MAX_MANIFEST_PAGES cap and fails closed.
    let (db, transport, fs) =
        build_reconcile_fixture(ManifestMode::InfiniteAdvancingCursor, 1, &[]);
    let err = fs
        .run(NOW_MS)
        .await
        .expect_err("infinite pagination must hit page cap");
    assert!(
        matches!(
            err,
            FirstSyncError::Pull {
                source: PullError::Api {
                    source: ApiError::MalformedResponse { .. }
                }
            }
        ),
        "expected MalformedResponse, got {err:?}"
    );
    let manifest_calls = transport
        .urls
        .lock()
        .unwrap()
        .iter()
        .filter(|u| u.contains("/sync/manifest"))
        .count();
    assert_eq!(manifest_calls, 10_000);
    assert_eq!(
        db.call_blocking(|c| read_meta(c, META_FIRST_SYNC_COMPLETED))
            .unwrap(),
        None
    );
}
