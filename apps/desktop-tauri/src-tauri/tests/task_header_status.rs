//! A task write through the IPC a renderer calls moves its note's header status in the note's
//! file, which the property panel reads, not only in its record (#6633): core refreshes the
//! record (`note_status::refresh`), and the file takes the value, as Electron's
//! `syncHeaderStatusForTask` writes it through `mergeEntityProperties`
//! (`tasks/publisher.ts:58,85`, `notes/header-status.ts:85`). On a mock app over a real vault,
//! vault tier, write-back and note index.
//!
//! The same holds for a task write no task command makes (#6727): a checkbox ticked in the
//! file (`reconcile-markdown-tasks.ts:44`) and an agent's checklist (`handles-adapter.ts:107`)
//! move the status the file shows too.

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::agent_tools::{chat, checklists_become_tasks, write};
use crate::inbox::wait_until;
use crate::support::{Mocked, WAIT};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::notes::property_definitions::{EnsuredType, PropertyDefinitions};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::session::OpenVault;
use memry_desktop::vault::hash::content_hash;
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::collect_commands;

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct Fixture {
    mocked: Mocked,
    id: String,
    _keys: tempfile::TempDir,
}

/// `Plan.md` holding a status property no task has set yet, declared as a status, and a webview
/// whose IPC routes the commands under test.
fn opened() -> Fixture {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::properties::properties_get::<MockRuntime>,
            memry_tauri::commands::task_projects::tasks_project_create::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_complete::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_create::<MockRuntime>,
        ]);
    let note = "---\nStatus: Not started\n---\nThe body.\n";
    let mocked = Mocked::open(&[("Plan.md", note)], commands);
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let identity = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    identity
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    mocked.webview.app_handle().manage(identity);
    let open = mocked.session().current().unwrap();
    PropertyDefinitions::open(&open, mocked.store.clone())
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let id = open
        .vault
        .note_files()
        .by_path("Plan.md")
        .unwrap()
        .expect("a row for Plan.md")
        .note_id;
    Fixture {
        mocked,
        id,
        _keys: keys,
    }
}

impl Fixture {
    fn landed(&self, cmd: &str, input: Value) -> Value {
        let answer = self
            .mocked
            .invoke(cmd, json!({ "input": input }))
            .unwrap_or_else(|error| panic!("{cmd}: {error}"));
        assert_eq!(answer["success"], true, "{cmd}: {answer}");
        answer
    }

    fn task(&self, project: &str, title: &str) -> String {
        let input = json!({ "projectId": project, "title": title, "sourceNoteId": self.id });
        let task = self.landed("tasks_create", input);
        task["task"]["id"].as_str().unwrap().to_owned()
    }

    fn file(&self) -> String {
        fs::read_to_string(self.mocked.vault.join("Plan.md")).unwrap()
    }

    /// The status the property panel shows.
    fn panel(&self) -> Value {
        let values = self
            .mocked
            .invoke("properties_get", json!({ "entityId": self.id }))
            .unwrap();
        let status = values
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["name"] == "Status");
        status.expect("a Status row")["value"].clone()
    }

    /// The note's file and its panel come to `status`.
    fn shows(&self, status: &str) {
        let line = format!("Status: {status}\n");
        wait_until(&format!("the file says {status}: {}", self.file()), || {
            self.file().contains(&line)
        });
        assert_eq!(self.panel(), json!(status));
    }
}

#[test]
fn completing_a_notes_tasks_moves_the_status_its_file_and_panel_show() {
    let f = opened();
    let project = f.landed("tasks_project_create", json!({ "name": "Work" }));
    let project = project["project"]["id"].as_str().unwrap().to_owned();
    let (a, b) = (f.task(&project, "A"), f.task(&project, "B"));
    let held =
        format!("---\nStatus: Not started\n---\n- [ ] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &held).unwrap();
    let open = f.mocked.session().current().unwrap();
    wait_until("the note took its tasks", || {
        let row = open.vault.note_files().by_id(&f.id).unwrap().unwrap();
        row.content_hash == Some(content_hash(&held))
    });
    assert_eq!(f.panel(), json!("Not started"));

    f.landed("tasks_complete", json!({ "id": a }));
    f.shows("In Progress");
    f.landed("tasks_complete", json!({ "id": b }));
    f.shows("Done");
    wait_until(&format!("the lines are checked: {}", f.file()), || {
        f.file().contains("- [x] B")
    });
    assert!(
        f.file().starts_with("---\nStatus: Done\n---\n"),
        "{}",
        f.file()
    );
}

#[test]
fn a_checkbox_ticked_in_the_file_moves_the_status_the_file_shows() {
    let f = opened();
    let project = f.landed("tasks_project_create", json!({ "name": "Work" }));
    let project = project["project"]["id"].as_str().unwrap().to_owned();
    let (a, b) = (f.task(&project, "A"), f.task(&project, "B"));
    let open = f.mocked.session().current().unwrap();
    let took = |text: &str| {
        let text = text.to_owned();
        let open = open.clone();
        let id = f.id.clone();
        wait_until("the note took the file", move || {
            let row = open.vault.note_files().by_id(&id).unwrap().unwrap();
            row.content_hash == Some(content_hash(&text))
        });
    };
    let held =
        format!("---\nStatus: Not started\n---\n- [ ] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &held).unwrap();
    took(&held);

    let ticked =
        format!("---\nStatus: Not started\n---\n- [x] A {{task:{a}}}\n- [ ] B {{task:{b}}}\n");
    fs::write(f.mocked.vault.join("Plan.md"), &ticked).unwrap();
    f.shows("In Progress");
    assert!(f.file().contains("- [x] A"), "{}", f.file());
}

#[test]
fn an_agents_checklist_moves_the_status_its_note_file_shows() {
    let chat = chat();
    checklists_become_tasks(&chat);
    let open = chat.mocked.session().current().unwrap();
    PropertyDefinitions::open(&open, chat.mocked.store.clone())
        .unwrap()
        .ensure("Status", EnsuredType::Status)
        .unwrap();
    let path = chat.mocked.vault.join("Plan.md");
    fs::write(&path, "---\nStatus: Not started\n---\nThe body.\n").unwrap();
    let mut id = None;
    wait_until("a row for Plan.md", || {
        id = open
            .vault
            .note_files()
            .by_path("Plan.md")
            .unwrap()
            .map(|row| row.note_id);
        id.is_some()
    });
    let conversation = chat.create();

    let note = write(
        &chat,
        &conversation,
        "vault_update_note",
        json!({ "id": id, "mode": "append", "content_markdown": "- [x] A\n" }),
    );
    assert_eq!(
        note["created_tasks"].as_array().map(Vec::len),
        Some(1),
        "{note}"
    );
    file_says(&open, &path, id.as_deref().unwrap(), "Done");
}

/// Waits until the note's file at `path` opens with the header status `status`; a timeout names
/// the file and the status the note's record holds.
fn file_says(open: &OpenVault, path: &Path, id: &str, status: &str) {
    let head = format!("---\nStatus: {status}\n---\n");
    let deadline = Instant::now() + WAIT;
    loop {
        let file = fs::read_to_string(path).unwrap_or_default();
        if file.starts_with(&head) {
            return;
        }
        if Instant::now() > deadline {
            let record = open.vault.note_files().listed_by_id(id).unwrap();
            let record = record.map(|listed| listed.properties);
            panic!("the file does not say {status}: {file:?}, the record holds {record:?}");
        }
        std::thread::sleep(Duration::from_millis(50));
    }
}
