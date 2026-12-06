//! The task commands' time budget over a 5,000-task vault (#3538 Acceptance, "Performance").
//! Ignored by default because the numbers mean something in a release build only:
//!
//! `cargo test -p memry-desktop --release --test perf_tasks -- --ignored --nocapture`
//!
//! Budgets (p95): `TasksService::list` page of 1000 at most 30 ms, `complete` of a task with 200
//! descendants at most 100 ms, `reorder` of 200 tasks at most 150 ms, `reminders::tick` with
//! nothing pending at most 1 ms; and p50, the command round trip of `tasks_get` for one task under
//! 1 ms (see `round_trip`). Electron measures `listTasks` with a page of 100 in
//! `apps/desktop/scripts/sqlite-memory-benchmark.ts:445`. The test prints p50 and p95 and only
//! reports a miss; `MEMRY_PERF_ENFORCE=1` turns a miss into a failure, and `MEMRY_PERF_FACTOR`
//! scales the budgets (Windows and Linux runs may take twice as long).

#[path = "device_key/mod.rs"]
mod device_key;

use std::sync::Arc;
use std::time::{Duration, Instant};

use serde_json::Value;
use tokio::runtime::Runtime;

use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks::Tasks;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::domain::task_settings;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::{OpenSource, OpenVault, Session};
use memry_desktop::tasks::contract::TaskListInput;
use memry_desktop::tasks::reminders;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::tasks::write_contract::{TaskCompleteInput, TaskReorderInput};

const TASKS: usize = 5_000;
const PAGE: i64 = 1_000;
/// 20 subtasks, each with 9 of its own.
const CHILDREN: usize = 20;
const GRANDCHILDREN: usize = 9;
const REORDERED: usize = 200;

/// Fields drop in order: the service and the session close before the folder is removed.
struct Fixture {
    service: Arc<TasksService>,
    open: OpenVault,
    parent: String,
    reordered: Vec<String>,
    _session: Session,
    _dir: tempfile::TempDir,
}

fn task(title: String, project: &str, parent: Option<&str>) -> NewTaskInput {
    NewTaskInput {
        title,
        project_id: project.to_owned(),
        status_id: None,
        parent_id: parent.map(str::to_owned),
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
    }
}

fn create(tasks: &Tasks, input: NewTaskInput) -> String {
    tasks.create(input).expect("task").created[0].clone()
}

/// A vault opened through the session as the app opens it, holding one task with 200
/// descendants and 4,799 top-level tasks, 200 of them the reorder's.
fn build() -> Fixture {
    let started = Instant::now();
    let dir = tempfile::tempdir().expect("temp dir");
    let root = dir.path().join("vault");
    std::fs::create_dir_all(&root).expect("vault dir");
    std::fs::create_dir_all(dir.path().join("app")).expect("app dir");
    let store = device_key::with_device_key();
    let session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(
        dir.path().join("app/memry-config.json"),
    ))));
    let open = session
        .open(&root, OpenSource::Select)
        .expect("open the vault")
        .vault;
    open.vault
        .db_handle()
        .call_blocking(|conn| task_settings::set_nested_subtasks(conn, true).map(drop))
        .expect("nested subtasks");

    let tasks = open.vault.tasks(store.clone()).expect("tasks");
    let project = tasks
        .create_project(ProjectDraft {
            name: "Perf".into(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .expect("project");
    let parent = create(&tasks, task("Release".into(), &project, None));
    for child in 0..CHILDREN {
        let id = create(
            &tasks,
            task(format!("Step {child}"), &project, Some(&parent)),
        );
        for grandchild in 0..GRANDCHILDREN {
            create(
                &tasks,
                task(format!("Step {child}.{grandchild}"), &project, Some(&id)),
            );
        }
    }
    let flat = TASKS - 1 - CHILDREN * (1 + GRANDCHILDREN);
    let mut reordered: Vec<String> = (0..flat)
        .map(|i| create(&tasks, task(format!("Task {i}"), &project, None)))
        .collect();
    reordered.truncate(REORDERED);
    let service = Arc::new(TasksService::open(&open, store).expect("tasks service"));
    println!(
        "{TASKS} tasks written in {:.1} s",
        started.elapsed().as_secs_f64()
    );
    Fixture {
        service,
        open,
        parent,
        reordered,
        _session: session,
        _dir: dir,
    }
}

/// The p50 and p95 of `samples`, nearest rank.
fn percentiles(mut samples: Vec<Duration>) -> (Duration, Duration) {
    samples.sort_unstable();
    let at = |pct: usize| samples[(samples.len() * pct).div_ceil(100).max(1) - 1];
    (at(50), at(95))
}

/// `tasks_get` as the app's command runs it (`commands/tasks.rs` in memry-tauri): the renderer's
/// JSON arguments parsed, the read on the runtime's blocking pool (`commands::blocking`), the
/// answer serialized for the renderer. The Tauri dispatch in between is `ipc_round_trip.rs`'s.
fn round_trip(runtime: &Runtime, service: &Arc<TasksService>, request: &str) -> usize {
    let args: Value = serde_json::from_str(request).expect("arguments");
    let id = args["id"].as_str().expect("an id").to_owned();
    let service = Arc::clone(service);
    let task = runtime
        .block_on(runtime.spawn_blocking(move || service.get(&id)))
        .expect("the blocking task")
        .expect("get")
        .expect("the task");
    serde_json::to_vec(&task).expect("the answer").len()
}

#[derive(Clone, Copy)]
enum Statistic {
    P50,
    P95,
}

/// One untimed warm-up call, then `iterations` timed calls; `between` runs untimed after each.
fn measure(
    iterations: usize,
    mut work: impl FnMut(usize),
    mut between: impl FnMut(usize),
) -> (Duration, Duration) {
    work(0);
    between(0);
    let samples = (1..=iterations)
        .map(|i| {
            let started = Instant::now();
            work(i);
            let took = started.elapsed();
            between(i);
            took
        })
        .collect();
    percentiles(samples)
}

#[test]
#[ignore = "timing: run in a release build, see the module docs"]
fn perf_tasks_budget() {
    let factor: f64 = std::env::var("MEMRY_PERF_FACTOR")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(1.0);
    let f = build();
    let mut failures = Vec::new();
    let mut report =
        |what: &str, (p50, p95): (Duration, Duration), statistic: Statistic, budget_ms: f64| {
            let (name, measured) = match statistic {
                Statistic::P50 => ("p50", p50),
                Statistic::P95 => ("p95", p95),
            };
            println!("{what}: p50 {p50:?}, p95 {p95:?} (budget {name} {budget_ms} ms x {factor})");
            if measured.as_secs_f64() * 1000.0 > budget_ms * factor {
                failures.push(format!(
                    "{what}: {name} {measured:?} over {budget_ms} ms x {factor}"
                ));
            }
        };

    let pages = TASKS as i64 / PAGE;
    let times = measure(
        50,
        |i| {
            let page = f
                .service
                .list(TaskListInput {
                    limit: Some(PAGE),
                    offset: Some(i as i64 % pages * PAGE),
                    ..TaskListInput::default()
                })
                .expect("list");
            assert_eq!(page.tasks.len(), PAGE as usize, "a full page");
        },
        |_| {},
    );
    report("list: page of 1000 of 5000", times, Statistic::P95, 30.0);

    let times = measure(
        50,
        |_| {
            let done = f
                .service
                .complete(TaskCompleteInput {
                    id: f.parent.clone(),
                    ..TaskCompleteInput::default()
                })
                .expect("complete");
            assert!(done.mutation.success, "the parent completes");
        },
        |_| {
            f.service.uncomplete(&f.parent).expect("uncomplete");
        },
    );
    report(
        "complete: task with 200 descendants",
        times,
        Statistic::P95,
        100.0,
    );

    let times = measure(
        50,
        |i| {
            let positions: Vec<i64> = (0..REORDERED as i64)
                .map(|p| if i % 2 == 0 { p } else { REORDERED as i64 - p })
                .collect();
            let ack = f
                .service
                .reorder(TaskReorderInput {
                    task_ids: f.reordered.clone(),
                    positions,
                })
                .expect("reorder");
            assert!(ack.mutation.success, "the reorder lands");
        },
        |_| {},
    );
    report("reorder: 200 tasks", times, Statistic::P95, 150.0);

    let db = f.open.vault.db_handle();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let times = measure(
        1_000,
        |_| {
            let tick = reminders::tick(&db, now_ms).expect("tick");
            assert_eq!((tick.fired.len(), tick.pending), (0, 0), "nothing pending");
        },
        |_| {},
    );
    report(
        "reminders::tick: nothing pending",
        times,
        Statistic::P95,
        1.0,
    );

    // The app's command runtime is Tauri's multi-thread tokio runtime.
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .build()
        .expect("runtime");
    let request = serde_json::json!({ "id": f.reordered[0] }).to_string();
    for _ in 0..500 {
        round_trip(&runtime, &f.service, &request);
    }
    let times = measure(
        3_000,
        |_| {
            round_trip(&runtime, &f.service, &request);
        },
        |_| {},
    );
    report(
        "command round trip: tasks_get of one task",
        times,
        Statistic::P50,
        1.0,
    );

    if std::env::var("MEMRY_PERF_ENFORCE").is_ok_and(|v| v == "1") {
        assert!(failures.is_empty(), "{}", failures.join("\n"));
    } else if !failures.is_empty() {
        println!("over budget (not enforced):\n{}", failures.join("\n"));
    }
}
