//! `import_start` and `import_cancel` (Step 32, #3549) through the IPC a renderer calls, on a
//! mock app over a real vault, with the Markdown importer reading a real folder into the
//! production sink: a note keeps its source file's dates and frontmatter properties, a cancel
//! keeps every written note with its tasks and writes no other, a name the vault holds is never
//! written over, and a refused note takes back its checklist tasks.

use std::fs::{self, File};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::support::{Mocked, invoke_on};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::import::Registry;
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::notes::read;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use memry_tauri::events::{ImportProgressEvent, TaskCreatedEvent};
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
    store: Arc<DeviceIdentityStore>,
    source: tempfile::TempDir,
    _keys: tempfile::TempDir,
}

/// A vault holding `files` and one project for checklist tasks, the runner over this build's
/// importers, and an empty source folder.
fn opened(files: &[(&str, &str)]) -> Fixture {
    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::import::import_start::<MockRuntime>,
            memry_tauri::commands::import::import_cancel::<MockRuntime>,
        ]);
    let mocked = Mocked::open(files, commands);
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
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle().clone();
    app.manage(store.clone());
    app.manage(Arc::new(ImportRunner::new(Arc::new(Registry::builtin()))));
    let fixture = Fixture {
        mocked,
        store,
        source: tempfile::tempdir().unwrap(),
        _keys: keys,
    };
    fixture.writes().create_project("Work").unwrap();
    fixture
}

impl Fixture {
    fn open(&self) -> OpenVault {
        self.mocked.session().current().unwrap()
    }

    fn writes(&self) -> ImportTaskWrites {
        let open = self.open();
        let store: Arc<dyn SecureStore> = self.store.clone();
        ImportTaskWrites::new(
            TasksService::open(&open, store.clone()).unwrap(),
            ReminderService::open(&open, store),
            |_| {},
        )
    }

    fn source_file(&self, name: &str, text: &str) {
        fs::write(self.source.path().join(name), text).unwrap();
    }

    fn start(&self) -> Result<Value, Value> {
        self.mocked.invoke(
            "import_start",
            json!({ "input": {
                "importId": "run-1",
                "importerId": "markdown",
                "sourcePaths": [self.source.path().to_string_lossy()],
            } }),
        )
    }

    fn vault_text(&self, rel: &str) -> Option<String> {
        fs::read_to_string(self.mocked.vault.join(rel)).ok()
    }

    fn note_id(&self, rel: &str) -> String {
        self.open()
            .vault
            .note_files()
            .by_path(rel)
            .unwrap()
            .expect("a note row")
            .note_id
    }

    fn task_ids(&self, deleted: bool) -> Vec<String> {
        let sql = if deleted {
            "SELECT id FROM tasks WHERE deleted_at IS NOT NULL ORDER BY id"
        } else {
            "SELECT id FROM tasks WHERE deleted_at IS NULL ORDER BY id"
        };
        self.open()
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                let mut statement = conn.prepare(sql).unwrap();
                let ids = statement
                    .query_map([], |row| row.get::<_, String>(0))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();
                Ok(ids)
            })
            .unwrap()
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
}

fn ms(time: SystemTime) -> i64 {
    i64::try_from(time.duration_since(UNIX_EPOCH).unwrap().as_millis()).unwrap()
}

fn task_lines(text: &str) -> usize {
    text.lines().filter(|line| line.contains("{task:")).count()
}

#[test]
fn an_imported_note_keeps_its_source_dates_and_properties() {
    let f = opened(&[]);
    f.source_file(
        "plan.md",
        "---\nstatus: open\ndue: 2024-01-15\nrating: 3\n---\nThe body\n",
    );
    let modified = UNIX_EPOCH + Duration::from_millis(1_600_000_000_123);
    let path = f.source.path().join("plan.md");
    File::options()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let created = fs::metadata(&path).unwrap().created().unwrap_or(modified);
    let progress = f.heard(ImportProgressEvent::NAME);

    let summary = f.start().expect("the run");

    assert_eq!(summary["imported"], 1, "{summary}");
    let text = f.vault_text("Markdown/plan.md").expect("the note file");
    assert_eq!(
        text,
        "---\nstatus: open\ndue: 2024-01-15T00:00:00.000Z\nrating: 3\n---\nThe body\n"
    );
    let note = read::get(&f.open(), &f.note_id("Markdown/plan.md"), None)
        .unwrap()
        .unwrap();
    assert_eq!(note.modified, ms(modified));
    assert_eq!(note.created, ms(created));
    assert_eq!(note.properties["status"], "open");
    assert_eq!(note.properties["due"], "2024-01-15T00:00:00.000Z");
    assert_eq!(note.properties["rating"], 3);
    let progress = progress.lock().unwrap();
    let last = progress.last().expect("a progress event");
    assert!(progress.iter().all(|event| event["importId"] == "run-1"));
    assert_eq!(last["done"], true);
    assert_eq!(last["summary"], summary);
}

#[test]
fn a_cancel_keeps_each_written_note_with_its_tasks_and_writes_no_other() {
    let f = opened(&[]);
    for name in ["a.md", "b.md", "c.md"] {
        f.source_file(name, "- [ ] one\n- [ ] two\n");
    }
    // The first task row of note `a` asks for the cancel; the importer stops after `a`.
    let webview = f.mocked.webview.clone();
    let asked = Arc::new(Mutex::new(false));
    let once = asked.clone();
    f.mocked
        .webview
        .app_handle()
        .listen_any(TaskCreatedEvent::NAME, move |_| {
            let mut asked = once.lock().unwrap();
            if !*asked {
                *asked = true;
                invoke_on(
                    &webview,
                    "import_cancel",
                    json!({ "input": { "importId": "run-1" } }),
                )
                .expect("the cancel");
            }
        });

    let summary = f.start().expect("the run");

    assert!(*asked.lock().unwrap());
    assert_eq!(summary["imported"], 1, "{summary}");
    let a = f.vault_text("Markdown/a.md").expect("note a");
    assert_eq!(task_lines(&a), 2, "{a}");
    assert_eq!(f.task_ids(false).len(), 2);
    assert!(f.vault_text("Markdown/b.md").is_none());
    assert!(f.vault_text("Markdown/c.md").is_none());
}

#[test]
fn an_import_never_writes_over_a_note_of_the_same_name() {
    let held = "---\nkeep: me\n---\nexisting\n";
    let f = opened(&[("Markdown/a.md", held)]);
    let held_id = f.note_id("Markdown/a.md");
    f.source_file("a.md", "imported\n");

    let summary = f.start().expect("the run");

    assert_eq!(summary["imported"], 1, "{summary}");
    assert_eq!(f.vault_text("Markdown/a.md").as_deref(), Some(held));
    assert_eq!(f.note_id("Markdown/a.md"), held_id);
    assert_eq!(
        f.vault_text("Markdown/a 1.md").as_deref(),
        Some("imported\n")
    );
    assert_ne!(f.note_id("Markdown/a 1.md"), held_id);
}

#[test]
fn a_refused_note_takes_back_its_tasks_and_the_others_keep_theirs() {
    let f = opened(&[]);
    let tags: Vec<String> = (0..51).map(|n| format!("  - t{n}")).collect();
    f.source_file("a.md", "- [ ] first\n");
    f.source_file(
        "b.md",
        &format!("---\ntags:\n{}\n---\n- [ ] refused\n", tags.join("\n")),
    );
    f.source_file("c.md", "- [ ] third\n");

    let summary = f.start().expect("the run");

    assert_eq!(summary["imported"], 2, "{summary}");
    assert_eq!(summary["failed"].as_array().unwrap().len(), 1, "{summary}");
    let item = summary["failed"][0]["item"].as_str().unwrap();
    assert!(item.ends_with("b.md"), "{summary}");
    assert!(f.vault_text("Markdown/b.md").is_none());
    assert_eq!(f.task_ids(false).len(), 2);
    assert_eq!(f.task_ids(true).len(), 1);
    for rel in ["Markdown/a.md", "Markdown/c.md"] {
        assert_eq!(task_lines(&f.vault_text(rel).unwrap()), 1, "{rel}");
    }
}

#[test]
fn an_unknown_importer_rejects_with_its_message() {
    let f = opened(&[]);

    let refused = f
        .mocked
        .invoke(
            "import_start",
            json!({ "input": { "importId": "run-1", "importerId": "nope", "sourcePaths": [] } }),
        )
        .expect_err("an unknown importer");

    assert_eq!(refused["message"], "Unknown importer: nope", "{refused}");
}
