//! The note tools of `memrynote-cli` (#3552 OWNER-35-NOTES-A) where they differ from the
//! TypeScript CLI on purpose (`tests/golden/deliberate-differences.json`), and the bounds of the
//! large-file reads, through the real binary.

use std::path::PathBuf;
use std::process::Command;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use serde_json::Value;

const NO_DEVICE: &str = "Open MemryNote once, then run this command again.";

struct Rig {
    _dir: tempfile::TempDir,
    app: PathBuf,
    vault: PathBuf,
}

/// A vault and an app data folder; `device` leaves `device-id.pub` there as the app does.
fn rig(device: bool) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    let (app, vault) = (dir.path().join("app"), dir.path().join("vault"));
    std::fs::create_dir_all(&app).unwrap();
    std::fs::create_dir_all(&vault).unwrap();
    if device {
        let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
        let line = format!("{}\n", STANDARD.encode(public));
        std::fs::write(app.join(DEVICE_PUBLIC_FILE), line).unwrap();
    }
    Rig {
        _dir: dir,
        app,
        vault,
    }
}

/// The binary on the rig's vault: the exit code, stdout and stderr.
fn run(rig: &Rig, args: &[&str]) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(&rig.vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", &rig.app)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            rig.app.join("no-electron-profile"),
        )
        .output()
        .expect("run memrynote-cli");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn json(rig: &Rig, args: &[&str]) -> Value {
    let (code, stdout, stderr) = run(rig, args);
    assert_eq!(code, 0, "{args:?} failed: {stderr}");
    serde_json::from_str(&stdout).expect("JSON output")
}

fn create(rig: &Rig, title: &str, content: &str) -> String {
    let note = json(rig, &["notes", "create", title, "--content", content]);
    note["id"].as_str().unwrap().to_owned()
}

fn keys(value: &Value) -> Vec<&str> {
    value["positions"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect()
}

/// A link names the note the app resolves it to: another case of the title reaches it, both as
/// an outgoing link and as a backlink. The TypeScript matched exact titles only.
#[test]
fn links_resolve_names_as_the_app_does() {
    let rig = rig(true);
    let beta = create(&rig, "Beta", "beta body");
    let alpha = create(&rig, "Alpha", "see [[beta]]");
    let links = json(&rig, &["notes", "links", &alpha]);
    assert_eq!(links["outgoing"][0]["noteId"], beta.as_str());
    assert_eq!(links["outgoing"][0]["path"], "Beta.md");
    let back = json(&rig, &["notes", "links", &beta]);
    assert_eq!(back["backlinks"][0]["id"], alpha.as_str());
}

/// `positions` lists the slots by path, and one folder's by slot. The TypeScript listed rows in
/// the order they were first written.
#[test]
fn positions_list_by_path_and_a_folder_by_slot() {
    let rig = rig(true);
    create(&rig, "A", "a");
    create(&rig, "B", "b");
    json(&rig, &["notes", "reorder", "B.md", "A.md"]);
    json(&rig, &["notes", "reorder", "A.md", "B.md"]);
    json(&rig, &["notes", "reorder", "--folder", ".", "B.md", "A.md"]);
    assert_eq!(keys(&json(&rig, &["notes", "positions"])), ["A.md", "B.md"]);
    let folder = json(&rig, &["notes", "positions", "--folder", "."]);
    assert_eq!(keys(&folder), ["B.md", "A.md"]);
}

/// The app's apply reads its built-in templates too; the TypeScript CLI refused them, and said
/// so in its not-found message.
#[test]
fn apply_template_applies_a_built_in_template() {
    let rig = rig(true);
    let id = create(&rig, "Standup", "old body");
    let note = json(
        &rig,
        &[
            "notes",
            "apply-template",
            &id,
            "daily-standup",
            "--body-only",
        ],
    );
    let content = note["content"].as_str().unwrap();
    assert!(
        !content.contains("old body") && !content.is_empty(),
        "{content}"
    );
    let (code, _, stderr) = run(&rig, &["notes", "apply-template", &id, "nope"]);
    assert_eq!((code, stderr.trim()), (1, "Template not found: nope"));
}

/// Reading aliases needs no device; editing them is a write, refused without `device-id.pub`
/// before anything changes.
#[test]
fn an_alias_edit_is_a_write_and_a_read_is_not() {
    let rig = rig(true);
    let id = create(&rig, "Named", "body");
    std::fs::remove_file(rig.app.join(DEVICE_PUBLIC_FILE)).unwrap();
    assert_eq!(
        json(&rig, &["notes", "aliases", &id]),
        serde_json::json!({ "aliases": [] })
    );
    let (code, _, stderr) = run(&rig, &["notes", "aliases", &id, "--add", "Other"]);
    assert_eq!((code, stderr.trim()), (1, NO_DEVICE));
}

/// A line longer than the viewer's 64 KB comes back cut and listed; grep lists the first 2000
/// hits and counts the rest.
#[test]
fn large_file_reads_bound_their_output() {
    let rig = rig(true);
    let long = "a".repeat(70_000);
    let hits = "x ".repeat(2001);
    std::fs::write(rig.vault.join("big.log"), format!("{long}\n{hits}\n")).unwrap();
    let lines = json(&rig, &["notes", "read-lines", "big.log"]);
    assert_eq!(lines["truncated"], serde_json::json!([0]));
    assert_eq!(lines["lines"][0].as_str().unwrap().len(), 64 * 1024);
    assert_eq!(lines["lines"][1].as_str().unwrap().len(), hits.len());
    let found = json(&rig, &["notes", "grep", "big.log", "X"]);
    assert_eq!(found["hits"].as_array().unwrap().len(), 2000);
    assert_eq!(found["total"], 2001);
    assert_eq!(found["limited"], true);
}

/// A line over 32 MiB fails the read instead of filling memory; one byte less is read, and a
/// line after the ones `read-lines` returns is never read.
#[test]
fn a_line_over_the_byte_bound_fails_the_read() {
    const MAX: usize = 32 * 1024 * 1024;
    let rig = rig(true);
    let mut text = vec![b'a'; MAX];
    text.push(b'\n');
    std::fs::write(rig.vault.join("fits.log"), &text).unwrap();
    let found = json(&rig, &["notes", "grep", "fits.log", "aa"]);
    assert_eq!(found["total"], MAX / 2);
    text.insert(0, b'a');
    std::fs::write(rig.vault.join("over.log"), &text).unwrap();
    let (code, _, stderr) = run(&rig, &["notes", "grep", "over.log", "a"]);
    assert_eq!(code, 1);
    assert_eq!(
        stderr.trim(),
        format!("Line 0 is longer than {MAX} bytes, which the command line does not read.")
    );
    // Lines past the ones asked for are not read: only whether one follows.
    let mut after = b"first\n".to_vec();
    after.extend_from_slice(&text);
    std::fs::write(rig.vault.join("after.log"), &after).unwrap();
    let lines = json(&rig, &["notes", "read-lines", "after.log", "--count", "1"]);
    assert_eq!(lines["lines"], serde_json::json!(["first"]));
    assert_eq!(lines["endOfFile"], false);
}

/// A vault file is opened as the app opens one: a link that stays in the vault is followed, one
/// that leads out of it is refused. The TypeScript refused every link.
#[cfg(unix)]
#[test]
fn a_link_out_of_the_vault_is_refused_and_one_inside_is_followed() {
    let rig = rig(true);
    let outside = rig.vault.parent().unwrap().join("outside.log");
    std::fs::write(&outside, "secret\n").unwrap();
    std::os::unix::fs::symlink(&outside, rig.vault.join("out.log")).unwrap();
    std::fs::write(rig.vault.join("in.log"), "inside\n").unwrap();
    std::os::unix::fs::symlink(rig.vault.join("in.log"), rig.vault.join("link.log")).unwrap();
    let (code, stdout, stderr) = run(&rig, &["notes", "read-lines", "out.log"]);
    assert_eq!(code, 1, "{stdout}");
    assert_eq!(
        stderr.trim(),
        "Refusing to read lines: \"out.log\" is the vault itself or outside it."
    );
    let lines = json(&rig, &["notes", "read-lines", "link.log"]);
    assert_eq!(lines["lines"], serde_json::json!(["inside"]));
}
