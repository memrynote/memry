//! The attachment, version and import writes of `notes` through the real binary, on notes the
//! app made and fed: beside the running app and with it closed. A write that changes a file and
//! the note's body together never leaves one without the other, a delete keeps a file the
//! command line cannot vouch for, and a restore keeps the text it replaces as a version.

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::{Path, PathBuf};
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
use serde_json::Value;
use vault_env::{Env, WAIT};

/// `note_import::INDEXED_LATER`.
const INDEXED_LATER: &str = "MemryNote adds the imported files to this vault's notes when it next sees them; until then the command line does not find them.";

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

fn remove(path: &Path) -> Result<(), String> {
    std::fs::remove_file(path).map_err(|error| error.to_string())
}

/// The app's data folder, with `device-id.pub` for [`device_key::with_device_key`]'s key.
fn app_data(e: &Env) -> PathBuf {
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

fn ok(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    let (code, stdout, stderr) = cli(app_data, vault, args);
    assert_eq!(code, 0, "{args:?}: {stderr}");
    serde_json::from_str(&stdout).unwrap()
}

fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let (code, stdout, stderr) = cli(app_data, vault, args);
    assert_eq!((code, stdout.as_str()), (1, ""), "{args:?}: {stderr}");
    stderr.trim().to_owned()
}

/// A note the app makes and feeds, `Report.md` at the vault root.
fn app_note(e: &mut Env, body: &str) -> String {
    e.open();
    e.after_reconcile();
    let open = e.session.current().unwrap();
    let notes = NotesService::with_trash(e.tier.clone(), device_key::with_device_key(), remove);
    let note = NewNoteFile {
        title: "Report".into(),
        content: body.into(),
        ..NewNoteFile::default()
    };
    notes.create(&open, note).unwrap().id
}

/// The app opens the vault and takes what the command line wrote, then closes.
fn app_takes(e: &mut Env) {
    e.open();
    e.after_reconcile();
    e.close();
}

fn eventually(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + WAIT;
    while !done() {
        assert!(Instant::now() < deadline, "{what}");
        std::thread::sleep(Duration::from_millis(50));
    }
}

/// The blocks of the note's document.
fn blocks(e: &Env, id: &str) -> usize {
    e.core()
        .notes()
        .blocks(id.to_owned())
        .unwrap()
        .map_or(0, |blocks| blocks.len())
}

/// Makes the vault root read-only, so a note's body cannot be written while the attachments
/// folder below it still can; undone on drop.
#[cfg(unix)]
struct ReadOnlyRoot(PathBuf);

#[cfg(unix)]
impl ReadOnlyRoot {
    fn new(root: &Path) -> Self {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(root, std::fs::Permissions::from_mode(0o555)).unwrap();
        Self(root.to_path_buf())
    }
}

#[cfg(unix)]
impl Drop for ReadOnlyRoot {
    fn drop(&mut self) {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&self.0, std::fs::Permissions::from_mode(0o755));
    }
}

fn source(e: &Env, name: &str, bytes: &[u8]) -> String {
    let path = e.vault.with_extension("sources").join(name);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    path.to_string_lossy().into_owned()
}

fn stored(e: &Env, id: &str) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(e.vault.join("attachments").join(id))
        .map(|dir| {
            dir.map(|entry| entry.unwrap().file_name().into_string().unwrap())
                .collect()
        })
        .unwrap_or_default();
    names.sort();
    names
}

/// Beside the running app: the file takes the app's stored name (`<6 of 0-9a-z>-<name>`), the
/// note embeds it, the app's document takes that body, and the listing shows the file in
/// `AttachmentInfo`'s shape without the OS's dot files.
#[test]
fn an_attach_beside_the_running_app_stores_the_file_as_the_app_does_and_embeds_it() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "body\n");
    let data = app_data(&e);
    let png = source(&e, "scan 1.png", b"png bytes");

    let saved = ok(&data, &e.vault, &["notes", "attach", &id, &png]);

    let filename = saved["filename"].as_str().unwrap().to_owned();
    let (prefix, rest) = filename.split_at(6);
    assert!(
        prefix
            .bytes()
            .all(|b| b.is_ascii_digit() || b.is_ascii_lowercase())
    );
    assert_eq!(rest, "-scan-1.png");
    let reference = format!("attachments/{id}/{filename}");
    assert_eq!(saved["ref"], reference.as_str());
    assert_eq!(saved["name"], "scan 1.png");
    let embed = format!("![scan 1.png]({reference})");
    assert!(e.read("Report.md").contains(&embed));
    assert_eq!(stored(&e, &id), std::slice::from_ref(&filename));
    eventually("the app's document takes the embed", || {
        blocks(&e, &id) == 2
    });
    let pdf = source(&e, "b.pdf", b"%PDF");
    ok(&data, &e.vault, &["notes", "attach", &id, &pdf]);
    eventually("the app's document takes the file block", || {
        blocks(&e, &id) == 3
    });
    assert!(e.read("Report.md").contains(&embed));
    std::fs::write(e.vault.join("attachments").join(&id).join(".DS_Store"), b"").unwrap();
    let listed = ok(&data, &e.vault, &["notes", "attachments", &id]);
    let listed = listed.as_array().unwrap();
    assert_eq!(listed.len(), 2, "{listed:?}");
    let keys: Vec<&str> = listed[0]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(
        keys,
        [
            "filename",
            "path",
            "absolutePath",
            "size",
            "mimeType",
            "type"
        ]
    );
}

/// An attach whose body cannot be written fails, and its file goes again, so no file is left
/// that no note names.
#[cfg(unix)]
#[test]
fn a_refused_attach_takes_its_file_away() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "body\n");
    e.close();
    let data = app_data(&e);
    let first = source(&e, "first.png", b"1");
    let second = source(&e, "second.png", b"2");

    let kept = ok(&data, &e.vault, &["notes", "attach", &id, &first]);
    let file = e.read("Report.md");
    let root = ReadOnlyRoot::new(&e.vault);
    refused(&data, &e.vault, &["notes", "attach", &id, &second]);
    drop(root);

    assert_eq!(stored(&e, &id), [kept["filename"].as_str().unwrap()]);
    assert_eq!(e.read("Report.md"), file);
}

/// A rename keeps the app's prefix and extension and the note's ref and file block name follow
/// it; a rename whose body cannot be written moves the file back.
#[cfg(unix)]
#[test]
fn a_rename_follows_the_body_and_a_refused_body_moves_the_file_back() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "body\n");
    e.close();
    let data = app_data(&e);
    let pdf = source(&e, "invoice.pdf", b"%PDF");
    let saved = ok(&data, &e.vault, &["notes", "attach", &id, &pdf]);
    let filename = saved["filename"].as_str().unwrap().to_owned();
    app_takes(&mut e);

    let renamed = ok(
        &data,
        &e.vault,
        &[
            "notes",
            "attachment-rename",
            &id,
            &filename,
            "March",
            "bill",
        ],
    );

    let new_name = format!("{}-March-bill.pdf", &filename[..6]);
    assert_eq!(renamed["storedFilename"], new_name.as_str());
    assert_eq!(renamed["name"], "March bill.pdf");
    let file = e.read("Report.md");
    assert!(
        file.contains(&format!(
            r#""url":"attachments/{id}/{new_name}","name":"March bill.pdf""#
        )),
        "{file}"
    );
    assert!(!file.contains(&filename), "{file}");
    assert_eq!(stored(&e, &id), std::slice::from_ref(&new_name));

    let root = ReadOnlyRoot::new(&e.vault);
    refused(
        &data,
        &e.vault,
        &["notes", "attachment-rename", &id, &new_name, "Other"],
    );
    drop(root);

    assert_eq!(stored(&e, &id), [new_name]);
    assert_eq!(e.read("Report.md"), file);
}

/// The command line never walks the vault, so it cannot tell that no other note embeds a file:
/// the app's delete keeps it, and the command says so and fails.
#[test]
fn a_delete_keeps_a_file_the_command_line_cannot_vouch_for() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "body\n");
    e.close();
    let data = app_data(&e);
    let png = source(&e, "a.png", b"png");
    let saved = ok(&data, &e.vault, &["notes", "attach", &id, &png]);
    let filename = saved["filename"].as_str().unwrap().to_owned();
    app_takes(&mut e);

    let reason = refused(
        &data,
        &e.vault,
        &["notes", "delete-attachment", &id, &filename, "--yes"],
    );

    assert!(
        reason.starts_with(&format!("Kept {filename}: ")),
        "{reason}"
    );
    assert_eq!(stored(&e, &id), [filename]);
}

/// A snapshot keeps the note's file under the app's rules: once per text, again with
/// `--force`; `version` shows the whole file; an unknown reason is refused; a deleted version
/// is gone.
#[test]
fn a_snapshot_keeps_the_file_once_and_again_with_force() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "kept body\n");
    let data = app_data(&e);

    let first = ok(&data, &e.vault, &["notes", "snapshot", &id]);
    let again = ok(&data, &e.vault, &["notes", "snapshot", &id]);
    let forced = ok(
        &data,
        &e.vault,
        &["notes", "snapshot", &id, "--force", "--reason", "auto"],
    );
    let bogus = refused(
        &data,
        &e.vault,
        &["notes", "snapshot", &id, "--reason", "bogus"],
    );

    assert_eq!(
        (first["noteId"].as_str(), first["reason"].as_str()),
        (Some(id.as_str()), Some("manual"))
    );
    assert_eq!(first["title"], "Report");
    assert_eq!(again, Value::Null);
    assert_eq!(forced["reason"], "auto");
    assert!(
        bogus.starts_with("Unknown snapshot reason: bogus."),
        "{bogus}"
    );
    let listed = ok(&data, &e.vault, &["notes", "versions", &id, "--limit", "1"]);
    assert_eq!(listed.as_array().unwrap().len(), 1);
    let version = ok(
        &data,
        &e.vault,
        &["notes", "version", first["id"].as_str().unwrap()],
    );
    assert_eq!(version["fileContent"], e.read("Report.md").as_str());
    let vid = forced["id"].as_str().unwrap();
    assert_eq!(
        ok(&data, &e.vault, &["notes", "delete-version", vid, "--yes"])["success"],
        true
    );
    assert_eq!(e.versions(&id).len(), 1);
}

/// Beside the running app a restore puts the version's body back and keeps the text it
/// replaced as a version; with the app closed it keeps the text a command line write left too.
#[test]
fn a_restore_keeps_the_replaced_text() {
    let mut e = vault_env::env(identity);
    let id = app_note(&mut e, "first body\n");
    let data = app_data(&e);
    let version = ok(&data, &e.vault, &["notes", "snapshot", &id]);
    let vid = version["id"].as_str().unwrap().to_owned();
    ok(
        &data,
        &e.vault,
        &["notes", "update", &id, "--content", "second body"],
    );
    eventually("the app takes the update", || e.body(&id) == "second body");

    let restored = ok(&data, &e.vault, &["notes", "restore-version", &vid]);

    assert_eq!(restored["id"], id.as_str());
    eventually("the app takes the restore", || e.body(&id) == "first body");
    assert!(
        e.versions(&id)
            .iter()
            .any(|text| text.contains("second body"))
    );

    e.close();
    ok(
        &data,
        &e.vault,
        &["notes", "update", &id, "--content", "third body"],
    );
    ok(&data, &e.vault, &["notes", "restore-version", &vid]);
    e.open();
    e.after_reconcile();
    // The app's document held the first body all along: only the restore kept the third.
    assert!(
        e.versions(&id)
            .iter()
            .any(|text| text.contains("third body"))
    );
    assert!(e.read("Report.md").contains("first body"));
}

/// An import copies the file through the app's copy and says the app indexes it; the app's
/// next open does.
#[test]
fn an_import_copies_the_file_and_the_app_indexes_it() {
    let mut e = vault_env::env(identity);
    app_note(&mut e, "body\n");
    e.close();
    let data = app_data(&e);
    let plan = source(&e, "Plan.md", b"# Plan\n");

    let (code, stdout, stderr) = cli(&data, &e.vault, &["notes", "import-files", &plan]);

    assert_eq!((code, stderr.trim()), (0, INDEXED_LATER), "{stdout}");
    let result: Value = serde_json::from_str(&stdout).unwrap();
    assert_eq!(
        (result["imported"].as_u64(), result["failed"].as_u64()),
        (Some(1), Some(0))
    );
    let dest = PathBuf::from(result["importedFiles"][0]["destPath"].as_str().unwrap());
    assert_eq!(std::fs::read(&dest).unwrap(), b"# Plan\n");
    let rel = dest
        .strip_prefix(&e.vault)
        .unwrap()
        .to_string_lossy()
        .replace('\\', "/");
    e.open();
    e.after_reconcile();
    assert!(
        e.rows().iter().any(|(_, path)| *path == rel),
        "{:?}",
        e.rows()
    );
}

/// The listings and `carried-tasks` read through the app's owners on the domain open, which
/// needs the device `device-id.pub` names.
#[test]
fn a_listing_without_device_id_pub_says_open_memrynote() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("appdata");
    std::fs::create_dir_all(&data).unwrap();
    for args in [
        ["notes", "attachments", "--all"],
        ["notes", "carried-tasks", "x"],
    ] {
        let reason = refused(&data, &dir.path().join("vault"), &args);
        assert_eq!(reason, "Open MemryNote once, then run this command again.");
    }
}
