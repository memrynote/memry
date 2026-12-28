//! Alternating release-mode before/after benchmark for bulk task imports on a real
//! file-backed SQLite WAL vault (`ImportTaskWrites` unbatched vs chunked `with_batching()`).
//!
//! ```text
//! cargo test -p memry-desktop --release --test watch_perf import_tasks_batch_perf_report \
//!   -- --ignored --nocapture
//! ```

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use memry_core::api::vault::Vault;
use memry_desktop::import::sink::{
    ImportedProjectTask, ImportedStatus, ImportedTickTickTask, StatusKind,
};
use memry_desktop::import::task_writes::{
    IMPORT_TASK_FLUSH_AFTER, ImportTaskWrites, ImportWriteEvent,
};
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::{TaskEvent, TasksService};

use crate::device_key;
use crate::import_perf::percentile;

const RUNS_PER_SIDE: usize = 7;

#[derive(Debug, PartialEq, Eq)]
struct TableSummary {
    tasks: i64,
    task_tags: i64,
    sync_items: i64,
    outbox_tasks: i64,
    outbox_activity: i64,
    calendar_push: i64,
    activity_rows: i64,
    completed_tasks: i64,
    archived_tasks: i64,
    subtasks: i64,
}

struct RunResult {
    elapsed: Duration,
    table: TableSummary,
    raw_events: usize,
    coalesced_ipc_events: usize,
    errors: usize,
}

fn run_once(count: usize, batched: bool) -> RunResult {
    let dir = tempfile::tempdir().unwrap();
    let store = device_key::with_device_key();
    let vault = Vault::open(
        "bench-vault".to_owned(),
        dir.path().to_string_lossy().into_owned(),
    )
    .unwrap();
    let tasks_service = TasksService::new(vault.task_store(&store).unwrap());
    let reminders = ReminderService::new(vault.db_handle(), || Ok("bench-device".into()));

    let raw_events = Arc::new(AtomicUsize::new(0));
    let coalesced_ipc = Arc::new(AtomicUsize::new(0));
    let raw_c = Arc::clone(&raw_events);
    let ipc_c = Arc::clone(&coalesced_ipc);

    let mut writes = ImportTaskWrites::new(tasks_service, reminders, move |event| match event {
        ImportWriteEvent::Task(ev) => {
            raw_c.fetch_add(1, Ordering::Relaxed);
            // Unbatched `announce_import_write` emits 1 event + 1 calendar projection for task mutations.
            let extra = matches!(
                ev,
                TaskEvent::Created(_)
                    | TaskEvent::Updated(_)
                    | TaskEvent::Completed(_)
                    | TaskEvent::Deleted(_)
                    | TaskEvent::Moved(_)
            );
            ipc_c.fetch_add(1 + usize::from(extra), Ordering::Relaxed);
        }
        ImportWriteEvent::TaskBatch(batch) => {
            raw_c.fetch_add(batch.events.len(), Ordering::Relaxed);
            let mut has_created = false;
            let mut has_completed = false;
            let mut has_updated = false;
            let mut has_tags = false;
            let mut task_mutations = 0usize;
            for ev in &batch.events {
                match ev {
                    TaskEvent::Created(_) => {
                        has_created = true;
                        task_mutations += 1;
                    }
                    TaskEvent::Completed(_) => {
                        has_completed = true;
                        task_mutations += 1;
                    }
                    TaskEvent::Updated(_) => {
                        has_updated = true;
                        task_mutations += 1;
                    }
                    TaskEvent::TagsChanged => has_tags = true,
                    _ => {}
                }
            }
            if task_mutations <= 8 {
                ipc_c.fetch_add(batch.events.len() + task_mutations, Ordering::Relaxed);
            } else {
                // Representative Created/Completed/Updated + TagsChanged + Reordered([]) + CalendarChanged.
                let kind_count = usize::from(has_created)
                    + usize::from(has_completed)
                    + usize::from(has_updated)
                    + usize::from(has_tags)
                    + 1
                    + usize::from(has_created || has_completed || has_updated);
                ipc_c.fetch_add(kind_count, Ordering::Relaxed);
            }
        }
        _ => {}
    });
    if batched {
        writes = writes.with_batch_size(IMPORT_TASK_FLUSH_AFTER);
    }

    let project_id = writes
        .create_status_project(
            "Bench Project",
            &[
                ImportedStatus {
                    name: "Todo".into(),
                    color: "#111111".into(),
                    kind: StatusKind::Todo,
                    order: 0,
                },
                ImportedStatus {
                    name: "Done".into(),
                    color: "#222222".into(),
                    kind: StatusKind::Done,
                    order: 1,
                },
            ],
        )
        .unwrap();
    let statuses = writes.project_statuses(&project_id);
    let todo_id = statuses.iter().find(|s| !s.is_done).unwrap().id.clone();

    let mut errors = 0usize;
    let started = Instant::now();
    let mut parent_id: Option<String> = None;
    for i in 0..count {
        let is_subtask = i % 5 != 0 && parent_id.is_some();
        if is_subtask && let Some(pid) = parent_id.as_deref() {
            assert!(writes.task_exists(pid), "read-your-own-writes parent check");
        }
        let res = if i % 2 == 0 {
            writes.create_ticktick_task(ImportedTickTickTask {
                project_id: project_id.clone(),
                title: format!("Bench Task {i}"),
                description: Some(format!("Body for task {i}")),
                priority: (i % 4) as u8,
                status_id: Some(todo_id.clone()),
                parent_id: if is_subtask { parent_id.clone() } else { None },
                position: i,
                start_date: None,
                due_date: Some(format!("2026-06-{:02}", (i % 28) + 1)),
                due_time: None,
                repeat: None,
                tags: vec!["bench".into(), format!("g{}", i % 8)],
            })
        } else {
            writes.create_project_task(ImportedProjectTask {
                project_id: project_id.clone(),
                parent_id: if is_subtask { parent_id.clone() } else { None },
                title: format!("Bench Task {i}"),
                description: None,
                priority: (i % 5) as u8,
                due_date: Some(format!("2026-07-{:02}", (i % 28) + 1)),
                due_time: None,
                position: i,
            })
        };
        let id = match res {
            Ok(id) => id,
            Err(_) => {
                errors += 1;
                continue;
            }
        };
        if i % 5 == 0 {
            parent_id = Some(id.clone());
        }
        if i % 4 == 0
            && writes
                .complete_task(&id, Some("2026-06-15T10:00:00Z"))
                .is_err()
        {
            errors += 1;
        }
        if i % 10 == 0 && writes.archive_task(&id).is_err() {
            errors += 1;
        }
    }
    // Adverse check: invalid project refusal mid-run must return Err and keep everything valid.
    assert!(
        writes
            .create_project_task(ImportedProjectTask {
                project_id: "nonexistent-project".into(),
                parent_id: None,
                title: "Bad".into(),
                description: None,
                priority: 0,
                due_date: None,
                due_time: None,
                position: 0,
            })
            .is_err()
    );
    if writes.finish().is_err() {
        errors += 1;
    }
    let elapsed = started.elapsed();

    let table = vault
        .db_handle()
        .call_blocking(|conn| {
            let q = |sql: &str| conn.query_row(sql, [], |r| r.get::<_, i64>(0)).unwrap();
            Ok(TableSummary {
                tasks: q("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL"),
                task_tags: q("SELECT COUNT(*) FROM task_tags"),
                sync_items: q("SELECT COUNT(*) FROM sync_items WHERE item_type = 'task' AND deleted_at IS NULL"),
                outbox_tasks: q("SELECT COUNT(*) FROM outbox WHERE item_type = 'task'"),
                outbox_activity: q("SELECT COUNT(*) FROM outbox WHERE item_type = 'task_activity'"),
                calendar_push: q("SELECT COUNT(*) FROM calendar_push_queue WHERE source_type = 'task'"),
                activity_rows: q("SELECT COUNT(*) FROM task_activity"),
                completed_tasks: q("SELECT COUNT(*) FROM tasks WHERE completed_at IS NOT NULL"),
                archived_tasks: q("SELECT COUNT(*) FROM tasks WHERE archived_at IS NOT NULL"),
                subtasks: q("SELECT COUNT(*) FROM tasks WHERE parent_id IS NOT NULL"),
            })
        })
        .unwrap();

    RunResult {
        elapsed,
        table,
        raw_events: raw_events.load(Ordering::Relaxed),
        coalesced_ipc_events: coalesced_ipc.load(Ordering::Relaxed),
        errors,
    }
}

#[test]
#[ignore = "real before/after benchmark of bulk task imports on file-backed SQLite WAL"]
fn import_tasks_batch_perf_report() {
    for count in [10usize, 100, 1000] {
        // Warmup one pair outside measurement.
        let warm_a = run_once(count, false);
        let warm_b = run_once(count, true);
        assert_eq!(warm_a.errors, 0);
        assert_eq!(warm_b.errors, 0);
        assert_eq!(
            warm_a.table, warm_b.table,
            "100% SQLite table parity for {count}"
        );

        let mut base_times = Vec::with_capacity(RUNS_PER_SIDE);
        let mut opt_times = Vec::with_capacity(RUNS_PER_SIDE);
        let mut base_ipc = 0usize;
        let mut opt_ipc = 0usize;
        for _ in 0..RUNS_PER_SIDE {
            let a = run_once(count, false);
            let b = run_once(count, true);
            assert_eq!(a.errors, 0);
            assert_eq!(b.errors, 0);
            assert_eq!(a.table, b.table, "SQLite parity failed at {count}");
            assert_eq!(a.raw_events, b.raw_events, "event parity failed at {count}");
            base_times.push(a.elapsed);
            opt_times.push(b.elapsed);
            base_ipc = a.coalesced_ipc_events;
            opt_ipc = b.coalesced_ipc_events;
        }
        let base_min = percentile(&mut base_times, 1);
        let base_med = percentile(&mut base_times, 50);
        let base_max = percentile(&mut base_times, 100);
        let opt_min = percentile(&mut opt_times, 1);
        let opt_med = percentile(&mut opt_times, 50);
        let opt_max = percentile(&mut opt_times, 100);
        let speedup = base_med.as_secs_f64() / opt_med.as_secs_f64();
        eprintln!(
            "tasks={count} ({RUNS_PER_SIDE} alternating runs): \
             baseline p50={:.2}ms [{:.2}..{:.2}] | batched p50={:.2}ms [{:.2}..{:.2}] | \
             speedup={speedup:.2}x | IPC events: {base_ipc} -> {opt_ipc} ({:.1}x) | \
             table={:?}",
            base_med.as_secs_f64() * 1000.0,
            base_min.as_secs_f64() * 1000.0,
            base_max.as_secs_f64() * 1000.0,
            opt_med.as_secs_f64() * 1000.0,
            opt_min.as_secs_f64() * 1000.0,
            opt_max.as_secs_f64() * 1000.0,
            base_ipc as f64 / opt_ipc.max(1) as f64,
            warm_b.table,
        );
    }
}
