//! The desktop-API operations the agent reaches that Tauri lacked (Step 28, #3545), each through
//! the IPC a renderer calls over a real vault: `notes:get-positions`, `journal:getAllTags`,
//! `search:get-all-tags`, `settings:get`/`settings:set` and `inbox:link-to-note` of Electron's
//! handlers.

use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks_write::NewTaskInput;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_tauri::events::{InboxFiledEvent, SettingsChangedEvent};
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::{Event, collect_commands};

use crate::inbox::{Fixture, opened_using};
use crate::inbox_batch::{get, listen, take};
use crate::inbox_link::{ALPHA, id_at, lines, read};
use crate::support::WAIT;

fn opened(files: &[(&str, &str)]) -> Fixture {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::inbox::inbox_capture_text::<MockRuntime>,
            memry_tauri::commands::inbox::inbox_get::<MockRuntime>,
            memry_tauri::commands::inbox_file::inbox_link_to_note::<MockRuntime>,
            memry_tauri::commands::journal::journal_get_all_tags::<MockRuntime>,
            memry_tauri::commands::notes::notes_get_positions::<MockRuntime>,
            memry_tauri::commands::search::search_get_all_tags::<MockRuntime>,
            memry_tauri::commands::settings::settings_get::<MockRuntime>,
            memry_tauri::commands::settings::settings_set::<MockRuntime>,
        ]);
    opened_using(files, commands)
}

fn add_task(f: &Fixture, tags: &[&str]) {
    let open = f.mocked.session().current().unwrap();
    let store = f
        .mocked
        .webview
        .state::<Arc<DeviceIdentityStore>>()
        .inner()
        .clone();
    let tasks = open.vault.tasks(store).unwrap();
    let project = tasks
        .create_project(ProjectDraft {
            name: "Errands".to_owned(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .unwrap();
    tasks
        .create(NewTaskInput {
            title: "Buy milk".to_owned(),
            project_id: project,
            status_id: None,
            parent_id: None,
            priority: 0,
            description: None,
            due_date: None,
            due_time: None,
            start_date: None,
            repeat: None,
            repeat_from: None,
            tags: tags.iter().map(|tag| (*tag).to_owned()).collect(),
            linked_note_ids: Vec::new(),
            linked_canvas_ids: Vec::new(),
            source_note_id: None,
            position: None,
        })
        .unwrap();
}

/// `cmd`'s answer once the note index measured the files' header tags, which it does after the
/// open's walk: the answer equals `want` before the deadline, or the last answer is shown.
fn measured(f: &Fixture, cmd: &str, want: &Value) -> Value {
    let deadline = Instant::now() + WAIT;
    loop {
        let answer = f.ok(cmd, json!({}));
        if &answer == want || Instant::now() > deadline {
            return answer;
        }
        std::thread::sleep(Duration::from_millis(20));
    }
}

const TAGGED: [(&str, &str); 3] = [
    ("A.md", "---\ntags: [work, x]\n---\nA\n"),
    ("B.md", "---\ntags: [Work, x]\n---\nB\n"),
    ("C.md", "---\ntags: [x]\n---\nC\n"),
];

#[test]
fn get_positions_answers_the_folders_rows_in_order_as_electron_does() {
    let f = opened(&[("Work/a.md", "a"), ("Work/b.md", "b"), ("c.md", "c")]);
    let open = f.mocked.session().current().unwrap();
    let positions = open.vault.note_positions();
    positions
        .reorder("Work", vec!["Work/b.md".to_owned(), "Work/a.md".to_owned()])
        .unwrap();
    positions.reorder("", vec!["c.md".to_owned()]).unwrap();

    assert_eq!(
        f.ok("notes_get_positions", json!({ "folderPath": "Work" })),
        json!([
            { "path": "Work/b.md", "folderPath": "Work", "position": 0 },
            { "path": "Work/a.md", "folderPath": "Work", "position": 1 },
        ])
    );
    assert_eq!(
        f.ok("notes_get_positions", json!({ "folderPath": "" })),
        json!([{ "path": "c.md", "folderPath": "", "position": 0 }])
    );
    assert_eq!(
        f.ok("notes_get_positions", json!({ "folderPath": "None" })),
        json!([])
    );
}

#[test]
fn journal_all_tags_counts_each_notes_tag_by_fold_most_used_first() {
    let f = opened(&TAGGED);
    add_task(&f, &["x", "errand"]);

    // `min(tag)` of each fold: `Work` sorts before `work`. A task's tag is not a note's.
    let want = json!([{ "tag": "x", "count": 3 }, { "tag": "Work", "count": 2 }]);
    assert_eq!(measured(&f, "journal_get_all_tags", &want), want);
}

#[test]
fn search_all_tags_joins_the_notes_tasks_and_captures_tags_sorted() {
    let f = opened(&TAGGED);
    add_task(&f, &["Errand", "x"]);
    f.capture(json!({ "content": "Call the bank", "tags": ["later"] }));

    let want = json!(["Errand", "Work", "later", "x"]);
    assert_eq!(measured(&f, "search_get_all_tags", &want), want);
}

#[test]
fn settings_get_and_set_read_and_write_a_flat_keys_text_and_announce_it() {
    let f = opened(&[]);
    let heard = listen(&f, SettingsChangedEvent::NAME);
    let get = |key: &str| f.invoke("settings_get", json!({ "key": key }));

    assert_eq!(get("ai.summarizeAgent"), Ok(Value::Null));
    f.ok(
        "settings_set",
        json!({ "key": "ai.summarizeAgent", "value": "codex_cli" }),
    );
    // Stored as given, not as JSON: Electron's rows hold bare text.
    assert_eq!(get("ai.summarizeAgent"), Ok(json!("codex_cli")));
    assert_eq!(
        take(&heard),
        [json!({ "key": "ai.summarizeAgent", "fields": [] })]
    );

    // A group is read and written through its own commands, never as one raw row.
    let refused = f
        .invoke("settings_set", json!({ "key": "general", "value": "{}" }))
        .unwrap_err();
    assert_eq!(refused["code"], "settings_invalid_value");
    assert!(get("ai-inline").is_err());
    assert!(take(&heard).is_empty());
}

/// Electron's flat rows that another owner holds in Tauri: `settings_set` of one would answer
/// success and change nothing the app reads, and `settings_get` would read an empty or stale row.
/// Both refuse, and nothing is announced.
fn refused_both_ways(keys: &[&str]) {
    let f = opened(&[]);
    let heard = listen(&f, SettingsChangedEvent::NAME);
    for key in keys {
        let set = f.invoke("settings_set", json!({ "key": key, "value": "false" }));
        assert_eq!(
            set.unwrap_err()["code"],
            "settings_invalid_value",
            "set {key}"
        );
        let got = f.invoke("settings_get", json!({ "key": key }));
        assert_eq!(
            got.unwrap_err()["code"],
            "settings_invalid_value",
            "get {key}"
        );
    }
    assert!(take(&heard).is_empty());
}

#[test]
fn settings_get_and_set_refuse_a_field_of_a_group() {
    refused_both_ways(&[
        "journal.showSchedule",
        "journal.allYearsView",
        "tabs.tabCloseButton",
        "noteEditor.toolbarMode",
        "sidebar.showFiles",
        "sidebar.railOrder",
    ]);
}

#[test]
fn settings_get_and_set_refuse_a_path_of_the_synced_record() {
    refused_both_ways(&[
        "journal.defaultTemplate",
        "journal.weekdayTemplates",
        "calendar.defaultWriteTarget",
        "editor.calloutTypes",
    ]);
}

#[test]
fn settings_get_and_set_refuse_a_key_the_config_file_holds() {
    refused_both_ways(&["captureAllowedOrigins"]);
}

#[test]
fn settings_get_and_set_refuse_a_key_the_meta_table_holds() {
    refused_both_ways(&[
        "vault.crypto.verifier.v1",
        "sync.account-binding.v1",
        "tags.fieldRenameJob",
    ]);
}

#[test]
fn link_to_note_files_the_capture_as_a_link_into_the_note() {
    let f = opened(&[("Alpha.md", ALPHA)]);
    let alpha = id_at(&f, "Alpha.md");
    let filed = listen(&f, InboxFiledEvent::NAME);
    let answer = f.capture(json!({ "content": "Call the bank", "title": "Call the bank" }));
    let id = answer["item"]["id"].as_str().unwrap().to_owned();

    let response = f.ok(
        "inbox_link_to_note",
        json!({ "itemId": id, "noteId": alpha, "tags": ["money"], "options": null }),
    );

    assert_eq!(
        response,
        json!({ "success": true, "filedTo": alpha, "noteId": alpha })
    );
    assert_eq!(lines(&read(&f, "Alpha.md"), "- [[Call the bank]]"), 1);
    assert_eq!(get(&f, &id)["filedTo"], "Alpha.md");
    assert_eq!(
        take(&filed),
        vec![json!({ "id": id, "filedTo": "Alpha.md", "filedAction": "linked" })]
    );

    // Filed already: refused as `success: false`, nothing linked twice.
    let again = f.ok(
        "inbox_link_to_note",
        json!({ "itemId": id, "noteId": alpha }),
    );
    assert_eq!(again["success"], false);
    assert_eq!(lines(&read(&f, "Alpha.md"), "- [[Call the bank]]"), 1);
}

#[test]
fn link_to_note_rejects_a_tag_the_schema_refuses_without_filing() {
    let f = opened(&[("Alpha.md", ALPHA)]);
    let alpha = id_at(&f, "Alpha.md");
    let answer = f.capture(json!({ "content": "Call the bank" }));
    let id = answer["item"]["id"].as_str().unwrap().to_owned();

    let refused = f
        .invoke(
            "inbox_link_to_note",
            json!({ "itemId": id, "noteId": alpha, "tags": ["t".repeat(51)] }),
        )
        .unwrap_err();

    assert_eq!(refused["code"], "invalid_input");
    assert!(get(&f, &id)["filedAt"].is_null());
}
