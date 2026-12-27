//! Regression tests for single-transaction multi-item writes in `memry-core`:
//! O(1) SQLite commit counts (never O(N)), hoisted `project_statuses` lookups,
//! post-commit `StatusFollower` visibility, and atomic rollback on mid-batch error.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use memry_core::api::errors::SecureStoreError;
use memry_core::api::vault::Vault;
use memry_core::domain::calendar::CivilDate;
use memry_core::domain::projects::{self, TaskDisposition};
use memry_core::domain::{tag_admin, tag_rename, tag_retag};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::repositories::sync_items::{self, ApplyOutcome, InboundRecord};
use memry_core::storage::{Db, open_data};
use rusqlite::Connection;
use rusqlite::trace::{TraceEvent, TraceEventCodes};
use serde_json::{Value, json};

use crate::support;

const NOW_MS: i64 = 1_796_000_000_000;
const NOW_ISO: &str = "2026-11-30T10:00:00";
const TODAY: &str = "2026-11-30";
const DEVICE_ID: &str = "tx-test-device";

struct MemoryStore(Mutex<HashMap<String, Vec<u8>>>);

impl SecureStore for MemoryStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self
            .0
            .lock()
            .expect("lock")
            .get(&format!("{key:?}"))
            .cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0
            .lock()
            .expect("lock")
            .insert(format!("{key:?}"), value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().expect("lock").remove(&format!("{key:?}"));
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().expect("lock").clear();
        Ok(())
    }
}

fn registered_store() -> Arc<dyn SecureStore> {
    let mut secret = vec![7u8; 32];
    secret.extend_from_slice(&[9u8; 32]);
    Arc::new(MemoryStore(Mutex::new(HashMap::from([(
        format!("{:?}", SecureStoreKey::DeviceSigningKey),
        secret,
    )]))))
}

#[derive(Default, Clone, Copy, Debug)]
struct Counts {
    commits: usize,
    status_queries: usize,
}

thread_local! {
    static COUNTS: RefCell<Counts> = RefCell::new(Counts::default());
}

fn on_stmt_trace(event: TraceEvent<'_>) {
    if let TraceEvent::Stmt(_, sql) = event {
        let trimmed = sql.trim();
        COUNTS.with(|cell| {
            let mut c = cell.borrow_mut();
            if trimmed == "COMMIT" || trimmed == "END" || trimmed.starts_with("COMMIT ") {
                c.commits += 1;
            }
            if trimmed.contains("FROM project_statuses") {
                c.status_queries += 1;
            }
        });
    }
}

fn count_db<T>(db: &Db, work: impl FnOnce() -> T) -> (T, Counts) {
    db.call_blocking(|conn| {
        conn.trace_v2(TraceEventCodes::SQLITE_TRACE_STMT, Some(on_stmt_trace));
        Ok(())
    })
    .expect("enable trace");
    COUNTS.with(|cell| *cell.borrow_mut() = Counts::default());
    let out = work();
    db.call_blocking(|conn| {
        conn.trace_v2(TraceEventCodes::empty(), None);
        Ok(())
    })
    .expect("disable trace");
    let counts = COUNTS.with(|cell| *cell.borrow());
    (out, counts)
}

fn apply_seed(conn: &Connection, item_type: &str, item_id: &str, payload: Value) {
    let rec = InboundRecord {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
        payload_json: serde_json::to_string(&payload).expect("json"),
        server_cursor: None,
        signer_device_id: Some(DEVICE_ID.to_owned()),
        updated_at: NOW_MS,
        deleted_at: None,
    };
    let out = sync_items::apply_remote_in(conn, &rec, NOW_MS).expect("seed");
    assert_eq!(out, ApplyOutcome::Applied);
}

fn seed_project(conn: &Connection, id: &str, name: &str, pos: i64, is_inbox: bool, links: Value) {
    apply_seed(
        conn,
        "project",
        id,
        json!({
            "name": name,
            "color": "#6366f1",
            "position": pos,
            "isInbox": is_inbox,
            "statuses": [
                {"id": format!("st-{id}-todo"), "name": "Todo", "color": "#9ca3af", "position": 0, "isDefault": true, "isDone": false},
                {"id": format!("st-{id}-prog"), "name": "In Progress", "color": "#3b82f6", "position": 1, "isDefault": false, "isDone": false},
                {"id": format!("st-{id}-done"), "name": "Done", "color": "#10b981", "position": 2, "isDefault": false, "isDone": true}
            ],
            "links": links,
            "clock": { DEVICE_ID: 1 },
            "fieldClocks": { "name": { DEVICE_ID: 1 } },
            "createdAt": "2026-01-01T00:00:00.000Z",
            "modifiedAt": "2026-01-01T00:00:00.000Z"
        }),
    );
}

fn seed_task(
    conn: &Connection,
    id: &str,
    project_id: &str,
    status_id: &str,
    parent_id: Option<&str>,
    source_note_id: Option<&str>,
    tags: &[&str],
) {
    apply_seed(
        conn,
        "task",
        id,
        json!({
            "title": format!("Task {id}"),
            "projectId": project_id,
            "statusId": status_id,
            "parentId": parent_id,
            "priority": 1,
            "position": 0,
            "completedAt": null,
            "archivedAt": null,
            "sourceNoteId": source_note_id,
            "linkedNoteIds": [],
            "linkedCanvasIds": [],
            "tags": tags,
            "fields": {},
            "clock": { DEVICE_ID: 1 },
            "fieldClocks": { "title": { DEVICE_ID: 1 } },
            "createdAt": "2026-10-01T00:00:00.000Z",
            "modifiedAt": "2026-11-01T00:00:00.000Z"
        }),
    );
}

fn open_vault(label: &str) -> (tempfile::TempDir, Vault, Arc<dyn SecureStore>) {
    let dir = support::scratch_dir(label);
    let vault = Vault::open("vault-tx".to_owned(), dir.path().display().to_string()).expect("open");
    (dir, vault, registered_store())
}

#[test]
fn multi_item_tag_operations_commit_once() {
    let (_dir, vault, _store) = open_vault("bulk-tx-tags");
    let db = vault.db_handle();
    db.call_blocking(|conn| {
        seed_project(conn, "inbox", "Inbox", 0, true, json!([]));
        for name in ["tag-a", "tag-b", "tag-c", "tag-d", "tag-e", "tag-target"] {
            apply_seed(
                conn,
                "tag_definition",
                name,
                json!({ "name": name, "color": "teal", "clock": { DEVICE_ID: 1 } }),
            );
        }
        apply_seed(
            conn,
            "tag_definition",
            "tag-ref",
            json!({
                "name": "tag-ref",
                "color": "sky",
                "schema": { "t": 1, "extends": "tag-a", "fields": [] },
                "clock": { DEVICE_ID: 1 }
            }),
        );
        for i in 0..25 {
            apply_seed(
                conn,
                "note",
                &format!("n-{i}"),
                json!({
                    "title": format!("Note {i}"),
                    "tags": ["tag-a", "tag-b", "tag-c"],
                    "clock": { DEVICE_ID: 1 }
                }),
            );
            seed_task(
                conn,
                &format!("t-{i}"),
                "inbox",
                "st-inbox-todo",
                None,
                None,
                &["tag-a", "tag-b", "tag-c", "tag-d", "tag-e"],
            );
        }
        for d in 0..8 {
            let date = CivilDate::parse_key(TODAY)
                .expect("date")
                .add_days(-d)
                .key();
            apply_seed(
                conn,
                "journal",
                &format!("j{date}"),
                json!({
                    "date": date,
                    "tags": ["tag-a", "tag-b", "tag-c"],
                    "clock": { DEVICE_ID: 1 }
                }),
            );
        }
        Ok(())
    })
    .expect("seed");

    let (merged, c_merge) = count_db(&db, || {
        db.call_blocking(|c| tag_admin::merge(c, "tag-a", "tag-target", DEVICE_ID, NOW_MS))
            .expect("merge")
    });
    assert_eq!(merged, 58);
    assert_eq!(c_merge.commits, 1, "tag_admin::merge must commit once");

    let (deleted, c_delete) = count_db(&db, || {
        db.call_blocking(|c| tag_admin::delete(c, "tag-b", DEVICE_ID, NOW_MS))
            .expect("delete")
    });
    assert_eq!(deleted, 58);
    assert_eq!(c_delete.commits, 1, "tag_admin::delete must commit once");

    let (renamed, c_rename) = count_db(&db, || {
        db.call_blocking(|c| tag_rename::rename(c, "tag-c", "tag-c-new", DEVICE_ID, NOW_MS))
            .expect("rename")
    });
    assert_eq!(renamed, 58);
    assert_eq!(c_rename.commits, 1, "tag_rename::rename must commit once");

    let (shared_m, c_sm) = count_db(&db, || {
        db.call_blocking(|c| tag_retag::merge_shared(c, "tag-d", "tag-target", DEVICE_ID, NOW_MS))
            .expect("merge_shared")
    });
    assert_eq!(shared_m, 25);
    assert_eq!(c_sm.commits, 1, "tag_retag::merge_shared must commit once");

    let (shared_d, c_sd) = count_db(&db, || {
        db.call_blocking(|c| tag_retag::delete_shared(c, "tag-e", DEVICE_ID, NOW_MS))
            .expect("delete_shared")
    });
    assert_eq!(shared_d, 25);
    assert_eq!(c_sd.commits, 1, "tag_retag::delete_shared must commit once");
}

#[test]
fn multi_item_task_writes_commit_once_and_hoist_status_lookups() {
    let (dir, vault, store) = open_vault("bulk-tx-tasks");
    let db = vault.db_handle();
    let tasks = vault.tasks(store.clone()).expect("tasks");
    let task_store = vault.task_store(&store).expect("task_store");

    db.call_blocking(|conn| {
        seed_project(conn, "inbox", "Inbox", 0, true, json!([]));
        for p in 1..=35 {
            seed_project(
                conn,
                &format!("p-{p}"),
                &format!("Project {p}"),
                p,
                false,
                json!([]),
            );
        }
        // 40 tasks spread across 34 projects (leaving p-35 dedicated to delete_project below)
        for i in 0..40 {
            let p = 1 + (i % 34);
            seed_task(
                conn,
                &format!("bulk-{i}"),
                &format!("p-{p}"),
                &format!("st-p-{p}-todo"),
                None,
                None,
                &[],
            );
        }
        // Parent + 25 open subtasks
        seed_task(conn, "parent", "p-1", "st-p-1-todo", None, None, &[]);
        for i in 0..25 {
            seed_task(
                conn,
                &format!("sub-{i}"),
                "p-1",
                "st-p-1-todo",
                Some("parent"),
                None,
                &[],
            );
        }
        // Project with 25 tasks for TaskStore::delete_project + a note with status property
        apply_seed(
            conn,
            "property_definition",
            "status",
            json!({ "name": "status", "type": "status", "clock": { DEVICE_ID: 1 } }),
        );
        apply_seed(
            conn,
            "note",
            "note-status",
            json!({
                "title": "Status Note",
                "properties": { "status": "Not started" },
                "clock": { DEVICE_ID: 1 }
            }),
        );
        for i in 0..25 {
            seed_task(
                conn,
                &format!("pdel-{i}"),
                "p-35",
                "st-p-35-todo",
                None,
                if i == 0 { Some("note-status") } else { None },
                &[],
            );
        }
        Ok(())
    })
    .expect("seed");

    let bulk_ids: Vec<String> = (0..40).map(|i| format!("bulk-{i}")).collect();
    let (ch, c_prio) = count_db(&db, || {
        tasks.bulk_set_priority(bulk_ids.clone(), 4).expect("prio")
    });
    assert_eq!(ch.changed.len(), 40);
    assert_eq!(c_prio.commits, 1, "bulk_set_priority must commit once");
    assert!(
        c_prio.status_queries <= 2,
        "expected hoisted status lookup, got {}",
        c_prio.status_queries
    );

    let (ch, c_comp) = count_db(&db, || {
        tasks.bulk_complete(bulk_ids.clone()).expect("complete")
    });
    assert_eq!(ch.changed.len(), 40);
    assert_eq!(c_comp.commits, 1, "bulk_complete must commit once");
    assert!(
        c_comp.status_queries <= 3,
        "expected hoisted status lookup across 35 projects, got {}",
        c_comp.status_queries
    );

    let (done, c_sub) = count_db(&db, || {
        tasks
            .complete("parent".to_owned(), NOW_ISO.to_owned())
            .expect("complete parent")
    });
    assert_eq!(done.change.changed.len(), 26);
    assert_eq!(c_sub.commits, 1, "complete with subtasks must commit once");
    assert!(
        c_sub.status_queries <= 2,
        "expected hoisted status lookup, got {}",
        c_sub.status_queries
    );

    // Verify StatusFollower runs AFTER commit (a separate reader connection sees the delete).
    let db_path = dir.path().join("data.db");
    let follower_saw_commit = Arc::new(AtomicBool::new(false));
    let flag = follower_saw_commit.clone();
    vault.follow_task_status(Arc::new(move |notes| {
        assert_eq!(notes, vec!["note-status".to_owned()]);
        let reader = open_data(&db_path).expect("reader open");
        let deleted: i64 = reader
            .read_blocking(|conn| {
                conn.query_row(
                    "SELECT COUNT(*) FROM tasks WHERE project_id = 'p-35' AND deleted_at IS NOT NULL",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| memry_core::api::errors::StorageError::Failed {
                    what: e.to_string(),
                })
            })
            .expect("read");
        assert_eq!(deleted, 25);
        flag.store(true, Ordering::SeqCst);
    }));

    let (del_res, c_pdel) = count_db(&db, || {
        task_store
            .delete_project("p-35")
            .expect("delete_project")
            .expect("ok")
    });
    assert_eq!(del_res.0.deleted.len(), 25);
    assert_eq!(
        c_pdel.commits, 1,
        "TaskStore::delete_project must commit once"
    );
    assert!(follower_saw_commit.load(Ordering::SeqCst));
}

#[test]
fn project_delete_commits_once_and_hoists_inbox_statuses() {
    let (_dir, vault, _store) = open_vault("bulk-tx-projects");
    let db = vault.db_handle();
    db.call_blocking(|conn| {
        seed_project(conn, "inbox", "Inbox", 0, true, json!([]));
        for p in 1..=25 {
            let links = if p <= 2 {
                json!([
                    {"id": format!("l-{p}"), "itemType": "note", "itemId": format!("pn-{p}"), "position": 0, "pinned": 0}
                ])
            } else {
                json!([])
            };
            seed_project(conn, &format!("p-{p}"), &format!("Project {p}"), p, false, links);
        }
        for p in 1..=2 {
            apply_seed(
                conn,
                "note",
                &format!("pn-{p}"),
                json!({
                    "title": format!("PN {p}"),
                    "properties": { "project": [format!("Project {p}")] },
                    "clock": { DEVICE_ID: 1 }
                }),
            );
            for i in 0..35 {
                let st = match i % 3 {
                    0 => format!("st-p-{p}-todo"),
                    1 => format!("st-p-{p}-prog"),
                    _ => format!("st-p-{p}-done"),
                };
                seed_task(
                    conn,
                    &format!("pt-{p}-{i}"),
                    &format!("p-{p}"),
                    &st,
                    None,
                    None,
                    &[],
                );
            }
        }
        Ok(())
    })
    .expect("seed");

    let (_, c_move) = count_db(&db, || {
        db.call_blocking(|c| {
            projects::delete(c, "p-1", TaskDisposition::MoveToInbox, DEVICE_ID, NOW_MS)
        })
        .expect("delete move")
        .acknowledge();
    });
    assert_eq!(
        c_move.commits, 1,
        "projects::delete(MoveToInbox) must commit once"
    );
    assert!(
        c_move.status_queries <= 5,
        "expected hoisted inbox statuses + cached source statuses, got {}",
        c_move.status_queries
    );

    let (_, c_del) = count_db(&db, || {
        db.call_blocking(|c| {
            projects::delete(c, "p-2", TaskDisposition::Delete, DEVICE_ID, NOW_MS)
        })
        .expect("delete drop")
        .acknowledge();
    });
    assert_eq!(
        c_del.commits, 1,
        "projects::delete(Delete) must commit once"
    );
}

#[test]
fn mid_batch_error_rolls_back_atomically() {
    let (_dir, vault, store) = open_vault("bulk-tx-rollback");
    let db = vault.db_handle();
    let tasks = vault.tasks(store).expect("tasks");

    db.call_blocking(|conn| {
        seed_project(conn, "inbox", "Inbox", 0, true, json!([]));
        seed_project(conn, "p-fail", "Fail Project", 1, false, json!([]));
        apply_seed(
            conn,
            "tag_definition",
            "tag-fail",
            json!({ "name": "tag-fail", "color": "rose", "clock": { DEVICE_ID: 1 } }),
        );
        for i in 0..20 {
            apply_seed(
                conn,
                "note",
                &format!("rn-{i}"),
                json!({ "title": format!("RN {i}"), "tags": ["tag-fail"], "clock": { DEVICE_ID: 1 } }),
            );
            seed_task(
                conn,
                &format!("rt-{i}"),
                "p-fail",
                "st-p-fail-todo",
                None,
                None,
                &["tag-fail"],
            );
        }
        seed_task(conn, "rparent", "inbox", "st-inbox-todo", None, None, &[]);
        for i in 0..15 {
            seed_task(
                conn,
                &format!("rsub-{i}"),
                "inbox",
                "st-inbox-todo",
                Some("rparent"),
                None,
                &[],
            );
        }
        Ok(())
    })
    .expect("seed");

    let outbox_count = |conn: &Connection| -> i64 {
        conn.query_row("SELECT COUNT(*) FROM outbox", [], |r| r.get(0))
            .expect("outbox count")
    };

    // 1. tag_admin::merge aborts when tombstoning the source tag_definition (after 40 items!)
    db.call_blocking(|conn| {
        let before_outbox = outbox_count(conn);
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_tag_def BEFORE UPDATE ON sync_items
              WHEN NEW.item_type = 'tag_definition' AND NEW.item_id = 'tag-fail'
              BEGIN SELECT RAISE(ABORT, 'injected tag def failure'); END;",
        )
        .expect("trigger");
        assert!(tag_admin::merge(conn, "tag-fail", "tag-dest", DEVICE_ID, NOW_MS).is_err());
        conn.execute_batch("DROP TRIGGER fail_tag_def;")
            .expect("drop");
        assert_eq!(outbox_count(conn), before_outbox, "no partial outbox rows");
        let still_tagged: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM note_tags WHERE tag = 'tag-fail' AND deleted_at IS NULL",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(still_tagged, 20, "all 20 notes must roll back");
        Ok(())
    })
    .expect("merge rollback");

    // 2. projects::delete(MoveToInbox) aborts on task rt-12 (after 12 tasks already moved)
    db.call_blocking(|conn| {
        let before_outbox = outbox_count(conn);
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_proj_task BEFORE UPDATE ON sync_items
              WHEN NEW.item_type = 'task' AND NEW.item_id = 'rt-12'
              BEGIN SELECT RAISE(ABORT, 'injected project task failure'); END;",
        )
        .expect("trigger");
        assert!(
            projects::delete(
                conn,
                "p-fail",
                TaskDisposition::MoveToInbox,
                DEVICE_ID,
                NOW_MS
            )
            .is_err()
        );
        conn.execute_batch("DROP TRIGGER fail_proj_task;")
            .expect("drop");
        assert_eq!(outbox_count(conn), before_outbox);
        let in_pfail: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks WHERE project_id = 'p-fail' AND deleted_at IS NULL",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(in_pfail, 20, "all 20 tasks must stay in p-fail");
        assert!(projects::get(conn, "p-fail")?.is_some());
        Ok(())
    })
    .expect("project delete rollback");

    // 3. Tasks::bulk_set_priority aborts on rt-12 -> all 12 earlier tasks roll back
    db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_bulk_prio BEFORE UPDATE ON sync_items
              WHEN NEW.item_type = 'task' AND NEW.item_id = 'rt-12'
              BEGIN SELECT RAISE(ABORT, 'injected bulk prio failure'); END;",
        )
        .expect("trigger");
        Ok(())
    })
    .expect("trigger");
    let ids: Vec<String> = (0..20).map(|i| format!("rt-{i}")).collect();
    assert!(tasks.bulk_set_priority(ids.clone(), 4).is_err());
    db.call_blocking(|conn| {
        conn.execute_batch("DROP TRIGGER fail_bulk_prio;")
            .expect("drop");
        let changed: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks WHERE priority = 4", [], |r| {
                r.get(0)
            })
            .expect("count");
        assert_eq!(changed, 0, "no partial priority edits may commit");
        assert_eq!(outbox_count(conn), 0);
        Ok(())
    })
    .expect("verify bulk rollback");

    // 4. Tasks::complete with subtasks aborts on rsub-9 -> parent and earlier subtasks stay open
    db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_subtask BEFORE UPDATE ON sync_items
              WHEN NEW.item_type = 'task' AND NEW.item_id = 'rsub-9'
              BEGIN SELECT RAISE(ABORT, 'injected subtask failure'); END;",
        )
        .expect("trigger");
        Ok(())
    })
    .expect("trigger");
    assert!(
        tasks
            .complete("rparent".to_owned(), NOW_ISO.to_owned())
            .is_err()
    );
    db.call_blocking(|conn| {
        conn.execute_batch("DROP TRIGGER fail_subtask;")
            .expect("drop");
        let done: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM tasks WHERE completed_at IS NOT NULL",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(done, 0, "parent and earlier subtasks must roll back");
        assert_eq!(outbox_count(conn), 0);
        Ok(())
    })
    .expect("verify complete rollback");

    // 5. Best-effort isolation: an activity projection failure (AFTER `sync_items` insert)
    //    must roll back the failed activity's `sync_items` row via savepoint (FR-030) while
    //    still committing all task priority updates.
    db.call_blocking(|conn| {
        conn.execute_batch(
            "CREATE TEMP TRIGGER fail_activity_projection BEFORE INSERT ON task_activity
              BEGIN SELECT RAISE(ABORT, 'injected activity projection failure'); END;",
        )
        .expect("trigger");
        Ok(())
    })
    .expect("trigger");
    let res = tasks
        .bulk_set_priority(ids, 3)
        .expect("task write must still succeed when activity projection fails");
    assert_eq!(res.changed.len(), 20);
    db.call_blocking(|conn| {
        conn.execute_batch("DROP TRIGGER fail_activity_projection;")
            .expect("drop");
        let updated: i64 = conn
            .query_row("SELECT COUNT(*) FROM tasks WHERE priority = 3", [], |r| {
                r.get(0)
            })
            .expect("count");
        assert_eq!(updated, 20, "all 20 task priority updates must commit");
        let activities: i64 = conn
            .query_row("SELECT COUNT(*) FROM task_activity", [], |r| r.get(0))
            .expect("count");
        assert_eq!(activities, 0);
        let orphan_sync_items: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM sync_items WHERE item_type = 'task_activity'",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(
            orphan_sync_items, 0,
            "failed activity step must not leave orphaned task_activity rows in sync_items"
        );
        let orphan_outbox: i64 = conn
            .query_row(
                "SELECT COUNT(*) FROM outbox WHERE item_type = 'task_activity'",
                [],
                |r| r.get(0),
            )
            .expect("count");
        assert_eq!(
            orphan_outbox, 0,
            "failed activity step must not leave orphaned task_activity rows in outbox"
        );
        Ok(())
    })
    .expect("verify best-effort activity");
}
