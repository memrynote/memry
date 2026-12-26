//! The task writes of `memrynote-cli` (#3552 TASKS-1, TASKS-2) and the notes they reach: the real binary
//! completes a task with the app closed, the note holding its line gets the checkbox and the
//! header status in its file, and the app's next open takes that file as the note's.

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::Path;
use std::process::Command;
use std::sync::Arc;
use std::time::{Duration, Instant};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::property_definitions::{EnsuredType, PropertyDefinitions};
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use memry_desktop::vault::hash::content_hash;
use serde_json::Value;

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

/// Leaves `device-id.pub` in `dir` as the app does, for the key of [`device_key::with_device_key`].
fn publish_device(dir: &Path) {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(
        dir.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
}

/// The `memrynote-cli` binary on `vault`: its JSON output and its stderr.
fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> (Value, String) {
    let out = run(app_data, vault, args);
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    assert!(out.status.success(), "{args:?} failed: {stderr}");
    (
        serde_json::from_slice(&out.stdout).expect("JSON output"),
        stderr,
    )
}

fn run(app_data: &Path, vault: &Path, args: &[&str]) -> std::process::Output {
    Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            app_data.join("no-electron-profile"),
        )
        .output()
        .expect("run memrynote-cli")
}

fn until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < deadline, "still waiting: {what}");
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// `context::NOT_IN_STEP`.
const NOT_IN_STEP: &str = "MemryNote and this note's file are not in step yet. Open MemryNote, let it load the note, then run this command again.";

/// `tasks::APP_NOTICE`, on stderr after every write: a write from another process sends the
/// app no task event, so a restart (or a task change made in the app) is what reloads its lists.
const APP_NOTICE: &str = "If MemryNote is open, its task lists show this change after you restart MemryNote or change a task there.";

/// A vault whose note `Plan.md` holds the line of an open Inbox task, with a `Status` header
/// status, taken by the app, which is closed; the app data folder with `device-id.pub`. Answers
/// the note's id, the task's id and the app data folder.
fn planned(e: &mut vault_env::Env) -> (String, String, std::path::PathBuf) {
    let (note, tasks, app_data) = planned_tasks(e, &["Buy milk"]);
    (note, tasks[0].clone(), app_data)
}

/// [`planned`] with one open task per title, their lines in that order.
fn planned_tasks(
    e: &mut vault_env::Env,
    titles: &[&str],
) -> (String, Vec<String>, std::path::PathBuf) {
    e.write("Plan.md", "The plan.\n");
    e.open();
    e.after_reconcile();
    let note = e.rows()[0].0.clone();
    let store = device_key::with_device_key();
    let open = e.session.current().unwrap();
    PropertyDefinitions::open(&open, store.clone())
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let tasks = e.core().tasks(store).unwrap();
    tasks.ensure_inbox().unwrap();
    let mut ids = Vec::new();
    let mut held = "---\nStatus: To Do\n---\n".to_owned();
    for title in titles {
        let input = NewTaskInput {
            title: (*title).to_owned(),
            project_id: "inbox".to_owned(),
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
            source_note_id: Some(note.clone()),
            position: None,
        };
        let task = tasks.create(input).unwrap().created[0].clone();
        held.push_str(&format!("- [ ] {title} {{task:{task}}}\n"));
        ids.push(task);
    }
    e.write("Plan.md", &held);
    let core = e.core();
    until("the note took its task lines", || {
        core.note_files()
            .by_id(&note)
            .unwrap()
            .unwrap()
            .content_hash
            == Some(content_hash(&held))
    });
    drop((core, open));
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    (note, ids, app_data)
}

/// Whether the app holds `task` as done.
fn is_done(e: &vault_env::Env, task: &str) -> bool {
    let store = device_key::with_device_key();
    let held = e.core().task_store(&store).unwrap().get(task).unwrap();
    held.unwrap().task.completed_at.is_some()
}

/// `tasks complete` with the app closed: core ticks the task's line in its note's document, and
/// the command line carries it, with the header status the tasks now imply, into the note's
/// file, as `withHeaderStatusSync` carried the status (`apps/cli/src/app-core/memry-app.ts:270`).
/// The app's next open takes that file: the line stays ticked and the task stays done.
#[test]
fn completing_a_task_ticks_its_line_and_status_in_the_note_file() {
    let mut e = vault_env::env(identity);
    let (note, task, app_data) = planned(&mut e);

    let (done, stderr) = cli(&app_data, &e.vault, &["tasks", "complete", &task]);

    assert_eq!(stderr, format!("{APP_NOTICE}\n"));
    assert!(done["completedAt"].is_string(), "{done}");
    let ticked = format!("---\nStatus: Done\n---\n- [x] Buy milk {{task:{task}}}\n");
    assert_eq!(e.read("Plan.md"), ticked);

    e.open();
    e.after_reconcile();
    assert_eq!(e.read("Plan.md"), ticked, "the app keeps the file it took");
    assert!(is_done(&e, &task), "the task stays done");
    let record = e.core().note_files().listed_by_id(&note).unwrap().unwrap();
    assert_eq!(record.properties["Status"], "Done");
}

/// Two writes on tasks of one note with the app closed (`tasks complete A && tasks complete B`):
/// the second finds the file the first wrote, which the note's document writes out, so it
/// writes over it, and the app's next open feeds a file that holds both: neither task is undone.
#[test]
fn two_writes_on_one_note_both_survive_the_apps_next_open() {
    let mut e = vault_env::env(identity);
    let (_, tasks, app_data) = planned_tasks(&mut e, &["Buy milk", "Call mum"]);
    let (first, second) = (&tasks[0], &tasks[1]);

    for task in &tasks {
        let (_, stderr) = cli(&app_data, &e.vault, &["tasks", "complete", task]);
        assert_eq!(stderr, format!("{APP_NOTICE}\n"));
    }

    let file = e.read("Plan.md");
    assert!(file.starts_with("---\nStatus: Done\n---\n"), "{file}");
    for line in [
        format!("- [x] Buy milk {{task:{first}}}"),
        format!("- [x] Call mum {{task:{second}}}"),
    ] {
        assert!(file.contains(&line), "{file}");
    }
    e.open();
    e.after_reconcile();
    assert_eq!(e.read("Plan.md"), file, "the app keeps the file it took");
    assert!(is_done(&e, first) && is_done(&e, second), "both stay done");
}

/// A note file edited outside the app since the app last took it holds text the note's document
/// lacks, and the app's feed of it would undo a checkbox written now: the write is refused before
/// anything changes, naming the note. The app's next open takes the outside edit, and the task
/// stays open.
#[test]
fn a_file_edited_outside_the_app_refuses_the_write() {
    let mut e = vault_env::env(identity);
    let (note, task, app_data) = planned(&mut e);
    let outside =
        format!("---\nStatus: To Do\n---\n- [ ] Buy milk {{task:{task}}}\nTyped in vim.\n");
    e.write("Plan.md", &outside);

    let out = run(&app_data, &e.vault, &["tasks", "complete", &task]);

    assert_eq!(out.status.code(), Some(1));
    assert!(out.stdout.is_empty());
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        format!("Note {note}: {NOT_IN_STEP}\n")
    );
    assert_eq!(e.read("Plan.md"), outside, "the outside edit stays");
    e.open();
    e.after_reconcile();
    assert_eq!(e.read("Plan.md"), outside);
    assert!(!is_done(&e, &task), "nothing was written");
}

/// `delete` removes the task's line from its note, in the file too, as deleting it in the app
/// does (`deliberate-differences.json`); the TypeScript deleted the row only.
#[test]
fn deleting_a_task_removes_its_line_from_the_note_file() {
    let mut e = vault_env::env(identity);
    let (_, tasks, app_data) = planned_tasks(&mut e, &["Buy milk", "Call mum"]);

    cli(
        &app_data,
        &e.vault,
        &["tasks", "delete", &tasks[0], "--yes"],
    );

    let left = e.read("Plan.md");
    assert!(!left.contains("Buy milk"), "{left}");
    let line = format!("- [ ] Call mum {{task:{}}}", tasks[1]);
    assert!(left.contains(&line), "{left}");
    e.open();
    e.after_reconcile();
    assert_eq!(e.read("Plan.md"), left, "the app keeps the file it took");
}

/// The app's task rules, where the TypeScript wrote the row as asked
/// (`deliberate-differences.json`): a completion takes the project's done status and a reopen
/// its default one; a subtask's position counts among its siblings; a duplicate copies the
/// subtasks too; a project no vault holds is refused.
#[test]
fn task_writes_follow_the_apps_rules() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, app_data) = (dir.path().join("vault"), dir.path().join("appdata"));
    publish_device(&app_data);
    let cli = |args: &[&str]| cli(&app_data, &vault, args).0;

    let parent = cli(&["tasks", "create", "Parent"]);
    let parent = parent["id"].as_str().unwrap().to_owned();
    let sub = cli(&["tasks", "create", "Sub", "--parent", &parent]);
    assert_eq!(sub["position"], 0, "first among its siblings");
    let done = cli(&["tasks", "complete", &parent]);
    assert_eq!(done["statusId"], "inbox-done");
    let reopened = cli(&["tasks", "reopen", &parent]);
    assert_eq!(reopened["statusId"], "inbox-todo");
    let copy = cli(&["tasks", "duplicate", &parent]);
    let copied = cli(&["tasks", "get-subtasks", copy["id"].as_str().unwrap()]);
    assert_eq!(copied[0]["title"], "Sub", "{copied}");

    let refused = run(
        &app_data,
        &vault,
        &["tasks", "create", "Lost", "--project", "nope"],
    );
    assert_eq!(refused.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&refused.stderr),
        "Project not found\n"
    );
}

/// The app never moves a task to another source note, so `update --source-note` is refused
/// rather than dropped: the TypeScript wrote `sourceNoteId` (`deliberate-differences.json`).
#[test]
fn update_refuses_a_source_note() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, app_data) = (dir.path().join("vault"), dir.path().join("appdata"));
    publish_device(&app_data);
    let task = cli(&app_data, &vault, &["tasks", "create", "Task"]).0;
    let id = task["id"].as_str().unwrap();

    let out = run(
        &app_data,
        &vault,
        &[
            "tasks",
            "update",
            id,
            "--source-note",
            "note",
            "--title",
            "New",
        ],
    );

    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        "--source-note cannot be changed after a task is created\n"
    );
    let after = cli(&app_data, &vault, &["tasks", "get", id]).0;
    assert_eq!(after["title"], "Task", "nothing was written");
}

/// Every task command, reads included, runs under the device `device-id.pub` names: without
/// it, it is refused before the vault is opened or created, as the note writes are.
#[test]
fn without_device_id_pub_task_commands_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, app_data) = (dir.path().join("vault"), dir.path().join("appdata"));
    std::fs::create_dir_all(&app_data).unwrap();

    for args in [&["tasks", "list"][..], &["tasks", "create", "Title"]] {
        let out = run(&app_data, &vault, args);
        assert_eq!(out.status.code(), Some(1), "{args:?}");
        assert_eq!(
            String::from_utf8_lossy(&out.stderr),
            "Open MemryNote once, then run this command again.\n"
        );
    }
    assert!(!vault.exists());
}

/// The exit code and stderr of a refused command.
fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert_eq!(out.status.code(), Some(1), "{args:?}");
    assert!(out.stdout.is_empty(), "{args:?}");
    String::from_utf8_lossy(&out.stderr).into_owned()
}

/// `bulk-complete` and `bulk-delete` reach notes as the one-task writes do
/// (`deliberate-differences/tasks.json`): the completed task's line is ticked and the deleted
/// task's line leaves the note's file, with the header status, and the app's next open keeps
/// that file. The TypeScript wrote the rows only.
#[test]
fn bulk_writes_carry_their_lines_into_the_note_file() {
    let mut e = vault_env::env(identity);
    let (_, tasks, app_data) = planned_tasks(&mut e, &["Buy milk", "Call mum"]);
    let (first, second) = (&tasks[0], &tasks[1]);

    let (done, stderr) = cli(
        &app_data,
        &e.vault,
        &["tasks", "bulk-complete", first, first, "missing"],
    );
    assert_eq!(done["count"], 1, "distinct ids the vault holds");
    assert_eq!(stderr, format!("{APP_NOTICE}\n"));
    let (gone, _) = cli(
        &app_data,
        &e.vault,
        &["tasks", "bulk-delete", second, "--yes"],
    );
    assert_eq!(gone["count"], 1);

    let file = e.read("Plan.md");
    assert_eq!(
        file,
        format!("---\nStatus: Done\n---\n- [x] Buy milk {{task:{first}}}\n")
    );
    e.open();
    e.after_reconcile();
    assert_eq!(e.read("Plan.md"), file, "the app keeps the file it took");
    assert!(is_done(&e, first), "the task stays done");
}

/// `bulk-complete`, `bulk-move`, `move` and `reorder` are the app's writes, where the TypeScript
/// set the fields it was given (`deliberate-differences/tasks.json`): a completion takes the done
/// status, a moved task takes the new project's equivalent status and its subtasks follow, a done
/// status completes a task, a project no vault holds is refused, and a position is whole.
#[test]
fn bulk_and_move_writes_follow_the_apps_rules() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, app_data) = (dir.path().join("vault"), dir.path().join("appdata"));
    publish_device(&app_data);
    let cli = |args: &[&str]| cli(&app_data, &vault, args).0;
    let id = |value: Value| value["id"].as_str().unwrap().to_owned();

    let parent = id(cli(&["tasks", "create", "Parent"]));
    let sub = id(cli(&["tasks", "create", "Sub", "--parent", &parent]));
    let other = id(cli(&["tasks", "create", "Other"]));
    let work = id(cli(&["projects", "create", "Work"]));

    assert_eq!(cli(&["tasks", "bulk-complete", &other])["count"], 1);
    assert_eq!(cli(&["tasks", "get", &other])["statusId"], "inbox-done");

    assert_eq!(
        cli(&["tasks", "bulk-move", &parent, "--project", &work])["count"],
        1
    );
    let moved = cli(&["tasks", "get", &sub]);
    assert_eq!(moved["projectId"], work.as_str(), "the subtask follows");
    let statuses = cli(&["projects", "statuses", &work]);
    assert_eq!(moved["statusId"], statuses[0]["id"], "{statuses}");
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["tasks", "bulk-move", &parent, "--project", "nope"]
        ),
        "Project not found\n"
    );

    let done = cli(&[
        "tasks",
        "move",
        &other,
        "--status",
        "inbox-done",
        "--position",
        "0",
    ]);
    assert!(done["completedAt"].is_string(), "{done}");
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["tasks", "move", &other, "--project", "nope"]
        ),
        "Project not found\n"
    );
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["tasks", "reorder", &other, "--position", "1.5"]
        ),
        "Position must be a whole number: 1.5\n"
    );
}

/// `tasks activity` is the app's feed (`deliberate-differences/tasks.json`): the command line's
/// own writes fill it under the device `device-id.pub` names, and its bounds are the app's. The
/// TypeScript read the table, which its writes never filled.
#[test]
fn activity_is_the_apps_feed_of_the_writes() {
    let dir = tempfile::tempdir().unwrap();
    let (vault, app_data) = (dir.path().join("vault"), dir.path().join("appdata"));
    publish_device(&app_data);
    let cli = |args: &[&str]| cli(&app_data, &vault, args).0;
    let task = cli(&["tasks", "create", "Task"]);
    let task = task["id"].as_str().unwrap();
    cli(&["tasks", "update", task, "--title", "Renamed"]);

    let feed = cli(&["tasks", "activity", task]);
    let entries = feed["entries"].as_array().unwrap();
    assert!(!entries.is_empty(), "{feed}");
    assert_eq!(feed["total"], entries.len());
    assert_eq!(feed["hasMore"], false);
    assert!(
        entries.iter().all(|entry| entry["isThisDevice"] == true),
        "{feed}"
    );
    let renamed = entries.iter().find(|entry| entry["field"] == "title");
    assert_eq!(renamed.unwrap()["newValue"], "\"Renamed\"", "{feed}");

    let page = cli(&["tasks", "activity", task, "--limit", "1"]);
    assert_eq!(page["entries"].as_array().unwrap().len(), 1);
    assert_eq!(page["hasMore"], entries.len() > 1);
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["tasks", "activity", task, "--limit", "500"]
        ),
        "refused: limit must be 1 to 200\n"
    );
}
