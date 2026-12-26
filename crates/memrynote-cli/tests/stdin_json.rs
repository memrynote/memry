//! `--stdin-json` through the real `memrynote-cli` binary and a real pipe (#4862): the user text a
//! launcher passes on stdin reaches the vault whole and verbatim, more than the cap is refused,
//! and a command line without the flag never reads stdin.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Child, Command, Output, Stdio};
use std::time::{Duration, Instant};

use memrynote_cli::parse::STDIN_JSON_MAX_BYTES;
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
    fn spawn(&self, args: &[&str]) -> Child {
        Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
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
            .expect("run memrynote-cli")
    }

    /// The binary with `input` written to its stdin pipe from another thread, then the pipe
    /// closed. The writer ignores a broken pipe: a refused input is not read to its end.
    fn run(&self, args: &[&str], input: Vec<u8>) -> Output {
        let mut child = self.spawn(args);
        let mut stdin = child.stdin.take().unwrap();
        let writer = std::thread::spawn(move || {
            let _ = stdin.write_all(&input);
        });
        let out = child.wait_with_output().unwrap();
        writer.join().unwrap();
        out
    }

    fn cli(&self, args: &[&str], input: &Value) -> Value {
        let out = self.run(args, input.to_string().into_bytes());
        assert!(
            out.status.success(),
            "{args:?} failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        serde_json::from_slice(&out.stdout).expect("JSON output")
    }
}

#[test]
fn a_one_megabyte_body_reaches_the_note_whole() {
    let rig = setup();
    let line = "--yes true \"quoted\" é\\n\n";
    let body = line.repeat(1024 * 1024 / line.len() + 1);
    assert!(body.len() > 1024 * 1024);
    let created = rig.cli(
        &["--stdin-json", "notes", "create"],
        &json!({ "positionals": ["--Big note"], "flags": { "content": body } }),
    );
    assert_eq!(created["title"], "--Big note");
    let id = created["id"].as_str().unwrap();
    let got = rig.cli(&["notes", "get", id], &json!({}));
    assert_eq!(got["content"].as_str().unwrap(), body);
}

#[test]
fn a_capture_that_looks_like_a_flag_round_trips_through_inbox_list() {
    let rig = setup();
    let text = "--json is a flag";
    let captured = rig.cli(
        &["--stdin-json", "inbox", "capture"],
        &json!({ "positionals": [text] }),
    );
    assert_eq!(
        (&captured["title"], &captured["content"]),
        (&json!(text), &json!(text))
    );
    let listed = rig.cli(&["inbox", "list"], &json!({}));
    let items = listed["items"].as_array().unwrap();
    assert_eq!(items.len(), 1, "{listed}");
    assert_eq!(items[0]["id"], captured["id"]);
    assert_eq!(
        (&items[0]["title"], &items[0]["content"]),
        (&json!(text), &json!(text))
    );
}

#[test]
fn more_than_the_cap_through_a_pipe_is_refused_and_writes_nothing() {
    let rig = setup();
    // Blank bytes parse as an empty input once the cap is gone, so only the cap refuses them.
    let input = vec![b' '; usize::try_from(STDIN_JSON_MAX_BYTES).unwrap() + 1];
    let out = rig.run(&["--stdin-json", "inbox", "capture"], input);
    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        format!("Invalid --stdin-json input: more than {STDIN_JSON_MAX_BYTES} bytes\n")
    );
    assert!(out.stdout.is_empty());
    assert!(!rig.vault.exists(), "a refused input opens no vault");
}

/// Without the flag the binary exits while its stdin pipe is still open and holds text that is
/// not JSON: a read would block until the pipe closed.
#[test]
fn without_the_flag_stdin_is_never_read() {
    let rig = setup();
    rig.cli(&["inbox", "capture", "first"], &json!({}));
    let mut child = rig.spawn(&["inbox", "list"]);
    let mut stdin = child.stdin.take().unwrap();
    stdin.write_all(b"not JSON: no --stdin-json").unwrap();
    // A hang guard, not a timing assertion: the command finishes in well under a second.
    let deadline = Instant::now() + Duration::from_secs(60);
    while child.try_wait().unwrap().is_none() {
        if Instant::now() > deadline {
            child.kill().unwrap();
            panic!("the command waited for stdin");
        }
        std::thread::sleep(Duration::from_millis(20));
    }
    let out = child.wait_with_output().unwrap();
    drop(stdin);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    let listed: Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(listed["items"][0]["content"], "first");
}
