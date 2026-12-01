//! The note and folder writes of `memrynote-cli` (#3552 Q3 PR 6b-2) on the headless writer: the
//! real binary as a second process writes with the app closed, and the app's next open takes
//! each write once; a profile without `device-id.pub` refuses every write and creates nothing.

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use memrynote_cli::{CliDeps, CliIo, run_cli};
use serde_json::Value;

const NO_DEVICE: &str = "Open MemryNote once, then run this command again.";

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

/// The `memrynote-cli` binary on `vault`, with `app_data` as the app's data folder and no
/// Electron profile.
fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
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
    assert!(
        out.status.success(),
        "{args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("JSON output")
}

/// Every Yjs update and snapshot in the vault's core.
fn document_rows(root: &Path) -> i64 {
    let conn = rusqlite::Connection::open(root.join(".memry/core/data.db")).unwrap();
    conn.query_row(
        "SELECT (SELECT count(*) FROM yjs_updates) + (SELECT count(*) FROM yjs_snapshots)",
        [],
        |row| row.get(0),
    )
    .unwrap()
}

/// With the app closed, the command line's create and update land in the files only, under
/// the device `device-id.pub` names in the app's data folder; the app's next open takes the
/// note once, with the updated body.
#[test]
fn a_cli_write_lands_once_and_the_next_app_open_takes_it_once() {
    let mut e = vault_env::env(identity);
    e.open();
    e.after_reconcile();
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    let before = document_rows(&e.vault);

    let created = cli(
        &app_data,
        &e.vault,
        &["notes", "create", "Alpha", "--content", "alpha body"],
    );
    let id = created["id"].as_str().expect("id").to_owned();
    let updated = cli(
        &app_data,
        &e.vault,
        &["notes", "update", &id, "--append", "more"],
    );
    assert_eq!(updated["content"], "alpha body\n\nmore\n");
    assert_eq!(document_rows(&e.vault), before, "no document update");

    e.open();
    e.after_reconcile();
    // The document's reading of the file's two paragraphs.
    assert_eq!(e.body(&id), "alpha body\nmore");
    assert_eq!(e.rows(), [(id, "Alpha.md".to_owned())], "one note, once");
}

#[derive(Default)]
struct Captured {
    out: Vec<String>,
    err: Vec<String>,
}

impl CliIo for Captured {
    fn out(&mut self, line: &str) {
        self.out.push(line.to_owned());
    }
    fn err(&mut self, line: &str) {
        self.err.push(line.to_owned());
    }
}

fn deps(tmp: &Path, app_data: &Path) -> CliDeps {
    CliDeps {
        data_dir: Some(app_data.to_path_buf()),
        cwd: tmp.to_path_buf(),
        home: Some(tmp.join("home")),
        electron_profile: None,
    }
}

const WRITES: [&[&str]; 11] = [
    &["notes", "create", "A"],
    &["notes", "update", "a", "--content", "x"],
    &["notes", "rename", "a", "B"],
    &["notes", "move", "a", "f"],
    &["notes", "delete", "a", "--yes"],
    &["notes", "set-local-only", "a"],
    &["folders", "create", "f"],
    &["folders", "rename", "f", "g"],
    &["folders", "delete", "f", "--yes"],
    // The argument checks come after the device: the vault opens before a command runs.
    &["notes", "delete", "a"],
    &["folders", "delete", "f"],
];

fn run(deps: &CliDeps, vault: &Path, args: &[&str]) -> (i32, Captured) {
    let mut argv = vec!["--vault".to_owned(), vault.display().to_string()];
    argv.extend(args.iter().map(|arg| (*arg).to_owned()));
    let mut io = Captured::default();
    let exit = run_cli(&argv, &mut io, deps);
    (exit, io)
}

/// No `device-id.pub`: every write exits 1 with the one message, makes no key or file and does
/// not create the vault. The reads still run.
#[test]
fn without_device_id_pub_every_write_is_refused_and_nothing_is_created() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let vault = tmp.path().join("vault");
    let deps = deps(tmp.path(), &app_data);
    for args in WRITES {
        let (exit, io) = run(&deps, &vault, args);
        assert_eq!(
            (exit, io.err.join("\n")),
            (1, NO_DEVICE.to_owned()),
            "{args:?}"
        );
        assert!(io.out.is_empty(), "{args:?}");
    }
    assert!(!vault.exists(), "the vault was not created");
    assert_eq!(
        std::fs::read_dir(&app_data).unwrap().count(),
        0,
        "no key file"
    );
    let (exit, _) = run(&deps, &vault, &["notes", "exists", "a"]);
    assert_eq!(exit, 0, "a read needs no device");
}

/// The file is read from the app's data folder (`CliDeps::data_dir`) and nowhere else; a
/// damaged one is refused with its path and left as it is.
#[test]
fn device_id_pub_is_read_from_the_app_data_folder_only() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    let vault = tmp.path().join("vault");
    publish_device(&tmp.path().join("home"));
    publish_device(&vault);
    std::fs::create_dir_all(&app_data).unwrap();
    let deps = deps(tmp.path(), &app_data);
    let (exit, io) = run(&deps, &vault, &["notes", "create", "A"]);
    assert_eq!((exit, io.err.join("\n")), (1, NO_DEVICE.to_owned()));

    std::fs::write(app_data.join(DEVICE_PUBLIC_FILE), "not a key\n").unwrap();
    let (exit, io) = run(&deps, &vault, &["notes", "create", "A"]);
    assert_eq!(exit, 1);
    assert!(
        io.err[0].contains(&app_data.join(DEVICE_PUBLIC_FILE).display().to_string()),
        "{:?}",
        io.err
    );
    assert_eq!(
        std::fs::read_to_string(app_data.join(DEVICE_PUBLIC_FILE)).unwrap(),
        "not a key\n"
    );

    publish_device(&app_data);
    let (exit, io) = run(&deps, &vault, &["--json", "notes", "create", "A"]);
    assert_eq!(exit, 0, "{:?}", io.err);
    assert!(vault.join("A.md").exists());
}

/// A folder the list cannot read fails it with Node's words for the error, as the TypeScript
/// `readdir` did, and a `config.json` the app cannot read fails it before the walk.
#[cfg(unix)]
#[test]
fn folders_list_fails_on_an_unreadable_folder_or_config_as_the_typescript_does() {
    use std::os::unix::fs::PermissionsExt;
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    let vault = tmp.path().join("vault");
    let locked = vault.join("locked");
    std::fs::create_dir_all(&locked).unwrap();
    let deps = deps(tmp.path(), &app_data);
    let mode = |path: &Path, mode| {
        std::fs::set_permissions(path, std::fs::Permissions::from_mode(mode)).unwrap();
    };
    mode(&locked, 0o000);
    let (exit, io) = run(&deps, &vault, &["folders", "list"]);
    mode(&locked, 0o755);
    assert_eq!(
        (exit, io.err.join("\n")),
        (
            1,
            format!("EACCES: permission denied, scandir '{}'", locked.display())
        )
    );

    let config = vault.join(".memry/config.json");
    std::fs::write(&config, "{}").unwrap();
    mode(&config, 0o000);
    let (exit, io) = run(&deps, &vault, &["folders", "list"]);
    mode(&config, 0o644);
    assert_eq!(exit, 1);
    let message = io.err.join("\n");
    assert!(
        message.starts_with(&format!("{} cannot be read (", config.display()))
            && message.ends_with("); the folders it excludes are unknown. Fix the file and retry."),
        "{message}"
    );
}
