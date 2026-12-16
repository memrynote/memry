//! The body text the command line writes is findable (#7697), through the real binary on a real
//! vault. The command line writes a note's text to its file alone, and the app feeds the file
//! into the note's document later; until then the index reads the file. A note whose document
//! has a body (one the app made or fed) is indexed from the document, as before, and a later
//! append to its file is found once the app has fed it. The index reads a file only the way the
//! app reads one (`open_under_root`): never through a link out of the vault, a second hard link,
//! a FIFO or a device. Windows reads none (no link count in the core), so the body waits for the
//! app there.

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::process::{Command, Output, Stdio};
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use serde_json::Value;
use vault_env::Env;

#[cfg(unix)]
const DAY: &str = "2026-12-15";
#[cfg(unix)]
const DAY_ID: &str = "j2026-12-15";

/// The public half of [`device_key::with_device_key`]'s key, as the app writes it.
fn device_public() -> String {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    format!("{}\n", STANDARD.encode(public))
}

fn sandbox() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join(DEVICE_PUBLIC_FILE), device_public()).unwrap();
    let vault = tmp.path().join("vault");
    std::fs::create_dir_all(&vault).unwrap();
    (tmp, app_data, vault)
}

fn run(app_data: &Path, vault: &Path, args: &[&str], stdin: Option<&str>) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            app_data.join("no-electron-profile"),
        )
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run memrynote-cli");
    let mut pipe = child.stdin.take().unwrap();
    pipe.write_all(stdin.unwrap_or_default().as_bytes())
        .unwrap();
    drop(pipe);
    child.wait_with_output().expect("memrynote-cli output")
}

fn cli_in(app_data: &Path, vault: &Path, args: &[&str], stdin: Option<&str>) -> Value {
    let out = run(app_data, vault, args, stdin);
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(out.status.success(), "{args:?} failed: {stderr}");
    assert!(stderr.is_empty(), "{args:?} warned: {stderr}");
    match out.stdout.is_empty() {
        true => Value::Null,
        false => serde_json::from_slice(&out.stdout).expect("JSON output"),
    }
}

fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    cli_in(app_data, vault, args, None)
}

/// The ids `search --query` answers for `word`.
fn found(app_data: &Path, vault: &Path, word: &str) -> Vec<String> {
    let hits = cli(app_data, vault, &["search", "--query", word]);
    hits.as_array()
        .expect("a list of hits")
        .iter()
        .map(|hit| hit["id"].as_str().unwrap().to_owned())
        .collect()
}

/// Deletes `index.db`, so the next `vault reindex` rebuilds every row from `data.db` and the
/// vault's files, and nothing a write indexed is left to find.
fn drop_index(vault: &Path) {
    let core = vault.join(".memry/core");
    for name in ["index.db", "index.db-wal", "index.db-shm"] {
        match std::fs::remove_file(core.join(name)) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => panic!("{error}"),
            _ => {}
        }
    }
}

/// #7697's repro: a note made through `--stdin-json`, then `vault reindex`, finds its body word
/// and its title; a journal day appended to, then a reindex, finds its word.
#[cfg(unix)]
#[test]
fn the_7697_repro_finds_note_and_journal_bodies() {
    let (_tmp, app_data, vault) = sandbox();
    cli(&app_data, &vault, &["vault", "init"]);
    let note = cli_in(
        &app_data,
        &vault,
        &["--stdin-json", "notes", "create"],
        Some(r#"{"positionals":["Zebra title"],"flags":{"content":"the xylophonic body word"}}"#),
    );
    let id = note["id"].as_str().unwrap().to_owned();
    let reindexed = cli(&app_data, &vault, &["vault", "reindex"]);
    assert_eq!(reindexed["notes"], 1, "{reindexed}");
    assert_eq!(
        found(&app_data, &vault, "xylophonic"),
        std::slice::from_ref(&id)
    );
    assert_eq!(found(&app_data, &vault, "Zebra"), [id]);

    cli(
        &app_data,
        &vault,
        &["journal", "append", DAY, "journalbodyword day"],
    );
    cli(&app_data, &vault, &["vault", "reindex"]);
    assert_eq!(found(&app_data, &vault, "journalbodyword"), [DAY_ID]);
}

/// The write itself indexes: each word is found with no reindex, an append to a note or day the
/// command line made included.
#[cfg(unix)]
#[test]
fn a_command_line_write_is_found_with_no_reindex() {
    let (_tmp, app_data, vault) = sandbox();
    let note = cli(
        &app_data,
        &vault,
        &["notes", "create", "Plain", "--content", "firstmarmot"],
    );
    let id = note["id"].as_str().unwrap().to_owned();
    assert_eq!(
        found(&app_data, &vault, "firstmarmot"),
        std::slice::from_ref(&id)
    );
    cli(
        &app_data,
        &vault,
        &["notes", "update", &id, "--append", "secondnarwhal"],
    );
    assert_eq!(
        found(&app_data, &vault, "secondnarwhal"),
        std::slice::from_ref(&id)
    );
    assert_eq!(found(&app_data, &vault, "firstmarmot"), [id]);

    cli(&app_data, &vault, &["journal", "append", DAY, "dayocelot"]);
    assert_eq!(found(&app_data, &vault, "dayocelot"), [DAY_ID]);
    cli(
        &app_data,
        &vault,
        &["journal", "append", DAY, "daypangolin"],
    );
    assert_eq!(found(&app_data, &vault, "daypangolin"), [DAY_ID]);
    assert_eq!(found(&app_data, &vault, "dayocelot"), [DAY_ID]);
}

/// A rebuilt index reads each file the app has not fed, its frontmatter left out.
#[cfg(unix)]
#[test]
fn a_rebuilt_index_reads_the_files_the_app_has_not_fed() {
    let (_tmp, app_data, vault) = sandbox();
    let note = cli(
        &app_data,
        &vault,
        &["notes", "create", "Quail", "--content", "rebuiltquail"],
    );
    let id = note["id"].as_str().unwrap().to_owned();
    cli(
        &app_data,
        &vault,
        &["journal", "append", DAY, "rebuiltwombat"],
    );
    drop_index(&vault);
    let reindexed = cli(&app_data, &vault, &["vault", "reindex"]);
    assert_eq!(reindexed["notes"], 2, "{reindexed}");
    assert_eq!(found(&app_data, &vault, "rebuiltquail"), [id]);
    assert_eq!(found(&app_data, &vault, "rebuiltwombat"), [DAY_ID]);
    // The day's file opens with `date: '2026-12-15'`, which is not body text.
    assert!(found(&app_data, &vault, "date").is_empty());
}

/// A file the index cannot read leaves its note indexed as before #7697, by title with an empty
/// body, and every other note indexed: one unreadable file never fails the pass. The app's
/// consumer, which reads the same file, reports it.
#[cfg(unix)]
#[test]
fn an_unreadable_file_does_not_fail_the_index() {
    use std::os::unix::fs::PermissionsExt as _;

    let (_tmp, app_data, vault) = sandbox();
    let locked = cli(
        &app_data,
        &vault,
        &["notes", "create", "Lockedtitle", "--content", "lockedbody"],
    );
    let other = cli(
        &app_data,
        &vault,
        &["notes", "create", "Open", "--content", "openbody"],
    );
    let file = vault.join(locked["path"].as_str().unwrap());
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o000)).unwrap();
    drop_index(&vault);
    let reindexed = cli(&app_data, &vault, &["vault", "reindex"]);
    std::fs::set_permissions(&file, std::fs::Permissions::from_mode(0o644)).unwrap();
    assert_eq!(reindexed["notes"], 2, "{reindexed}");
    assert_eq!(
        found(&app_data, &vault, "Lockedtitle"),
        [locked["id"].as_str().unwrap()]
    );
    assert!(found(&app_data, &vault, "lockedbody").is_empty());
    assert_eq!(
        found(&app_data, &vault, "openbody"),
        [other["id"].as_str().unwrap()]
    );
}

/// A write with `index.db` gone owes a full pass, and the pass after the write is bounded
/// (`index_written`); on a small vault it finishes, and the new note and the old one are found.
#[cfg(unix)]
#[test]
fn a_write_with_the_index_gone_finds_the_new_note() {
    let (_tmp, app_data, vault) = sandbox();
    let first = cli(
        &app_data,
        &vault,
        &["notes", "create", "First", "--content", "beforedrop"],
    );
    drop_index(&vault);
    let second = cli(
        &app_data,
        &vault,
        &["notes", "create", "Second", "--content", "afterdrop"],
    );
    assert_eq!(
        found(&app_data, &vault, "afterdrop"),
        [second["id"].as_str().unwrap()]
    );
    assert_eq!(
        found(&app_data, &vault, "beforedrop"),
        [first["id"].as_str().unwrap()]
    );
}

/// On Windows the index reads no file the app has not fed: the note is found by its title, and
/// its body once the app feeds it.
#[cfg(windows)]
#[test]
fn on_windows_a_file_the_app_has_not_fed_is_not_read() {
    let (_tmp, app_data, vault) = sandbox();
    let note = cli(
        &app_data,
        &vault,
        &["notes", "create", "Plain", "--content", "windowsbody"],
    );
    assert!(found(&app_data, &vault, "windowsbody").is_empty());
    assert_eq!(
        found(&app_data, &vault, "Plain"),
        [note["id"].as_str().unwrap()]
    );
}

/// A command-line note whose file was replaced by `swap(outside, file)` after the write, with
/// `index.db` gone: the sandbox, its app data, its vault, the note's id. `outside` is a file
/// outside the vault holding `outsidesecret`.
#[cfg(unix)]
fn swapped_note(swap: impl FnOnce(&Path, &Path)) -> (tempfile::TempDir, PathBuf, PathBuf, String) {
    let (tmp, app_data, vault) = sandbox();
    let note = cli(
        &app_data,
        &vault,
        &["notes", "create", "Victim", "--content", "insideword"],
    );
    let file = vault.join(note["path"].as_str().unwrap());
    let outside = tmp.path().join("outside.md");
    std::fs::write(&outside, "outsidesecret\n").unwrap();
    std::fs::remove_file(&file).unwrap();
    swap(&outside, &file);
    drop_index(&vault);
    let id = note["id"].as_str().unwrap().to_owned();
    (tmp, app_data, vault, id)
}

/// A note file that is a link to a file outside the vault is not read.
#[cfg(unix)]
#[test]
fn a_note_file_linked_out_of_the_vault_is_not_read() {
    let (_tmp, app_data, vault, id) =
        swapped_note(|outside, file| std::os::unix::fs::symlink(outside, file).unwrap());
    cli(&app_data, &vault, &["vault", "reindex"]);
    assert!(found(&app_data, &vault, "outsidesecret").is_empty());
    assert_eq!(found(&app_data, &vault, "Victim"), [id]);
}

/// A note file that is a second hard link to a file outside the vault is not read.
#[cfg(unix)]
#[test]
fn a_hard_linked_note_file_is_not_read() {
    let (_tmp, app_data, vault, id) =
        swapped_note(|outside, file| std::fs::hard_link(outside, file).unwrap());
    cli(&app_data, &vault, &["vault", "reindex"]);
    assert!(found(&app_data, &vault, "outsidesecret").is_empty());
    assert_eq!(found(&app_data, &vault, "Victim"), [id]);
}

/// [`run`] that kills the process and fails when it is still running after a minute: a FIFO
/// opened for reading waits for a writer forever.
#[cfg(unix)]
fn run_or_hang(app_data: &Path, vault: &Path, args: &[&str]) -> Output {
    let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .args(args)
        .env("MEMRY_APP_DATA_DIR", app_data)
        .env(
            "MEMRY_ELECTRON_PROFILE_DIR",
            app_data.join("no-electron-profile"),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run memrynote-cli");
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(60);
    while child.try_wait().unwrap().is_none() {
        if std::time::Instant::now() >= deadline {
            let _ = child.kill();
            let _ = child.wait();
            panic!("{args:?} still ran after 60 s: the index blocked on the FIFO");
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    child.wait_with_output().unwrap()
}

/// A FIFO named like a note is never opened to wait for a writer: the reindex ends, and a write
/// after it is not held behind it.
#[cfg(unix)]
#[test]
fn a_fifo_named_like_a_note_never_blocks_the_index() {
    let (_tmp, app_data, vault, id) = swapped_note(|_, file| {
        let made = Command::new("mkfifo").arg(file).status().unwrap();
        assert!(made.success(), "mkfifo failed");
    });
    let reindexed = run_or_hang(&app_data, &vault, &["vault", "reindex"]);
    assert!(
        reindexed.status.success(),
        "{}",
        String::from_utf8_lossy(&reindexed.stderr)
    );
    let written = run_or_hang(
        &app_data,
        &vault,
        &["notes", "create", "After", "--content", "x"],
    );
    assert!(
        written.status.success(),
        "{}",
        String::from_utf8_lossy(&written.stderr)
    );
    assert_eq!(found(&app_data, &vault, "Victim"), [id]);
}

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

fn remove(path: &Path) -> Result<(), String> {
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

/// A note the app made, so its document holds its body and its row the file's hash.
fn app_note(e: &mut Env, content: &str) -> String {
    e.open();
    e.after_reconcile();
    let open = e.session.current().unwrap();
    let notes = NotesService::with_trash(e.tier.clone(), device_key::with_device_key(), remove);
    let note = NewNoteFile {
        title: "Fed".into(),
        content: content.into(),
        ..NewNoteFile::default()
    };
    let id = notes.create(&open, note).unwrap().id;
    e.close();
    id
}

/// A note with a body in its document is indexed from the document. A command line append to it
/// goes to the file, which the document has not taken, so the word is not found until the app
/// feeds the file at its next open (`vault::consumer`); then it is.
#[test]
fn a_note_the_app_fed_is_indexed_from_its_document_until_the_app_feeds_an_append() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "documentheron\n");
    let app_data = e.vault.with_extension("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join(DEVICE_PUBLIC_FILE), device_public()).unwrap();
    let vault = e.vault.clone();

    cli(
        &app_data,
        &vault,
        &["notes", "update", &id, "--append", "appendedlynx"],
    );
    drop_index(&vault);
    cli(&app_data, &vault, &["vault", "reindex"]);
    assert_eq!(
        found(&app_data, &vault, "documentheron"),
        std::slice::from_ref(&id)
    );
    assert!(
        found(&app_data, &vault, "appendedlynx").is_empty(),
        "the document owns the body until the app feeds the file"
    );

    e.open();
    e.after_reconcile();
    e.close();
    cli(&app_data, &vault, &["vault", "reindex"]);
    assert_eq!(
        found(&app_data, &vault, "appendedlynx"),
        std::slice::from_ref(&id)
    );
    assert_eq!(found(&app_data, &vault, "documentheron"), [id]);
}
