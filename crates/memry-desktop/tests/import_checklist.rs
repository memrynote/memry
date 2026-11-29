//! The checklist step of an imported note ([`convert_checklists_to_tasks`]) over a real vault
//! through [`ImportTaskWrites`]: each line the editor would convert becomes a task row and is
//! rewritten to its `{task:<id>}` line, every other line stays byte-identical, and a line's tags
//! are clamped as Electron's `tagsForCreate` clamps them.

use chrono::{DateTime, Utc};
use memry_desktop::import::checklist::convert_checklists_to_tasks;
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::tasks::contract::TaskView;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;

use crate::device_key;
use crate::tasks_service::Fixture;

fn now() -> DateTime<Utc> {
    DateTime::parse_from_rfc3339("2026-01-14T00:00:00Z")
        .unwrap()
        .with_timezone(&Utc)
}

fn writes(fx: &Fixture) -> ImportTaskWrites {
    let store = device_key::with_device_key();
    let tasks = TasksService::new(fx.vault.task_store(&store).unwrap());
    let reminders = ReminderService::new(fx.vault.db_handle(), || Ok("device-1".into()));
    ImportTaskWrites::new(tasks, reminders, |_| {})
}

fn task(fx: &Fixture, id: &str) -> TaskView {
    fx.service.get(id).unwrap().expect("a stored task").task
}

#[test]
fn converted_lines_become_tasks_and_every_other_line_stays_as_written() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    let existing = fx.task("Already a task", None, &[]);
    let markdown = [
        "# Groceries\r",
        "* [ ] Milk\r",
        "\t+ [x] Oat milk",
        "\t\t- [ ] Barista edition",
        "1. [ ] Ordered stays",
        "- [ ] Plain {check}",
        "- [ ] ",
        "```",
        "- [ ] Fenced",
        "```",
        &format!("- [ ] Already a task {{task:{existing}}}"),
        "  - [ ] Under the existing one",
        "- [ ] Orphan {task:missing-elsewhere}",
        "  - [ ] Under a missing one",
        "- [ ] Block link ^abc123",
    ]
    .join("\n");

    let out = convert_checklists_to_tasks(
        &writes,
        Some(&fx.project),
        "note-1",
        &markdown,
        |_| false,
        now(),
        &Utc,
    );

    let titles: Vec<&str> = out.created.iter().map(|t| t.title.as_str()).collect();
    assert_eq!(
        titles,
        [
            "Milk",
            "Oat milk",
            "Barista edition",
            "Under the existing one",
            "Under a missing one"
        ]
    );
    let [milk, oat, barista, under_existing, under_missing] = out
        .created
        .into_iter()
        .map(|t| t.id)
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    let lines: Vec<&str> = out.markdown.split('\n').collect();
    let input: Vec<&str> = markdown.split('\n').collect();
    assert_eq!(lines.len(), input.len());
    assert_eq!(lines[1], format!("* [ ] Milk {{task:{milk}}}\r"));
    assert_eq!(lines[2], format!("\t+ [x] Oat milk {{task:{oat}}}"));
    assert_eq!(
        lines[3],
        format!("\t\t- [ ] Barista edition {{task:{barista}}}")
    );
    assert_eq!(
        lines[11],
        format!("  - [ ] Under the existing one {{task:{under_existing}}}")
    );
    assert_eq!(
        lines[13],
        format!("  - [ ] Under a missing one {{task:{under_missing}}}")
    );
    for index in [0, 4, 5, 6, 7, 8, 9, 10, 12, 14] {
        assert_eq!(
            lines[index], input[index],
            "line {index} is left as written"
        );
    }

    let milk = task(&fx, &milk);
    assert_eq!(milk.project_id, fx.project);
    assert_eq!(milk.parent_id, None);
    assert_eq!(milk.linked_note_ids, ["note-1"]);
    assert!(milk.completed_at.is_none());
    let oat = task(&fx, &oat);
    assert_eq!(oat.parent_id.as_deref(), Some(milk.id.as_str()));
    assert!(oat.completed_at.is_some(), "a ticked line lands done");
    let nested = writes.nested_subtasks();
    assert_eq!(
        task(&fx, &barista).parent_id,
        nested.then(|| oat.id.clone()),
        "a third level nests only with tasks.nestedSubtasks on"
    );
    assert_eq!(
        task(&fx, &under_existing).parent_id.as_deref(),
        Some(existing.as_str())
    );
    assert_eq!(task(&fx, &under_missing).parent_id, None);
}

#[test]
fn a_kept_line_and_a_missing_project_leave_the_note_as_written() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    let markdown = "- [ ] Parent\n  - [ ] Child";

    let none = convert_checklists_to_tasks(&writes, None, "n", markdown, |_| false, now(), &Utc);
    assert_eq!(none.markdown, markdown);
    assert!(none.created.is_empty());

    let kept = convert_checklists_to_tasks(
        &writes,
        Some(&fx.project),
        "n",
        markdown,
        |line| line == 0,
        now(),
        &Utc,
    );
    let [child] = kept.created.try_into().unwrap();
    assert_eq!(
        kept.markdown,
        format!("- [ ] Parent\n  - [ ] Child {{task:{}}}", child.id)
    );
    assert_eq!(
        task(&fx, &child.id).parent_id,
        None,
        "under a kept line, top-level"
    );
}

#[test]
fn a_line_with_more_tags_than_the_create_accepts_lands_clamped() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    let long = "x".repeat(51);
    let fifty = "y".repeat(50);
    let mut tags: Vec<String> = vec![long, "Home".into(), "home".into(), fifty.clone()];
    tags.extend((1..=20).map(|n| format!("t{n}")));
    let hashtags: Vec<String> = tags.iter().map(|tag| format!("#{tag}")).collect();
    let markdown = format!("- [ ] Pay rent {} 📅 2026-02-01", hashtags.join(" "));

    let out = convert_checklists_to_tasks(
        &writes,
        Some(&fx.project),
        "n",
        &markdown,
        |_| false,
        now(),
        &Utc,
    );

    let [created] = out.created.try_into().unwrap();
    let mut stored = task(&fx, &created.id).tags;
    stored.sort();
    let mut expected: Vec<String> = ["Home".to_owned(), fifty]
        .into_iter()
        .chain((1..=18).map(|n| format!("t{n}")))
        .collect();
    expected.sort();
    assert_eq!(
        stored, expected,
        "over 50 dropped, case duplicates merged, first 20 kept"
    );
}

#[test]
fn a_title_over_the_create_bound_stays_markdown() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    let markdown = format!("- [ ] {}\n- [ ] {}", "a".repeat(501), "b".repeat(500));

    let out = convert_checklists_to_tasks(
        &writes,
        Some(&fx.project),
        "n",
        &markdown,
        |_| false,
        now(),
        &Utc,
    );

    let [created] = out.created.try_into().unwrap();
    assert_eq!(created.title, "b".repeat(500));
    assert!(
        out.markdown
            .starts_with(&format!("- [ ] {}\n", "a".repeat(501)))
    );
}
