//! `journal append` and `notes update --append` through the real `memrynote-cli` binary (#7733):
//! the bytes each writes, pinned, now that the join runs in the write turn on the text that turn
//! reads. A new day, an existing day, an indented first line (#7728), an empty note, and a text
//! that starts with `--` through `--stdin-json`.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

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
    /// The binary with `--json`, `stdin` piped in (empty when `None`); its JSON answer.
    fn cli(&self, args: &[&str], stdin: Option<Value>) -> Value {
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
        let mut pipe = child.stdin.take().unwrap();
        if let Some(input) = stdin {
            pipe.write_all(input.to_string().as_bytes()).unwrap();
        }
        drop(pipe);
        let out = child.wait_with_output().unwrap();
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }

    fn file(&self, answer: &Value) -> String {
        let path = answer["path"].as_str().expect("path");
        std::fs::read_to_string(self.vault.join(path)).unwrap()
    }

    fn note(&self, title: &str, content: &str) -> String {
        let created = self.cli(&["notes", "create", title, "--content", content], None);
        created["id"].as_str().expect("id").to_owned()
    }
}

#[test]
fn a_journal_append_on_a_new_day_makes_the_day_with_the_text() {
    let rig = setup();

    let day = rig.cli(&["journal", "append", "2025-03-04", "  first  "], None);

    assert_eq!(day["content"], "first\n");
    assert_eq!(rig.file(&day), "---\ndate: '2025-03-04'\n---\nfirst\n");
}

#[test]
fn a_journal_append_on_an_existing_day_goes_after_its_text() {
    let rig = setup();
    rig.cli(
        &["journal", "write", "2025-03-04", "one\n\n  two  \n\n"],
        None,
    );

    let day = rig.cli(&["journal", "append", "2025-03-04", "three  "], None);

    assert_eq!(day["content"], "one\n\n  two\n\nthree\n");
    assert_eq!(
        rig.file(&day),
        "---\ndate: '2025-03-04'\n---\none\n\n  two\n\nthree\n"
    );
}

#[test]
fn a_notes_append_keeps_an_indented_first_line() {
    let rig = setup();
    let id = rig.note("Code", "    code block line\n");

    let note = rig.cli(&["notes", "update", &id, "--append", "x  "], None);

    assert_eq!(note["content"], "    code block line\n\nx\n");
    assert_eq!(rig.file(&note), "    code block line\n\nx\n");
}

#[test]
fn a_notes_append_to_an_empty_note_is_the_text_alone() {
    let rig = setup();
    let id = rig.note("Empty", "");

    let note = rig.cli(&["notes", "update", &id, "--append", "    y\n\n"], None);

    assert_eq!(note["content"], "    y");
    assert_eq!(rig.file(&note), "    y");
}

#[test]
fn a_text_that_starts_with_dashes_appends_through_stdin_json() {
    let rig = setup();
    let text = "--yes -- not a flag";
    rig.cli(&["journal", "write", "2025-03-04", "kept"], None);
    let id = rig.note("Dashes", "kept");

    let day = rig.cli(
        &["--stdin-json", "journal", "append"],
        Some(json!({ "positionals": ["2025-03-04", text] })),
    );
    let note = rig.cli(
        &["--stdin-json", "notes", "update"],
        Some(json!({ "positionals": [id], "flags": { "append": text } })),
    );

    assert_eq!(day["content"], format!("kept\n\n{text}\n"));
    assert_eq!(
        rig.file(&day),
        format!("---\ndate: '2025-03-04'\n---\nkept\n\n{text}\n")
    );
    assert_eq!(note["content"], format!("kept\n\n{text}\n"));
    assert_eq!(rig.file(&note), format!("kept\n\n{text}\n"));
}
