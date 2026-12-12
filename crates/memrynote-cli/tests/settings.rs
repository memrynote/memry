//! `settings` and `locale` on a vault the app has written (`deliberate-differences.json`, the
//! `settings` entry): the real binary reads the app's own settings with no device key and never
//! writes, and every write is refused with nothing changed.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_core::api::vault::Vault;
use memry_desktop::seams::secure_store::read_device_public;
use memry_desktop::session::{HeadlessOpen, open_headless};
use serde_json::{Map, Value, json};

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

fn refused(app_data: &Path, vault: &Path, args: &[&str]) -> String {
    let out = run(app_data, vault, args);
    assert_eq!(out.status.code(), Some(1), "{args:?} exit");
    assert!(out.stdout.is_empty(), "{args:?} printed to stdout");
    String::from_utf8(out.stderr).expect("utf-8 stderr")
}

/// A vault the command line created, with the app data folder holding `device-id.pub`.
fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    cli(&app_data, &vault, &["settings", "list"]);
    (tmp, app_data, vault)
}

fn open(vault: &Path) -> Vault {
    match open_headless(vault).expect("open") {
        HeadlessOpen::Opened(vault) => vault,
        _ => panic!("the vault did not open"),
    }
}

fn patch(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => unreachable!(),
    }
}

/// The app writes a synced field, a local field, a flat key and a corrupt blob; the command line
/// shows what the app shows, with the app's defaults under it, and leaves the corrupt blob as it
/// found it.
#[test]
fn reads_show_the_apps_settings_and_write_nothing() {
    let (_tmp, app_data, vault) = setup();
    {
        let opened = open(&vault);
        let device = read_device_public(&app_data).expect("device");
        let app = opened.app_settings_for(&device);
        app.set_group(
            "general",
            patch(json!({ "theme": "dark", "language": "fr" })),
        )
        .unwrap();
        app.set_group("tasks", patch(json!({ "staleInboxDays": 9 })))
            .unwrap();
        app.set_group("editor", patch(json!({ "width": "wide" })))
            .unwrap();
        app.set_local_text("ai.enabled", "false").unwrap();
        app.set_local("graphViews", &json!({ "views": [{ "id": "v" }] }))
            .unwrap();
    }
    corrupt(&vault, "keyboard");

    let general = cli(&app_data, &vault, &["settings", "group", "general"]);
    assert_eq!(general["theme"], "dark");
    assert_eq!(general["accentColor"], "#f97316", "the app's default");
    assert_eq!(cli(&app_data, &vault, &["locale", "get"]), "fr");
    assert_eq!(
        cli(&app_data, &vault, &["settings", "group", "tasks"])["staleInboxDays"],
        9
    );
    assert_eq!(
        cli(&app_data, &vault, &["settings", "ai"]),
        json!({ "enabled": false })
    );
    assert_eq!(
        cli(&app_data, &vault, &["settings", "group", "graphViews"]),
        json!({ "views": [{ "id": "v" }], "lastState": null })
    );
    let row = cli(&app_data, &vault, &["settings", "get", "ai.enabled"]);
    assert_eq!(row["key"], "ai.enabled");
    assert_eq!(row["value"], false);
    assert!(row["modifiedAt"].as_str().unwrap().ends_with('Z'), "{row}");
    let keys: Vec<Value> = cli(&app_data, &vault, &["settings", "list"])
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["key"].clone())
        .collect();
    // `general`'s fields here are synced, so the synced item holds them and no local row does.
    assert_eq!(
        keys,
        json!(["ai.enabled", "editor", "graphViews", "keyboard", "tasks"])
            .as_array()
            .unwrap()
            .clone()
    );

    let warning = |group: &str| {
        format!(
            "Warning: the settings group `{group}` cannot be read; showing its defaults and leaving it unchanged.\n"
        )
    };
    let read = run(&app_data, &vault, &["settings", "group", "tasks"]);
    assert!(read.stderr.is_empty(), "a readable group warns of nothing");
    let read = run(&app_data, &vault, &["settings", "group", "keyboard"]);
    assert_eq!(String::from_utf8_lossy(&read.stderr), warning("keyboard"));
    corrupt(&vault, "tagSearches");
    let read = run(&app_data, &vault, &["settings", "group", "tagSearches"]);
    assert_eq!(
        String::from_utf8_lossy(&read.stderr),
        warning("tagSearches")
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&read.stdout).unwrap(),
        json!({ "searches": [] })
    );

    let editor = cli(&app_data, &vault, &["settings", "group", "editor"]);
    assert_eq!(
        editor["width"], "normal",
        "an older build's width reads as the app reads it"
    );
    let keyboard = cli(&app_data, &vault, &["settings", "group", "keyboard"]);
    assert_eq!(
        keyboard["overrides"],
        json!({}),
        "a corrupt blob reads as the defaults"
    );
    assert_eq!(
        stored(&vault, "keyboard").as_deref(),
        Some("{not json"),
        "and stays"
    );
}

/// The groups are the TypeScript's names in its order; the app's secret group is not one.
#[test]
fn groups_are_the_typescripts_names_and_the_secret_group_is_unknown() {
    let (_tmp, app_data, vault) = setup();
    let names: Vec<Value> = cli(&app_data, &vault, &["settings", "groups"])
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["name"].clone())
        .collect();
    assert_eq!(
        Value::Array(names),
        json!([
            "general",
            "editor",
            "tasks",
            "keyboard",
            "sync",
            "backup",
            "graph",
            "calendar",
            "calendar.google",
            "calendar.ics",
            "calendar.caldav",
            "voiceTranscription",
            "journal",
            "tabs",
            "noteEditor",
            "features",
            "inbox",
            "sticky",
            "graphViews",
            "tagSearches",
            "sidebar"
        ])
    );
    assert_eq!(
        refused(&app_data, &vault, &["settings", "group", "ai-inline"]),
        "Unknown settings group: ai-inline\n"
    );
}

/// Every write exits 1 with the desktop-app message once its arguments pass, and the vault's
/// settings and `config.json` stay byte for byte.
#[test]
fn writes_are_refused_and_change_nothing() {
    let (_tmp, app_data, vault) = setup();
    {
        let opened = open(&vault);
        let device = read_device_public(&app_data).expect("device");
        opened
            .app_settings_for(&device)
            .set_local_text("ai.enabled", "true")
            .unwrap();
    }
    let config = vault.join(".memry").join("config.json");
    let before = (
        cli(&app_data, &vault, &["settings", "list"]),
        cli(&app_data, &vault, &["settings", "groups"]),
        std::fs::read(&config).ok(),
    );
    let settings = "Changing settings needs the desktop app: it checks each value and syncs it to your other devices. Change it in Memry's Settings.\n";
    for args in [
        &["settings", "set", "ai.enabled", "false"][..],
        &["settings", "delete", "ai.enabled", "--yes"],
        &["settings", "set-group", "general", r#"{"theme":"dark"}"#],
        &["settings", "set-ai", "false"],
        &["settings", "set-ai", " true "],
    ] {
        assert_eq!(refused(&app_data, &vault, args), settings, "{args:?}");
    }
    assert_eq!(
        refused(&app_data, &vault, &["locale", "set", "fr"]),
        "Changing the language needs the desktop app: it switches the app's language and syncs it to your other devices. Change it in Memry's Settings.\n"
    );
    let after = (
        cli(&app_data, &vault, &["settings", "list"]),
        cli(&app_data, &vault, &["settings", "groups"]),
        std::fs::read(&config).ok(),
    );
    assert_eq!(before, after);
}

fn data_db(vault: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(vault.join(".memry/core/data.db")).expect("data.db")
}

fn corrupt(vault: &Path, key: &str) {
    put(vault, key, "{not json");
}

/// A `local_settings` row as an Electron import or an older build leaves it.
fn put(vault: &Path, key: &str, text: &str) {
    data_db(vault)
        .execute(
            "INSERT OR REPLACE INTO local_settings (key, value, updated_at) VALUES (?1, ?2, 1)",
            [key, text],
        )
        .expect("put");
}

fn stored(vault: &Path, key: &str) -> Option<String> {
    data_db(vault)
        .query_row(
            "SELECT value FROM local_settings WHERE key = ?1",
            [key],
            |row| row.get(0),
        )
        .ok()
}

/// The inline AI row may still hold an Electron plaintext API key (the app moves it to the
/// keychain only when it reads it). `settings list` and `settings get` print it masked as the
/// app shows it, and no output carries the key.
#[test]
fn the_inline_ai_key_never_reaches_the_output() {
    let (_tmp, app_data, vault) = setup();
    let masked = "\u{2022}".repeat(8);
    let leaks = |args: &[&str]| {
        let out = run(&app_data, &vault, args);
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
        assert!(
            !text.contains("sk-secret"),
            "{args:?} printed the key: {text}"
        );
        out
    };
    let get = || {
        let out = leaks(&["settings", "get", "ai-inline"]);
        serde_json::from_slice::<Value>(&out.stdout).unwrap()["value"].clone()
    };

    put(
        &vault,
        "ai-inline",
        r#"{"provider":"openai","apiKey":"sk-secret","model":"gpt-4o"}"#,
    );
    assert_eq!(
        get(),
        json!({ "provider": "openai", "apiKey": masked, "model": "gpt-4o" })
    );
    let list = leaks(&["settings", "list"]);
    let list: Value = serde_json::from_slice(&list.stdout).unwrap();
    assert_eq!(list[0]["key"], "ai-inline");
    assert_eq!(list[0]["value"]["apiKey"], masked);
    leaks(&["settings", "group", "ai-inline"]);
    leaks(&["settings", "groups"]);

    put(&vault, "ai-inline", r#"{"provider":"ollama","apiKey":""}"#);
    assert_eq!(get(), json!({ "provider": "ollama", "apiKey": "" }));
    for shape in ["sk-secret", r#""sk-secret""#, r#"["sk-secret"]"#] {
        put(&vault, "ai-inline", shape);
        assert_eq!(get(), json!(masked), "{shape}");
        leaks(&["settings", "list"]);
    }
}
