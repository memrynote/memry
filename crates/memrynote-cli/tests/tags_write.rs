//! The tag writes of `memrynote-cli` (#3552 Q4) through the app's own tag operations on the
//! headless writer: the real binary, with the app closed, renames, merges and colours tags
//! under the device `device-id.pub` names, and the vault's files and definitions take the
//! app's rules (`deliberate-differences.json`, the `tags` entries).

use std::path::Path;
use std::process::{Command, Output};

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

fn setup() -> (tempfile::TempDir, std::path::PathBuf, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

fn row<'a>(list: &'a Value, name: &str) -> &'a Value {
    list.as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == name)
        .unwrap_or_else(|| panic!("{name} not in {list}"))
}

/// Without the tag hub routed through the device of `device-id.pub`, every tag change of the
/// command line failed on the store it does not hold. With it, a rename takes the tag's `/`
/// children too, as the app's rename does; a merge keeps the target's colour; and a tag a note
/// write brought gets the colour the app mints.
#[test]
fn tag_changes_run_the_apps_tag_operations_under_the_public_device() {
    let (_tmp, app_data, vault) = setup();
    let note = cli(
        &app_data,
        &vault,
        &[
            "notes", "create", "Plan", "--tag", "Proj", "--tag", "Proj/sub", "--tag", "Keep",
        ],
    );
    let id = note["id"].as_str().unwrap();

    let list = cli(&app_data, &vault, &["tags", "list"]);
    assert_ne!(
        row(&list, "Keep")["color"],
        "#6b7280",
        "a minted colour: {list}"
    );

    let renamed = cli(&app_data, &vault, &["tags", "rename", "Proj", "Goal"]);
    assert_eq!(renamed["name"], "Goal");
    assert_eq!(renamed["noteCount"], 1);
    let note = cli(&app_data, &vault, &["notes", "get", id]);
    assert_eq!(note["tags"], json!(["Goal", "Goal/sub", "Keep"]));

    cli(&app_data, &vault, &["tags", "color", "Keep", "#123456"]);
    let merged = cli(&app_data, &vault, &["tags", "merge", "Goal", "Keep"]);
    assert_eq!(merged, json!({ "success": true, "affectedItems": 1 }));
    let list = cli(&app_data, &vault, &["tags", "list"]);
    assert_eq!(row(&list, "Keep")["color"], "#123456");
    assert!(
        list.as_array()
            .unwrap()
            .iter()
            .all(|row| row["name"] != "Goal")
    );
    let note = cli(&app_data, &vault, &["notes", "get", id]);
    assert_eq!(note["tags"], json!(["Keep", "Goal/sub"]));
}

/// The app's tag hub refuses an empty colour, which the TypeScript CLI wrote as given.
#[test]
fn an_empty_colour_is_refused_and_nothing_is_defined() {
    let (_tmp, app_data, vault) = setup();
    let out = run(&app_data, &vault, &["tags", "color", "Lonely"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(out.stdout.is_empty());
    assert!(!String::from_utf8_lossy(&out.stderr).trim().is_empty());
    assert_eq!(cli(&app_data, &vault, &["tags", "list"]), json!([]));
}
