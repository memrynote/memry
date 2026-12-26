//! `calendar ics` over the real binary, fetching from a local feed server: the app's feed owner
//! runs in the command line (the TypeScript wrote a bare row and refused a refresh), the source
//! prints its feed's host and never the link, and every write says how the open app shows it
//! (`deliberate-differences/calendar.json`, the `calendar ics` entries).

use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::path::PathBuf;
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicU16, AtomicUsize, Ordering};

use serde_json::Value;

const DEVICE_PUBLIC: &str = "11qYAYKxCrfVS/7TyWQHOg7hcvPapiMlrwIaaPcHURo=\n";
const APP_NOTICE: &str = "If MemryNote is open, restart it to be sure its calendar and Settings > Calendar show this change: the app is not told about changes made here.\n";
const FEED: &str = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nX-WR-CALNAME:Team\r\nBEGIN:VEVENT\r\n\
UID:standup\r\nDTSTART:20200101T090000Z\r\nDTEND:20200101T091500Z\r\nRRULE:FREQ=DAILY\r\n\
SUMMARY:Standup\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n";

/// A plain-HTTP feed server: answers every request with `status` (the feed on a 200) and
/// counts the requests.
struct Feed {
    url: String,
    status: Arc<AtomicU16>,
    hits: Arc<AtomicUsize>,
}

impl Feed {
    fn serve() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let (status, hits) = (Arc::new(AtomicU16::new(200)), Arc::new(AtomicUsize::new(0)));
        let (answer, count) = (status.clone(), hits.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let Ok(mut stream) = stream else { continue };
                let mut reader = BufReader::new(stream.try_clone().expect("clone"));
                let mut line = String::new();
                while reader.read_line(&mut line).is_ok_and(|n| n > 2) {
                    line.clear();
                }
                count.fetch_add(1, Ordering::SeqCst);
                let status = answer.load(Ordering::SeqCst);
                let body = if status == 200 { FEED } else { "" };
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} X\r\nContent-Type: text/calendar\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        Self {
            url: format!("http://127.0.0.1:{port}/private-SECRET/team.ics?token=SECRET"),
            status,
            hits,
        }
    }
}

struct Rig {
    _tmp: tempfile::TempDir,
    app_data: PathBuf,
    vault: PathBuf,
}

impl Rig {
    fn new() -> Self {
        let tmp = tempfile::tempdir().expect("tempdir");
        let app_data = tmp.path().join("appdata");
        std::fs::create_dir_all(&app_data).expect("mkdir");
        std::fs::write(app_data.join("device-id.pub"), DEVICE_PUBLIC).expect("write");
        let vault = tmp.path().join("vault");
        Self {
            _tmp: tmp,
            app_data,
            vault,
        }
    }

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
            .env("NO_PROXY", "127.0.0.1")
            .output()
            .expect("run memrynote-cli");
        let text = |bytes: Vec<u8>| String::from_utf8(bytes).expect("utf-8");
        (
            out.status.code().expect("exit code"),
            text(out.stdout),
            text(out.stderr),
        )
    }

    /// The source a write printed, after checking it exited 0 with the notice and no secret.
    fn written(&self, args: &[&str]) -> Value {
        let (code, out, err) = self.run(args);
        assert_eq!((code, err.as_str()), (0, APP_NOTICE), "{args:?}: {out}");
        assert!(!out.contains("SECRET"), "{out}");
        let printed: Value = serde_json::from_str(&out).expect("JSON");
        assert_eq!(printed["success"], true, "{out}");
        printed["source"].clone()
    }

    fn refused(&self, args: &[&str]) -> String {
        let (code, out, err) = self.run(args);
        assert_eq!((code, out.as_str()), (1, ""), "{args:?} ran: {err}");
        err
    }

    /// The device key a synced record's clock ticked under.
    fn clock_devices(&self, item_type: &str, id: &str) -> Vec<String> {
        let db = rusqlite::Connection::open(self.vault.join(".memry/core/data.db")).expect("db");
        let payload: String = db
            .query_row(
                "SELECT payload FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
                [item_type, id],
                |row| row.get(0),
            )
            .expect("the record");
        let payload: Value = serde_json::from_str(&payload).expect("payload");
        payload["clock"]
            .as_object()
            .expect("a clock")
            .keys()
            .cloned()
            .collect()
    }
}

/// Subscribe, rename, recolour, refresh and unsubscribe run the app's feed owner under the
/// device of `device-id.pub`; each prints the source with its feed's host only.
#[test]
fn ics_subscriptions_run_the_apps_feed_owner() {
    let (rig, feed) = (Rig::new(), Feed::serve());

    let subscribed = rig.written(&["calendar", "ics", "subscribe", &feed.url]);
    let id = subscribed["id"].as_str().expect("id").to_owned();
    assert!(id.starts_with("ics-calendar:"), "{id}");
    assert_eq!(subscribed["remoteId"], "127.0.0.1");
    assert_eq!(subscribed["title"], "Team");
    assert_eq!(subscribed["syncStatus"], "ok");
    assert_eq!(subscribed["archivedAt"], Value::Null);
    assert_eq!(feed.hits.load(Ordering::SeqCst), 1);
    // The same link again is the same source, with no fetch.
    assert_eq!(
        rig.written(&["calendar", "ics", "subscribe", &feed.url])["id"],
        id.as_str()
    );
    assert_eq!(feed.hits.load(Ordering::SeqCst), 1);

    let event = rig.run(&[
        "calendar",
        "events",
        "create",
        "x",
        "--start",
        "2026-03-02T09:00:00.000Z",
    ]);
    let event: Value = serde_json::from_str(&event.1).expect("JSON");
    let device = rig.clock_devices("calendar_event", event["id"].as_str().expect("id"));
    assert_eq!(rig.clock_devices("calendar_source", &id), device);

    let renamed = rig.written(&[
        "calendar", "ics", "update", &id, "--name", " Crew ", "--color", "tomato",
    ]);
    assert_eq!(renamed["title"], "Crew");
    assert_eq!(renamed["color"], "#d50000");
    // A colour outside the palette refuses in the core's words, where Zod threw its issue list.
    assert_eq!(
        rig.refused(&["calendar", "ics", "update", &id, "--color", "blue"]),
        "unknown colour blue\n"
    );
    // A blank name keeps the title, as `title?.trim() || source.title` did.
    assert_eq!(
        rig.written(&["calendar", "ics", "update", &id, "--name", " "])["title"],
        "Crew"
    );

    rig.written(&["calendar", "ics", "refresh", &id]);
    assert_eq!(feed.hits.load(Ordering::SeqCst), 2);
    // A hidden subscription refreshes too, as the app's Settings and Electron refresh it.
    let (code, _, _) = rig.run(&["calendar", "select-source", &id, "--selected", "false"]);
    assert_eq!(code, 0);
    rig.written(&["calendar", "ics", "refresh", &id]);
    assert_eq!(feed.hits.load(Ordering::SeqCst), 3);

    let removed = rig.written(&["calendar", "ics", "unsubscribe", &id, "--yes"]);
    assert!(removed["archivedAt"].is_string(), "{removed}");
    let (_, sources, _) = rig.run(&["calendar", "sources"]);
    assert!(!sources.contains(&id), "{sources}");
    // A removed subscription unsubscribes again and prints the same row, as the TypeScript did.
    assert_eq!(
        rig.written(&["calendar", "ics", "unsubscribe", &id, "--yes"]),
        removed
    );
    // Refresh refuses a removed subscription (a deliberate difference).
    assert_eq!(
        rig.refused(&["calendar", "ics", "refresh", &id]),
        format!("Subscribed calendar not found: {id}\n")
    );
}

/// A feed that fails answers its code, as the app's `errorCode` names it, and a subscribe to it
/// leaves nothing.
#[test]
fn a_failing_feed_refuses_with_its_code() {
    let (rig, feed) = (Rig::new(), Feed::serve());
    let id = rig.written(&["calendar", "ics", "subscribe", &feed.url])["id"]
        .as_str()
        .expect("id")
        .to_owned();

    feed.status.store(404, Ordering::SeqCst);
    assert_eq!(
        rig.refused(&["calendar", "ics", "refresh", &id]),
        "not_found\n"
    );

    let other = feed.url.replace("team.ics", "other.ics");
    assert_eq!(
        rig.refused(&["calendar", "ics", "subscribe", &other]),
        "not_found\n"
    );
    let (_, sources, _) = rig.run(&["calendar", "sources", "--provider", "ics"]);
    let sources: Value = serde_json::from_str(&sources).expect("JSON");
    assert_eq!(sources["sources"].as_array().map(Vec::len), Some(1));
}
