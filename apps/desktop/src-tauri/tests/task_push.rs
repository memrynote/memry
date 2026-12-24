//! Task, project and status writes through the IPC a renderer calls each ask the sync supervisor
//! for one push, as Electron's queue does on every enqueued row (`runtime.ts:899`
//! `setOnItemEnqueued` -> `requestPush`), so the change leaves the device after the 300 ms push
//! debounce instead of at the next 60 s tick (#6234).

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use crate::inbox::{counted_passes, wait_until};
use crate::support::{Mocked, WAIT};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::session::Session;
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

fn opened() -> (Mocked, tempfile::TempDir) {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::task_projects::tasks_project_create::<MockRuntime>,
            memry_tauri::commands::task_projects::tasks_project_update::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_create::<MockRuntime>,
            memry_tauri::commands::task_writes::tasks_reorder::<MockRuntime>,
            memry_tauri::commands::tasks::tasks_update::<MockRuntime>,
            memry_tauri::commands::tasks::tasks_status_create::<MockRuntime>,
            memry_tauri::commands::tag_schema::tags_edit_schema::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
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
    mocked.webview.app_handle().manage(store);
    (mocked, keys)
}

fn landed(mocked: &Mocked, cmd: &str, input: Value) -> Value {
    let answer = mocked
        .invoke(cmd, json!({ "input": input }))
        .unwrap_or_else(|error| panic!("{cmd}: {error}"));
    assert_eq!(answer["success"], true, "{cmd}: {answer}");
    answer
}

/// The write before this call pushed without waiting for the 60 s tick. A write whose rows commit
/// in several transactions (a note and its tasks, an import's files) asks after each, as
/// Electron's queue asks on each row (#7126), and the run loop spaces those passes 300 ms apart
/// (`a_push_goes_out_at_once_and_steady_writes_push_once_per_window`): how many passes carried
/// it is not the write's to pin (the paused-clock bounds are in `supervisor_signal_tests`). The
/// count must stop growing once the write's windows have passed: a write that keeps asking is a
/// loop. Answers the passes once settled.
pub(crate) fn pushed(passes: &AtomicUsize, before: usize, write: &str) -> usize {
    wait_until(&format!("{write} requested no push"), || {
        passes.load(Ordering::SeqCst) > before
    });
    std::thread::sleep(Duration::from_secs(1));
    let settled = passes.load(Ordering::SeqCst);
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(
        passes.load(Ordering::SeqCst),
        settled,
        "{write} kept pushing"
    );
    settled
}

/// The write before this call asked for exactly one push: one pass ran, and none followed it
/// once the debounce window had long passed.
pub(crate) fn one_push(passes: &AtomicUsize, before: usize, write: &str) {
    wait_until(&format!("{write} requested no push"), || {
        passes.load(Ordering::SeqCst) > before
    });
    std::thread::sleep(Duration::from_secs(1));
    assert_eq!(
        passes.load(Ordering::SeqCst),
        before + 1,
        "{write} requested more than one push"
    );
}

#[test]
fn task_project_and_status_writes_each_request_one_push() {
    let (mocked, _keys) = opened();
    let project = landed(&mocked, "tasks_project_create", json!({ "name": "Garden" }));
    let project = project["project"]["id"].as_str().unwrap().to_owned();
    let task = landed(
        &mocked,
        "tasks_create",
        json!({ "projectId": project, "title": "Water" }),
    );
    let task = task["task"]["id"].as_str().unwrap().to_owned();
    let passes = counted_passes(&mocked);

    landed(
        &mocked,
        "tasks_update",
        json!({ "id": task, "title": "Water the roses" }),
    );
    one_push(&passes, 1, "the task update");

    landed(
        &mocked,
        "tasks_project_update",
        json!({ "id": project, "name": "Rose garden" }),
    );
    one_push(&passes, 2, "the project update");

    landed(
        &mocked,
        "tasks_status_create",
        json!({ "projectId": project, "name": "Blooming" }),
    );
    one_push(&passes, 3, "the status create");

    landed(
        &mocked,
        "tasks_reorder",
        json!({ "taskIds": [task], "positions": [5] }),
    );
    one_push(&passes, 4, "the task reorder");
}

/// A tag field rename rewrites each task holding the field (`tasks.rename_field`, one outbox row
/// each) and asks for one push after the run, as Electron's queue does for the rows its
/// `updateTask` calls enqueue (`tags/schema/field-rename.ts:130`, `runtime.ts:899`).
#[test]
fn a_tag_field_rename_requests_one_push() {
    let (mocked, _keys) = opened();
    let project = landed(&mocked, "tasks_project_create", json!({ "name": "Calls" }));
    let project = project["project"]["id"].as_str().unwrap().to_owned();
    let task = landed(
        &mocked,
        "tasks_create",
        json!({ "projectId": project, "title": "Call back" }),
    );
    let task = task["task"]["id"].as_str().unwrap().to_owned();
    let store: Arc<dyn SecureStore> = mocked
        .webview
        .state::<Arc<DeviceIdentityStore>>()
        .inner()
        .clone();
    let open = mocked.webview.state::<Session>().current().unwrap();
    open.vault
        .tasks(store)
        .unwrap()
        .set_field_value(task, "Phone".into(), Some(json!("444").to_string()))
        .unwrap();
    let passes = counted_passes(&mocked);

    let ran = mocked
        .invoke(
            "tags_edit_schema",
            json!({ "command": { "kind": "rename-field", "from": "Phone", "to": "Mobile", "runId": "r1" } }),
        )
        .unwrap_or_else(|error| panic!("tags_edit_schema: {error}"));

    assert_eq!(ran["rename"]["tasks"], 1, "{ran}");
    one_push(&passes, 1, "the field rename");
}
