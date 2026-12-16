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

/// `--append` changes only the end of a note (#7727): an indented first line keeps its
/// indentation, and on an empty note the appended text keeps its own.
#[test]
fn an_append_keeps_the_start_of_the_note() {
    let mut e = vault_env::env(identity);
    e.open();
    e.after_reconcile();
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    let append = |title: &str, content: &str, text: &str| {
        let created = cli(
            &app_data,
            &e.vault,
            &["notes", "create", title, "--content", content],
        );
        let id = created["id"].as_str().expect("id").to_owned();
        cli(
            &app_data,
            &e.vault,
            &["notes", "update", &id, "--append", text],
        )["content"]
            .clone()
    };

    assert_eq!(
        append("Code", "    code block line\n", "x"),
        "    code block line\n\nx\n"
    );
    assert_eq!(append("Empty", "", "    y"), "    y");
}

/// A journal day deleted through the command line goes as the app deletes one: the file, the
/// day's journal record (a tombstone for the other devices) and the row together, exit 0. The
/// app's next open finds no day and makes none again.
#[test]
fn deleting_a_journal_day_removes_its_file_record_and_row_together() {
    let mut e = vault_env::env(identity);
    e.write("journal/2025-01-02.md", "A day\n");
    e.open();
    e.after_reconcile();
    let live_day = |core: &memry_core::api::vault::Vault| {
        core.db_handle()
            .call_blocking(|conn| memry_core::domain::journal::live_entry(conn, "2025-01-02"))
            .unwrap()
    };
    let day = live_day(&e.core()).expect("the open made the day");
    assert_eq!(
        e.rows(),
        [(day.clone(), "journal/2025-01-02.md".to_owned())]
    );
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);

    let deleted = cli(
        &app_data,
        &e.vault,
        &["notes", "delete", "journal/2025-01-02", "--yes"],
    );
    assert_eq!(deleted, serde_json::json!({ "success": true }));
    assert!(!e.vault.join("journal/2025-01-02.md").exists());

    e.open();
    e.after_reconcile();
    assert_eq!(e.rows(), [], "no row");
    assert_eq!(live_day(&e.core()), None, "the day's record is deleted");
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
        version: String::new(),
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

/// The app's journal writers need its editor and key, which the command line never has, so an
/// edit, move or local-only change of a journal day is refused before anything is written; a
/// title, which the TypeScript also kept off a day, changes nothing.
#[test]
fn a_journal_day_edit_is_refused_and_the_day_stays_as_it_was() {
    let mut e = vault_env::env(identity);
    e.write("journal/2025-01-02.md", "A day\n");
    e.open();
    e.after_reconcile();
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    let deps = deps(e.vault.parent().unwrap(), &app_data);
    let day = "journal/2025-01-02";
    let refused = |verb: &str| {
        format!(
            "Refusing to {verb} \"{day}\": it is a journal day, which the command line cannot change. Change it in MemryNote."
        )
    };
    for (args, verb) in [
        (&["notes", "update", day, "--content", "x"][..], "update"),
        (&["notes", "update", day, "--tag", "t"][..], "update"),
        (&["notes", "move", day, "elsewhere"][..], "move"),
        (&["notes", "set-local-only", day][..], "set-local-only"),
    ] {
        let (exit, io) = run(&deps, &e.vault, args);
        assert_eq!((exit, io.err.join("\n")), (1, refused(verb)), "{args:?}");
    }
    let (exit, io) = run(&deps, &e.vault, &["--json", "notes", "rename", day, "New"]);
    assert_eq!(exit, 0, "{:?}", io.err);
    assert_eq!(e.read("journal/2025-01-02.md"), "A day\n");
    assert!(!e.vault.join("elsewhere").exists());
}

/// `set-local-only` takes the JSON forms of `true` and `false` that `parseCliValue` reads as
/// booleans (white space around them), and nothing else.
#[test]
fn set_local_only_reads_its_value_as_parse_cli_value_does() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    let vault = tmp.path().join("vault");
    publish_device(&app_data);
    let deps = deps(tmp.path(), &app_data);
    let (exit, io) = run(&deps, &vault, &["--json", "notes", "create", "A"]);
    assert_eq!(exit, 0, "{:?}", io.err);
    for (value, local_only) in [(" true", true), ("false\n", false), ("\ttrue ", true)] {
        let (exit, io) = run(
            &deps,
            &vault,
            &["--json", "notes", "set-local-only", "A", value],
        );
        assert_eq!(exit, 0, "{value:?}: {:?}", io.err);
        let note: Value = serde_json::from_str(&io.out.join("\n")).unwrap();
        assert_eq!(note["localOnly"], local_only, "{value:?}");
    }
    for value in ["null", "1", " ", "yes"] {
        let (exit, io) = run(&deps, &vault, &["notes", "set-local-only", "A", value]);
        assert_eq!(
            (exit, io.err.join("\n")),
            (1, "localOnly must be true or false".to_owned()),
            "{value:?}"
        );
    }
}

/// On a disk that answers a name in another case, `folders delete` of another spelling of a
/// folder refuses as the TypeScript did and deletes nothing; a folder that is not there at all
/// is still deleted (`fs.rm` with `force`).
#[test]
fn folders_delete_of_another_spelling_is_refused_on_a_case_blind_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    let vault = tmp.path().join("vault");
    publish_device(&app_data);
    std::fs::create_dir_all(vault.join("SuperNotes")).unwrap();
    std::fs::write(vault.join("SuperNotes/kept.txt"), "x").unwrap();
    if !vault.join("supernotes").exists() {
        return; // a case-sensitive disk has no other spelling of the folder
    }
    let deps = deps(tmp.path(), &app_data);
    let (exit, io) = run(&deps, &vault, &["folders", "delete", "supernotes", "--yes"]);
    assert_eq!(
        (exit, io.err.join("\n")),
        (
            1,
            "Refusing to delete folder \"supernotes\": the disk spells it differently, so it would delete another folder with all of its notes. Pass the path exactly as \"memrynote folders list\" prints it.".to_owned()
        )
    );
    assert!(io.out.is_empty());
    assert!(vault.join("SuperNotes/kept.txt").exists());

    let (exit, io) = run(
        &deps,
        &vault,
        &["--json", "folders", "delete", "gone", "--yes"],
    );
    assert_eq!(exit, 0, "{:?}", io.err);
    let printed: Value = serde_json::from_str(&io.out.join("\n")).unwrap();
    assert_eq!(printed, serde_json::json!({ "success": true }));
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
