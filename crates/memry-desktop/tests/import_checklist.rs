//! The checklist step of an imported note ([`convert_checklists_to_tasks`]) over a real vault
//! through [`ImportTaskWrites`]: each line the editor would convert becomes a task row and is
//! rewritten to its `{task:<id>}` line, every other line stays byte-identical, and a line's tags
//! are clamped as Electron's `tagsForCreate` clamps them. The planner tests pin which line
//! [`plan_checklist_tasks`] files as a subtask of which, as `checklist-tasks.test.ts` does.

use chrono::{DateTime, Utc};
use memry_desktop::import::checklist::{
    PlannedChecklistTask, convert_checklists_to_tasks, plan_checklist_tasks,
};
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

/// Electron's `plan`: `tasks.nestedSubtasks` off.
fn plan(markdown: &str) -> Vec<PlannedChecklistTask> {
    plan_checklist_tasks(markdown, now(), &Utc, false)
}

fn parents(markdown: &str) -> Vec<(String, Option<usize>)> {
    plan(markdown)
        .into_iter()
        .map(|item| (item.title, item.parent_index))
        .collect()
}

fn parent_indexes(markdown: &str) -> Vec<Option<usize>> {
    plan(markdown)
        .iter()
        .map(|item| item.parent_index)
        .collect()
}

#[test]
fn plan_a_checkbox_under_a_plain_bullet_is_not_a_subtask() {
    let planned = plan("- Groceries\n  - [ ] Milk");

    let [milk] = planned.as_slice() else {
        panic!("one task: {planned:?}");
    };
    assert_eq!(
        (milk.title.as_str(), milk.indent.as_str(), milk.parent_index),
        ("Milk", "  ", None)
    );
    assert_eq!(milk.parent_task_id, None);
}

#[test]
fn plan_a_checkbox_under_an_ordered_item_is_not_a_subtask_and_the_ordered_line_is_skipped() {
    assert_eq!(
        parents("1. [ ] Ordered\n   - [ ] Nested"),
        [("Nested".to_owned(), None)]
    );
}

#[test]
fn plan_a_checkbox_under_a_blocked_parent_stays_top_level() {
    // The block link leaves the parent as markdown, and a task that is never created
    // parents nothing.
    assert_eq!(
        parents("- [ ] Parent ^block-id\n  - [ ] Child"),
        [("Child".to_owned(), None)]
    );
}

#[test]
fn plan_an_unindented_paragraph_closes_the_list() {
    assert_eq!(
        parent_indexes("- [ ] Before\n\nSome prose\n\n  - [ ] After"),
        [None, None]
    );
}

#[test]
fn plan_a_blank_line_keeps_the_list_open() {
    assert_eq!(
        parent_indexes("- [ ] Parent\n\n  - [ ] Child"),
        [None, Some(0)]
    );
}

#[test]
fn plan_a_tab_indented_child_keeps_its_indentation_and_marker() {
    let planned = plan("- [ ] Top\n\t- [ ] Tabbed child");

    let shape: Vec<(&str, &str, Option<usize>)> = planned
        .iter()
        .map(|item| {
            (
                item.indent.as_str(),
                item.list_marker.as_str(),
                item.parent_index,
            )
        })
        .collect();
    assert_eq!(shape, [("", "-", None), ("\t", "-", Some(0))]);
}

#[test]
fn plan_skips_checkboxes_inside_a_tilde_fence_and_a_nested_backtick_fence() {
    let planned = parents("~~~\n- [ ] A\n~~~\n````\n```\n- [ ] B\n```\n````\n- [ ] C");

    assert_eq!(planned, [("C".to_owned(), None)]);
}

#[test]
fn converted_lines_become_tasks_with_nested_subtasks_on() {
    converted_lines_become_tasks_and_every_other_line_stays_as_written(true);
}

#[test]
fn converted_lines_become_tasks_with_nested_subtasks_off() {
    converted_lines_become_tasks_and_every_other_line_stays_as_written(false);
}

fn converted_lines_become_tasks_and_every_other_line_stays_as_written(nested: bool) {
    let fx = Fixture::new();
    fx.nested_subtasks(nested);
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
        "- [X] Upper done",
        "~~~",
        "- [ ] Tilde fenced",
        "~~~",
        "   ```",
        "- [ ] Indent fenced",
        "   ```",
        "- [ ] Trailing spaces   ",
        "- [ ] Café ☕ 日本語",
        "- [ ] Carriage\rmid line",
        "- [ ] Line\u{2028}separator",
        "- [ ] Has an id 🆔 abc123",
        "- [ ] Waits ⛔ abc123",
    ]
    .join("\n");

    let out = convert_checklists_to_tasks(
        &writes,
        || Some(fx.project.clone()),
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
            "Under a missing one",
            "Upper done",
            "Trailing spaces",
            "Café ☕ 日本語",
        ]
    );
    let [
        milk,
        oat,
        barista,
        under_existing,
        under_missing,
        upper,
        trailing,
        unicode,
    ] = out
        .created
        .into_iter()
        .map(|t| t.id)
        .collect::<Vec<_>>()
        .try_into()
        .unwrap();
    let lines: Vec<&str> = out.markdown.split('\n').collect();
    let input: Vec<&str> = markdown.split('\n').collect();
    assert_eq!(lines.len(), input.len());
    let rewritten = [
        (1, format!("* [ ] Milk {{task:{milk}}}\r")),
        (2, format!("\t+ [x] Oat milk {{task:{oat}}}")),
        (3, format!("\t\t- [ ] Barista edition {{task:{barista}}}")),
        (
            11,
            format!("  - [ ] Under the existing one {{task:{under_existing}}}"),
        ),
        (
            13,
            format!("  - [ ] Under a missing one {{task:{under_missing}}}"),
        ),
        (15, format!("- [x] Upper done {{task:{upper}}}")),
        (22, format!("- [ ] Trailing spaces {{task:{trailing}}}")),
        (23, format!("- [ ] Café ☕ 日本語 {{task:{unicode}}}")),
    ];
    for (index, line) in lines.iter().enumerate() {
        match rewritten.iter().find(|(i, _)| *i == index) {
            Some((_, expected)) => assert_eq!(line, expected, "line {index} is rewritten"),
            None => assert_eq!(*line, input[index], "line {index} is left as written"),
        }
    }

    let milk = task(&fx, &milk);
    assert_eq!(milk.project_id, fx.project);
    assert_eq!(milk.parent_id, None);
    assert_eq!(milk.linked_note_ids, ["note-1"]);
    assert!(milk.completed_at.is_none());
    let oat = task(&fx, &oat);
    assert_eq!(oat.parent_id.as_deref(), Some(milk.id.as_str()));
    assert!(oat.completed_at.is_some(), "a ticked line lands done");
    assert!(task(&fx, &upper).completed_at.is_some(), "[X] lands done");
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

/// Electron's `success: false` completion: the row stays in `created`, so a failed note
/// write can roll it back, and its line is rewritten ticked, so the checkbox reconciler
/// completes it and the analyzer never makes a second task of it.
#[test]
fn a_completion_that_fails_keeps_the_task_and_rewrites_its_line() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    fx.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER fail_complete BEFORE UPDATE ON tasks \
                 WHEN NEW.completed_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'injected'); END",
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    let markdown = "- [x] Done already\n  - [ ] Child";

    let out = convert_checklists_to_tasks(
        &writes,
        || Some(fx.project.clone()),
        "n",
        markdown,
        |_| false,
        now(),
        &Utc,
    );

    let [done, child] = out.created.try_into().unwrap();
    assert_eq!(
        out.markdown,
        format!(
            "- [x] Done already {{task:{}}}\n  - [ ] Child {{task:{}}}",
            done.id, child.id
        )
    );
    assert!(
        task(&fx, &done.id).completed_at.is_none(),
        "the injected fault stopped the completion"
    );
    assert_eq!(
        task(&fx, &child.id).parent_id.as_deref(),
        Some(done.id.as_str())
    );
}

#[test]
fn a_kept_line_and_a_missing_project_leave_the_note_as_written() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    let markdown = "- [ ] Parent\n  - [ ] Child";

    let none = convert_checklists_to_tasks(&writes, || None, "n", markdown, |_| false, now(), &Utc);
    assert_eq!(none.markdown, markdown);
    assert!(none.created.is_empty());

    let kept = convert_checklists_to_tasks(
        &writes,
        || Some(fx.project.clone()),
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
        || Some(fx.project.clone()),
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
        || Some(fx.project.clone()),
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

#[test]
fn the_import_target_is_read_only_once_a_line_needs_a_task() {
    let fx = Fixture::new();
    let writes = writes(&fx);
    let asked = std::cell::Cell::new(0);
    let target = || {
        asked.set(asked.get() + 1);
        Some(fx.project.clone())
    };

    let plain = "# Title\nplain text\n* bullet\n";
    let out = convert_checklists_to_tasks(&writes, target, "n", plain, |_| false, now(), &Utc);
    assert_eq!(
        (out.markdown.as_str(), asked.get()),
        (plain, 0),
        "no checkbox, no read"
    );

    let markdown = "- [ ] Kept\n- [ ] Kept too";
    let out = convert_checklists_to_tasks(&writes, target, "n", markdown, |_| true, now(), &Utc);
    assert_eq!(
        (out.markdown.as_str(), asked.get()),
        (markdown, 0),
        "every line kept, no read"
    );

    let out = convert_checklists_to_tasks(&writes, target, "n", markdown, |_| false, now(), &Utc);
    assert_eq!(
        (out.created.len(), asked.get()),
        (2, 1),
        "one read for the note"
    );
}
