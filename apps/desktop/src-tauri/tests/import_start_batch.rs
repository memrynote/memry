//! Coalesced Tauri IPC announcement tests for bulk task imports through `import_start`:
//! importing 300 Todoist tasks or 100 TickTick tasks commits every row and coalesces per-chunk
//! `tasks:created`, `tasks:completed`, `tasks:updated`, `notes:tags-changed` and
//! `calendar:changed` broadcasts into O(1) events per chunk, choosing the earliest `dueDate`
//! representative so date-filtered views (`useDayContext`) refresh for every affected day.

use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::inbox::counted_passes;
use crate::support::{Mocked, invoke_on};
use crate::task_push::pushed;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::import::Registry;
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::import::source_paths::ImportGrants;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_tauri::events::{
    CalendarChangedEvent, NoteTagsChangedEvent, ProjectCreatedEvent, TaskCompletedEvent,
    TaskCreatedEvent, TaskReorderedEvent, TaskUpdatedEvent,
};
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{Listener, Manager};
use tauri_specta::{Event, collect_commands};

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct Fixture {
    mocked: Mocked,
    grants: Arc<ImportGrants>,
    source: tempfile::TempDir,
    _keys: tempfile::TempDir,
}

fn opened() -> Fixture {
    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::import::import_start::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(
        keychain,
        None,
        crate::support::WAIT,
    ));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[11u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle().clone();
    app.manage(store);
    app.manage(Arc::new(ImportRunner::new(Arc::new(Registry::builtin()))));
    let grants = Arc::new(ImportGrants::default());
    app.manage(grants.clone());
    Fixture {
        mocked,
        grants,
        source: tempfile::tempdir().unwrap(),
        _keys: keys,
    }
}

impl Fixture {
    fn start(&self, importer_id: &str, path: &Path) -> Value {
        self.grants.grant_run(&[path.to_path_buf()]);
        invoke_on(
            &self.mocked.webview,
            "import_start",
            json!({ "input": {
                "importId": format!("bulk-{importer_id}"),
                "importerId": importer_id,
                "sourcePaths": [path.to_string_lossy()],
            } }),
        )
        .expect("import_start")
    }

    fn heard(&self, name: &'static str) -> Arc<Mutex<Vec<Value>>> {
        let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
        let sink = heard.clone();
        self.mocked
            .webview
            .app_handle()
            .listen_any(name, move |event| {
                sink.lock()
                    .unwrap()
                    .push(serde_json::from_str(event.payload()).unwrap());
            });
        heard
    }

    fn task_count(&self) -> i64 {
        self.mocked
            .session()
            .current()
            .unwrap()
            .vault
            .db_handle()
            .call_blocking(|conn| {
                Ok(conn
                    .query_row(
                        "SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL",
                        [],
                        |row| row.get::<_, i64>(0),
                    )
                    .unwrap())
            })
            .unwrap()
    }

    fn due_date_of(&self, id: &str) -> Option<String> {
        let id = id.to_owned();
        self.mocked
            .session()
            .current()
            .unwrap()
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                Ok(conn
                    .query_row("SELECT due_date FROM tasks WHERE id = ?1", [id], |row| {
                        row.get::<_, Option<String>>(0)
                    })
                    .unwrap())
            })
            .unwrap()
    }
}

#[test]
fn bulk_todoist_import_coalesces_ipc_events_per_chunk_with_earliest_due_rep() {
    let f = opened();
    let csv_path = f.source.path().join("BigProject.csv");
    let mut csv =
        String::from("TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE,DATE_LANG,DEADLINE\n");
    for i in 0..300 {
        let indent = if i % 5 == 0 { 1 } else { 2 };
        let due = if i == 120 {
            "2026-01-03"
        } else if i == 275 {
            "2026-02-04"
        } else {
            "2026-08-15"
        };
        csv.push_str(&format!("task,Item {i},,2,{indent},{due},en,\n"));
    }
    fs::write(&csv_path, csv).unwrap();

    let created = f.heard(TaskCreatedEvent::NAME);
    let reordered = f.heard(TaskReorderedEvent::NAME);
    let calendar = f.heard(CalendarChangedEvent::NAME);
    let projects = f.heard(ProjectCreatedEvent::NAME);
    let passes = counted_passes(&f.mocked);

    let summary = f.start("todoist", &csv_path);

    assert_eq!(summary["imported"], 300, "{summary}");
    assert_eq!(summary["failed"], json!([]), "{summary}");
    assert_eq!(f.task_count(), 300);
    assert_eq!(projects.lock().unwrap().len(), 1);

    // 300 tasks across 256-op chunks => 2 chunks => 2 TaskCreatedEvent + 2 TaskReorderedEvent
    // (full query invalidation in useTaskWorkspaceData) + 2 CalendarChangedEvent instead of 300+!
    let created = created.lock().unwrap();
    let reordered = reordered.lock().unwrap();
    let calendar = calendar.lock().unwrap();
    assert_eq!(
        created.len(),
        2,
        "2 chunks => 2 coalesced TaskCreatedEvent: {created:?}"
    );
    assert_eq!(
        reordered.len(),
        2,
        "2 chunks => 2 TaskReorderedEvent for full useTaskWorkspaceData invalidation: {reordered:?}"
    );
    for event in reordered.iter() {
        assert_eq!(event["taskIds"], json!([]));
    }
    assert_eq!(
        calendar.len(),
        2,
        "2 chunks => 2 coalesced CalendarChangedEvent: {calendar:?}"
    );
    let rep_dates: Vec<Option<String>> = created
        .iter()
        .map(|ev| f.due_date_of(ev["id"].as_str().unwrap()))
        .collect();
    assert_eq!(
        rep_dates,
        vec![Some("2026-01-03".to_owned()), Some("2026-02-04".to_owned())],
        "each chunk announces the task with the earliest dueDate for useDayContext freshness"
    );
    pushed(&passes, 1, "the bulk Todoist import");
}

#[test]
fn bulk_ticktick_import_coalesces_created_completed_updated_tags_and_calendar() {
    let f = opened();
    let csv_path = f.source.path().join("TickTick.csv");
    let mut csv = String::from(
        "\"Date: 2026-06-15\"\n\"Version: 7.0\"\n\
         \"Status: 0 Normal, 1 Completed, 2 Completed, -1 Won't Do\"\n\
         \"Folder Name\",\"List Name\",\"Title\",\"Tags\",\"Content\",\"Is Check list\",\
         \"Start Date\",\"Due Date\",\"Reminder\",\"Repeat\",\"Priority\",\"Status\",\
         \"Created Time\",\"Completed Time\",\"Order\",\"Timezone\",\"Is All Day\",\
         \"Is Floating\",\"Column Name\",\"Column Order\",\"View Mode\",\"taskId\",\"parentId\"\n",
    );
    for i in 0..80 {
        let (status, completed_time) = match i % 3 {
            0 => ("0", ""),
            1 => ("2", "2026-05-01T10:00:00+0000"),
            _ => ("-1", ""),
        };
        csv.push_str(&format!(
            "\"\",\"Backlog\",\"Task {i}\",\"work, import\",\"\",\"N\",\
             \"\",\"2026-07-01T08:00:00+0000\",\"\",\"\",\"3\",\"{status}\",\
             \"2026-01-01T00:00:00+0000\",\"{completed_time}\",\"{i}\",\"UTC\",\"false\",\
             \"false\",\"\",\"0\",\"list\",\"tt-{i}\",\"\"\n"
        ));
    }
    fs::write(&csv_path, csv).unwrap();

    let created = f.heard(TaskCreatedEvent::NAME);
    let completed = f.heard(TaskCompletedEvent::NAME);
    let updated = f.heard(TaskUpdatedEvent::NAME);
    let reordered = f.heard(TaskReorderedEvent::NAME);
    let tags = f.heard(NoteTagsChangedEvent::NAME);
    let calendar = f.heard(CalendarChangedEvent::NAME);

    let summary = f.start("ticktick", &csv_path);

    assert_eq!(summary["imported"], 80, "{summary}");
    assert_eq!(summary["failed"], json!([]), "{summary}");
    assert_eq!(f.task_count(), 80);

    // 80 creates + ~27 completes + ~26 archives = ~133 ops <= 256 => 1 single chunk!
    assert_eq!(created.lock().unwrap().len(), 1);
    assert_eq!(completed.lock().unwrap().len(), 1);
    assert_eq!(updated.lock().unwrap().len(), 1);
    let reordered = reordered.lock().unwrap();
    assert_eq!(reordered.len(), 1);
    assert_eq!(reordered[0]["taskIds"], json!([]));
    assert_eq!(tags.lock().unwrap().len(), 1);
    assert_eq!(calendar.lock().unwrap().len(), 1);
}
