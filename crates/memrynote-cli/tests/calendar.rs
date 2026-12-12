//! The calendar commands where the Rust CLI does not print what the TypeScript printed
//! (`deliberate-differences.json`, the `calendar` entries), and the imported-event and binding
//! rows no command can seed for a golden scenario. The real binary, with the app closed.

use std::path::PathBuf;
use std::process::Command;

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";
const NO_DEVICE: &str = "Open MemryNote once, then run this command again.\n";

struct Rig {
    _tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

impl Rig {
    fn new(device: bool) -> Self {
        let tmp = tempfile::tempdir().expect("tempdir");
        let app_data = tmp.path().join("appdata");
        std::fs::create_dir_all(&app_data).expect("mkdir");
        if device {
            std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).expect("write");
        }
        let vault = tmp.path().join("vault");
        Self {
            _tmp: tmp,
            app_data,
            vault,
        }
    }

    /// Exit code, stdout and stderr of `memrynote --vault <vault> --json <args>`.
    fn run(&self, args: &[&str]) -> (i32, String, String) {
        let out = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
            .arg("--vault")
            .arg(&self.vault)
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", &self.app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.app_data.join("no-electron-profile"),
            )
            .output()
            .expect("run memrynote-cli");
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).expect("utf-8");
        (
            out.status.code().expect("exit code"),
            text(out.stdout),
            text(out.stderr),
        )
    }

    fn json(&self, args: &[&str]) -> Value {
        let (code, out, err) = self.run(args);
        assert_eq!(code, 0, "{args:?} failed: {err}");
        serde_json::from_str(&out).expect("JSON output")
    }

    fn refused(&self, args: &[&str]) -> String {
        let (code, out, err) = self.run(args);
        assert_eq!((code, out.as_str()), (1, ""), "{args:?} ran: {err}");
        err
    }

    fn data_db(&self) -> rusqlite::Connection {
        rusqlite::Connection::open(self.vault.join(".memry/core/data.db")).expect("data.db")
    }
}

fn create_standup(rig: &Rig) -> String {
    let created = rig.json(&[
        "calendar",
        "events",
        "create",
        "Standup",
        "--start",
        "2026-03-02T09:00:00.000Z",
    ]);
    created["id"].as_str().expect("id").to_owned()
}

/// The calendar reads go through the app's calendar service on the domain open, which runs
/// under the device `device-id.pub` names: without it a read refuses too, and creates nothing.
#[test]
fn a_calendar_read_without_device_id_pub_creates_nothing() {
    let rig = Rig::new(false);

    assert_eq!(rig.refused(&["calendar", "events", "list"]), NO_DEVICE);
    assert_eq!(rig.refused(&["calendar", "google-settings"]), NO_DEVICE);
    assert!(!rig.vault.exists(), "nothing created");
}

/// The TypeScript stored any text as an event's times and any title an update gave. The app's
/// service takes ISO date-times and a title, as its handlers' schemas do, and changes nothing
/// when it refuses.
#[test]
fn event_times_and_titles_take_the_apps_rules() {
    let rig = Rig::new(true);
    let id = create_standup(&rig);

    let start = ["calendar", "events", "create", "Bad", "--start", "tomorrow"];
    assert_eq!(rig.refused(&start), "startAt is not an ISO date-time\n");
    let bare_end = ["calendar", "events", "update", &id, "--end"];
    assert_eq!(rig.refused(&bare_end), "endAt is not an ISO date-time\n");
    let empty_title = ["calendar", "events", "update", &id, "--title", ""];
    assert_eq!(rig.refused(&empty_title), "an event needs a title\n");
    let long = "x".repeat(201);
    let long_title = [
        "calendar",
        "events",
        "create",
        &long,
        "--start",
        "2026-03-02T09:00:00.000Z",
    ];
    assert_eq!(
        rig.refused(&long_title),
        "the title is longer than 200 characters\n"
    );

    let events = rig.json(&["calendar", "events", "list"]);
    assert_eq!(events.as_array().map(Vec::len), Some(1), "{events}");
    assert_eq!(events[0]["title"], "Standup");
    assert_eq!(events[0]["endAt"], Value::Null);
}

/// `calendar range` is the app's own projection (its source titles, and every kind of item it
/// shows), where the TypeScript queried Electron's tables with its own titles; a range without
/// ISO bounds refuses where the TypeScript compared the empty text.
#[test]
fn the_range_is_the_apps_projection() {
    let rig = Rig::new(true);
    let id = create_standup(&rig);

    let range = rig.json(&[
        "calendar",
        "range",
        "--start",
        "2026-03-01T00:00:00.000Z",
        "--end",
        "2026-03-08T00:00:00.000Z",
    ]);

    assert_eq!(range["items"][0]["sourceId"], id.as_str());
    assert_eq!(range["items"][0]["source"]["title"], "memrynote");
    assert_eq!(
        rig.refused(&["calendar", "range"]),
        "startAt is not an ISO date-time\n"
    );
}

/// A delete is the app's: the row stays as a tombstone that syncs, where the TypeScript removed
/// it. The command still answers `success: true`, for a missing event too.
#[test]
fn a_deleted_event_leaves_a_tombstone() {
    let rig = Rig::new(true);
    let id = create_standup(&rig);

    let deleted = rig.json(&["calendar", "events", "delete", &id, "--yes"]);

    assert_eq!(deleted, json!({ "success": true }));
    assert_eq!(rig.json(&["calendar", "events", "get", &id]), Value::Null);
    let tombstone: Option<i64> = rig
        .data_db()
        .query_row(
            "SELECT deleted_at FROM calendar_events WHERE id = ?1",
            [&id],
            |row| row.get(0),
        )
        .expect("the row stays");
    assert!(tombstone.is_some());
}

fn seed_imported(db: &rusqlite::Connection) {
    db.execute_batch(
        "INSERT INTO calendar_external_events
           (id, source_id, remote_event_id, remote_etag, title, start_at, is_all_day, status,
            attendees, raw_payload, archived_at, created_at, modified_at)
         VALUES
           ('ext-live', 'src-1', 'r-1', 'etag-1', 'Review', '2026-03-03T10:00:00.000Z', 0,
            'confirmed', '[{\"email\":\"a@b.c\"}]', '{\"kind\":\"event\"}', NULL,
            1772531200000, 1772531200000),
           ('ext-old', 'src-1', 'r-2', NULL, 'Old', '2026-03-01T10:00:00.000Z', 1,
            'cancelled', NULL, NULL, '2026-03-02T00:00:00.000Z', NULL, NULL);
         INSERT INTO calendar_local_events
           (id, source_id, remote_event_id, title, start_at, is_all_day, status)
         VALUES ('ics-1', 'ics-src', 'u-1', 'Holiday', '2026-03-02T00:00:00.000Z', 1,
                 'confirmed');
         INSERT INTO calendar_bindings
           (id, source_type, source_id, provider, remote_calendar_id, remote_event_id,
            ownership_mode, writeback_mode, last_local_snapshot, archived_at, created_at_raw,
            created_at, modified_at)
         VALUES
           ('b-2', 'event', 'ev-2', 'caldav', 'cal', 'r-9', 'memry_managed', 'broad', NULL,
            '2026-03-04T00:00:00.000Z', '2026-03-02T00:00:00.000Z', 1772409600000, NULL),
           ('b-1', 'task', 'task-1', 'google', 'primary', 'r-8', 'provider_managed',
            'time_and_text', '{\"title\":\"T\"}', NULL, '2026-03-01T00:00:00.000Z',
            1772323201000, 1772323200000);",
    )
    .expect("seed");
}

/// `calendar external list|get` print every column of an imported event as Electron's table
/// held it, this device's subscribed-calendar mirrors included, archived ones on request.
#[test]
fn imported_events_print_their_whole_rows() {
    let rig = Rig::new(true);
    rig.json(&["calendar", "events", "list"]);
    seed_imported(&rig.data_db());

    let live = rig.json(&["calendar", "external", "list"]);
    let ids: Vec<&str> = live["events"]
        .as_array()
        .expect("events")
        .iter()
        .map(|e| e["id"].as_str().expect("id"))
        .collect();
    assert_eq!(ids, ["ics-1", "ext-live"]);
    let archived = rig.json(&[
        "calendar",
        "external",
        "list",
        "--archived",
        "--source",
        "src-1",
    ]);
    assert_eq!(archived["events"].as_array().map(Vec::len), Some(2));

    // Electron's key order, byte for byte.
    assert_eq!(
        rig.run(&["calendar", "external", "get", "ext-live"]).1,
        concat!(
            r#"{"id":"ext-live","sourceId":"src-1","remoteEventId":"r-1","remoteEtag":"etag-1","#,
            r#""remoteUpdatedAt":null,"title":"Review","description":null,"location":null,"#,
            r#""startAt":"2026-03-03T10:00:00.000Z","endAt":null,"timezone":null,"isAllDay":false,"#,
            r#""status":"confirmed","recurrenceRule":null,"attendees":[{"email":"a@b.c"}],"#,
            r#""reminders":null,"visibility":null,"colorId":null,"conferenceData":null,"#,
            r#""rawPayload":{"kind":"event"},"archivedAt":null,"syncedAt":null,"#,
            r#""createdAt":"2026-03-03T09:46:40.000Z","modifiedAt":"2026-03-03T09:46:40.000Z"}"#,
            "\n"
        )
    );
    assert_eq!(
        rig.json(&["calendar", "external", "get", "ics-1"])["title"],
        "Holiday"
    );
    assert_eq!(
        rig.json(&["calendar", "external", "get", "missing"]),
        Value::Null
    );
}

/// `calendar bindings list|get` print every column of a binding, oldest first, `createdAt` as
/// the text the record carried (its epoch column here is a second later).
#[test]
fn bindings_print_their_whole_rows() {
    let rig = Rig::new(true);
    rig.json(&["calendar", "events", "list"]);
    seed_imported(&rig.data_db());

    let live = rig.json(&["calendar", "bindings", "list"]);
    assert_eq!(live["bindings"].as_array().map(Vec::len), Some(1));
    let all = rig.json(&["calendar", "bindings", "list", "--archived"]);
    let ids: Vec<&str> = all["bindings"]
        .as_array()
        .expect("bindings")
        .iter()
        .map(|b| b["id"].as_str().expect("id"))
        .collect();
    assert_eq!(ids, ["b-1", "b-2"]);
    let filtered = [
        "calendar",
        "bindings",
        "list",
        "--archived",
        "--provider",
        "caldav",
    ];
    assert_eq!(rig.json(&filtered)["bindings"][0]["id"], "b-2");

    assert_eq!(
        rig.run(&["calendar", "bindings", "get", "b-1"]).1,
        concat!(
            r#"{"id":"b-1","sourceType":"task","sourceId":"task-1","provider":"google","#,
            r#""remoteCalendarId":"primary","remoteEventId":"r-8","ownershipMode":"provider_managed","#,
            r#""writebackMode":"time_and_text","remoteVersion":null,"lastLocalSnapshot":{"title":"T"},"#,
            r#""archivedAt":null,"syncedAt":null,"createdAt":"2026-03-01T00:00:00.000Z","#,
            r#""modifiedAt":"2026-03-01T00:00:00.000Z"}"#,
            "\n"
        )
    );
}
