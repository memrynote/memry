//! `import_start` and `import_cancel` (Step 32, #3549) through the IPC a renderer calls, on a
//! mock app over a real vault, with the Markdown importer reading a real folder into the
//! production sink: a note keeps its source file's dates and frontmatter properties, a cancel
//! keeps every written note with its tasks and writes no other, a name the vault holds is never
//! written over, and a refused note takes back its checklist tasks. A run reads only what the
//! import picker returned (`ImportGrants::admit_run`): an unpicked path, or a link below a
//! picked folder that points out of it, refuses the run before anything is read. Picks
//! accumulate until a run reads them, a detected Obsidian vault is granted by main, and a call
//! refused before reading takes no pick. A Notion export goes through the same path into the vault.

use std::fs::{self, File};
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use crate::inbox::counted_passes;
use crate::support::{Mocked, invoke_on};
use crate::task_push::pushed;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::import::Registry;
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::import::source_paths::{ImportGrants, MAX_RUN_GRANTS};
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::notes::read;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::seams::transport::NativeTransport;
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::telemetry::Service;
use memry_desktop::telemetry::service::{Context, Sender};
use memry_tauri::events::{
    CalendarChangedEvent, ImportProgressEvent, InboxCapturedEvent, JournalEntryCreatedEvent,
    TaskCreatedEvent,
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
    store: Arc<DeviceIdentityStore>,
    grants: Arc<ImportGrants>,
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
    let grants = Arc::new(ImportGrants::default());
    app.manage(grants.clone());
    let fixture = Fixture {
        mocked,
        store,
        grants,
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

    /// What the import picker returns for the source folder.
    fn pick_source(&self) {
        self.grants.grant_run(&[self.source.path().to_path_buf()]);
    }

    fn start_with(&self, path: &Path) -> Result<Value, Value> {
        start_on(&self.mocked.webview, path)
    }

    /// Picks the source folder and imports it.
    fn start(&self) -> Result<Value, Value> {
        self.pick_source();
        self.start_with(self.source.path())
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

fn start_on(webview: &tauri::WebviewWindow<MockRuntime>, path: &Path) -> Result<Value, Value> {
    invoke_on(
        webview,
        "import_start",
        json!({ "input": {
            "importId": "run-1",
            "importerId": "markdown",
            "sourcePaths": [path.to_string_lossy()],
        } }),
    )
}

/// A telemetry service that queues and never sends.
fn telemetry(dir: &Path) -> Arc<Service> {
    let context = Context {
        install_id: "i".into(),
        session_id: "s".into(),
        app_version: "1.0.0".into(),
        build_channel: "production".into(),
        platform: "linux".into(),
        arch: "x64".into(),
        locale: "en".into(),
        timezone_offset_minutes: 0,
    };
    let sender = Sender::new("http://127.0.0.1:1/x", NativeTransport::loopback());
    Arc::new(Service::start(dir, context, sender, true))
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
    // `b.md`'s note lands at an excluded path, so its write is refused after its task exists.
    f.open()
        .vault
        .excluded()
        .set(|path| path == "Markdown/b.md");
    f.source_file("a.md", "- [ ] first\n");
    f.source_file("b.md", "- [ ] refused\n");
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

#[test]
fn a_call_with_an_unknown_importer_takes_no_pick() {
    let f = opened(&[]);
    f.source_file("a.md", "kept\n");
    f.pick_source();

    let refused = f
        .mocked
        .invoke(
            "import_start",
            json!({ "input": {
                "importId": "run-1",
                "importerId": "nope",
                "sourcePaths": [f.source.path().to_string_lossy()],
            } }),
        )
        .expect_err("an unknown importer");

    assert_eq!(refused["message"], "Unknown importer: nope", "{refused}");
    let kept = f
        .start_with(f.source.path())
        .expect("the pick is still held");
    assert_eq!(kept["imported"], 1, "{kept}");
}

/// The onboarding wizard picks one source per importer, then starts them all.
#[test]
fn each_pick_is_read_by_its_own_run_after_later_picks() {
    let f = opened(&[]);
    f.source_file("a.md", "first\n");
    let second = tempfile::tempdir().unwrap();
    fs::write(second.path().join("b.md"), "second\n").unwrap();

    f.pick_source();
    f.grants.grant_run(&[second.path().to_path_buf()]);
    let first = f.start_with(f.source.path()).expect("the first pick");
    let other = f.start_with(second.path()).expect("the second pick");

    assert_eq!(first["imported"], 1, "{first}");
    assert_eq!(other["imported"], 1, "{other}");
    assert_eq!(f.vault_text("Markdown/a.md").as_deref(), Some("first\n"));
    assert_eq!(f.vault_text("Markdown/b.md").as_deref(), Some("second\n"));
    let again = f
        .start_with(f.source.path())
        .expect_err("the pick was read");
    assert_eq!(again["code"], "import_path_refused", "{again}");
}

/// A multi-select pick past the cap is kept whole, and the earlier picks go instead.
#[test]
fn one_pick_past_the_cap_imports_whole_and_evicts_the_earlier_picks() {
    let f = opened(&[]);
    f.source_file("a.md", "first of many\n");
    let mut picked = vec![f.source.path().join("a.md")];
    for i in 0..MAX_RUN_GRANTS {
        let skipped = f.source.path().join(format!("{i}.txt"));
        File::create(&skipped).unwrap();
        picked.push(skipped);
    }
    let earlier = tempfile::tempdir().unwrap();

    f.grants.grant_run(&[earlier.path().to_path_buf()]);
    f.grants.grant_run(&picked);
    let paths: Vec<_> = picked.iter().map(|path| path.to_string_lossy()).collect();
    let imported = invoke_on(
        &f.mocked.webview,
        "import_start",
        json!({ "input": {
            "importId": "run-1",
            "importerId": "markdown",
            "sourcePaths": paths,
        } }),
    )
    .expect("every file of the pick");
    let evicted = f.start_with(earlier.path()).expect_err("the earlier pick");

    assert_eq!(imported["imported"], 1, "{imported}");
    assert_eq!(
        f.vault_text("Markdown/a.md").as_deref(),
        Some("first of many\n")
    );
    assert_eq!(evicted["code"], "import_path_refused", "{evicted}");
}

#[test]
fn a_detected_obsidian_vault_imports_without_a_pick() {
    let f = opened(&[]);
    f.source_file("a.md", "vault\n");
    let app_data = tempfile::tempdir().unwrap();
    fs::create_dir(app_data.path().join("obsidian")).unwrap();
    let registry = json!({ "vaults": { "v1": { "path": f.source.path() } } });
    fs::write(
        app_data.path().join("obsidian").join("obsidian.json"),
        registry.to_string(),
    )
    .unwrap();

    let sources = memry_desktop::onboarding::detect_and_grant(app_data.path(), &[], &f.grants);
    let vault = Path::new(&sources.obsidian_vaults[0].path);
    let imported = f.start_with(vault).expect("the detected vault");

    assert_eq!(imported["imported"], 1, "{imported}");
    assert_eq!(f.vault_text("Markdown/a.md").as_deref(), Some("vault\n"));
}

#[test]
fn a_path_the_picker_did_not_return_is_refused_and_nothing_is_read() {
    let f = opened(&[]);
    f.source_file("a.md", "secret\n");

    let refused = f
        .start_with(f.source.path())
        .expect_err("an unpicked folder");

    assert_eq!(refused["code"], "import_path_refused", "{refused}");
    assert_eq!(
        refused["message"],
        "an import named a path the import picker did not return"
    );
    assert!(f.vault_text("Markdown/a.md").is_none());
}

#[test]
fn a_picked_folder_imports_once_and_a_file_below_it_too() {
    let f = opened(&[]);
    fs::create_dir(f.source.path().join("sub")).unwrap();
    f.source_file("sub/a.md", "below\n");

    f.pick_source();
    let below = f
        .start_with(&f.source.path().join("sub").join("a.md"))
        .expect("a file below the pick");
    let again = f
        .start_with(f.source.path())
        .expect_err("the pick was taken");

    assert_eq!(below["imported"], 1, "{below}");
    assert_eq!(f.vault_text("Markdown/a.md").as_deref(), Some("below\n"));
    assert_eq!(again["code"], "import_path_refused", "{again}");
    assert_eq!(f.start().expect("a new pick")["imported"], 1);
}

#[cfg(unix)]
#[test]
fn a_link_out_of_the_picked_folder_is_refused() {
    let f = opened(&[]);
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("id_rsa.md"), "secret\n").unwrap();
    std::os::unix::fs::symlink(outside.path(), f.source.path().join("link")).unwrap();
    f.pick_source();

    let refused = f
        .start_with(&f.source.path().join("link"))
        .expect_err("a link out of the pick");

    assert_eq!(refused["code"], "import_path_refused", "{refused}");
    assert!(f.vault_text("Markdown/id_rsa.md").is_none());
    let kept = f
        .start_with(f.source.path())
        .expect("the refusal took no pick");
    assert_eq!(kept["imported"], 0, "{kept}");
}

#[test]
fn a_refused_duplicate_run_leaves_the_first_runs_cancel_to_its_telemetry() {
    let f = opened(&[]);
    let dir = tempfile::tempdir().unwrap();
    let service = telemetry(dir.path());
    f.mocked.webview.app_handle().manage(service.clone());
    for name in ["a.md", "b.md"] {
        f.source_file(name, "- [ ] one\n");
    }
    // At note `a`'s first task: cancel run-1, then start run-1 again, which is refused.
    let webview = f.mocked.webview.clone();
    let grants = f.grants.clone();
    let source = f.source.path().to_path_buf();
    let duplicate: Arc<Mutex<Option<Result<Value, Value>>>> = Arc::default();
    let answer = duplicate.clone();
    f.mocked
        .webview
        .app_handle()
        .listen_any(TaskCreatedEvent::NAME, move |_| {
            let mut answer = answer.lock().unwrap();
            if answer.is_none() {
                invoke_on(
                    &webview,
                    "import_cancel",
                    json!({ "input": { "importId": "run-1" } }),
                )
                .expect("the cancel");
                grants.grant_run(std::slice::from_ref(&source));
                *answer = Some(start_on(&webview, &source));
            }
        });

    f.start().expect("the run");

    let duplicate = duplicate.lock().unwrap().clone().expect("the second start");
    let refused = duplicate.expect_err("a duplicate run");
    assert!(
        refused["message"].as_str().unwrap().contains("run-1"),
        "{refused}"
    );
    let queued = service.queued();
    let completed: Vec<_> = queued
        .iter()
        .filter(|event| event.name == "import_completed")
        .collect();
    assert_eq!(completed.len(), 1, "{queued:?}");
    assert_eq!(completed[0].result.as_deref(), Some("canceled"));
    f.start_with(f.source.path())
        .expect("the refused duplicate took no pick");
}

/// Electron's queue asks for a push on every row an import enqueues (`runtime.ts:899`), at most
/// one per 300 ms window (`push-coordinator.ts:610`), so its tasks leave the device now instead
/// of at the next 60 s tick (#6234, #7126).
#[test]
fn an_import_that_wrote_tasks_pushes() {
    let f = opened(&[]);
    f.source_file("a.md", "- [ ] one\n- [ ] two\n");
    f.source_file("b.md", "- [ ] three\n");
    let passes = counted_passes(&f.mocked);

    let summary = f.start().expect("the run");

    assert_eq!(summary["imported"], 2, "{summary}");
    assert_eq!(f.task_ids(false).len(), 3);
    pushed(&passes, 1, "the import");
}

/// A NotePlan calendar note and a Raindrop bookmark reach their owners through `import_start`
/// and are announced as their own commands announce them: the day is made
/// (`journal:entryCreated`, `noteplan-importer.ts:439-490`) and the link captured
/// (`inbox:captured`, `raindrop-importer.ts:40-71`).
#[test]
fn a_noteplan_day_and_a_raindrop_link_land_and_are_announced() {
    let f = opened(&[]);
    fs::create_dir_all(f.source.path().join("Calendar")).unwrap();
    f.source_file("Calendar/20240115.md", "Did things\n");
    f.source_file(
        "raindrop.csv",
        "id,title,note,excerpt,url,folder,tags,created,cover,highlights,favorite\n\
         1,Secure,,,https://a.example/post,Unsorted,rust,,,,false\n",
    );
    let days = f.heard(JournalEntryCreatedEvent::NAME);
    let links = f.heard(InboxCapturedEvent::NAME);
    let start = |importer: &str, path: &Path| {
        f.pick_source();
        invoke_on(
            &f.mocked.webview,
            "import_start",
            json!({ "input": {
                "importId": format!("run-{importer}"),
                "importerId": importer,
                "sourcePaths": [path.to_string_lossy()],
            } }),
        )
        .expect("the run")
    };

    let journal = start("noteplan", f.source.path());
    let inbox = start("raindrop", &f.source.path().join("raindrop.csv"));

    assert_eq!(journal["imported"], 1, "{journal}");
    assert_eq!(inbox["imported"], 1, "{inbox}");
    let days = days.lock().unwrap();
    assert_eq!(days.len(), 1);
    assert_eq!(days[0]["date"], "2024-01-15");
    assert_eq!(days[0]["entry"]["content"], "Did things");
    let links = links.lock().unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0]["item"]["title"], "Secure");
    assert_eq!(links[0]["item"]["type"], "link");
}

/// Each imported checklist task sends its calendar projection, as Electron's imported note
/// does through `createTasksPublisher` (`import/_shared/imported-note.ts:128`,
/// `tasks/runtime-effects.ts:6-20`).
#[test]
fn an_imported_checklist_task_sends_its_calendar_projection() {
    let f = opened(&[]);
    f.source_file("a.md", "- [ ] one\n- [ ] two\n");
    let heard = f.heard(CalendarChangedEvent::NAME);

    let summary = f.start().expect("the run");

    assert_eq!(summary["imported"], 1, "{summary}");
    let mut projections: Vec<Value> = heard.lock().unwrap().clone();
    projections.sort_by_key(ToString::to_string);
    let mut expected: Vec<Value> = f
        .task_ids(false)
        .iter()
        .map(|id| json!({ "entityType": "projection", "id": format!("task:{id}") }))
        .collect();
    expected.sort_by_key(ToString::to_string);
    assert_eq!(expected.len(), 2);
    assert_eq!(projections, expected);
}

/// An import of notes alone pushes: each note create queues an outbox row (`notes/create.rs`),
/// which Electron's queue pushes (`notes/runtime-effects.ts:52` `enqueueLocalSyncCreate`,
/// `runtime.ts:899`).
#[test]
fn an_import_of_notes_alone_pushes() {
    let f = opened(&[]);
    f.source_file("a.md", "Alpha\n");
    f.source_file("b.md", "Beta\n");
    let passes = counted_passes(&f.mocked);

    let summary = f.start().expect("the run");

    assert_eq!(summary["imported"], 2, "{summary}");
    assert!(f.task_ids(false).is_empty());
    pushed(&passes, 1, "the import");
}

/// A Notion HTML export (`packages/contracts/test-vectors/importers/notion/input/Export.zip`:
/// one `…-Part-1.zip` inside the picked zip) imported into the vault: pages land in their parent
/// pages' folders, a link between pages becomes a wikilink, a property table becomes tags and
/// properties, and an attachment whose name holds spaces and accents is written beside the note
/// the image link points at.
#[test]
fn a_notion_export_imports_its_pages_in_folders_with_their_attachments() {
    let f = opened(&[]);
    let export = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../../packages/contracts/test-vectors/importers/notion/input/Export.zip");
    let zip = f.source.path().join("Export.zip");
    fs::copy(export, &zip).unwrap();
    f.pick_source();

    let summary = invoke_on(
        &f.mocked.webview,
        "import_start",
        json!({ "input": {
            "importId": "run-1",
            "importerId": "notion",
            "sourcePaths": [zip.to_string_lossy()],
        } }),
    )
    .expect("the run");

    // The long title (`stripTo200` keeps whole words, so 203 UTF-16 units) imports, as Electron's
    // `createNote` applies no 200-unit limit to an import (#6294).
    assert_eq!(summary["imported"], 11, "{summary}");
    assert_eq!(summary["failed"], json!([]), "{summary}");
    assert_eq!(summary["attachments"], 6, "{summary}");
    let projects = f.vault_text("Notion/Projects.md").expect("the parent page");
    assert!(
        projects.contains("Next: [[Roadmap]], the [Notion copy]"),
        "{projects}"
    );
    let roadmap = f
        .vault_text("Notion/Projects/Roadmap.md")
        .expect("the child page");
    assert!(
        roadmap.contains("Back to [[Projects]]; deeper in [[Deep dive]]."),
        "{roadmap}"
    );
    assert!(
        f.vault_text("Notion/Projects/Roadmap/Deep dive.md")
            .is_some()
    );
    assert!(f.vault_text("Notion/Tasks/Notes 2.md").is_some());
    // The image link names the file the attachment was written to, under the note's id.
    let link = projects
        .split("![](")
        .nth(1)
        .and_then(|rest| rest.split(')').next())
        .expect("the image link");
    let folder = f
        .mocked
        .vault
        .join("attachments")
        .join(f.note_id("Notion/Projects.md"));
    let saved = fs::read_dir(&folder)
        .unwrap()
        .map(|entry| entry.unwrap().path())
        .find(|path| path.to_string_lossy().ends_with("Café-menu-é.png"))
        .expect("the saved image");
    let name = saved.file_name().unwrap().to_string_lossy().into_owned();
    assert!(
        link.starts_with("memry-file://") && link.ends_with(&name),
        "{link}"
    );
    assert!(fs::read(&saved).unwrap().ends_with(b"cafe"));
    let spec = read::get(&f.open(), &f.note_id("Notion/Tasks/Write spec.md"), None)
        .unwrap()
        .unwrap();
    assert_eq!(spec.tags, ["docs", "urgent"]);
    assert_eq!(spec.properties["Status"], "Done");
    assert_eq!(spec.properties["Files"], json!(["brief.txt"]));
}
