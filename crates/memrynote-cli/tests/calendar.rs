//! The calendar commands where the Rust CLI does not print what the TypeScript printed
//! (`deliberate-differences.json`, the `calendar` entries), and the imported-event and binding
//! rows no command can seed for a golden scenario. The real binary, with the app closed.

use std::io::Write;
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde_json::{Value, json};

/// The public half of the key `device-id.pub` names (the golden scenarios' device).
const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";
const NO_DEVICE: &str = "Open MemryNote once, then run this command again.\n";
const APP_NOTICE: &str = "If MemryNote is open, its calendar shows this change once you reopen it, and changes to Google or Apple calendars go out at its next calendar sync (within 5 minutes).\n";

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
        self.run_with_stdin(args, "")
    }

    /// [`Rig::run`] with `stdin` on the process's stdin, which only `--stdin-json` reads.
    fn run_with_stdin(&self, args: &[&str], stdin: &str) -> (i32, String, String) {
        let mut child = Command::new(env!("CARGO_BIN_EXE_memrynote-cli"))
            .arg("--vault")
            .arg(&self.vault)
            .arg("--json")
            .args(args)
            .env("MEMRY_APP_DATA_DIR", &self.app_data)
            .env(
                "MEMRY_ELECTRON_PROFILE_DIR",
                self.app_data.join("no-electron-profile"),
            )
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("run memrynote-cli");
        // The input is a few bytes, far under the pipe buffer, so writing it before reading the
        // output cannot deadlock.
        let mut pipe = child.stdin.take().expect("stdin");
        pipe.write_all(stdin.as_bytes()).expect("write stdin");
        drop(pipe);
        let out = child.wait_with_output().expect("wait memrynote-cli");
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

/// Two weeks around a Monday far ahead, so the occurrences never depend on today. The bounds sit
/// at noon UTC, so every zone the tests run in sees 4 Jan through 18 Jan 2099 as local days.
const TWO_WEEKS: [&str; 6] = [
    "calendar",
    "range",
    "--start",
    "2099-01-04T12:00:00.000Z",
    "--end",
    "2099-01-18T12:00:00.000Z",
];

fn task_items(range: &Value, task: &str) -> Vec<String> {
    let items = range["items"].as_array().expect("items");
    items
        .iter()
        .filter(|item| item["sourceId"] == task)
        .map(|item| {
            item["projectionId"]
                .as_str()
                .expect("projectionId")
                .to_owned()
        })
        .collect()
}

fn create_task(rig: &Rig, args: &[&str]) -> String {
    let created = rig.json(&[&["tasks", "create"], args].concat());
    created["id"].as_str().expect("id").to_owned()
}

/// The app's week view shows the next due dates of a repeating task (#7719). The range adds them
/// on `--include-task-occurrences`, from argv or from `--stdin-json`, and a range without it
/// prints the bytes it printed before.
#[test]
fn a_repeating_task_shows_its_next_occurrence_on_request() {
    let rig = Rig::new(true);
    let weekly = r#"{"frequency":"weekly","interval":1,"endType":"never","completedCount":0,"createdAt":"2099-01-01T00:00:00.000Z"}"#;
    let task = create_task(&rig, &["Weekly", "--due", "2099-01-05", "--repeat", weekly]);
    let next = format!("task:{task}:2099-01-12");

    let (code, default, err) = rig.run(&TWO_WEEKS);
    assert_eq!(code, 0, "{err}");
    let default_items = task_items(&serde_json::from_str(&default).unwrap(), &task);
    assert_eq!(
        default_items.len(),
        1,
        "only the task row: {default_items:?}"
    );
    assert!(!default_items.contains(&next));
    let off = [&TWO_WEEKS[..], &["--include-task-occurrences", "false"]].concat();
    assert_eq!(rig.run(&off).1, default, "false prints the default bytes");

    let on = rig.json(&[&TWO_WEEKS[..], &["--include-task-occurrences"]].concat());
    assert!(task_items(&on, &task).contains(&next), "{on}");

    let piped = [&["--stdin-json"], &TWO_WEEKS[..]].concat();
    let input = r#"{"flags":{"include-task-occurrences":"true"}}"#;
    let (code, out, err) = rig.run_with_stdin(&piped, input);
    assert_eq!(code, 0, "{err}");
    assert!(task_items(&serde_json::from_str(&out).unwrap(), &task).contains(&next));
    let input = r#"{"flags":{"include-task-occurrences":"false"}}"#;
    assert_eq!(rig.run_with_stdin(&piped, input).1, default);
    let input = r#"{"flags":{"include-task-occurrences":"yes"}}"#;
    assert_eq!(
        rig.run_with_stdin(&piped, input),
        (
            1,
            String::new(),
            "Invalid boolean: --include-task-occurrences\n".into()
        )
    );
}

/// The app's week view shows completed tasks too (#7719); the range adds them on
/// `--include-completed-tasks`.
#[test]
fn a_completed_task_shows_on_request() {
    let rig = Rig::new(true);
    let task = create_task(&rig, &["Done", "--due", "2099-01-06"]);
    rig.json(&["tasks", "complete", &task]);

    let (code, default, err) = rig.run(&TWO_WEEKS);
    assert_eq!(code, 0, "{err}");
    assert_eq!(
        task_items(&serde_json::from_str(&default).unwrap(), &task),
        Vec::<String>::new()
    );
    let off = [&TWO_WEEKS[..], &["--include-completed-tasks", "false"]].concat();
    assert_eq!(rig.run(&off).1, default, "false prints the default bytes");

    let on = rig.json(&[&TWO_WEEKS[..], &["--include-completed-tasks"]].concat());
    assert_eq!(task_items(&on, &task), [format!("task:{task}")], "{on}");
    let bad = [&TWO_WEEKS[..], &["--include-completed-tasks", "1"]].concat();
    assert_eq!(
        rig.refused(&bad),
        "Invalid boolean: --include-completed-tasks\n"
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

/// The app cannot hear a write another process made: each calendar write says so on stderr,
/// so stdout keeps the TypeScript's bytes. A read stays silent.
#[test]
fn a_calendar_write_says_when_an_open_app_shows_it() {
    let rig = Rig::new(true);

    let create = [
        "calendar",
        "events",
        "create",
        "Standup",
        "--start",
        "2026-03-02T09:00:00.000Z",
    ];
    let (code, out, err) = rig.run(&create);
    assert_eq!((code, err.as_str()), (0, APP_NOTICE), "{out}");
    let id = serde_json::from_str::<Value>(&out).expect("JSON")["id"].clone();
    let id = id.as_str().expect("id");
    let update = ["calendar", "events", "update", id, "--title", "Sync"];
    assert_eq!(rig.run(&update).2, APP_NOTICE);
    let mark = ["calendar", "set-default-google-calendar", "primary"];
    assert_eq!(rig.run(&mark).2, APP_NOTICE);
    assert_eq!(
        rig.run(&["calendar", "events", "delete", id, "--yes"]).2,
        APP_NOTICE
    );

    assert_eq!(rig.run(&["calendar", "events", "list"]).2, "");
    assert_eq!(rig.run(&["calendar", "google-settings"]).2, "");
}

/// An ICS source's `remoteId` is the whole feed link, and a private feed's link carries its
/// token. The app shows only the feed's host (`feedHost`), so the command line prints that.
#[test]
fn an_ics_feed_prints_its_host_never_its_link() {
    let rig = Rig::new(true);
    rig.json(&["calendar", "events", "list"]);
    // A subscription as `ics::subscribe` leaves it: the synced record and its projection.
    let link = "https://user:SECRET@p01-caldav.icloud.com:443/published/2/private-SECRET?t=SECRET";
    let payload = json!({
        "id": "ics-src", "provider": "ics", "kind": "calendar", "remoteId": link,
        "title": "Family", "isSelected": false,
    });
    rig.data_db()
        .execute(
            "INSERT INTO calendar_sources (id, provider, kind, remote_id, title, is_selected)
             VALUES ('ics-src', 'ics', 'calendar', ?1, 'Family', 0)",
            [link],
        )
        .expect("seed the source");
    rig.data_db()
        .execute(
            "INSERT INTO sync_items (item_type, item_id, payload, payload_state, updated_at)
             VALUES ('calendar_source', 'ics-src', ?1, 'full', 0)",
            [payload.to_string()],
        )
        .expect("seed the record");

    let sources = rig.run(&["calendar", "sources"]).1;
    let selected = rig.run(&["calendar", "select-source", "ics-src"]).1;
    let listed = rig.run(&["calendar", "provider-calendars", "ics"]).1;

    for out in [&sources, &selected, &listed] {
        assert!(!out.contains("SECRET"), "{out}");
    }
    let host = "p01-caldav.icloud.com";
    let sources: Value = serde_json::from_str(&sources).expect("JSON");
    assert_eq!(sources["sources"][0]["remoteId"], host);
    let selected: Value = serde_json::from_str(&selected).expect("JSON");
    assert_eq!(selected["source"]["remoteId"], host);
    let listed: Value = serde_json::from_str(&listed).expect("JSON");
    assert_eq!(listed["calendars"][0]["id"], host);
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
