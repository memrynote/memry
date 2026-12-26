//! The `journal` commands of `memrynote-cli` (#3552) on the app's day operations: the real binary
//! as a second process writes days with the app closed, and the app's next open takes each day
//! once, with the text the command line wrote.

#[path = "../../memry-desktop/tests/device_key/mod.rs"]
mod device_key;
#[path = "../../memry-desktop/tests/vault_env/mod.rs"]
mod vault_env;

use std::path::Path;
use std::process::Command;
use std::sync::Arc;

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use memry_core::api::projects::ProjectDraft;
use memry_core::api::tasks_write::NewTaskInput;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::journal::update::DayUpdate;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::service::NotesService;
use memry_desktop::seams::secure_store::DEVICE_PUBLIC_FILE;
use memry_desktop::vault::consumer::identity::NoteIdentity;
use serde_json::{Value, json};

fn identity(store: Arc<dyn SecureStore>) -> Option<Arc<dyn NoteIdentity>> {
    Some(NotesIdentity::new(store))
}

/// Leaves `device-id.pub` in `dir` as the app does, for the key of [`device_key::with_device_key`].
fn publish_device(dir: &Path) {
    let (public, _) = sodium::sign_seed_keypair(&[7u8; 32]).unwrap();
    std::fs::create_dir_all(dir).unwrap();
    std::fs::write(
        dir.join(DEVICE_PUBLIC_FILE),
        format!("{}\n", STANDARD.encode(public)),
    )
    .unwrap();
}

/// The `memrynote-cli` binary on `vault` with `--json`: its exit code, stdout as JSON (null when
/// empty) and stderr.
fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> (i32, Value, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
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
        .expect("run memrynote-cli");
    let stdout = String::from_utf8_lossy(&out.stdout);
    let value = match stdout.trim() {
        "" => Value::Null,
        text => serde_json::from_str(text).expect("JSON output"),
    };
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    (out.status.code().unwrap_or(-1), value, stderr)
}

fn ok(app_data: &Path, vault: &Path, args: &[&str]) -> Value {
    let (code, value, stderr) = cli(app_data, vault, args);
    assert_eq!(code, 0, "{args:?} failed: {stderr}");
    value
}

/// With the app closed, a day written, appended to, written over, deleted and written again
/// through the command line is one day whose file and body hold the last text, once the app
/// opens. Over a deleted day the create used to fail and take itself back: the File sink
/// never fed the revived body (#6111 review finding 3).
#[test]
fn a_day_the_cli_writes_appends_deletes_and_writes_again_is_one_day_the_app_takes() {
    let mut e = vault_env::env(identity);
    e.open();
    e.after_reconcile();
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    let (v, a) = (&e.vault, &app_data);

    let written = ok(a, v, &["journal", "write", "2025-01-02", "first line"]);
    assert_eq!(written["journalDate"], "2025-01-02");
    assert_eq!(written["path"], "journal/2025-01-02.md");
    assert_eq!(written["content"], "first line\n");
    // The app's day: its record's id, and the `date` its file says (a deliberate difference:
    // the TypeScript wrote `journal_<nanoid>` and a file with no frontmatter).
    assert_eq!(written["id"], "j2025-01-02");
    assert_eq!(written["properties"], json!({ "date": "2025-01-02" }));
    let appended = ok(a, v, &["journal", "append", "2025-01-02", "second line"]);
    assert_eq!(appended["content"], "first line\n\nsecond line\n");
    let unchanged = ok(a, v, &["journal", "append", "2025-01-02", ""]);
    assert_eq!(unchanged["content"], "first line\n\nsecond line\n");
    let replaced = ok(a, v, &["journal", "write", "2025-01-02", "replaced"]);
    assert_eq!(replaced["content"], "replaced\n");
    assert_eq!(ok(a, v, &["journal", "get", "2025-01-02"]), replaced);
    let deleted = ok(a, v, &["journal", "delete", "2025-01-02", "--yes"]);
    assert_eq!(deleted, json!({ "success": true }));
    assert_eq!(ok(a, v, &["journal", "get", "2025-01-02"]), Value::Null);

    let again = ok(a, v, &["journal", "append", "2025-01-02", "again"]);

    assert_eq!(again["content"], "again\n");
    let id = again["id"].as_str().expect("id").to_owned();
    e.open();
    e.after_reconcile();
    assert_eq!(e.body(&id), "again");
    assert_eq!(
        e.rows(),
        [(id, "journal/2025-01-02.md".to_owned())],
        "one day, once"
    );
}

/// The reads list the days the index holds a file for: a month's records, the heatmap, the
/// year's counts and the longest run, as the TypeScript computed them.
#[test]
fn the_reads_count_the_days_the_cli_wrote() {
    let mut e = vault_env::env(identity);
    e.open();
    e.after_reconcile();
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);
    let (v, a) = (&e.vault, &app_data);
    for (date, text) in [
        ("2024-02-28", "one two"),
        ("2024-02-29", "three"),
        ("2024-03-01", "four five six"),
    ] {
        ok(a, v, &["journal", "write", date, text]);
    }

    let month = ok(a, v, &["journal", "month", "2024", "2"]);
    let dates: Vec<&str> = month
        .as_array()
        .unwrap()
        .iter()
        .map(|day| day["journalDate"].as_str().unwrap())
        .collect();
    assert_eq!(dates, ["2024-02-29", "2024-02-28"], "last modified first");
    let stats = ok(a, v, &["journal", "stats", "2024"]);
    assert_eq!(stats, json!({ "year": 2024, "entries": 3, "words": 6 }));
    let heatmap = ok(a, v, &["journal", "heatmap", "2024"]);
    assert_eq!(
        heatmap[0],
        json!({ "date": "2024-03-01", "count": 1, "wordCount": 3 })
    );
    let streak = ok(a, v, &["journal", "streak"]);
    assert_eq!(streak["longest"], 3);
}

/// `context` lists the open tasks due on the day in position order and counts the open ones due
/// before it, as the TypeScript's `tasks.today` and `tasks.overdue` did: a completed or archived
/// task is neither.
#[test]
fn context_lists_the_open_tasks_due_on_the_day() {
    let mut e = vault_env::env(identity);
    e.open();
    e.after_reconcile();
    let store = device_key::with_device_key();
    let open = e.session.current().unwrap();
    let tasks = open.vault.tasks(store).unwrap();
    let project = tasks
        .create_project(ProjectDraft {
            name: "Home".into(),
            description: None,
            color: None,
            icon: None,
            statuses: None,
        })
        .unwrap();
    let task = |title: &str, due: &str, priority| {
        let made = tasks
            .create(NewTaskInput {
                title: title.into(),
                project_id: project.clone(),
                status_id: None,
                parent_id: None,
                priority,
                description: None,
                due_date: Some(due.into()),
                due_time: None,
                start_date: None,
                repeat: None,
                repeat_from: None,
                tags: Vec::new(),
                linked_note_ids: Vec::new(),
                linked_canvas_ids: Vec::new(),
                source_note_id: None,
                position: None,
            })
            .unwrap();
        made.created[0].clone()
    };
    task("Late", "2025-03-01", 0);
    let late_done = task("Late, done", "2025-03-01", 0);
    tasks
        .complete(late_done, "2025-03-02T10:00:00".into())
        .unwrap();
    let afternoon = task("Afternoon", "2025-03-05", 3);
    let morning = task("Morning", "2025-03-05", 0);
    let done = task("Done", "2025-03-05", 4);
    tasks.complete(done, "2025-03-05T08:00:00".into()).unwrap();
    let shelved = task("Shelved", "2025-03-05", 1);
    tasks.bulk_archive(vec![shelved]).unwrap();
    task("Tomorrow", "2025-03-06", 2);
    drop((tasks, open));
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);

    let context = ok(&app_data, &e.vault, &["journal", "context", "2025-03-05"]);

    assert_eq!(
        context,
        json!({
            "date": "2025-03-05",
            "tasks": [
                { "id": afternoon, "title": "Afternoon", "completed": false, "priority": "high", "isOverdue": false },
                { "id": morning, "title": "Morning", "completed": false, "isOverdue": false },
            ],
            "events": [],
            "overdueCount": 1,
        })
    );
}

/// `properties` gives the days in range with their properties, oldest first, and every property
/// of any day, most used first, with the type most of its values infer.
#[test]
fn properties_rows_and_summary_cover_the_days() {
    let mut e = vault_env::env(identity);
    e.open();
    e.after_reconcile();
    let open = e.session.current().unwrap();
    let notes = NotesService::new(e.tier.clone(), device_key::with_device_key());
    for (date, properties) in [
        ("2025-01-03", json!({ "mood": "calm", "score": 3 })),
        ("2025-01-01", json!({ "mood": "good" })),
    ] {
        let update = DayUpdate {
            date: date.into(),
            content: Some("text".into()),
            properties: properties.as_object().cloned(),
            ..DayUpdate::default()
        };
        notes.update_day(&open, update).unwrap();
    }
    drop((notes, open));
    e.close();
    let app_data = e.vault.with_extension("appdata");
    publish_device(&app_data);

    let rows = ok(
        &app_data,
        &e.vault,
        &["journal", "properties", "2025-01-02", "2025-01-31"],
    );

    let dates: Vec<&str> = rows["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["date"].as_str().unwrap())
        .collect();
    assert_eq!(dates, ["2025-01-03"]);
    assert_eq!(rows["rows"][0]["properties"]["score"], 3);
    assert_eq!(
        rows["properties"],
        json!([
            { "name": "date", "type": "date", "count": 2 },
            { "name": "mood", "type": "text", "count": 2 },
            { "name": "score", "type": "number", "count": 1 },
        ])
    );
}

/// Without `device-id.pub`, `context` and `properties` exit 1 with the one message and create
/// nothing: they read through the app's owners, which take the device (a deliberate
/// difference). The other reads run.
#[test]
fn without_device_id_pub_context_and_properties_are_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    let vault = tmp.path().join("vault");

    for args in [
        &["journal", "context", "2025-01-02"][..],
        &["journal", "properties", "2025-01-02"][..],
    ] {
        let (code, value, stderr) = cli(&app_data, &vault, args);
        assert_eq!((code, value), (1, Value::Null), "{args:?}");
        assert_eq!(
            stderr,
            "Open MemryNote once, then run this command again.\n"
        );
    }
    assert!(!vault.exists(), "nothing created");
    let (code, value, _) = cli(&app_data, &vault, &["journal", "get", "2025-01-02"]);
    assert_eq!((code, value), (0, Value::Null));
}
