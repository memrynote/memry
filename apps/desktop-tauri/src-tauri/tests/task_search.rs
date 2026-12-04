//! A task written through the IPC a renderer calls is in quick search as soon as the write
//! answers, under its new title after a rename, and gone after a delete, as Electron's search
//! projector keeps `fts_tasks` on every `task.upserted` and `task.deleted`
//! (`search-projector.ts:104-118,587-591`), not only after the next full reindex.

use std::sync::Arc;

use crate::search_support::until;
use crate::support::{MemoryStore, Mocked, WAIT};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::settings::SettingsService;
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

pub(crate) struct Fixture {
    pub(crate) mocked: Mocked,
    _dirs: (tempfile::TempDir, tempfile::TempDir),
}

/// A vault with one note, its open-time search reindex done, and the task and quick search
/// commands (`task_delete` uses it too).
pub(crate) fn opened() -> Fixture {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::task_projects::tasks_project_create::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_create::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_delete::<MockRuntime>,
            memry_tauri::commands::tasks::tasks_get::<MockRuntime>,
            memry_tauri::commands::tasks::tasks_update::<MockRuntime>,
            memry_tauri::commands::search::search_quick::<MockRuntime>,
        ]);
    let mocked = Mocked::open(
        &[("alpha.md", "# Alpha\n\nThe quarterly roadmap lives here.\n")],
        commands,
    );
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle();
    app.manage(store);
    let app_dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(app_dir.path().join("memry-config.json")));
    app.manage(SettingsService::new(
        Arc::new(MemoryStore::default()),
        config,
    ));
    let f = Fixture {
        mocked,
        _dirs: (keys, app_dir),
    };
    // The open's search reindex has run once the note is found: no later pass is owed, so
    // only the task writes themselves can put a task in the index.
    until("the note reached the search index", || {
        !titles(&f, "roadmap", "note").is_empty()
    });
    f
}

pub(crate) fn landed(f: &Fixture, cmd: &str, args: Value) -> Value {
    let answer = f
        .mocked
        .invoke(cmd, args)
        .unwrap_or_else(|error| panic!("{cmd}: {error}"));
    assert_eq!(answer["success"], true, "{cmd}: {answer}");
    answer
}

/// The titles of quick search's `kind` results for `text`.
fn titles(f: &Fixture, text: &str, kind: &str) -> Vec<String> {
    let answer = f
        .mocked
        .invoke("search_quick", json!({ "text": text }))
        .unwrap();
    answer["results"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|item| item["type"] == kind)
        .map(|item| item["title"].as_str().unwrap().to_owned())
        .collect()
}

#[test]
fn a_task_is_in_quick_search_as_soon_as_it_is_created_renamed_or_deleted() {
    let f = opened();
    let project = landed(
        &f,
        "tasks_project_create",
        json!({ "input": { "name": "Garden" } }),
    );
    let project = project["project"]["id"].as_str().unwrap().to_owned();

    let task = landed(
        &f,
        "tasks_create",
        json!({ "input": { "projectId": project, "title": "Water the zucchini" } }),
    );
    let task = task["task"]["id"].as_str().unwrap().to_owned();
    assert_eq!(titles(&f, "zucchini", "task"), ["Water the zucchini"]);

    landed(
        &f,
        "tasks_update",
        json!({ "input": { "id": task, "title": "Harvest the pumpkins" } }),
    );
    assert_eq!(titles(&f, "pumpkins", "task"), ["Harvest the pumpkins"]);
    assert_eq!(titles(&f, "zucchini", "task"), Vec::<String>::new());

    landed(&f, "tasks_delete", json!({ "id": task }));
    assert_eq!(titles(&f, "pumpkins", "task"), Vec::<String>::new());
}
