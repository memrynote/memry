//! The vault settings through the IPC a renderer calls, on a mock app over a real vault (#3530
//! 13m-7a, 13m-7b): the contract's field names, a write every window hears as
//! `vault:config-changed`, the journal days moved with a new format or folder, new exclude
//! patterns saved with every note kept, and a refused change with nothing written or sent.

use std::fs;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use crate::support::Mocked;
use memry_desktop::vault::config::read_vault_config;
use memry_desktop::vault::consumer::VaultTier;
use memry_tauri::events::VaultConfigChangedEvent;
use memry_tauri::shell::vault_boot::forward_config_changes;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{Listener, Manager};
use tauri_specta::Event;
use tauri_specta::{ErrorHandlingMode, collect_commands};

const INITIAL: &str = r#"{"journalFolder":"/Daily/","preferences":{"theme":"dark"}}"#;
type ConfigEvents = Arc<Mutex<Vec<Value>>>;

fn opened() -> (Mocked, ConfigEvents) {
    opened_with(INITIAL)
}

fn opened_with(config: &str) -> (Mocked, ConfigEvents) {
    // As `registry::builder` lists them, with its error handling.
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::vault::vault_get_config::<MockRuntime>,
            memry_tauri::commands::vault::vault_update_config::<MockRuntime>,
            memry_tauri::commands::journal::journal_create_entry::<MockRuntime>,
            memry_tauri::commands::journal::journal_update_entry::<MockRuntime>,
            memry_tauri::commands::folders::notes_get_folders::<MockRuntime>,
            memry_tauri::commands::folders::notes_rename_folder::<MockRuntime>,
            memry_tauri::commands::folders::notes_delete_folder::<MockRuntime>,
        ]);
    let mocked = Mocked::open(
        &[
            (".memry/config.json", config),
            ("Daily/2025-01-02.md", "A day.\n"),
        ],
        commands,
    );
    let heard = ConfigEvents::default();
    let sink = heard.clone();
    mocked
        .webview
        .listen_any(VaultConfigChangedEvent::NAME, move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });
    (mocked, heard)
}

#[test]
fn a_write_answers_the_settings_and_every_window_hears_them() {
    let (mocked, heard) = opened();
    let read = mocked.invoke("vault_get_config", json!({})).unwrap();
    assert_eq!(read["journalFolder"], "Daily");

    let written = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalShowInSidebar": true, "defaultNoteFolder": "inbox" } }),
        )
        .unwrap();
    let mut expected = read.clone();
    expected["journalShowInSidebar"] = json!(true);
    expected["defaultNoteFolder"] = json!("inbox");
    assert_eq!(written, expected);
    assert_eq!(*heard.lock().unwrap(), [expected]);
    let file: Value =
        serde_json::from_slice(&fs::read(mocked.vault.join(".memry/config.json")).unwrap())
            .unwrap();
    assert_eq!(file["preferences"], json!({ "theme": "dark" }));
}

fn observed(config: &str) -> (Mocked, ConfigEvents) {
    let (mocked, heard) = opened_with(config);
    let app = mocked.webview.app_handle();
    forward_config_changes(
        app.clone(),
        &mocked.session(),
        &app.state::<Arc<VaultTier>>(),
    );
    (mocked, heard)
}

fn replace_config(mocked: &Mocked, value: &Value) {
    let config = mocked.vault.join(".memry/config.json");
    let staged = config.with_file_name(".pending-config");
    fs::write(&staged, value.to_string()).unwrap();
    fs::rename(staged, config).unwrap();
}

fn listed(mocked: &Mocked, path: &str) -> bool {
    let folders = mocked.invoke("notes_get_folders", json!({})).unwrap();
    folders
        .as_array()
        .unwrap()
        .iter()
        .any(|f| f["path"] == path)
}

fn mixed_edit() -> (Mocked, ConfigEvents, Value) {
    let (mocked, heard) = observed(r#"{"journalFolder":"Daily","excludePatterns":["Private"]}"#);
    fs::create_dir(mocked.vault.join("Private")).unwrap();
    fs::create_dir(mocked.vault.join("Other")).unwrap();
    let mut expected = mocked.invoke("vault_get_config", json!({})).unwrap();
    assert_eq!(expected["excludePatterns"], json!(["Private"]));
    assert!(!listed(&mocked, "Private"));
    assert!(!listed(&mocked, "Daily"));
    assert!(listed(&mocked, "Other"));

    replace_config(
        &mocked,
        &json!({"journalShowInSidebar": true, "journalFolder": "Other", "excludePatterns": []}),
    );
    crate::inbox::wait_until("external sidebar enabled", || {
        !heard.lock().unwrap().is_empty()
    });
    expected["journalShowInSidebar"] = json!(true);
    assert_eq!(heard.lock().unwrap()[0], expected);
    (mocked, heard, expected)
}

#[test]
fn sidebar_folder_reads_keep_the_applied_excludes_and_journal_path() {
    let (mocked, heard, _) = mixed_edit();
    let private_visible = listed(&mocked, "Private");
    assert!(listed(&mocked, "Daily"));
    replace_config(
        &mocked,
        &json!({"journalShowInSidebar": false, "journalFolder": "Other", "excludePatterns": []}),
    );
    crate::inbox::wait_until("external sidebar hidden", || {
        heard.lock().unwrap().len() >= 2
    });
    let daily_visible = listed(&mocked, "Daily");
    let other_visible = listed(&mocked, "Other");
    fs::remove_file(mocked.vault.join(".memry/config.json")).unwrap();
    let fallback = read_vault_config(&mocked.vault);
    mocked.session().close();
    assert_eq!(
        (
            private_visible,
            daily_visible,
            other_visible,
            fallback.exclude_patterns
        ),
        (false, false, true, vec!["Private".to_owned()])
    );
}

#[test]
fn sidebar_unrelated_save_does_not_adopt_the_external_excludes() {
    let (mocked, heard, mut expected) = mixed_edit();
    let saved = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "defaultNoteFolder": "inbox" } }),
        )
        .unwrap();
    expected["defaultNoteFolder"] = json!("inbox");
    let file = mocked.vault.join(".memry/config.json");
    let disk: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    assert_eq!(disk["defaultNoteFolder"], "inbox");
    assert_eq!(disk["journalFolder"], "Other");
    assert_eq!(disk["excludePatterns"], json!([]));
    let open = mocked.session().current().unwrap();
    assert!(open.vault.excluded().covers("Private/x.md"));
    drop(open);
    let read = mocked.invoke("vault_get_config", json!({})).unwrap();
    let private_visible = listed(&mocked, "Private");
    fs::remove_file(file).unwrap();
    let fallback = read_vault_config(&mocked.vault);
    mocked.session().close();
    assert_eq!(saved, expected);
    assert_eq!(heard.lock().unwrap()[1], expected);
    assert_eq!(read, expected);
    assert!(!private_visible);
    assert_eq!(fallback.exclude_patterns, ["Private"]);
}

#[test]
fn sidebar_explicit_change_applies_even_when_the_file_already_lists_the_new_patterns() {
    let (mocked, heard, mut expected) = mixed_edit();
    let saved = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "excludePatterns": [] } }),
        )
        .unwrap();
    expected["excludePatterns"] = json!([]);
    let open = mocked.session().current().unwrap();
    assert!(!open.vault.excluded().covers("Private/x.md"));
    assert!(listed(&mocked, "Private"));
    assert_eq!(saved, expected);
    assert_eq!(heard.lock().unwrap()[1], expected);
    assert_eq!(mocked.invoke("vault_get_config", json!({})).unwrap(), saved);
    mocked.session().close();
}

#[test]
fn sidebar_refetch_keeps_visibility_until_a_valid_object_removes_the_key() {
    let (mocked, heard) = observed(r#"{"journalFolder":"Daily"}"#);
    let shown = json!({"journalFolder": "Daily", "journalShowInSidebar": true});
    replace_config(&mocked, &shown);
    crate::inbox::wait_until("external sidebar enabled", || {
        !heard.lock().unwrap().is_empty()
    });
    let expected = heard.lock().unwrap()[0].clone();
    assert_eq!(expected["journalShowInSidebar"], true);
    let file = mocked.vault.join(".memry/config.json");
    let read = || mocked.invoke("vault_get_config", json!({})).unwrap();
    fs::remove_file(&file).unwrap();
    let missing = read();
    assert!(!file.exists());
    replace_config(&mocked, &shown);
    let restored = read();
    fs::write(&file, "{").unwrap();
    let malformed = read();
    assert_eq!(fs::read_to_string(&file).unwrap(), "{");
    replace_config(&mocked, &shown);
    let repaired = read();

    replace_config(&mocked, &json!({"journalFolder": "Daily"}));
    crate::inbox::wait_until("valid config without the key hides the journal", || {
        heard.lock().unwrap().len() >= 2
    });
    let hidden = read();
    mocked.session().close();
    assert_eq!(hidden["journalShowInSidebar"], false);
    assert_eq!(*heard.lock().unwrap(), [expected.clone(), hidden]);
    assert_eq!(missing, expected, "missing config");
    assert_eq!(restored, expected, "restored after deletion");
    assert_eq!(malformed, expected, "malformed config");
    assert_eq!(repaired, expected, "restored after malformed config");
}

#[test]
fn atomic_replacements_publish_only_sidebar_changes_over_the_last_app_settings() {
    let (mocked, heard) = observed(INITIAL);
    let mut expected = mocked.invoke("vault_get_config", json!({})).unwrap();
    assert_eq!(expected["journalFolder"], "Daily");
    let config = mocked.vault.join(".memry/config.json");
    let replace = |visible: bool| {
        let other = json!({
            "journalShowInSidebar": visible,
            "journalFolder": "Other",
            "journalDateFormat": "YYYY",
            "excludePatterns": ["Daily"],
            "defaultNoteFolder": "External",
            "attachmentsFolder": "Elsewhere"
        });
        replace_config(&mocked, &other);
    };
    replace(true);
    crate::inbox::wait_until("external sidebar enabled", || {
        !heard.lock().unwrap().is_empty()
    });
    expected["journalShowInSidebar"] = json!(true);
    assert_eq!(
        heard.lock().unwrap().as_slice(),
        std::slice::from_ref(&expected)
    );
    let open = mocked.session().current().unwrap();
    assert!(!open.vault.excluded().covers("Daily/2025-01-02.md"));
    drop(open);

    fs::write(&config, expected.to_string()).unwrap();
    let written = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalShowInSidebar": false, "defaultNoteFolder": "inbox" } }),
        )
        .unwrap();
    replace(true);
    crate::inbox::wait_until("external change after app write", || {
        heard.lock().unwrap().len() >= 3
    });
    let mut shown = written.clone();
    shown["journalShowInSidebar"] = json!(true);
    replace(false);
    crate::inbox::wait_until("external sidebar disabled", || {
        heard.lock().unwrap().len() >= 4
    });
    assert_eq!(
        *heard.lock().unwrap(),
        [expected, written.clone(), shown, written]
    );
    mocked.session().close();
}

/// A new journal folder moves the days into it before it is saved, and every window hears it.
#[test]
fn a_journal_folder_change_moves_the_days_and_sends_the_new_folder() {
    let (mocked, heard) = opened();
    let answer = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalFolder": "Diary" } }),
        )
        .unwrap();
    assert_eq!(answer["journalFolder"], "Diary");
    assert_eq!(*heard.lock().unwrap(), [answer]);
    assert!(!mocked.vault.join("Daily/2025-01-02.md").exists());
    assert_eq!(
        fs::read_to_string(mocked.vault.join("Diary/2025-01-02.md")).unwrap(),
        "A day.\n"
    );
}

/// A folder the days cannot live in, and the journal folder respelled in case only, are each
/// refused in their own words, which Settings shows, and nothing is sent.
#[test]
fn a_journal_folder_the_days_cannot_live_in_is_refused_in_words() {
    let (mocked, heard) = opened();
    let refusals = [
        (
            ".hidden",
            "journal_folder_invalid",
            "The journal can't be kept in this folder",
        ),
        (
            "daily",
            "journal_folder_respelled",
            "The journal folder name differs only in",
        ),
    ];
    for (folder, code, words) in refusals {
        let refused = mocked
            .invoke(
                "vault_update_config",
                json!({ "config": { "journalFolder": folder } }),
            )
            .unwrap_err();
        assert_eq!(
            (&refused["kind"], &refused["code"]),
            (&json!("invalid"), &json!(code))
        );
        assert!(
            refused["message"].as_str().unwrap().starts_with(words),
            "{refused}"
        );
    }
    assert!(mocked.vault.join("Daily/2025-01-02.md").exists());
    assert!(heard.lock().unwrap().is_empty());
}

/// New exclude patterns are saved and sent, and the note in the folder they now drop keeps its
/// row: the watcher restarts on them, and nothing is deleted.
#[test]
fn an_exclude_change_is_saved_sent_and_keeps_the_notes() {
    let (mocked, heard) = opened();
    let answer = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "excludePatterns": ["Daily"] } }),
        )
        .unwrap();
    assert_eq!(answer["excludePatterns"], json!(["Daily"]));
    assert_eq!(*heard.lock().unwrap(), [answer]);
    let file: Value =
        serde_json::from_slice(&fs::read(mocked.vault.join(".memry/config.json")).unwrap())
            .unwrap();
    assert_eq!(file["excludePatterns"], json!(["Daily"]));
    let open = mocked.session().current().unwrap();
    let row = open
        .vault
        .note_files()
        .by_path("Daily/2025-01-02.md")
        .unwrap();
    assert!(row.is_some());
}

/// With no vault open a read answers Electron's fallback, which has no exclude patterns, and a
/// write is refused.
#[test]
fn with_no_vault_open_a_read_answers_the_fallback_and_a_write_is_refused() {
    let (mocked, heard) = opened();
    mocked.session().close();
    let read = mocked.invoke("vault_get_config", json!({})).unwrap();
    assert_eq!(
        (&read["excludePatterns"], &read["journalFolder"]),
        (&json!([]), &json!("journal"))
    );
    let refused = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalShowInSidebar": true } }),
        )
        .unwrap_err();
    assert_eq!(refused["code"], "no_vault_open");
    assert!(heard.lock().unwrap().is_empty());
}

/// The journal folder again, in another spelling, is no change: nothing is written or sent.
#[test]
fn the_current_journal_folder_again_writes_and_sends_nothing() {
    let (mocked, heard) = opened();
    let before = fs::read(mocked.vault.join(".memry/config.json")).unwrap();
    let answer = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalFolder": "Daily/" } }),
        )
        .unwrap();
    assert_eq!(answer["journalFolder"], "Daily");
    assert_eq!(
        fs::read(mocked.vault.join(".memry/config.json")).unwrap(),
        before
    );
    assert!(heard.lock().unwrap().is_empty());
}

/// A new date format renames the day files to it before it is saved, and every window hears it.
#[test]
fn a_date_format_change_renames_the_days_and_sends_the_new_format() {
    let (mocked, heard) = opened();
    let answer = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalDateFormat": "YYYY-MM-DD dddd" } }),
        )
        .unwrap();
    assert_eq!(answer["journalDateFormat"], "YYYY-MM-DD dddd");
    assert_eq!(*heard.lock().unwrap(), [answer]);
    assert!(!mocked.vault.join("Daily/2025-01-02.md").exists());
    assert_eq!(
        fs::read_to_string(mocked.vault.join("Daily/2025-01-02 Thursday.md")).unwrap(),
        "A day.\n"
    );
}

/// A day that cannot take the new format's name refuses the format with the count Settings
/// shows, the day keeps its name, and nothing is sent.
#[test]
fn a_format_a_day_cannot_take_is_refused_with_the_count() {
    let (mocked, heard) = opened();
    fs::write(
        mocked.vault.join("Daily/2025-01-02 Thursday.md"),
        "A note.\n",
    )
    .unwrap();
    let refused = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "journalDateFormat": "YYYY-MM-DD dddd" } }),
        )
        .unwrap_err();
    assert_eq!(
        (&refused["kind"], &refused["code"]),
        (&json!("storage"), &json!("journal_days_not_renamed"))
    );
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .contains("some journal days (1) couldn't be moved."),
        "{refused}"
    );
    assert_eq!(
        fs::read_to_string(mocked.vault.join("Daily/2025-01-02.md")).unwrap(),
        "A day.\n"
    );
    assert!(heard.lock().unwrap().is_empty());
}

/// A journal folder that cannot be listed refuses the format with a message Settings can show,
/// not the system error's text.
#[cfg(unix)]
#[test]
fn a_journal_folder_that_cannot_be_listed_is_refused_in_words() {
    use std::os::unix::fs::PermissionsExt as _;

    let (mocked, heard) = opened();
    let daily = mocked.vault.join("Daily");
    fs::set_permissions(&daily, fs::Permissions::from_mode(0o000)).unwrap();
    let refused = mocked.invoke(
        "vault_update_config",
        json!({ "config": { "journalDateFormat": "YYYY-MM-DD dddd" } }),
    );
    fs::set_permissions(&daily, fs::Permissions::from_mode(0o755)).unwrap();

    let refused = refused.unwrap_err();
    assert_eq!(
        (&refused["kind"], &refused["code"]),
        (&json!("storage"), &json!("journal_unlisted"))
    );
    assert!(
        refused["message"]
            .as_str()
            .unwrap()
            .starts_with("The journal folder couldn't be read"),
        "{refused}"
    );
    assert!(heard.lock().unwrap().is_empty());
}

/// The journal folder moved outside the app: once the watcher's batch is applied, the setting
/// follows it, and every window hears the folder that followed.
#[test]
fn a_journal_folder_moved_outside_is_followed_and_every_window_hears_it() {
    let (mocked, heard) = opened();
    fs::rename(mocked.vault.join("Daily"), mocked.vault.join("Diary")).unwrap();
    let deadline = Instant::now() + Duration::from_secs(10);
    while heard.lock().unwrap().is_empty() {
        assert!(Instant::now() < deadline, "the follow was not heard");
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(500));
    let heard = heard.lock().unwrap();
    assert_eq!(heard.len(), 1, "{heard:?}");
    assert_eq!(heard[0]["journalFolder"], "Diary");
}

/// The journal folder moved outside the app while the settings could not be read, so the
/// watcher's batch followed nothing: each command that has the setting follow first lets every
/// window hear the folder that followed, whether it then goes through, changes nothing or is
/// refused.
#[test]
fn a_command_that_follows_the_journal_folder_first_is_heard() {
    // The command, its arguments, and the journal folder every window hears.
    let commands: [(&str, Value, &str); 7] = [
        (
            "journal_create_entry",
            json!({ "input": { "date": "2025-01-07" } }),
            "Diary",
        ),
        (
            "journal_update_entry",
            json!({ "input": { "date": "2025-01-07", "content": "Typed." } }),
            "Diary",
        ),
        (
            "notes_rename_folder",
            json!({ "oldPath": "Apart", "newPath": "Moved" }),
            "Diary",
        ),
        ("notes_delete_folder", json!({ "path": "Diary" }), "Diary"),
        (
            "vault_update_config",
            json!({ "config": { "preferences": { "theme": "dark" } } }),
            "Diary",
        ),
        (
            "vault_update_config",
            json!({ "config": { "journalFolder": "canvases" } }),
            "Diary",
        ),
        (
            "vault_update_config",
            json!({ "config": { "journalFolder": "Other" } }),
            "Other",
        ),
    ];
    for (command, args, folder) in commands {
        let (mocked, heard) = opened();
        let config = mocked.vault.join(".memry/config.json");
        let saved = fs::read_to_string(&config).unwrap();
        fs::write(&config, "{").unwrap();
        fs::create_dir(mocked.vault.join("Apart")).unwrap();
        fs::rename(mocked.vault.join("Daily"), mocked.vault.join("Diary")).unwrap();
        let deadline = Instant::now() + Duration::from_secs(10);
        while !held(&mocked) {
            assert!(Instant::now() < deadline, "{command}: the day was not held");
            std::thread::sleep(Duration::from_millis(50));
        }
        std::thread::sleep(Duration::from_millis(500));
        fs::write(&config, saved).unwrap();
        assert!(heard.lock().unwrap().is_empty(), "{command}");
        let _ = mocked.invoke(command, args.clone());
        let heard = heard.lock().unwrap();
        assert_eq!(heard.len(), 1, "{command} {args}: {heard:?}");
        assert_eq!(heard[0]["journalFolder"], folder, "{command} {args}");
    }
}

/// Whether the watcher took the day's move: its row at the moved folder.
fn held(mocked: &Mocked) -> bool {
    let open = mocked.session().current().unwrap();
    open.vault
        .note_files()
        .list_paths()
        .unwrap()
        .iter()
        .any(|(_, path)| path == "Diary/2025-01-02.md")
}
