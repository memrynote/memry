use std::fs;

use memry_desktop::session::OpenSource;
use memry_desktop::vault::config::read_vault_config;
use serde_json::{Value, json};

use super::{listed, mixed_edit, observed, replace_config};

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
fn explicit_excludes_matching_disk_apply_now_and_after_reopen() {
    save_excludes(json!([]), false);
}

#[test]
fn explicit_excludes_matching_the_open_survive_reopen() {
    save_excludes(json!(["Private"]), true);
}

fn save_excludes(patterns: Value, excluded: bool) {
    let (mocked, heard, mut expected) = mixed_edit();
    let saved = mocked
        .invoke(
            "vault_update_config",
            json!({ "config": { "excludePatterns": patterns } }),
        )
        .unwrap();
    expected["excludePatterns"] = patterns;
    assert_eq!(saved, expected);
    if !excluded {
        assert_eq!(heard.lock().unwrap()[1], expected);
    }
    assert_eq!(mocked.invoke("vault_get_config", json!({})).unwrap(), saved);
    let session = mocked.session();
    let state = || {
        let open = session.current().unwrap();
        (
            open.vault.excluded().covers("Private/x.md"),
            listed(&mocked, "Private"),
        )
    };
    assert_eq!(state(), (excluded, !excluded));
    let disk: Value =
        serde_json::from_slice(&fs::read(mocked.vault.join(".memry/config.json")).unwrap())
            .unwrap();
    session.close();
    session.open(&mocked.vault, OpenSource::Select).unwrap();
    let reopened = mocked.invoke("vault_get_config", json!({})).unwrap();
    let after = state();
    session.close();
    assert_eq!(disk["excludePatterns"], saved["excludePatterns"]);
    assert_eq!(reopened["excludePatterns"], saved["excludePatterns"]);
    assert_eq!(after, (excluded, !excluded));
}

#[test]
fn format_only_save_preserves_an_external_journal_folder() {
    journal_edit(
        "Other",
        "YYYY-MM-DD",
        json!({"journalDateFormat": "YYYY-MM-DD dddd"}),
        "Other",
    );
}

#[test]
fn folder_only_save_preserves_an_external_journal_format() {
    journal_edit(
        "Daily",
        "YYYY-MM-DD dddd",
        json!({"journalFolder": "Diary"}),
        "Diary",
    );
}

fn journal_edit(folder: &str, format: &str, patch: Value, destination: &str) {
    let (mocked, heard) = observed(r#"{"journalFolder":"Daily"}"#);
    let external = json!({"journalFolder": folder, "journalDateFormat": format});
    replace_config(&mocked, &external);
    let result = mocked.invoke("vault_update_config", json!({"config": patch}));
    let disk: Value =
        serde_json::from_slice(&fs::read(mocked.vault.join(".memry/config.json")).unwrap())
            .unwrap();
    let original = "Daily/2025-01-02.md";
    let target = format!("{destination}/2025-01-02 Thursday.md");
    let day = match result {
        Ok(saved) => {
            assert_eq!(disk["journalFolder"], destination);
            assert_eq!(disk["journalDateFormat"], "YYYY-MM-DD dddd");
            assert_eq!(saved["journalFolder"], disk["journalFolder"]);
            assert_eq!(saved["journalDateFormat"], disk["journalDateFormat"]);
            assert!(!mocked.vault.join(original).exists());
            target.as_str()
        }
        Err(_) => {
            assert_eq!(disk, external);
            assert!(heard.lock().unwrap().is_empty());
            assert!(!mocked.vault.join(&target).exists());
            original
        }
    };
    assert_eq!(
        fs::read_to_string(mocked.vault.join(day)).unwrap(),
        "A day.\n"
    );
    assert!(
        mocked
            .session()
            .current()
            .unwrap()
            .vault
            .note_files()
            .by_path(day)
            .unwrap()
            .is_some()
    );
    assert!(!mocked.vault.join("Daily/2025-01-02 Thursday.md").exists());
    assert!(!mocked.vault.join("Diary/2025-01-02.md").exists());
    mocked.session().close();
}
