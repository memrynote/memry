//! `tags schema` and `tags categories` of `memrynote-cli` (#3552) through the app's own schema
//! commands and tag hub on the headless writer: the real binary, with the app closed, writes
//! tag schemas, property definitions and categories under the device `device-id.pub` names, and
//! the places where it answers differently from the TypeScript CLI
//! (`deliberate-differences.json`, the `tags schema` and `tags categories` entries).

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_core::domain::tag_admin::default_color;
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

/// The devices a synced record's clock has ticked under.
fn clock_devices(vault: &Path, item_type: &str, item_id: &str) -> Vec<String> {
    let conn = rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap();
    let clock: String = conn
        .query_row(
            "SELECT clock FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
            [item_type, item_id],
            |row| row.get(0),
        )
        .unwrap_or_else(|error| panic!("{item_type} {item_id}: {error}"));
    let clock: Value = serde_json::from_str(&clock).unwrap();
    clock.as_object().unwrap().keys().cloned().collect()
}

/// Without the schema owner routed through the device of `device-id.pub`, every schema command
/// failed on the store the command line does not hold. With it, a field's property definition,
/// the tag's schema and a category are written as the app writes them, each clock ticking under
/// the app's own device entry.
#[test]
fn schema_and_category_writes_tick_under_the_public_device() {
    let (_tmp, app_data, vault) = setup();
    let device = read_device_public(&app_data).unwrap();

    let added = cli(
        &app_data,
        &vault,
        &[
            "tags",
            "schema",
            "add-field",
            "Book",
            "Pages",
            "--type",
            "number",
        ],
    );
    assert_eq!(added["changed"], true);
    assert_eq!(added["schema"]["ownFields"][0]["name"], "Pages");
    assert_eq!(
        added["schema"]["ownFields"][0]["type"], "number",
        "typed by the definition the command wrote"
    );
    assert_eq!(
        clock_devices(&vault, "tag_definition", "book"),
        [device.device_id()]
    );

    let category = cli(
        &app_data,
        &vault,
        &["tags", "categories", "create", "Shelf"],
    );
    let id = category["id"].as_str().unwrap();
    cli(
        &app_data,
        &vault,
        &["tags", "categories", "rename", id, "Shelves"],
    );
    assert_eq!(
        clock_devices(&vault, "tag_category", id),
        [device.device_id()]
    );
    assert_eq!(
        cli(&app_data, &vault, &["tags", "categories", "list"]),
        json!([{ "id": id, "name": "Shelves", "sortOrder": 0, "tagCount": 0 }])
    );

    let shown = cli(&app_data, &vault, &["tags", "schema", "show", "book"]);
    assert_eq!(shown, added["schema"]);
}

/// The count `remove-field` asks with is the app's (`previewTagImpact`): the values the note
/// index holds. The command line indexes nothing, so a value in a note it wrote counts only once
/// the app indexed that note; the TypeScript CLI read the files. Without `--yes` the field stays
/// either way.
#[test]
fn the_remove_field_count_is_the_note_index_count() {
    let (_tmp, app_data, vault) = setup();
    cli(
        &app_data,
        &vault,
        &[
            "notes",
            "create",
            "Dune",
            "--tag",
            "Book",
            "--properties",
            r#"{"Author":"Herbert"}"#,
        ],
    );
    cli(
        &app_data,
        &vault,
        &[
            "tags",
            "schema",
            "add-field",
            "Book",
            "Author",
            "--type",
            "text",
        ],
    );
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["tags", "schema", "remove-field", "Book", "Author"]
        ),
        "Removing \"Author\" from #Book leaves 0 filled value(s) in place but hides them. Pass --yes to remove the field"
    );
    let shown = cli(&app_data, &vault, &["tags", "schema", "show", "Book"]);
    assert_eq!(shown["ownFields"][0]["name"], "Author", "the field stays");
}

/// Every `tags schema` verb, the reads too, opens the vault through the headless writer, so it
/// needs `device-id.pub`; a category list does not.
#[test]
fn schema_reads_need_device_id_pub() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let vault = tmp.path().join("vault");
    assert_eq!(
        refused(&app_data, &vault, &["tags", "schema"]),
        "Open MemryNote once, then run this command again."
    );
    assert_eq!(cli(&app_data, &vault, &["tags", "categories"]), json!([]));
}

/// A built-in template is a tag's template, as in the app; the TypeScript CLI held no built-ins
/// and refused them.
#[test]
fn a_built_in_template_can_be_a_tags_template() {
    let (_tmp, app_data, vault) = setup();
    cli(
        &app_data,
        &vault,
        &[
            "tags",
            "schema",
            "add-field",
            "Meeting",
            "Agenda",
            "--type",
            "text",
        ],
    );
    let set = cli(
        &app_data,
        &vault,
        &[
            "tags",
            "schema",
            "set-template",
            "Meeting",
            "meeting-notes",
            "--autofill",
        ],
    );
    assert_eq!(
        set["schema"]["template"],
        json!({ "id": "meeting-notes", "autofill": true, "inheritedFrom": null })
    );
}

/// The snapshot lists the tags by key; a definition a schema edit makes takes the app's default
/// colour for its name; a tag name past 50 characters is refused, as the app's are.
#[test]
fn snapshot_order_new_definition_colour_and_name_limit() {
    let (_tmp, app_data, vault) = setup();
    for tag in ["Zeta", "Alpha"] {
        cli(
            &app_data,
            &vault,
            &["tags", "schema", "add-field", tag, "Note", "--type", "text"],
        );
    }
    let snapshot = cli(&app_data, &vault, &["tags", "schema"]);
    let keys: Vec<&str> = snapshot["tags"]
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    assert_eq!(keys, ["alpha", "zeta"]);
    assert_eq!(snapshot["tags"]["zeta"]["color"], default_color("zeta"));

    let long = "t".repeat(51);
    refused(
        &app_data,
        &vault,
        &[
            "tags",
            "schema",
            "add-field",
            &long,
            "Note",
            "--type",
            "text",
        ],
    );
}
