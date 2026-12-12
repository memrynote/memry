//! `readwise` of `memrynote-cli` (#3552): the real binary reads the run state, claim and links
//! the app's Readwise importer keeps, and writes the options through the app's own writer under
//! the device `device-id.pub` names. What the golden scenario cannot seed lives here.

use std::path::{Path, PathBuf};
use std::process::{Command, Output};

use memry_core::api::vault::Vault;
use memry_core::domain::readwise::LinkState;
use memry_desktop::readwise::run_state::{Attention, LastRun, RunCounts, RunState};
use memry_desktop::seams::secure_store::read_device_public;
use memry_desktop::session::{HeadlessOpen, open_headless};
use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";

fn run(app_data: &Path, vault: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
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
        .expect("run memrynote-cli")
}

fn cli(app_data: &Path, vault: &Path, args: &[&str]) -> (Value, String) {
    let out = run(app_data, vault, args);
    let stderr = String::from_utf8_lossy(&out.stderr).into_owned();
    assert!(out.status.success(), "{args:?} failed: {stderr}");
    (
        serde_json::from_slice(&out.stdout).expect("JSON output"),
        stderr,
    )
}

fn setup() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let app_data = tmp.path().join("appdata");
    std::fs::create_dir_all(&app_data).unwrap();
    std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).unwrap();
    let vault = tmp.path().join("vault");
    (tmp, app_data, vault)
}

/// The vault as the app opens it, after the command line created it.
fn open(app_data: &Path, vault: &Path) -> Vault {
    cli(app_data, vault, &["readwise", "status"]);
    match open_headless(vault).unwrap() {
        HeadlessOpen::Opened(vault) => vault,
        _ => panic!("the vault did not open"),
    }
}

fn data_db(vault: &Path) -> rusqlite::Connection {
    rusqlite::Connection::open(vault.join(".memry/core/data.db")).unwrap()
}

/// The devices the synced setting `path`'s field clock has ticked under.
fn field_clock_devices(vault: &Path, path: &str) -> Vec<String> {
    let payload: String = data_db(vault)
        .query_row(
            "SELECT CAST(payload AS TEXT) FROM sync_items WHERE item_type = 'settings'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    let payload: Value = serde_json::from_str(&payload).unwrap();
    let clock = &payload["fieldClocks"][path];
    clock.as_object().unwrap().keys().cloned().collect()
}

/// The options land as the app's synced `readwise` leaves, each ticking this device's clock, and
/// a category switched on flags the next run as a full read (`flagCategoriesSwitchedOn`), which
/// a change that switches nothing on does not. The write says on stderr that an open app picks
/// it up later.
#[test]
fn options_sync_under_this_device_and_a_switch_turned_on_flags_a_full_read() {
    let (_tmp, app_data, vault) = setup();
    let device = read_device_public(&app_data).unwrap();
    let opened = open(&app_data, &vault);
    let full_pass = || {
        RunState::new(opened.readwise())
            .full_pass_pending()
            .unwrap()
    };

    let (status, stderr) = cli(
        &app_data,
        &vault,
        &[
            "readwise",
            "set-options",
            "--cadence",
            "daily",
            "--category",
            "tweets=off",
        ],
    );
    assert_eq!(status["options"]["cadence"], "daily");
    assert_eq!(status["options"]["categories"]["tweets"], false);
    assert!(stderr.contains("If MemryNote is open"), "{stderr}");
    assert!(!full_pass(), "nothing went from off to on");
    assert_eq!(
        field_clock_devices(&vault, "readwise.cadence"),
        [device.device_id()]
    );
    assert_eq!(
        opened.readwise().settings_group().unwrap(),
        json!({ "cadence": "daily", "categories": { "tweets": false } })
    );

    cli(
        &app_data,
        &vault,
        &["readwise", "set-options", "--category", "tweets=on"],
    );
    assert!(full_pass(), "tweets went from off to on");
}

/// Status reads the run state, the claim, and whether the claim names this install's registered
/// sync device (`sync.deviceId` of `memry-config.json`).
#[test]
fn status_shows_the_last_run_and_the_pulling_device() {
    let (_tmp, app_data, vault) = setup();
    let opened = open(&app_data, &vault);
    let device = read_device_public(&app_data).unwrap();
    let settings = opened.settings_for(&device);
    settings
        .set("readwise.syncDeviceId".into(), "\"dev-1\"".into())
        .unwrap();
    settings
        .set("readwise.syncDeviceName".into(), "\"Laptop\"".into())
        .unwrap();
    let state = RunState::new(opened.readwise());
    state.set_cursor("2026-01-01T00:00:00.000Z").unwrap();
    let counts = RunCounts {
        books: 2,
        highlights: 5,
        ..RunCounts::default()
    };
    state
        .set_last_run(&LastRun {
            at: "2026-01-02T03:04:05.000Z".into(),
            needs_attention: true,
            attention: Some(Attention::SubscriptionExpired),
            counts: Some(counts),
        })
        .unwrap();

    let (status, _) = cli(&app_data, &vault, &["readwise", "status"]);
    assert_eq!(status["connected"], Value::Null);
    assert_eq!(status["lastSyncAt"], "2026-01-02T03:04:05.000Z");
    assert_eq!(status["needsAttention"], true);
    assert_eq!(status["attention"], "subscription-expired");
    assert_eq!(status["hasImported"], true);
    assert_eq!(
        status["lastRun"],
        json!({ "books": 2, "added": 0, "updated": 0, "appended": 0, "deferred": 0, "failed": 0, "highlights": 5 })
    );
    assert_eq!(
        status["pullingDevice"],
        json!({ "id": "dev-1", "name": "Laptop", "isThisDevice": false })
    );

    let config = json!({ "vaults": [], "sync": { "deviceId": "dev-1" } });
    std::fs::write(app_data.join("memry-config.json"), config.to_string()).unwrap();
    let (status, _) = cli(&app_data, &vault, &["readwise", "status"]);
    assert_eq!(status["pullingDevice"]["isThisDevice"], true);
}

/// Only links whose note the user deleted and that name a book, newest deletion first.
#[test]
fn list_deleted_lists_deleted_books_newest_first() {
    let (_tmp, app_data, vault) = setup();
    let opened = open(&app_data, &vault);
    let store = opened.readwise();
    store
        .upsert_link(Some(1), None, "note-old", LinkState::NoteDeleted)
        .unwrap();
    store
        .upsert_link(Some(2), None, "note-new", LinkState::NoteDeleted)
        .unwrap();
    store
        .upsert_link(Some(3), None, "note-live", LinkState::Linked)
        .unwrap();
    store
        .upsert_link(None, Some("doc"), "note-doc", LinkState::NoteDeleted)
        .unwrap();
    let conn = data_db(&vault);
    for (note, at) in [("note-old", 1_000_i64), ("note-new", 2_000)] {
        conn.execute(
            "UPDATE readwise_links SET updated_at = ?1 WHERE note_id = ?2",
            rusqlite::params![at, note],
        )
        .unwrap();
    }

    let (listed, _) = cli(&app_data, &vault, &["readwise", "list-deleted"]);
    assert_eq!(
        listed,
        json!([
            { "readwiseBookId": 2, "noteId": "note-new", "deletedAt": "1970-01-01T00:00:02.000Z" },
            { "readwiseBookId": 1, "noteId": "note-old", "deletedAt": "1970-01-01T00:00:01.000Z" },
        ])
    );
}
