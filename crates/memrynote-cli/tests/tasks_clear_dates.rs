//! `tasks update` clears a task's dates with `null` (#7709), through the real `memrynote-cli`
//! binary on the command line and through `--stdin-json`: `--due`, `--due-time` and `--start`
//! read `null` as `--duration` does, the app's rules for what a clear takes with it hold, and
//! every other field stays as it was.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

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

    fn cli(&self, args: &[&str], stdin: &str) -> Value {
        let out = self.run(args, stdin);
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }

    /// A task due 2026-03-01 at 09:30 for 30 minutes, starting 2026-02-20, with the fields a
    /// clear must leave alone.
    fn dated_task(&self) -> Value {
        self.cli(
            &[
                "tasks",
                "create",
                "Call back",
                "--description",
                "About the lease",
                "--priority",
                "2",
                "--due",
                "2026-03-01",
                "--due-time",
                "09:30",
                "--duration",
                "30",
                "--start",
                "2026-02-20",
                "--tag",
                "home",
                "--field",
                "effort=3",
            ],
            "",
        )
    }

    fn get(&self, id: &str) -> Value {
        self.cli(&["tasks", "get", id], "")
    }
}

/// `before` with `cleared` set to `null` and `modifiedAt` taken from `after`: what `after` must
/// equal when the update cleared those fields and nothing else.
fn cleared(before: &Value, after: &Value, keys: &[&str]) -> Value {
    let mut want = before.clone();
    for key in keys {
        want[*key] = Value::Null;
    }
    want["modifiedAt"] = after["modifiedAt"].clone();
    want
}

fn id(task: &Value) -> &str {
    task["id"].as_str().unwrap()
}

#[test]
fn null_clears_the_due_time_then_the_due_date_on_the_command_line() {
    let rig = setup();
    let task = rig.dated_task();
    assert_eq!(
        (&task["dueDate"], &task["dueTime"], &task["durationMinutes"]),
        (&json!("2026-03-01"), &json!("09:30"), &json!(30))
    );

    // The app's rule: a cleared due time clears the duration with it.
    let updated = rig.cli(&["tasks", "update", id(&task), "--due-time", "null"], "");
    let got = rig.get(id(&task));
    assert_eq!(updated, got);
    assert_eq!(got, cleared(&task, &got, &["dueTime", "durationMinutes"]));

    let updated = rig.cli(&["tasks", "update", id(&task), "--due", "null"], "");
    let after = rig.get(id(&task));
    assert_eq!(updated, after);
    assert_eq!(after, cleared(&got, &after, &["dueDate"]));
}

/// The app's rule (`memry_core::domain::tasks::update`): a cleared due date leaves the due time
/// and its duration alone.
#[test]
fn clearing_the_due_date_keeps_the_due_time() {
    let rig = setup();
    let task = rig.dated_task();
    rig.cli(&["tasks", "update", id(&task), "--due", "null"], "");
    let after = rig.get(id(&task));
    assert_eq!(after, cleared(&task, &after, &["dueDate"]));
    assert_eq!(
        (&after["dueTime"], &after["durationMinutes"]),
        (&json!("09:30"), &json!(30))
    );
}

#[test]
fn null_clears_the_start_date() {
    let rig = setup();
    let task = rig.dated_task();
    rig.cli(&["tasks", "update", id(&task), "--start", "null"], "");
    let after = rig.get(id(&task));
    assert_eq!(after, cleared(&task, &after, &["startDate"]));
}

#[test]
fn stdin_json_flags_clear_every_date_in_one_update() {
    let rig = setup();
    let task = rig.dated_task();
    let input = json!({ "flags": { "due": "null", "due-time": "null", "start": "null" } });
    let updated = rig.cli(
        &["--stdin-json", "tasks", "update", id(&task)],
        &input.to_string(),
    );
    let after = rig.get(id(&task));
    assert_eq!(updated, after);
    assert_eq!(
        after,
        cleared(
            &task,
            &after,
            &["dueDate", "dueTime", "durationMinutes", "startDate"]
        )
    );
}

/// An empty value is a malformed date, not a clear: the app refuses it and the task stays.
#[test]
fn an_empty_due_date_is_still_refused() {
    let rig = setup();
    let task = rig.dated_task();
    let out = rig.run(&["tasks", "update", id(&task), "--due", ""], "");
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        "refused: dueDate must be a real calendar date in YYYY-MM-DD form\n"
    );
    assert!(out.stdout.is_empty());
    assert_eq!(rig.get(id(&task)), task);
}
