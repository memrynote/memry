//! `properties` of `memrynote-cli` (#3552) on the headless writer: the real binary writes
//! property definitions through the app's own `PropertyDefinitions` under the device
//! `device-id.pub` names, and the places where it answers differently from the TypeScript CLI
//! (`deliberate-differences/`, the `properties` entries).

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::Arc;

use memry_core::seams::secure_store::SecureStore;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::seams::secure_store::read_device_public;
use memry_desktop::vault::consumer::identity::NoteIdentity;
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

fn definition(app_data: &Path, vault: &Path, name: &str) -> Value {
    let all = cli(app_data, vault, &["properties", "definitions"]);
    all.as_array()
        .unwrap()
        .iter()
        .find(|row| row["name"] == name)
        .cloned()
        .unwrap_or(Value::Null)
}

/// A definition is written by the app's own owner: into `.memry/properties.md` and its synced
/// record, whose clock ticks under the device `device-id.pub` names. The TypeScript wrote a
/// `property_definitions` row with no clock.
#[test]
fn a_definition_lands_in_the_file_and_its_record_under_the_public_device() {
    let (_tmp, app_data, vault) = setup();
    let device = read_device_public(&app_data).unwrap();
    let created = cli(
        &app_data,
        &vault,
        &[
            "properties",
            "define",
            "Stage",
            "select",
            "--options",
            r#"[{"value":"Draft","color":"red"}]"#,
        ],
    );
    assert_eq!(created["options"], r#"[{"value":"Draft","color":"red"}]"#);
    let file = std::fs::read_to_string(vault.join(".memry/properties.md")).unwrap();
    assert!(file.contains("Stage:") && file.contains("Draft"), "{file}");

    let conn = rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap();
    let clock: String = conn
        .query_row(
            "SELECT clock FROM sync_items WHERE item_type = 'property_definition' AND item_id = 'Stage'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let clock: Value = serde_json::from_str(&clock).unwrap();
    let devices: Vec<&String> = clock.as_object().unwrap().keys().collect();
    assert_eq!(devices, [device.device_id()]);
}

/// `update-definition` changes only what it is given. The TypeScript passed every field to the
/// row, so a colour change wiped the options and the default
/// (`apps/cli/src/app-core/properties.ts:255-263`, `'options' in updates` always true).
#[test]
fn update_definition_keeps_what_it_is_not_given() {
    let (_tmp, app_data, vault) = setup();
    let options = r#"[{"value":"Draft","color":"red"}]"#;
    cli(
        &app_data,
        &vault,
        &[
            "properties",
            "define",
            "Stage",
            "select",
            "--options",
            options,
            "--default",
            "Draft",
        ],
    );
    let updated = cli(
        &app_data,
        &vault,
        &[
            "properties",
            "update-definition",
            "Stage",
            "--color",
            "green",
        ],
    );
    assert_eq!(updated["options"], options);
    assert_eq!(updated["defaultValue"], r#""Draft""#);
    assert_eq!(updated["color"], "green");
}

/// What the app's definitions hold: a list type's empty option list, a status's categories, a
/// `relation` or `project` refused (the TypeScript wrote rows the app never read), and
/// `--options` on a status or a date refused instead of dropped.
#[test]
fn definitions_hold_what_the_app_holds() {
    let (_tmp, app_data, vault) = setup();
    let number = cli(
        &app_data,
        &vault,
        &["properties", "define", "Pages", "number"],
    );
    assert_eq!(number["options"], "[]");
    let status = cli(
        &app_data,
        &vault,
        &["properties", "define", "Phase", "status"],
    );
    let categories: Value = serde_json::from_str(status["options"].as_str().unwrap()).unwrap();
    assert_eq!(categories["categories"]["todo"]["label"], "To-do");
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["properties", "define", "Link", "relation"]
        ),
        "A relation property takes its type from its values; it has no definition to set."
    );
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["properties", "define", "Proj", "project"]
        ),
        "the project property is managed by the app"
    );
    assert!(
        refused(
            &app_data,
            &vault,
            &[
                "properties",
                "define",
                "S",
                "status",
                "--options",
                "[\"a\"]"
            ]
        )
        .starts_with("A status or date property takes no --options.")
    );
    assert_eq!(definition(&app_data, &vault, "S"), Value::Null);

    let options = r#"[{"value":"A","color":"red"}]"#;
    let define = ["properties", "define", "Kind", "select"];
    let with = [&define[..], &["--options", options, "--color", "blue"]].concat();
    cli(&app_data, &vault, &with);
    let again = cli(&app_data, &vault, &define);
    assert_eq!(
        (&again["options"], &again["color"]),
        (&json!(options), &json!("blue")),
        "a define over the name keeps its options and colour"
    );
}

/// A note's values are written as `notes update --properties` writes them: a key that stays
/// keeps its line and a new or renamed key goes last. The TypeScript wrote every property again
/// in the order it was given, so a rename kept the key's place.
#[test]
fn value_writes_keep_the_files_order() {
    let (_tmp, app_data, vault) = setup();
    let note = cli(
        &app_data,
        &vault,
        &[
            "notes",
            "create",
            "Ada",
            "--properties",
            r#"{"a":1,"b":2,"c":3}"#,
        ],
    );
    let id = note["id"].as_str().unwrap();
    let keys = |value: &Value| {
        value
            .as_object()
            .unwrap()
            .keys()
            .cloned()
            .collect::<Vec<_>>()
    };
    let renamed = cli(&app_data, &vault, &["properties", "rename", id, "a", "z"]);
    assert_eq!(keys(&renamed), ["b", "c", "z"]);
    let set = cli(
        &app_data,
        &vault,
        &["properties", "set", id, r#"{"c":3,"b":2}"#],
    );
    assert_eq!(keys(&set), ["b", "c"]);
    assert_eq!(
        cli(&app_data, &vault, &["properties", "get", id]),
        json!({"b": 2, "c": 3})
    );
}

#[test]
fn rename_to_reserved_keys_leaves_the_note_unchanged() {
    let (_tmp, app_data, vault) = setup();
    let note = cli(
        &app_data,
        &vault,
        &[
            "notes",
            "create",
            "Ada",
            "--properties",
            r#"{"owner":"Ada"}"#,
        ],
    );
    let id = note["id"].as_str().unwrap();
    let file = vault.join("Ada.md");
    let before = std::fs::read(&file).unwrap();

    for target in ["tags", "aliases", "properties"] {
        let args = ["properties", "rename", id, "owner", target];
        let after = run(&app_data, &vault, &args);
        assert_eq!(
            std::fs::read(&file).unwrap(),
            before,
            "renaming to {target} changed the note (exit status: {})",
            after.status
        );
        assert_eq!(after.status.code(), Some(1), "{args:?}");
        assert!(after.stdout.is_empty(), "{args:?}");
        assert_eq!(
            String::from_utf8_lossy(&after.stderr).trim(),
            format!("Cannot rename a property to reserved key: {target}")
        );
    }
}

/// An option renamed onto a label the definition lists already is refused, as the app refuses
/// it; the TypeScript listed the label twice.
#[test]
fn an_option_renamed_onto_another_is_refused() {
    let (_tmp, app_data, vault) = setup();
    let options = r#"[{"value":"A","color":"red"},{"value":"B","color":"blue"}]"#;
    cli(
        &app_data,
        &vault,
        &[
            "properties",
            "define",
            "Stage",
            "select",
            "--options",
            options,
        ],
    );
    assert_eq!(
        refused(
            &app_data,
            &vault,
            &["properties", "option-rename", "Stage", "A", "B"]
        ),
        "\"B\" is already an option of this property; pick another name"
    );
    assert_eq!(definition(&app_data, &vault, "Stage")["options"], options);
}

/// `definitions` lists the vault's definitions as the app shows them, `.memry/properties.md`
/// included; the TypeScript listed only the rows it had written itself.
#[test]
fn definitions_list_the_files_definitions() {
    let (_tmp, app_data, vault) = setup();
    std::fs::create_dir_all(vault.join(".memry")).unwrap();
    std::fs::write(
        vault.join(".memry/properties.md"),
        "---\nproperties:\n  Mood:\n    type: select\n    options:\n      - value: Happy\n        color: green\n---\n",
    )
    .unwrap();
    let mood = definition(&app_data, &vault, "Mood");
    assert_eq!(mood["type"], "select");
    assert_eq!(mood["options"], r#"[{"value":"Happy","color":"green"}]"#);
}

/// Every verb but `get` opens the vault through the headless writer, because the app's
/// definitions are read through it: without `device-id.pub` they exit 1; `get` still reads.
#[test]
fn verbs_other_than_get_need_device_id_pub() {
    let (_tmp, app_data, vault) = setup();
    std::fs::remove_file(app_data.join("device-id.pub")).unwrap();
    assert_eq!(
        refused(&app_data, &vault, &["properties", "get", "missing"]),
        "Entity not found: missing"
    );
    for args in [
        &["properties", "definitions"][..],
        &["properties", "calendar-names"],
        &["properties", "resolve-refs", "memry://note/x"],
    ] {
        assert_eq!(
            refused(&app_data, &vault, args),
            "Open MemryNote once, then run this command again.",
            "{args:?}"
        );
    }
}

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

/// A journal day's values are refused, as `notes update` refuses a day: the app's journal
/// writers need its editor and key. The TypeScript wrote the day's file.
#[test]
fn a_journal_days_values_are_refused() {
    let mut e = vault_env::env(identity);
    e.write("journal/2025-01-02.md", "---\nmood: ok\n---\nA day\n");
    e.open();
    e.after_reconcile();
    e.close();
    let app_data = e.vault.with_extension("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let day = "journal/2025-01-02";
    let message = format!(
        "Refusing to update \"{day}\": it is a journal day, which the command line cannot change. Change it in MemryNote."
    );
    for args in [
        &["properties", "set", day, r#"{"mood":"good"}"#][..],
        &["properties", "merge", day, r#"{"mood":"good"}"#],
        &["properties", "rename", day, "mood", "feeling"],
    ] {
        assert_eq!(refused(&app_data, &e.vault, args), message, "{args:?}");
    }
    assert_eq!(
        e.read("journal/2025-01-02.md"),
        "---\nmood: ok\n---\nA day\n"
    );
}

/// The rows lock the app holds for each step (`vault::consumer::rows::cross`).
fn rows_lock(vault: &Path) -> std::fs::File {
    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(vault.join(".memry/core/rows.lock"))
        .unwrap()
}

/// Holds the rows lock in the gap after the command line's open took and let go of it, which is
/// before it reads the note and before its write turn waits for the lock again. Ends holding
/// the lock either way: a gap missed is a run where the command read after the edit.
fn hold_after_the_open(lock: &std::fs::File, child: &mut std::process::Child) {
    let mut seen_held = false;
    loop {
        match lock.try_lock() {
            Err(std::fs::TryLockError::WouldBlock) => seen_held = true,
            Err(error) => panic!("rows lock: {error}"),
            Ok(()) if seen_held => return,
            Ok(()) => {
                if child.try_wait().unwrap().is_some() {
                    return;
                }
                lock.unlock().unwrap();
            }
        }
        std::thread::yield_now();
    }
}

/// `merge` and `rename` change only the keys they name, in the note's write turn: a key the app
/// or a sync pull changed after the command read the note, while it waited for the app's step,
/// keeps the app's value. The TypeScript, and this port before, wrote back every value it had
/// read, so the app's edit was undone and synced out as the newest.
#[test]
fn merge_and_rename_keep_an_edit_that_landed_while_they_waited() {
    let (_tmp, app_data, vault) = setup();
    let note = cli(
        &app_data,
        &vault,
        &["notes", "create", "Ada", "--properties", r#"{"a":1,"b":2}"#],
    );
    let id = note["id"].as_str().unwrap().to_owned();
    let file = vault.join("Ada.md");
    for (args, edited) in [
        (vec!["properties", "merge", &id, r#"{"c":3}"#], "b: 9"),
        (vec!["properties", "rename", &id, "c", "d"], "b: 10"),
    ] {
        let lock = rows_lock(&vault);
        lock.lock().unwrap();
        let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
            .arg("--vault")
            .arg(&vault)
            .arg("--json")
            .args(&args)
            .env("MEMRY_APP_DATA_DIR", &app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                app_data.join("no-electron-profile"),
            )
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        // The command waits for the lock in its open, takes it, lets it go, reads the note,
        // then waits for it again in its write turn.
        std::thread::sleep(std::time::Duration::from_millis(300));
        lock.unlock().unwrap();
        hold_after_the_open(&lock, &mut child);
        std::thread::sleep(std::time::Duration::from_millis(300));
        let text = std::fs::read_to_string(&file).unwrap();
        let held = text
            .lines()
            .find(|line| line.starts_with("b: "))
            .unwrap()
            .to_owned();
        std::fs::write(&file, text.replace(&held, edited)).unwrap();
        lock.unlock().unwrap();
        let out = child.wait_with_output().unwrap();
        assert!(out.status.success(), "{args:?}");
        let after = std::fs::read_to_string(&file).unwrap();
        assert!(
            after.contains(edited),
            "{args:?} undid the app's edit:\n{after}"
        );
    }
    assert_eq!(
        cli(&app_data, &vault, &["properties", "get", &id]),
        json!({"a": 1, "b": 10, "d": 3})
    );
}
