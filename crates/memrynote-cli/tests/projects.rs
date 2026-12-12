//! The `projects` commands of `memrynote-cli` (#3552) on the app's project owner: the real
//! binary, with the app closed, under the device `device-id.pub` names. A rename or a delete
//! reaches the linked notes' files as the app's does, and the app's rules hold where the
//! TypeScript CLI wrote what the app refuses (`deliberate-differences.json`, the `projects`
//! entries).

use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

struct Rig {
    _tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

impl Rig {
    fn new() -> Self {
        let tmp = tempfile::tempdir().unwrap();
        let app_data = tmp.path().join("appdata");
        std::fs::create_dir_all(&app_data).unwrap();
        std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
        let vault = tmp.path().join("vault");
        Self {
            _tmp: tmp,
            app_data,
            vault,
        }
    }

    fn command(&self, args: &[&str]) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"));
        command
            .arg("--vault")
            .arg(&self.vault)
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", &self.app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.app_data.join("no-electron-profile"),
            )
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        command
    }

    fn run(&self, args: &[&str]) -> Output {
        self.command(args).output().expect("run memrynote-cli")
    }

    fn ok(&self, args: &[&str]) -> Value {
        let out = self.run(args);
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }

    /// The command's exit 1 and its stderr line.
    fn refused(&self, args: &[&str]) -> String {
        let out = self.run(args);
        assert_eq!(out.status.code(), Some(1), "{args:?} did not fail");
        assert!(out.stdout.is_empty(), "{args:?} printed output");
        String::from_utf8(out.stderr).unwrap().trim_end().to_owned()
    }

    fn note_file(&self, id: &str) -> String {
        let note = self.ok(&["notes", "get", id]);
        let path = note["path"].as_str().unwrap();
        std::fs::read_to_string(Path::new(&self.vault).join(path)).unwrap()
    }
}

/// The TypeScript CLI renamed and deleted the project row alone, so a note whose `project`
/// property named it kept the old name. The app's rename writes the new name into each linked
/// note's file, and a delete takes it out.
#[test]
fn a_rename_and_a_delete_reach_the_linked_notes_files() {
    let rig = Rig::new();
    let project = rig.ok(&["projects", "create", "Garden"]);
    let id = project["id"].as_str().unwrap();
    let note = rig.ok(&["notes", "create", "Plan"]);
    let note_id = note["id"].as_str().unwrap();
    // The property writer links the note to the project its `project` names.
    rig.ok(&[
        "notes",
        "update",
        note_id,
        "--properties",
        r#"{"project":"Garden"}"#,
    ]);
    assert!(rig.note_file(note_id).contains("Garden"));

    let renamed = rig.ok(&["projects", "update", id, "--name", "Orchard"]);

    assert_eq!(renamed["name"], "Orchard");
    let file = rig.note_file(note_id);
    assert!(
        file.contains("Orchard") && !file.contains("Garden"),
        "{file}"
    );

    rig.ok(&["projects", "delete", id, "--yes"]);

    let file = rig.note_file(note_id);
    assert!(!file.contains("Orchard"), "{file}");
}

/// A project `Garden` and a note in the folder `sub` whose `project` property links it; answers
/// the project's and the note's ids.
#[cfg(unix)]
fn garden_with_a_note_in_sub(rig: &Rig) -> (String, String) {
    let project = rig.ok(&["projects", "create", "Garden"]);
    let note = rig.ok(&["notes", "create", "Plan", "--folder", "sub"]);
    let note_id = note["id"].as_str().unwrap().to_owned();
    rig.ok(&[
        "notes",
        "update",
        &note_id,
        "--properties",
        r#"{"project":"Garden"}"#,
    ]);
    (project["id"].as_str().unwrap().to_owned(), note_id)
}

/// Whether the folder takes new files: a read-only folder refuses the note file's write.
#[cfg(unix)]
fn set_writable(dir: &Path, writable: bool) {
    use std::os::unix::fs::PermissionsExt;
    let mode = if writable { 0o755 } else { 0o555 };
    std::fs::set_permissions(dir, std::fs::Permissions::from_mode(mode)).unwrap();
}

/// A note whose file refuses every try of a rename: the command used to exit 0 with its later
/// tries on a thread the exit killed, and the note named a project that no longer existed, with
/// nothing to repair it. Now every try runs before the command answers, and the command fails
/// naming the note and what to change, with the rename itself landed.
#[cfg(unix)]
#[test]
fn a_rename_a_note_file_refuses_fails_naming_the_note() {
    let rig = Rig::new();
    let (id, note_id) = garden_with_a_note_in_sub(&rig);
    set_writable(&rig.vault.join("sub"), false);

    let refused = rig.refused(&["projects", "update", &id, "--name", "Orchard"]);

    set_writable(&rig.vault.join("sub"), true);
    assert_eq!(
        refused,
        format!(
            "The project was renamed, but these notes could not be written and still name \"Garden\": {note_id}. Open MemryNote and change their project from \"Garden\" to \"Orchard\"."
        )
    );
    assert_eq!(rig.ok(&["projects", "get", &id])["name"], "Orchard");
}

/// A note whose file refuses the first try of a rename and takes a later one: the command
/// waits for the later tries, so the file has the new name when it answers.
#[cfg(unix)]
#[test]
fn a_rename_waits_for_the_later_tries_of_a_note() {
    let rig = Rig::new();
    let (id, note_id) = garden_with_a_note_in_sub(&rig);
    let sub = rig.vault.join("sub");
    set_writable(&sub, false);
    let db = rig.vault.join(".memry/core/data.db");
    let mut child = rig
        .command(&["projects", "update", &id, "--name", "Orchard"])
        .spawn()
        .unwrap();

    // The first try runs as soon as the rename commits, and the later ones a debounce (500 ms)
    // apart: the folder takes files again after the second try and before the last, so only a
    // command that runs every try finds it writable. Any sooner, and a command that left its
    // tries to a thread could still win, since the vault's close after the answer can outlast
    // a debounce.
    let renamed = || -> Option<String> {
        let db =
            rusqlite::Connection::open_with_flags(&db, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
                .ok()?;
        db.query_row("SELECT name FROM projects WHERE id = ?1", [&id], |row| {
            row.get(0)
        })
        .ok()
    };
    while renamed().as_deref() != Some("Orchard") {
        assert!(child.try_wait().unwrap().is_none(), "the CLI ended first");
        std::thread::sleep(std::time::Duration::from_millis(2));
    }
    std::thread::sleep(std::time::Duration::from_millis(750));
    set_writable(&sub, true);
    let out = child.wait_with_output().unwrap();

    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let file = rig.note_file(&note_id);
    assert!(
        file.contains("Orchard") && !file.contains("Garden"),
        "{file}"
    );
}

/// A vault the app never opened gets the Inbox the app's open seeds, with its `📥` icon; the
/// TypeScript CLI's own seed wrote the icon `inbox`.
#[test]
fn a_vault_the_app_never_opened_gets_the_apps_inbox() {
    let rig = Rig::new();

    let list = rig.ok(&["projects", "list"]);

    assert_eq!(list.as_array().unwrap().len(), 1, "{list}");
    assert_eq!(list[0]["id"], "inbox");
    assert_eq!(list[0]["icon"], "📥");
    assert_eq!(list[0]["isInbox"], true);
}

/// The TypeScript CLI archived and deleted the Inbox; the app refuses both, and the Inbox
/// stays.
#[test]
fn the_inbox_is_neither_archived_nor_deleted() {
    let rig = Rig::new();

    assert_eq!(
        rig.refused(&["projects", "archive", "inbox"]),
        "Cannot archive the inbox project"
    );
    assert_eq!(
        rig.refused(&["projects", "delete", "inbox", "--yes"]),
        "Cannot delete the inbox project"
    );
    let inbox = rig.ok(&["projects", "get", "inbox"]);
    assert_eq!(inbox["archivedAt"], Value::Null);
}

/// The TypeScript CLI wrote a colour that is not `#rrggbb` and a status with no name, and
/// crashed with `FOREIGN KEY constraint failed` on a status for a missing project. The app
/// refuses each and writes nothing.
#[test]
fn values_the_app_refuses_fail_the_command_and_write_nothing() {
    let rig = Rig::new();
    let project = rig.ok(&["projects", "create", "Alpha"]);
    let id = project["id"].as_str().unwrap();

    assert_eq!(
        rig.refused(&["projects", "create", "Red", "--color", "red"]),
        "refused: `red` is not a #rrggbb colour"
    );
    assert_eq!(
        rig.refused(&["projects", "status-create", id, "C", "--color", "blue"]),
        "refused: `blue` is not a #rrggbb colour"
    );
    assert!(
        rig.refused(&["projects", "status-create", id])
            .starts_with("refused: ")
    );
    assert_eq!(
        rig.refused(&["projects", "status-create", "missing", "X"]),
        "Project not found: missing"
    );
    let names: Vec<Value> = rig
        .ok(&["projects", "list"])
        .as_array()
        .unwrap()
        .iter()
        .map(|p| p["name"].clone())
        .collect();
    assert_eq!(names, [json!("Inbox"), json!("Alpha")]);
    assert_eq!(
        rig.ok(&["projects", "statuses", id])
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

/// The TypeScript CLI crashed with `No values to set` on a status update that sets nothing; the
/// app's update writes nothing and prints the status as it is.
#[test]
fn a_status_update_that_sets_nothing_prints_the_status() {
    let rig = Rig::new();
    let project = rig.ok(&["projects", "create", "Alpha"]);
    let statuses = rig.ok(&["projects", "statuses", project["id"].as_str().unwrap()]);
    let first = &statuses[0];

    let updated = rig.ok(&["projects", "status-update", first["id"].as_str().unwrap()]);

    assert_eq!(&updated, first);
}

/// The TypeScript CLI stored `1.5` as a position; the app keeps whole positions, so the command
/// fails before it writes.
#[test]
fn a_position_that_is_not_whole_fails_the_command() {
    let rig = Rig::new();
    let project = rig.ok(&["projects", "create", "Alpha"]);
    let id = project["id"].as_str().unwrap();
    let status = rig.ok(&["projects", "statuses", id])[1]["id"].clone();
    let status = status.as_str().unwrap();

    assert_eq!(
        rig.refused(&["projects", "reorder", id, "--position", "1.5"]),
        "Position must be a whole number: 1.5"
    );
    assert_eq!(
        rig.refused(&["projects", "status-update", status, "--position", "2.5"]),
        "Position must be a whole number: 2.5"
    );
    assert_eq!(rig.ok(&["projects", "get", id])["position"], 1);
    assert_eq!(rig.ok(&["projects", "statuses", id])[1]["position"], 1);
}

/// The project owner ticks clocks under the app's device, so even a read opens the vault the way
/// a write does: without `device-id.pub` it stops, as the other domain commands do, and creates
/// nothing.
#[test]
fn a_project_read_without_device_id_pub_creates_nothing() {
    let rig = Rig::new();
    std::fs::remove_file(rig.app_data.join("device-id.pub")).unwrap();

    assert_eq!(
        rig.refused(&["projects", "list"]),
        "Open MemryNote once, then run this command again."
    );
    assert!(!rig.vault.exists());
}
