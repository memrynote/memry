//! `folder-view` and `templates` of `memrynote-cli` (#3552) through the app's owners: the real
//! binary edits a folder's `.folder.md` through `memry_desktop::vault::folder_file` and writes
//! templates through `memry_desktop::templates` under the device `device-id.pub` names. These
//! are the places where it answers differently from the TypeScript CLI
//! (`deliberate-differences.json`, the `folder-view` and `templates` entries).

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_desktop::seams::secure_store::read_device_public;
use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

fn run(app_data: &Path, vault: &Path, args: &[&str]) -> Output {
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
    assert!(
        out.status.success(),
        "{args:?} failed: {}",
        String::from_utf8_lossy(&out.stderr)
    );
    serde_json::from_slice(&out.stdout).expect("JSON output")
}

/// The stderr of a command that must fail.
fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert_eq!(out.status.code(), Some(1), "{args:?} should fail");
    assert!(out.stdout.is_empty());
    String::from_utf8_lossy(&out.stderr).trim().to_owned()
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

/// The TypeScript rewrote the whole `.folder.md` from what it modelled: the icon from the
/// config given, keys no build models and the text after the frontmatter dropped, and a file it
/// could not read replaced. The app's owner keeps the folder record's icon, the keys it does not
/// model and the text, refuses a modelled key of the wrong type, and leaves a file it cannot
/// read as it is.
#[test]
fn a_folder_view_edit_keeps_what_the_file_holds_and_never_replaces_an_unreadable_one() {
    let (_tmp, app_data, vault) = setup();
    let file = vault.join("projects/.folder.md");
    std::fs::create_dir_all(file.parent().unwrap()).unwrap();
    std::fs::write(
        &file,
        "---\nicon: icon:Folder\nfuture: kept\n---\nA note to self.\n",
    )
    .unwrap();

    let set = [
        "folder-view",
        "set-config",
        "projects",
        r#"{"icon":"icon:Archive","template":"tpl-1"}"#,
    ];
    assert_eq!(cli(&app_data, &vault, &set), json!({ "success": true }));
    let config = cli(&app_data, &vault, &["folder-view", "config", "projects"]);
    let written = std::fs::read_to_string(&file).unwrap();
    assert!(
        written.contains("icon:Folder") && !written.contains("Archive"),
        "{written}"
    );
    assert!(written.contains("future: kept") && written.contains("A note to self."));
    // The file holds no view yet, so the default one is shown, as the TypeScript shows it.
    assert_eq!(config["isDefault"], json!(true));

    let wrong = ["folder-view", "set-config", "projects", r#"{"views":"x"}"#];
    assert_eq!(
        refused(&app_data, &vault, &wrong),
        "`views` has the wrong type"
    );

    let unreadable = "---\nviews: [\n---\n";
    std::fs::write(&file, unreadable).unwrap();
    let view = ["folder-view", "set-view", "projects", r#"{"name":"Board"}"#];
    let message = refused(&app_data, &vault, &view);
    assert!(message.contains("cannot be read"), "{message}");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), unreadable);
    let shown = run(&app_data, &vault, &["folder-view", "views", "projects"]);
    assert!(shown.status.success());
    let warning = String::from_utf8_lossy(&shown.stderr);
    assert!(
        warning.starts_with("Warning: the folder's settings file"),
        "{warning}"
    );
    let delete = ["folder-view", "delete-view", "projects", "Board"];
    refused(&app_data, &vault, &delete);
    assert_eq!(std::fs::read_to_string(&file).unwrap(), unreadable);
}

/// The devices a synced record's clock has ticked under.
fn clock_devices(vault: &Path, item_id: &str) -> Vec<String> {
    let conn = rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap();
    let clock: String = conn
        .query_row(
            "SELECT clock FROM sync_items WHERE item_type = 'template' AND item_id = ?1",
            [item_id],
            |row| row.get(0),
        )
        .unwrap();
    let clock: Value = serde_json::from_str(&clock).unwrap();
    clock.as_object().unwrap().keys().cloned().collect()
}

fn names(listed: &Value) -> Vec<&str> {
    listed
        .as_array()
        .unwrap()
        .iter()
        .map(|t| t["name"].as_str().unwrap())
        .collect()
}

/// The TypeScript let two templates share a name, copied under the name given, and listed by
/// byte order. The app's owner refuses a create or a rename onto a name another template has,
/// copies under the next free name, and lists in `localeCompare` order; each write ticks the
/// clock under the device `device-id.pub` names.
#[test]
fn templates_keep_names_unique_and_write_under_the_public_device() {
    let (_tmp, app_data, vault) = setup();
    let device = read_device_public(&app_data).unwrap();
    let made = cli(&app_data, &vault, &["templates", "create", "b"]);
    cli(&app_data, &vault, &["templates", "create", "C"]);
    let id = made["id"].as_str().unwrap();
    assert_eq!(
        clock_devices(&vault, id),
        vec![device.device_id().to_owned()]
    );

    let taken = refused(&app_data, &vault, &["templates", "create", " B "]);
    assert_eq!(taken, "a template named `B` already exists");
    let rename = ["templates", "update", id, "--name", "c"];
    assert_eq!(
        refused(&app_data, &vault, &rename),
        "a template named `c` already exists"
    );
    let copy = cli(&app_data, &vault, &["templates", "duplicate", id, "b"]);
    assert_eq!(copy["name"], json!("b 2"));

    let listed = cli(&app_data, &vault, &["templates", "list"]);
    assert_eq!(names(&listed), ["b", "b 2", "C"]);
}

/// The TypeScript's writes needed no device. A template is a synced record whose clock ticks
/// under the app's device, so without `device-id.pub` every write is refused before the vault is
/// created, and the reads still run.
#[test]
fn without_device_id_pub_template_writes_are_refused_and_reads_run() {
    let (_tmp, app_data, vault) = setup();
    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();

    let refusal = refused(&app_data, &vault, &["templates", "create", "Daily"]);
    assert_eq!(refusal, "Open MemryNote once, then run this command again.");
    assert!(!vault.exists());
    assert_eq!(cli(&app_data, &vault, &["templates", "list"]), json!([]));
}
