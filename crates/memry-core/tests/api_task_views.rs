//! Tasks-page queries through the exported API (#4924): many queries over one
//! read of the vault (`Tasks::views`), and a filtered list's Done section.

mod http_fakes;

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use http_fakes::FakeSecureStore;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks::{TaskViewQuery, Tasks};
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};

static SCRATCH: AtomicU64 = AtomicU64::new(0);
const NOW: &str = "2026-01-14T12:00:00";
const URGENT: &str = r#"{"priorities":["urgent"]}"#;

fn vault() -> Vault {
    vault_at().0
}

fn vault_at() -> (Vault, PathBuf) {
    let unique = SCRATCH.fetch_add(1, Ordering::Relaxed);
    let dir: PathBuf = std::env::temp_dir().join(format!(
        "memry-api-task-views-{}-{unique}",
        std::process::id()
    ));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).expect("the scratch directory");
    let vault = Vault::open("vault-1".to_string(), dir.display().to_string()).expect("open");
    (vault, dir)
}

fn tasks(vault: &Vault) -> Arc<Tasks> {
    let (_public, secret) = sodium::sign_seed_keypair(&[3u8; 32]).expect("a keypair");
    let store = FakeSecureStore::new();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .expect("plant the signing key");
    vault.tasks(store).expect("the task surface")
}

fn project(tasks: &Tasks, name: &str) -> String {
    tasks
        .create_project(ProjectDraft {
            name: name.to_string(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .expect("create project")
}

fn task(
    tasks: &Tasks,
    title: &str,
    project: &str,
    due: Option<&str>,
    priority: i64,
    parent: Option<&str>,
) -> String {
    let input = NewTaskInput {
        title: title.to_string(),
        project_id: project.to_string(),
        status_id: None,
        parent_id: parent.map(str::to_string),
        priority,
        description: None,
        due_date: due.map(str::to_string),
        due_time: None,
        start_date: None,
        repeat: None,
        repeat_from: None,
        tags: Vec::new(),
        linked_note_ids: Vec::new(),
        linked_canvas_ids: Vec::new(),
        source_note_id: None,
        position: None,
    };
    tasks.create(input).expect("create").created[0].clone()
}

fn query(
    tab: &str,
    project: Option<&str>,
    filters: Option<&str>,
    sort: Option<&str>,
) -> TaskViewQuery {
    TaskViewQuery {
        tab: tab.to_string(),
        project_id: project.map(str::to_string),
        filters_json: filters.map(str::to_string),
        sort_json: sort.map(str::to_string),
        now: NOW.to_string(),
        week_starts_on: 1,
    }
}

struct Seeded {
    work: String,
    urgent_open: String,
    urgent_done: String,
    plain_done: String,
}

/// Two projects; open, done, archived and nested tasks over a week.
fn seed(tasks: &Tasks) -> Seeded {
    let work = project(tasks, "Views Work");
    let home = project(tasks, "Views Home");
    let urgent_open = task(tasks, "Urgent call", &work, Some("2026-01-15"), 4, None);
    let urgent_done = task(tasks, "Urgent done", &work, Some("2026-01-15"), 4, None);
    let plain_done = task(tasks, "Plain done", &home, Some("2026-01-15"), 1, None);
    let trip = task(tasks, "Plan trip", &work, Some("2026-01-14"), 2, None);
    task(
        tasks,
        "Book flight",
        &work,
        Some("2026-01-14"),
        4,
        Some(&trip),
    );
    task(tasks, "Overdue", &home, Some("2026-01-10"), 3, None);
    task(tasks, "Someday", &home, None, 0, None);
    let old = task(tasks, "Archived", &work, Some("2026-01-12"), 4, None);
    for id in [&urgent_done, &plain_done] {
        tasks
            .complete(id.clone(), NOW.to_string())
            .expect("complete");
    }
    tasks.bulk_archive(vec![old]).expect("archive");
    Seeded {
        work,
        urgent_open,
        urgent_done,
        plain_done,
    }
}

#[test]
fn a_batch_answers_every_query_as_one_view_each() {
    let vault = vault();
    let tasks = tasks(&vault);
    let seeded = seed(&tasks);
    let mut queries: Vec<TaskViewQuery> = ["all", "today", "tomorrow", "next7", "archived"]
        .into_iter()
        .map(|tab| query(tab, None, None, None))
        .collect();
    queries.push(query("all", Some(&seeded.work), None, None));
    queries.push(query("next7", None, Some(URGENT), None));
    queries.push(query(
        "all",
        None,
        Some(URGENT),
        Some(r#"{"field":"title","direction":"desc"}"#),
    ));
    let mut tomorrow = query("today", None, Some(URGENT), None);
    tomorrow.now = "2026-01-15T00:00:00".to_string();
    queries.push(tomorrow);

    let batch = tasks.views(queries.clone()).expect("views");
    let each: Vec<_> = queries
        .into_iter()
        .map(|query| tasks.view(query).expect("view"))
        .collect();
    assert_eq!(batch, each);
    assert!(tasks.views(Vec::new()).expect("no query").is_empty());

    let mut broken = query("all", None, None, None);
    broken.now = "not a time".to_string();
    assert!(
        tasks
            .views(vec![query("all", None, None, None), broken])
            .is_err(),
        "one bad query fails the batch, as it fails its view"
    );
}

#[test]
fn a_filtered_lists_done_rows_are_the_completed_tasks_its_filter_matches() {
    let vault = vault();
    let tasks = tasks(&vault);
    let seeded = seed(&tasks);

    for tab in ["all", "next7"] {
        let filtered = tasks
            .view(query(tab, None, Some(URGENT), None))
            .expect("view");
        assert!(filtered.task_ids.contains(&seeded.urgent_open), "{tab}");
        assert_eq!(filtered.done_ids, vec![seeded.urgent_done.clone()], "{tab}");

        let unfiltered = tasks.view(query(tab, None, None, None)).expect("view");
        assert!(unfiltered.done_ids.contains(&seeded.urgent_done), "{tab}");
        assert!(unfiltered.done_ids.contains(&seeded.plain_done), "{tab}");
    }

    let rule = r#"{"expression":{"match":"all","rules":[{"field":"title","op":"contains","values":["plain"]}]}}"#;
    let by_rule = tasks
        .view(query("all", None, Some(rule), None))
        .expect("view");
    assert_eq!(by_rule.done_ids, vec![seeded.plain_done.clone()]);

    let scoped = tasks
        .view(query("all", Some(&seeded.work), Some(URGENT), None))
        .expect("view");
    assert_eq!(scoped.done_ids, vec![seeded.urgent_done]);
}

/// #6189: `completedAt` is a UTC stamp, and the query's `now` carries the
/// shell's offset. At 00:45 in Istanbul (UTC+3), a task done at 00:30 local
/// (21:30 UTC the day before) is done today; one done at 23:00 local the day
/// before (20:00 UTC) is not.
#[test]
fn done_today_is_the_shells_local_day() {
    let (vault, dir) = vault_at();
    let tasks = tasks(&vault);
    let work = project(&tasks, "Night Work");
    let after = task(&tasks, "After midnight", &work, Some("2026-01-15"), 0, None);
    let before = task(
        &tasks,
        "Before midnight",
        &work,
        Some("2026-01-15"),
        0,
        None,
    );
    for id in [&after, &before] {
        tasks
            .complete(id.clone(), NOW.to_string())
            .expect("complete");
    }
    let data = rusqlite::Connection::open(dir.join("data.db")).expect("data.db");
    for (id, at) in [
        (&after, "2026-01-14T21:30:00.000Z"),
        (&before, "2026-01-14T20:00:00.000Z"),
    ] {
        data.execute(
            "UPDATE sync_items SET payload = json_set(payload, '$.completedAt', ?1) WHERE item_id = ?2",
            rusqlite::params![at, id],
        )
        .expect("stamp completedAt");
    }

    let today = TaskViewQuery {
        now: "2026-01-15T00:45:00+03:00".to_string(),
        ..query("today", None, None, None)
    };
    assert_eq!(
        tasks.view(today).expect("view").done_ids,
        vec![after.clone()]
    );

    let utc = TaskViewQuery {
        now: "2026-01-14T21:45:00".to_string(),
        ..query("today", None, None, None)
    };
    let mut done = tasks.view(utc).expect("view").done_ids;
    done.sort();
    let mut both = vec![before, after];
    both.sort();
    assert_eq!(done, both, "a bare clock reads as UTC");
}
