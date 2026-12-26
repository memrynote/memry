//! `notes_get_carried_tasks` through the IPC a renderer calls, over a real vault and its tasks
//! (Electron's `notes:get-carried-tasks`, `tasks/note-carried-tasks.ts`): the tasks whose
//! `{task:<id>}` line sits in a note being deleted, minus the ones still linked to a note that
//! survives, in first-seen order.

use std::fs;
use std::sync::Arc;

use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks::Tasks;
use memry_core::api::tasks_write::NewTaskInput;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use serde_json::{Value, json};
use tauri::Manager;

use crate::inbox::{Fixture, opened_with};

fn tasks(f: &Fixture) -> Arc<Tasks> {
    let open = f.mocked.session().current().unwrap();
    let store = f
        .mocked
        .webview
        .state::<Arc<DeviceIdentityStore>>()
        .inner()
        .clone();
    open.vault.tasks(store).unwrap()
}

fn task(tasks: &Tasks, project: &str, title: &str, linked: &[&str]) -> String {
    let change = tasks
        .create(NewTaskInput {
            title: title.to_owned(),
            project_id: project.to_owned(),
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
            linked_note_ids: linked.iter().map(|id| (*id).to_owned()).collect(),
            linked_canvas_ids: Vec::new(),
            source_note_id: None,
            position: None,
        })
        .unwrap();
    change.created[0].clone()
}

fn note_id(f: &Fixture, path: &str) -> String {
    let open = f.mocked.session().current().unwrap();
    open.vault
        .note_files()
        .list_paths()
        .unwrap()
        .into_iter()
        .find(|(_, p)| p == path)
        .unwrap_or_else(|| panic!("no row for {path}"))
        .0
}

fn carried(f: &Fixture, input: Value) -> Value {
    f.ok("notes_get_carried_tasks", json!({ "input": input }))
}

fn sorted(value: &Value) -> Vec<String> {
    let mut ids: Vec<String> = serde_json::from_value(value["taskIds"].clone()).unwrap();
    ids.sort();
    ids
}

struct Vault {
    f: Fixture,
    plan: String,
    other: String,
    /// Only in `Work/plan.md`.
    a: String,
    /// In `Work/plan.md`, linked to `Work/other.md`.
    b: String,
    /// In `Work/other.md`.
    d: String,
}

/// `Work/plan.md` carries A, B (linked to `Work/other.md`), C (linked to `Keep.md`, which no
/// delete here takes) and a line naming no task; `Work/other.md` carries D, `Keep.md` E and
/// `Workshop/x.md` F. The ids exist only once the tasks do, so the lines are written after.
fn vault() -> Vault {
    let files = ["Work/plan.md", "Work/other.md", "Keep.md", "Workshop/x.md"];
    let f = opened_with(&files.map(|path| (path, "# placeholder\n")));
    let (plan, other, keep) = (
        note_id(&f, "Work/plan.md"),
        note_id(&f, "Work/other.md"),
        note_id(&f, "Keep.md"),
    );
    let tasks = tasks(&f);
    let project = tasks
        .create_project(ProjectDraft {
            name: "Work".to_owned(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .unwrap();
    let a = task(&tasks, &project, "A", &[]);
    let b = task(&tasks, &project, "B", &[&other]);
    let c = task(&tasks, &project, "C", &[&keep]);
    let d = task(&tasks, &project, "D", &[]);
    let e = task(&tasks, &project, "E", &[]);
    let g = task(&tasks, &project, "F", &[]);
    let write = |path: &str, text: String| fs::write(f.mocked.vault.join(path), text).unwrap();
    write(
        "Work/plan.md",
        format!(
            "# Plan\n\n- [ ] A {{task:{a}}}\n- [x] B {{task:{b}}}\n- [ ] C {{task:{c}}}\n\
             - [ ] Gone {{task:no-such-task}}\n- [x] A again {{task:{a}}}\n"
        ),
    );
    write("Work/other.md", format!("- [ ] D {{task:{d}}}\n"));
    write("Keep.md", format!("- [ ] E {{task:{e}}}\n"));
    write("Workshop/x.md", format!("- [ ] F {{task:{g}}}\n"));
    Vault {
        f,
        plan,
        other,
        a,
        b,
        d,
    }
}

#[test]
fn notes_being_deleted_carry_their_line_tasks_unless_a_surviving_note_links_them() {
    let v = vault();

    // B is linked to `Work/other.md`, which goes too; C to `Keep.md`, which stays.
    assert_eq!(
        carried(&v.f, json!({ "noteIds": [v.other, v.plan] })),
        json!({ "taskIds": [v.d, v.a, v.b] })
    );
    // With `Work/other.md` kept, B still has a home.
    assert_eq!(
        carried(&v.f, json!({ "noteIds": [v.plan] })),
        json!({ "taskIds": [v.a] })
    );
    // A folder takes every note under it, and only under it: not `Workshop/`.
    let mut expected = vec![v.a.clone(), v.b.clone(), v.d.clone()];
    expected.sort();
    assert_eq!(
        sorted(&carried(&v.f, json!({ "folderPaths": ["Work/"] }))),
        expected
    );
    assert_eq!(
        carried(
            &v.f,
            json!({ "noteIds": ["missing"], "folderPaths": ["Nowhere"] })
        ),
        json!({ "taskIds": [] })
    );
    assert_eq!(carried(&v.f, json!({})), json!({ "taskIds": [] }));
}

#[test]
fn no_vault_answers_none_and_a_schema_bound_rejects() {
    let v = vault();

    let too_many: Vec<String> = (0..10_001).map(|i| format!("n{i}")).collect();
    let refused =
        v.f.invoke(
            "notes_get_carried_tasks",
            json!({ "input": { "noteIds": too_many } }),
        )
        .unwrap_err();
    assert_eq!(refused["code"], "invalid_input", "{refused}");

    v.f.mocked.session().close();
    assert_eq!(
        carried(&v.f, json!({ "noteIds": [v.plan] })),
        json!({ "taskIds": [] })
    );
}
