//! `tasks undo-done` undoes `tasks done` (#7712), through the real `memrynote-cli` binary on a
//! sandbox vault: a repeating task comes back open with its `repeatConfig` and the occurrence the
//! roll created goes, a plain task takes back the status it had, and an undo that would delete
//! later work or that has nothing to undo is refused and writes nothing.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

/// Weekly, as the app's picker writes it.
const WEEKLY: &str = r#"{"frequency":"weekly","interval":1,"daysOfWeek":[1],"endType":"never","completedCount":2,"createdAt":"2026-01-01T00:00:00.000Z"}"#;

struct Rig {
    _tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

fn setup() -> Rig {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    Rig {
        _tmp: tmp,
        app_data,
        vault,
    }
}

impl Rig {
    fn run(&self, args: &[&str], stdin: &str) -> Output {
        let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
            .arg("--vault")
            .arg(&self.vault)
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", &self.app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.app_data.join("no-electron-profile"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("run memrynote-cli");
        child
            .stdin
            .take()
            .unwrap()
            .write_all(stdin.as_bytes())
            .unwrap();
        child.wait_with_output().unwrap()
    }

    fn cli(&self, args: &[&str]) -> Value {
        let out = self.run(args, "");
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }

    /// The command's stderr, after checking it failed and printed nothing on stdout.
    fn refused(&self, args: &[&str]) -> String {
        let out = self.run(args, "");
        assert_eq!(out.status.code(), Some(1), "{args:?} should be refused");
        assert!(out.stdout.is_empty());
        String::from_utf8_lossy(&out.stderr).into_owned()
    }

    fn get(&self, id: &str) -> Value {
        self.cli(&["tasks", "get", id])
    }

    /// Every task of the vault, completed ones included.
    fn all(&self) -> Vec<Value> {
        let list = self.cli(&["tasks", "list", "--completed"]);
        list.as_array().unwrap().clone()
    }

    fn weekly(&self) -> Value {
        self.cli(&[
            "tasks",
            "create",
            "Water plants",
            "--due",
            "2026-03-02",
            "--repeat",
            WEEKLY,
        ])
    }
}

fn id(task: &Value) -> &str {
    task["id"].as_str().unwrap()
}

/// What `tasks undo-done` must leave: `before` as it was, but for `modifiedAt`.
fn as_before(before: &Value, after: &Value) -> Value {
    let mut want = before.clone();
    want["modifiedAt"] = after["modifiedAt"].clone();
    want
}

#[test]
fn undoing_a_weekly_completion_reopens_it_and_removes_the_next_occurrence() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    assert!(done["completedAt"].is_string());
    assert_eq!(done["repeatConfig"], Value::Null);
    let next = &done["nextOccurrence"];
    assert_eq!(next["dueDate"], json!("2026-03-09"));
    assert_eq!(rig.all().len(), 2);

    let undone = rig.cli(&["tasks", "undo-done", id(&task), "--next", id(next)]);
    let after = rig.get(id(&task));
    assert_eq!(undone, after);
    assert_eq!(after, as_before(&task, &after));
    assert_eq!(
        after["repeatConfig"],
        serde_json::from_str::<Value>(WEEKLY).unwrap()
    );
    assert_eq!(rig.get(id(next)), Value::Null);
    assert_eq!(rig.all(), vec![after]);
}

#[test]
fn a_plain_task_takes_back_the_status_it_had() {
    let rig = setup();
    let task = rig.cli(&["tasks", "create", "Call back"]);
    let done = rig.cli(&["tasks", "done", id(&task)]);
    assert_eq!(done["nextOccurrence"], Value::Null);
    assert_ne!(done["statusId"], task["statusId"]);

    let status = task["statusId"].as_str().unwrap();
    let undone = rig.cli(&["tasks", "undo-done", id(&task), "--status", status]);
    assert_eq!(undone, as_before(&task, &undone));
    assert_eq!(rig.all(), vec![undone]);
}

#[test]
fn without_a_status_the_task_reopens_in_the_default_open_status() {
    let rig = setup();
    let task = rig.cli(&["tasks", "create", "Call back"]);
    rig.cli(&["tasks", "done", id(&task)]);
    let undone = rig.cli(&["tasks", "undo-done", id(&task)]);
    let reopened = {
        let other = rig.cli(&["tasks", "create", "Other"]);
        rig.cli(&["tasks", "done", id(&other)]);
        rig.cli(&["tasks", "reopen", id(&other)])
    };
    assert_eq!(undone["completedAt"], Value::Null);
    assert_eq!(undone["statusId"], reopened["statusId"]);
}

#[test]
fn an_edited_next_occurrence_refuses_the_undo() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    let next = id(&done["nextOccurrence"]).to_owned();
    rig.cli(&["tasks", "update", &next, "--title", "Water the ferns"]);
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--next", &next]);
    assert_eq!(
        error,
        format!(
            "refused: task {next} was edited, completed or given subtasks since the roll, so undoing would lose that work\n"
        )
    );
    assert_eq!(rig.all(), before);
}

#[test]
fn a_completed_next_occurrence_refuses_the_undo() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    let next = id(&done["nextOccurrence"]).to_owned();
    rig.cli(&["tasks", "done", &next]);
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--next", &next]);
    assert!(error.contains("was edited, completed"), "{error}");
    assert_eq!(rig.all(), before);
}

#[test]
fn a_task_that_is_not_completed_refuses_the_undo() {
    let rig = setup();
    let task = rig.cli(&["tasks", "create", "Call back"]);
    let error = rig.refused(&["tasks", "undo-done", id(&task)]);
    assert_eq!(
        error,
        format!("refused: task {} is not completed\n", id(&task))
    );
    assert_eq!(rig.get(id(&task)), task);
}

/// `--next` must name the occurrence this task's roll created: any other task is refused, so a
/// wrong id never deletes it.
#[test]
fn a_next_that_is_not_the_roll_refuses_the_undo() {
    let rig = setup();
    let task = rig.weekly();
    rig.cli(&["tasks", "done", id(&task)]);
    let other = rig.cli(&["tasks", "create", "Unrelated"]);
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--next", id(&other)]);
    assert_eq!(
        error,
        format!(
            "refused: task {} is not the occurrence completing {} created\n",
            id(&other),
            id(&task)
        )
    );
    assert_eq!(rig.all(), before);
}

#[test]
fn stdin_json_carries_the_next_occurrence() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    let next = id(&done["nextOccurrence"]).to_owned();
    let input = json!({ "positionals": [id(&task)], "flags": { "next": next } });
    let out = rig.run(&["--stdin-json", "tasks", "undo-done"], &input.to_string());
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let undone: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(undone, as_before(&task, &undone));
    assert_eq!(rig.get(&next), Value::Null);
}
