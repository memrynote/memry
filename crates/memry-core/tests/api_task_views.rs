//! Tasks-page queries through the exported API (#4924): many queries over one
//! read of the vault (`Tasks::views`), and a filtered list's Done section.

use std::sync::Arc;

use crate::http_fakes::FakeSecureStore;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks::{TaskDayBounds, TaskViewQuery, Tasks};
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::api::vault::Vault;
use memry_core::crypto::sodium;
use memry_core::domain::calendar::LocalDateTime;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};

const NOW: &str = "2026-01-14T12:00:00";
const URGENT: &str = r#"{"priorities":["urgent"]}"#;

fn vault() -> (tempfile::TempDir, Vault) {
    let dir = tempfile::Builder::new()
        .prefix("memry-api-task-views")
        .tempdir()
        .expect("scratch directory");
    let vault = Vault::open("vault-1".to_string(), dir.path().display().to_string()).expect("open");
    (dir, vault)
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
        today_bounds: None,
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
    let (_dir, vault) = vault();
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
    let (_dir, vault) = vault();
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

/// One local day around a clock change: the shell's wall clock at query time,
/// the day's bounds as UTC instants, and completions at the day's first
/// instant, just after local midnight, and just before it.
struct LocalDay {
    zone: &'static str,
    now: &'static str,
    start: &'static str,
    end: &'static str,
    after_midnight: &'static str,
    before_midnight: &'static str,
}

const DST_DAYS: [LocalDay; 7] = [
    LocalDay {
        zone: "berlin_fall_back_0030_counts",
        now: "2026-10-25T12:00:00",
        start: "2026-10-24T22:00:00.000Z",
        end: "2026-10-25T23:00:00.000Z",
        after_midnight: "2026-10-24T22:30:00.000Z",
        before_midnight: "2026-10-24T21:30:00.000Z",
    },
    LocalDay {
        zone: "berlin_spring_eve_2330_is_yesterday",
        now: "2026-03-29T12:00:00",
        start: "2026-03-28T23:00:00.000Z",
        end: "2026-03-29T22:00:00.000Z",
        after_midnight: "2026-03-28T23:30:00.000Z",
        before_midnight: "2026-03-28T22:30:00.000Z",
    },
    LocalDay {
        zone: "new_york_spring_eve_2330_is_yesterday",
        now: "2026-03-08T12:00:00",
        start: "2026-03-08T05:00:00.000Z",
        end: "2026-03-09T04:00:00.000Z",
        after_midnight: "2026-03-08T05:30:00.000Z",
        before_midnight: "2026-03-08T04:30:00.000Z",
    },
    LocalDay {
        zone: "new_york_fall_back_0030_counts",
        now: "2026-11-01T12:00:00",
        start: "2026-11-01T04:00:00.000Z",
        end: "2026-11-02T05:00:00.000Z",
        after_midnight: "2026-11-01T04:30:00.000Z",
        before_midnight: "2026-11-01T03:30:00.000Z",
    },
    // Chile springs forward at midnight: 09-06 starts at 01:00 -03.
    LocalDay {
        zone: "santiago_spring_eve_2330_is_yesterday",
        now: "2026-09-06T12:00:00",
        start: "2026-09-06T04:00:00.000Z",
        end: "2026-09-07T03:00:00.000Z",
        after_midnight: "2026-09-06T04:30:00.000Z",
        before_midnight: "2026-09-06T03:30:00.000Z",
    },
    // Chile falls back at the end of 04-04: 23:30 -04 is after the change.
    LocalDay {
        zone: "santiago_fall_back_0030_counts",
        now: "2026-04-04T23:30:00",
        start: "2026-04-04T03:00:00.000Z",
        end: "2026-04-05T04:00:00.000Z",
        after_midnight: "2026-04-04T03:30:00.000Z",
        before_midnight: "2026-04-04T02:30:00.000Z",
    },
    LocalDay {
        zone: "istanbul_0030_counts",
        now: "2026-01-15T00:45:00",
        start: "2026-01-14T21:00:00.000Z",
        end: "2026-01-15T21:00:00.000Z",
        after_midnight: "2026-01-14T21:30:00.000Z",
        before_midnight: "2026-01-14T20:00:00.000Z",
    },
];

fn utc_ms(instant: &str) -> i64 {
    LocalDateTime::parse(instant).expect("an instant").ms()
}

/// #6189: `completedAt` is a UTC stamp, and the Today tab's Done section is
/// the shell's local day, `[start, end)`, whose bounds the shell computes. A day with a clock
/// change is 23 or 25 hours long, so no single offset reads it right.
#[test]
fn done_today_is_the_shells_local_day_across_clock_changes() {
    let (dir, vault) = vault();
    let tasks = tasks(&vault);
    let data = rusqlite::Connection::open(dir.path().join("data.db")).expect("data.db");
    let mut wrong = Vec::new();
    for day in &DST_DAYS {
        let scope = project(&tasks, day.zone);
        let done = [day.start, day.after_midnight, day.before_midnight, day.end].map(|at| {
            let id = task(&tasks, at, &scope, None, 0, None);
            tasks
                .complete(id.clone(), day.now.to_string())
                .expect("complete");
            data.execute(
                "UPDATE sync_items SET payload = json_set(payload, '$.completedAt', ?1) WHERE item_id = ?2",
                rusqlite::params![at, id],
            )
            .expect("stamp completedAt");
            id
        });

        let today = TaskViewQuery {
            now: day.now.to_string(),
            today_bounds: Some(TaskDayBounds {
                start_ms: utc_ms(day.start),
                end_ms: utc_ms(day.end),
            }),
            ..query("today", Some(&scope), None, None)
        };
        let mut done_ids = tasks.view(today).expect("view").done_ids;
        done_ids.sort();
        let mut expected = vec![done[0].clone(), done[1].clone()];
        expected.sort();
        if done_ids != expected {
            wrong.push(day.zone);
        }
    }
    assert!(wrong.is_empty(), "wrong Done today: {wrong:?}");
}

/// #6665. With no page filter each view's badge counts the ids the view
/// lists: on All every open task with its whole branch, done subtasks
/// included (desktop's `getTaskTabCounts`), on a date view its rows. Holds
/// with a project picked too.
#[test]
fn a_views_badge_counts_the_tasks_it_lists() {
    let (_dir, vault) = vault();
    let tasks = tasks(&vault);
    let work = project(&tasks, "Counts");
    let parent = task(&tasks, "Parent", &work, None, 0, None);
    task(&tasks, "Open one", &work, None, 0, Some(&parent));
    task(&tasks, "Open two", &work, None, 0, Some(&parent));
    let done = task(&tasks, "Done", &work, None, 0, Some(&parent));
    let sub = task(
        &tasks,
        "Sub tomorrow",
        &work,
        Some("2026-01-15"),
        0,
        Some(&parent),
    );
    let top = task(&tasks, "Top tomorrow", &work, Some("2026-01-15"), 0, None);
    tasks
        .complete(done.clone(), NOW.to_string())
        .expect("complete");

    for scope in [None, Some(work.as_str())] {
        let all = tasks.view(query("all", scope, None, None)).expect("view");
        assert_eq!(all.counts.all, 6, "{scope:?}");
        assert!(all.task_ids.contains(&done), "{scope:?}");
        for tab in ["all", "today", "tomorrow", "next7"] {
            let view = tasks.view(query(tab, scope, None, None)).expect("view");
            let badge = match tab {
                "all" => view.counts.all,
                "today" => view.counts.today,
                "tomorrow" => view.counts.tomorrow,
                _ => view.counts.next7,
            };
            assert_eq!(badge as usize, view.task_ids.len(), "{tab} {scope:?}");
        }
        let mut tomorrow = tasks
            .view(query("tomorrow", scope, None, None))
            .expect("view")
            .task_ids;
        tomorrow.sort();
        let mut expected = vec![sub.clone(), top.clone()];
        expected.sort();
        assert_eq!(tomorrow, expected, "{scope:?}");
    }
}

/// #6665. The same promise over generated vaults: subtasks at any depth,
/// done and reopened tasks under open and done parents, archived ones,
/// re-parented ones, dates as keys and as timestamps, with and without a
/// project picked. Without a page filter, a view's badge is its list's length.
#[test]
fn a_badge_matches_its_list_over_generated_vaults() {
    let dues = [
        None,
        Some("2026-01-10"),
        Some("2026-01-14"),
        Some("2026-01-15"),
        Some("2026-01-16"),
        Some("2026-01-15T00:00:00"),
        Some("2026-01-15T23:30:00.000Z"),
    ];
    let mut state: u64 = 0x9e37_79b9_7f4a_7c15;
    let mut next = |n: usize| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        usize::try_from(state % n as u64).expect("small")
    };
    for round in 0..20 {
        let (dir, vault) = vault();
        let data = rusqlite::Connection::open(dir.path().join("data.db")).expect("data.db");
        let tasks = tasks(&vault);
        let projects = [project(&tasks, "A"), project(&tasks, "B")];
        let mut ids: Vec<String> = Vec::new();
        let mut owners: Vec<usize> = Vec::new();
        for i in 0..14 {
            let (parent, owner) = if !ids.is_empty() && next(3) > 0 {
                let k = next(ids.len());
                (Some(ids[k].clone()), owners[k])
            } else {
                (None, next(2))
            };
            let due = dues[next(dues.len())];
            let title = format!("t{i}");
            let id = task(
                &tasks,
                &title,
                &projects[owner],
                due.filter(|date| !date.contains('T')),
                0,
                parent.as_deref(),
            );
            // Current writes accept day keys only; older vaults can still hold timestamps.
            if let Some(stamp) = due.filter(|date| date.contains('T')) {
                let changed = data.execute(
                    "UPDATE sync_items SET payload = json_set(payload, '$.dueDate', ?1) WHERE item_id = ?2",
                    rusqlite::params![stamp, id],
                ).expect("seed legacy dueDate");
                assert_eq!(changed, 1);
            }
            ids.push(id);
            owners.push(owner);
        }
        // Each write may refuse a shape (a loop, an archived target); what
        // it accepts is the vault under test.
        for id in &ids {
            if next(4) == 0 {
                let _ = tasks.complete(id.clone(), NOW.to_string());
            }
        }
        for id in &ids {
            if next(5) == 0 {
                let _ = tasks.uncomplete(id.clone());
            }
        }
        for id in &ids {
            if next(10) == 0 {
                let _ = tasks.bulk_archive(vec![id.clone()]);
            }
        }
        for id in &ids {
            if next(10) == 0 {
                let other = ids[next(ids.len())].clone();
                let _ = tasks.set_parent(id.clone(), Some(other));
            }
        }
        for scope in [None, Some(projects[0].as_str()), Some(projects[1].as_str())] {
            for tab in ["all", "today", "tomorrow", "next7"] {
                let view = tasks.view(query(tab, scope, None, None)).expect("view");
                let badge = match tab {
                    "all" => view.counts.all,
                    "today" => view.counts.today,
                    "tomorrow" => view.counts.tomorrow,
                    _ => view.counts.next7,
                };
                assert_eq!(
                    badge as usize,
                    view.task_ids.len(),
                    "round {round} {tab} {scope:?}"
                );
            }
        }
    }
}
