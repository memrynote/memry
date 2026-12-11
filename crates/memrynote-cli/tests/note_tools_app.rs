//! The note tools that write (`notes apply-template`, `aliases`, `link-mention`) on notes the app
//! made and fed, through the real binary: beside the running app, and with the app closed and
//! opened after. The app keeps each write, and the body an apply replaces stays as a version. A
//! second write before the app took the first is refused with a reason and changes nothing.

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
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use vault_env::{Env, WAIT};

/// `context::NOT_TAKEN`.
const NOT_TAKEN: &str = "MemryNote has not taken an earlier change to this note yet. Open MemryNote and let it load the note, then run this command again.";

/// The first line of the built-in `morning-pages` template's body.
const TEMPLATE_LINE: &str = "Write freely for the next few minutes.";

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

fn remove(path: &Path) -> Result<(), String> {
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

/// The app's data folder, with `device-id.pub` for [`device_key::with_device_key`]'s key.
fn app_data(e: &Env) -> std::path::PathBuf {
    let dir = e.vault.with_extension("appdata");
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    let line = format!("{}\n", STANDARD.encode(public));
    std::fs::write(dir.join(DEVICE_PUBLIC_FILE), line).unwrap();
    dir
}

/// The binary on the vault: the exit code, stdout and stderr.
fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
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
        .expect("run memrynote-cli");
    (
        out.status.code().unwrap_or(-1),
        String::from_utf8_lossy(&out.stdout).into_owned(),
        String::from_utf8_lossy(&out.stderr).into_owned(),
    )
}

fn ok(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let (code, stdout, stderr) = cli(app_data, vault, args);
    assert_eq!(code, 0, "{args:?}: {stderr}");
    stdout
}

/// The three notes the app makes and feeds: an apply target, an alias target, and a source
/// that mentions the first twice.
struct Notes {
    target: String,
    named: String,
    source: String,
}

fn app_notes(e: &mut Env) -> Notes {
    e.open();
    e.after_reconcile();
    let open = e.session.current().unwrap();
    let notes = NotesService::with_trash(e.tier.clone(), device_key::with_device_key(), remove);
    let make = |title: &str, content: &str| {
        let note = NewNoteFile {
            title: title.into(),
            content: content.into(),
            ..NewNoteFile::default()
        };
        notes.create(&open, note).unwrap().id
    };
    Notes {
        target: make("Target", "old body\n"),
        named: make("Named", "named body\n"),
        source: make("Source", "Target first, then Target again.\n"),
    }
}

/// The three writes, each once.
fn write_all(app_data: &Path, e: &Env, notes: &Notes) {
    let vault = &e.vault;
    let applied = ok(
        app_data,
        vault,
        &[
            "notes",
            "apply-template",
            &notes.target,
            "morning-pages",
            "--body-only",
        ],
    );
    assert!(applied.contains(TEMPLATE_LINE), "{applied}");
    ok(
        app_data,
        vault,
        &["notes", "aliases", &notes.named, "--add", "Other"],
    );
    let linked = ok(
        app_data,
        vault,
        &["notes", "link-mention", &notes.source, &notes.target],
    );
    assert_eq!(linked.trim(), r#"{"linked":true}"#);
}

/// What the app holds of each write: the template body with the old one as a version, the
/// alias in the file and the record, the link in the source.
fn kept(e: &Env, notes: &Notes) -> bool {
    let aliases = e
        .core()
        .note_files()
        .entry_by_id(&notes.named)
        .unwrap()
        .map(|note| note.aliases)
        .unwrap_or_default();
    e.body(&notes.target).contains(TEMPLATE_LINE)
        && e.versions(&notes.target)
            .iter()
            .any(|v| v.contains("old body"))
        && aliases == ["Other"]
        && e.read("Named.md").contains("Other")
        && e.body(&notes.source) == "[[Target]] first, then Target again."
}

fn wait_kept(e: &Env, notes: &Notes) {
    let deadline = Instant::now() + WAIT;
    while !kept(e, notes) && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        kept(e, notes),
        "target {:?} versions {:?} source {:?} named file {:?}",
        e.body(&notes.target),
        e.versions(&notes.target),
        e.body(&notes.source),
        e.read("Named.md")
    );
}

#[test]
fn beside_the_running_app_the_app_keeps_each_note_tool_write() {
    let mut e = vault_env::env(identity);
    let notes = app_notes(&mut e);
    let app_data = app_data(&e);

    write_all(&app_data, &e, &notes);

    wait_kept(&e, &notes);
}

#[test]
fn with_the_app_closed_its_next_open_keeps_each_write_and_a_second_write_is_refused() {
    let mut e = vault_env::env(identity);
    let notes = app_notes(&mut e);
    e.close();
    let app_data = app_data(&e);

    write_all(&app_data, &e, &notes);
    let files = ["Named.md", "Source.md"].map(|rel| e.read(rel));
    for second in [
        vec!["notes", "aliases", &notes.named, "--add", "Third"],
        vec!["notes", "link-mention", &notes.source, &notes.target],
    ] {
        let (code, stdout, stderr) = cli(&app_data, &e.vault, &second);
        assert_eq!((code, stdout.as_str()), (1, ""), "{second:?}: {stderr}");
        assert_eq!(stderr.trim(), NOT_TAKEN, "{second:?}");
    }
    assert_eq!(["Named.md", "Source.md"].map(|rel| e.read(rel)), files);

    e.open();
    e.after_reconcile();
    wait_kept(&e, &notes);
}
