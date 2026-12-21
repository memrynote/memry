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
        self.cli_in(args, "")
    }

    fn cli_in(&self, args: &[&str], stdin: &str) -> Value {
        let out = self.run(args, stdin);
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
        self.repeating(WEEKLY)
    }

    fn repeating(&self, config: &str) -> Value {
        self.cli(&[
            "tasks",
            "create",
            "Water plants",
            "--due",
            "2026-03-02",
            "--repeat",
            config,
        ])
    }

    /// `tasks undo-done` with the `undo` that `tasks done` printed, verbatim, as Raycast runs it.
    fn undo(&self, done: &Value) -> Output {
        self.run(
            &["--stdin-json", "tasks", "undo-done"],
            &done["undo"].to_string(),
        )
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
    assert_eq!(
        done["undo"],
        json!({ "positionals": [id(&task)], "flags": { "status": task["statusId"] } })
    );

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
fn the_printed_undo_reverts_the_roll_through_stdin_json() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    let next = id(&done["nextOccurrence"]).to_owned();
    assert_eq!(
        done["undo"],
        json!({
            "positionals": [id(&task)],
            "flags": { "status": task["statusId"], "repeat": WEEKLY, "next": next },
        })
    );
    let out = rig.undo(&done);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let undone: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(undone, as_before(&task, &undone));
    assert_eq!(rig.all(), vec![undone]);
}

/// The last occurrence of a series creates no next one, and the series it cleared still comes
/// back: by count, and past the end date.
#[test]
fn the_end_of_a_series_comes_back() {
    for config in [
        r#"{"frequency":"weekly","interval":1,"endType":"count","endCount":3,"completedCount":2,"createdAt":"2026-01-01T00:00:00.000Z"}"#,
        r#"{"frequency":"weekly","interval":1,"endType":"date","endDate":"2026-03-05","completedCount":0,"createdAt":"2026-01-01T00:00:00.000Z"}"#,
    ] {
        let rig = setup();
        let task = rig.repeating(config);
        let done = rig.cli(&["tasks", "done", id(&task)]);
        assert_eq!(done["nextOccurrence"], Value::Null, "{config}");
        assert_eq!(done["repeatConfig"], Value::Null);
        let out = rig.undo(&done);
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let undone = rig.get(id(&task));
        assert_eq!(undone, as_before(&task, &undone), "{config}");
        assert_eq!(rig.all(), vec![undone]);
    }
}

/// T rolls to N1, N1 rolls to N2: N2 is N1's roll, not T's.
#[test]
fn the_roll_of_a_later_occurrence_is_refused() {
    let rig = setup();
    let task = rig.weekly();
    let first = rig.cli(&["tasks", "done", id(&task)]);
    let n1 = id(&first["nextOccurrence"]).to_owned();
    let second = rig.cli(&["tasks", "done", &n1]);
    let n2 = id(&second["nextOccurrence"]).to_owned();
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--next", &n2]);
    assert_eq!(
        error,
        format!(
            "refused: task {n2} is not the occurrence completing {} created\n",
            id(&task)
        )
    );
    assert_eq!(rig.all(), before);
}

/// A task the user made that looks like the roll (same title, series and next due date) is theirs.
#[test]
fn a_look_alike_user_task_is_refused() {
    let rig = setup();
    let task = rig.weekly();
    rig.cli(&["tasks", "done", id(&task)]);
    let rolled = WEEKLY.replace(r#""completedCount":2"#, r#""completedCount":3"#);
    let user = rig.cli(&[
        "tasks",
        "create",
        "Water plants",
        "--due",
        "2026-03-09",
        "--repeat",
        &rolled,
    ]);
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--next", id(&user)]);
    assert!(
        error.contains("is not the occurrence completing"),
        "{error}"
    );
    assert_eq!(rig.all(), before);
}

#[test]
fn a_reminder_on_the_next_occurrence_refuses_the_undo() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    let next = id(&done["nextOccurrence"]).to_owned();
    rig.cli(&[
        "reminders",
        "create",
        "task",
        &next,
        "--at",
        "2099-01-01T09:00:00.000Z",
    ]);
    let before = rig.all();

    let out = rig.undo(&done);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        format!(
            "refused: task {next} has a reminder, bookmark or project link since the roll, so undoing would lose it\n"
        )
    );
    assert_eq!(rig.all(), before);
}

#[test]
fn the_task_itself_is_not_its_next_occurrence() {
    let rig = setup();
    let task = rig.weekly();
    rig.cli(&["tasks", "done", id(&task)]);
    let error = rig.refused(&["tasks", "undo-done", id(&task), "--next", id(&task)]);
    assert!(
        error.contains("is not the occurrence completing"),
        "{error}"
    );
}

#[test]
fn an_empty_status_names_the_flag() {
    let rig = setup();
    let task = rig.cli(&["tasks", "create", "Call back"]);
    rig.cli(&["tasks", "done", id(&task)]);
    let error = rig.refused(&["tasks", "undo-done", id(&task), "--status", ""]);
    assert_eq!(error, "Pass a status id to --status\n");
}

/// The series an undo restores holds to the bounds `tasks update --repeat` does.
#[test]
fn a_repeat_config_update_would_refuse_is_refused() {
    let rig = setup();
    let task = rig.cli(&["tasks", "create", "Call back"]);
    let bogus = r#"{"frequency":"bogus","interval":-5}"#;
    let update = rig.refused(&["tasks", "update", id(&task), "--repeat", bogus]);
    rig.cli(&["tasks", "done", id(&task)]);
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--repeat", bogus]);
    assert_eq!(
        error,
        "refused: repeatConfig does not match RepeatConfigSchema\n"
    );
    assert_eq!(error, update);
    assert_eq!(rig.all(), before);
}

/// `--repeat` without `--next` while the roll's occurrence is live would leave two series.
#[test]
fn a_series_without_its_next_occurrence_is_refused_while_the_roll_lives() {
    let rig = setup();
    let task = rig.weekly();
    let done = rig.cli(&["tasks", "done", id(&task)]);
    let before = rig.all();

    let error = rig.refused(&["tasks", "undo-done", id(&task), "--repeat", WEEKLY]);
    assert_eq!(
        error,
        format!(
            "refused: the occurrence completing {} created still exists: pass the `undo` that `tasks done` printed, unchanged, so it is removed with the series restored\n",
            id(&task)
        )
    );
    assert_eq!(rig.all(), before);
    assert!(rig.undo(&done).status.success());
}
