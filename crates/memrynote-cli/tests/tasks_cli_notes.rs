//! Task writes that reach a note the command line wrote (#7547): its row has no hash and its
//! document is empty, so its file is the whole note (`app_edit::file_is_whole_note`). The task
//! write is taken, the file keeps its body, and the app's next open fills the document from it.

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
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

/// `context::NOT_IN_STEP`.
const NOT_IN_STEP: &str = "MemryNote and this note's file are not in step yet. Open MemryNote, let it load the note, then run this command again.";

const BODY: &str = "hello\n\nSecond paragraph.";

/// The vault's app data folder with the `device-id.pub` of [`device_key::with_device_key`].
fn app_data(e: &vault_env::Env) -> PathBuf {
    let dir = e.vault.with_extension("appdata");
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    let public = format!("{}\n", STANDARD.encode(public));
    std::fs::write(dir.join(DEVICE_PUBLIC_FILE), public).unwrap();
    dir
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

fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    let out = run(app_data, vault, args);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "{args:?} failed: {stderr}");
    serde_json::from_slice(&out.stdout).expect("JSON output")
}

/// A note the command line made with `create`, then edited with each of `edits`: its id
/// and path.
fn cli_note(app: &Path, vault: &Path, create: &[&str], edits: &[&[&str]]) -> (String, String) {
    let note = cli(app, vault, &[&["notes", "create"], create].concat());
    let (id, path) = (note["id"].as_str().unwrap(), note["path"].as_str().unwrap());
    for edit in edits {
        cli(app, vault, &[&["notes", "update", id][..], edit].concat());
    }
    (id.to_owned(), path.to_owned())
}

/// Opens the app on the vault and waits for its walk: the note's document holds the file's body
/// and its row names the file, which the app leaves as it is.
fn app_takes(e: &mut vault_env::Env, id: &str, path: &str, file: &str) {
    e.open();
    e.after_reconcile();
    assert_eq!(e.read(path), file, "the app keeps the file");
    let body = e.body(id);
    assert!(
        body.contains("hello") && body.contains("Second paragraph."),
        "{body}"
    );
    let row = e.core().note_files().by_id(id).unwrap().unwrap();
    assert_eq!(row.content_hash, Some(content_hash(file)));
}

/// The issue's repro, and the same after `notes update --content` and `--append`: a task linked
/// to the note, or made from it, is taken, the note's file is left byte for byte (a task write
/// adds no line to an empty document), and the app's next open takes that file whole.
#[test]
fn a_note_the_command_line_wrote_takes_task_links() {
    let mut e = vault_env::env(identity);
    let app = app_data(&e);
    cli(&app, &e.vault, &["vault", "init"]);
    let notes = [
        cli_note(&app, &e.vault, &["Created", "--content", BODY], &[]),
        cli_note(&app, &e.vault, &["Updated"], &[&["--content", BODY]]),
        cli_note(
            &app,
            &e.vault,
            &["Appended", "--content", "hello"],
            &[&["--append", "Second paragraph."]],
        ),
    ];
    let mut files = Vec::new();
    for (id, path) in &notes {
        let file = e.read(path);
        assert!(
            file.contains("hello") && file.contains("Second paragraph."),
            "{file}"
        );
        cli(
            &app,
            &e.vault,
            &["tasks", "create", "Linked", "--link-note", id],
        );
        cli(
            &app,
            &e.vault,
            &["tasks", "create", "Made", "--source-note", id],
        );
        assert_eq!(e.read(path), file, "the task writes leave the file");
        files.push(file);
    }

    for ((id, path), file) in notes.iter().zip(&files) {
        app_takes(&mut e, id, path, file);
        e.close();
    }
}

/// A task write whose note has a header status: the status lands in the file's own text, and
/// the body stays byte for byte, where a write-out of the empty document would have emptied it.
#[test]
fn a_header_status_lands_in_the_command_lines_file_and_keeps_its_body() {
    let mut e = vault_env::env(identity);
    e.open();
    let store = device_key::with_device_key();
    let open = e.session.current().unwrap();
    PropertyDefinitions::open(&open, store)
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    drop(open);
    e.close();
    let app = app_data(&e);
    let properties = r#"{"Status":"To Do"}"#;
    let create = ["Plan", "--content", BODY, "--properties", properties];
    let (id, path) = cli_note(&app, &e.vault, &create, &[]);
    let task = cli(
        &app,
        &e.vault,
        &["tasks", "create", "T1", "--source-note", &id],
    );

    cli(
        &app,
        &e.vault,
        &["tasks", "complete", task["id"].as_str().unwrap()],
    );

    let file = e.read(&path);
    assert_eq!(file, format!("---\nStatus: Done\n---\n{BODY}\n"));
    app_takes(&mut e, &id, &path, &file);
    let record = e.core().note_files().listed_by_id(&id).unwrap().unwrap();
    assert_eq!(record.properties["Status"], "Done");
}

/// A row that names a file the document took keeps today's rule: a command-line edit of it the
/// app has not fed refuses the task write, and the file keeps the edit.
#[test]
fn a_hashed_note_edited_by_the_command_line_still_refuses_task_links() {
    let mut e = vault_env::env(identity);
    let app = app_data(&e);
    cli(&app, &e.vault, &["vault", "init"]);
    let (id, path) = cli_note(&app, &e.vault, &["Plan", "--content", BODY], &[]);
    let file = e.read(&path);
    app_takes(&mut e, &id, &path, &file);
    e.close();
    cli(
        &app,
        &e.vault,
        &["notes", "update", &id, "--content", "changed"],
    );
    let edited = e.read(&path);

    let out = run(
        &app,
        &e.vault,
        &["tasks", "create", "T1", "--link-note", &id],
    );

    assert_eq!(out.status.code(), Some(1));
    assert_eq!(
        String::from_utf8_lossy(&out.stderr),
        format!("Note {id}: {NOT_IN_STEP}\n")
    );
    assert_eq!(e.read(&path), edited);
}
