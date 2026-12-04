//! Desktop's task commands over a small and a large vault: what a write or a list page costs
//! must not grow with every task the vault holds (#3517, `perf_tasks` budgets).
//!
//! Cost is SQLite's virtual-machine steps summed over every statement the command runs on the
//! vault's writer, read through a profile trace: deterministic, unlike a clock. The slope is the
//! extra steps per extra task between the two vaults. A write touches what it writes, so its
//! slope is zero. A list page also answers the total count of matching tasks, which visits each
//! of them once, so its slope stays at that one visit.

#[allow(unused_imports)]
use crate::http_fakes;

use std::cell::Cell;
use std::sync::Arc;

use http_fakes::FakeSecureStore;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::task_store::{NewDesktopTask, TaskStore};
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::calendar::LocalDateTime;
use memry_core::domain::tasks::Completing;
use memry_core::domain::tasks::list::{self, ListQuery};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::Db;
use rusqlite::StatementStatus;
use rusqlite::trace::{TraceEvent, TraceEventCodes};

const SMALL: usize = 100;
const LARGE: usize = 600;
const REORDERED: usize = 50;

thread_local! {
    static STEPS: Cell<i64> = const { Cell::new(0) };
}

fn on_profile(event: TraceEvent<'_>) {
    if let TraceEvent::Profile(statement, _) = event {
        let steps = i64::from(statement.get_status(StatementStatus::VmStep));
        STEPS.with(|total| total.set(total.get() + steps));
    }
}

/// The VM steps `work` runs on `db`'s writer. The statement cache is turned off, because a
/// cached statement's step count adds up over every run: each statement starts at zero.
fn steps<T>(db: &Db, work: impl FnOnce() -> T) -> (T, i64) {
    db.call_blocking(|conn| {
        conn.set_prepared_statement_cache_capacity(0);
        conn.trace_v2(TraceEventCodes::SQLITE_TRACE_PROFILE, Some(on_profile));
        Ok(())
    })
    .expect("trace the writer");
    STEPS.with(|total| total.set(0));
    let out = work();
    db.call_blocking(|conn| {
        conn.trace_v2(TraceEventCodes::empty(), None);
        Ok(())
    })
    .expect("untrace the writer");
    (out, STEPS.with(Cell::get))
}

#[derive(Debug, Clone, Copy)]
struct Costs {
    create: i64,
    complete: i64,
    reorder: i64,
    list: i64,
}

/// Opens a vault holding `size` top-level tasks in one project and measures one of each
/// command over it.
fn costs(size: usize) -> Costs {
    let dir = tempfile::tempdir().expect("the scratch directory");
    let vault = Vault::open("vault-1".to_owned(), dir.path().display().to_string()).expect("open");
    let (_public, secret) = sodium::sign_seed_keypair(&[3u8; 32]).expect("a keypair");
    let store: Arc<dyn SecureStore> = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    let tasks = vault.tasks(store.clone()).expect("the task surface");
    let task_store: TaskStore = vault.task_store(&store).expect("the task store");
    let project = tasks
        .create_project(ProjectDraft {
            name: "Scale".to_owned(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .expect("create project");
    let ids: Vec<String> = (0..size)
        .map(|i| {
            tasks
                .create(NewTaskInput {
                    title: format!("Task {i}"),
                    project_id: project.clone(),
                    status_id: None,
                    parent_id: None,
                    priority: 0,
                    description: None,
                    due_date: None,
                    due_time: None,
                    start_date: None,
                    repeat: None,
                    repeat_from: None,
                    tags: Vec::new(),
                    linked_note_ids: Vec::new(),
                    linked_canvas_ids: Vec::new(),
                    source_note_id: None,
                    position: None,
                })
                .expect("seed a task")
                .created[0]
                .clone()
        })
        .collect();
    let db = vault.db_handle();
    let now = LocalDateTime::parse("2026-01-14T12:00:00").expect("a local instant");

    let (created, create) = steps(&db, || {
        task_store.create(
            NewDesktopTask {
                title: "New".to_owned(),
                project_id: project.clone(),
                ..NewDesktopTask::default()
            },
            true,
        )
    });
    created.expect("create").expect("not refused");
    let (completed, complete) = steps(&db, || {
        task_store.complete(
            ids[size / 2].clone(),
            now,
            Completing {
                subtasks: false,
                roll: true,
                completed_at: None,
                stamp_done: true,
            },
        )
    });
    assert!(completed.expect("complete").is_some(), "the task completes");
    let reordered: Vec<String> = ids[..REORDERED].to_vec();
    let positions: Vec<i64> = (0..REORDERED as i64).rev().collect();
    let (moved, reorder) = steps(&db, || task_store.reorder(reordered, positions));
    assert_eq!(moved.expect("reorder").changed.len(), REORDERED);
    // `TaskStore::list` reads on a pooled reader, which the trace does not reach; this is the
    // same `list::page` on the writer.
    let (page, list) = steps(&db, || {
        db.call_blocking(|conn| list::page(conn, &ListQuery::default()))
    });
    assert_eq!(page.expect("list").tasks.len(), 100, "a full page");
    Costs {
        create,
        complete,
        reorder,
        list,
    }
}

#[test]
fn a_task_command_costs_what_it_touches_not_the_vault_size() {
    let small = costs(SMALL);
    let large = costs(LARGE);
    let slope = |pick: fn(&Costs) -> i64| (pick(&large) - pick(&small)) / (LARGE - SMALL) as i64;
    let report = format!("small {small:?}, large {large:?}");
    println!("{report}");
    assert!(small.create > 0, "the trace saw the writer: {report}");

    assert_eq!(slope(|c| c.create), 0, "create: {report}");
    assert_eq!(slope(|c| c.complete), 0, "complete: {report}");
    assert_eq!(slope(|c| c.reorder), 0, "reorder: {report}");
    // One visit of each matching task for the total count: its projection row and the key
    // probe of its stored payload.
    assert!(slope(|c| c.list) <= 20, "list: {report}");
}
