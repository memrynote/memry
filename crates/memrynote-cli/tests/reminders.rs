//! `reminders` and `saved-filters` of `memrynote-cli` through the app's own owners (#3552): the
//! real binary, with the app closed, writes under the device `device-id.pub` names, reads need
//! no device, and the values take the app's rules where the TypeScript CLI wrote anything
//! (`deliberate-differences.json`, the `reminders` and `saved-filters` entries).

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
    assert_eq!(out.status.code(), Some(1), "{args:?} did not fail");
    assert!(out.stdout.is_empty(), "{args:?} printed output");
    String::from_utf8(out.stderr).unwrap()
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

fn publish_device(app_data: &Path) {
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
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

/// Without `device-id.pub` a write is refused before the vault is made, and the reads still
/// run. With it, reminders and saved filters are written under that device's clock.
#[test]
fn writes_run_under_the_public_device_and_reads_need_none() {
    let (_tmp, app_data, vault) = setup();
    let create = [
        "reminders",
        "create",
        "note",
        "note-1",
        "--at",
        "2099-01-02T09:00:00.000Z",
    ];
    let message = refused(&app_data, &vault, &create);
    assert_eq!(
        message,
        "Open MemryNote once, then run this command again.\n"
    );
    assert!(!vault.exists());
    assert_eq!(
        cli(&app_data, &vault, &["reminders", "list"]),
        json!({ "reminders": [], "total": 0, "hasMore": false })
    );
    assert_eq!(
        cli(&app_data, &vault, &["saved-filters", "list"]),
        json!([])
    );

    publish_device(&app_data);
    let device = read_device_public(&app_data).unwrap();
    let made = cli(&app_data, &vault, &create);
    let filter = cli(&app_data, &vault, &["saved-filters", "create", "Work"]);

    for (item_type, item) in [("reminder", &made), ("filter", &filter)] {
        let id = item["id"].as_str().unwrap();
        assert_eq!(
            clock_devices(&vault, item_type, id),
            [device.device_id()],
            "{item_type}"
        );
    }
    assert_eq!(
        cli(
            &app_data,
            &vault,
            &["reminders", "get", made["id"].as_str().unwrap()]
        )["id"],
        made["id"]
    );
}

/// The app's reminder rules, where the TypeScript CLI wrote whatever it was given: a time is an
/// ISO instant in the future, a highlight carries its offsets, a note date reminder belongs to
/// a date pill, a journal reminder names a day, and the list and upcoming windows keep the
/// app's bounds.
#[test]
fn reminder_values_take_the_apps_rules() {
    let (_tmp, app_data, vault) = setup();
    publish_device(&app_data);
    let at = "2099-01-02T09:00:00.000Z";
    for (args, message) in [
        (
            vec![
                "reminders",
                "create",
                "note",
                "n",
                "--at",
                "2001-01-01T00:00:00.000Z",
            ],
            "reminder time must be in the future",
        ),
        (
            vec!["reminders", "create", "note", "n"],
            "`` is not an ISO datetime",
        ),
        (
            vec![
                "reminders",
                "create",
                "highlight",
                "n",
                "--at",
                at,
                "--highlight-text",
                "q",
            ],
            "a highlight reminder needs highlightStart",
        ),
        (
            vec!["reminders", "create", "note_date", "n", "--at", at],
            "a note_date reminder needs anchorId",
        ),
        (
            vec!["reminders", "create", "journal", "someday", "--at", at],
            "storage failure: `someday` is not a YYYY-MM-DD calendar date",
        ),
        (
            vec!["reminders", "list", "--limit", "500"],
            "limit is 1 to 200",
        ),
        (
            vec!["reminders", "upcoming", "--days", "400"],
            "days is 1 to 365",
        ),
    ] {
        let stderr = refused(&app_data, &vault, &args);
        assert!(stderr.starts_with(message), "{args:?}: {stderr}");
    }

    let made = cli(
        &app_data,
        &vault,
        &["reminders", "create", "note", "n", "--at", at],
    );
    let id = made["id"].as_str().unwrap();
    let stderr = refused(
        &app_data,
        &vault,
        &[
            "reminders",
            "snooze",
            id,
            "--until",
            "2001-01-01T00:00:00.000Z",
        ],
    );
    assert_eq!(stderr, "Snooze time must be in the future\n");
    let stderr = refused(
        &app_data,
        &vault,
        &[
            "reminders",
            "update",
            id,
            "--at",
            "2001-01-01T00:00:00.000Z",
        ],
    );
    assert_eq!(stderr, "reminder time must be in the future\n");
    assert_eq!(
        cli(&app_data, &vault, &["reminders", "get", id])["remindAt"],
        at
    );
}

/// The app's saved-filter rules: a filter's rules live under `filters` (none is an empty set,
/// not the TypeScript's `{}`), a config without them is refused, and an update merges into the
/// stored config so a key a newer build wrote survives.
#[test]
fn saved_filter_configs_take_the_apps_rules() {
    let (_tmp, app_data, vault) = setup();
    publish_device(&app_data);

    let bare = cli(&app_data, &vault, &["saved-filters", "create", "Bare"]);
    assert_eq!(bare["config"], json!({ "filters": {} }));
    let stderr = refused(
        &app_data,
        &vault,
        &["saved-filters", "create", "Empty", "--config", "{}"],
    );
    assert!(stderr.contains("needs a `filters` object"), "{stderr}");

    let made = cli(
        &app_data,
        &vault,
        &[
            "saved-filters",
            "create",
            "Work",
            "--config",
            r#"{"filters":{"priority":["high"]},"future":1}"#,
        ],
    );
    let id = made["id"].as_str().unwrap();
    let updated = cli(
        &app_data,
        &vault,
        &[
            "saved-filters",
            "update",
            id,
            "--config",
            r#"{"filters":{"done":true}}"#,
        ],
    );
    assert_eq!(updated["config"]["future"], 1, "{updated}");
    assert_eq!(updated["config"]["filters"]["done"], true, "{updated}");
}

/// A `bulk-dismiss` that fails part way says how many reminders it dismissed before the
/// failure, so the user knows a rerun finishes the batch.
#[test]
fn a_stopped_bulk_dismiss_says_how_many_landed() {
    let (_tmp, app_data, vault) = setup();
    publish_device(&app_data);
    let at = "2099-01-02T09:00:00.000Z";
    let first = cli(
        &app_data,
        &vault,
        &["reminders", "create", "note", "a", "--at", at],
    );
    let second = cli(
        &app_data,
        &vault,
        &["reminders", "create", "note", "b", "--at", at],
    );
    let ids = [
        first["id"].as_str().unwrap(),
        second["id"].as_str().unwrap(),
    ];
    // The second reminder's write fails, as a write the app's lock held past the timeout would.
    let db = rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap();
    db.execute_batch(&format!(
        "CREATE TRIGGER hold BEFORE UPDATE ON reminders WHEN NEW.id = '{}'
         BEGIN SELECT RAISE(ABORT, 'held'); END",
        ids[1]
    ))
    .unwrap();

    let stderr = refused(
        &app_data,
        &vault,
        &["reminders", "bulk-dismiss", ids[0], ids[1]],
    );

    assert!(
        stderr.ends_with(
            " (1 of 2 reminders were dismissed before it; run the command again to dismiss the rest)\n"
        ),
        "{stderr}"
    );
    db.execute_batch("DROP TRIGGER hold").unwrap();
    let dismissed = cli(
        &app_data,
        &vault,
        &["reminders", "bulk-dismiss", ids[0], ids[1]],
    );
    assert_eq!(dismissed, json!({ "success": true, "dismissedCount": 2 }));
}
