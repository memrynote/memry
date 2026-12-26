//! What an extension capture tells the app's windows, through the real loopback capture server
//! over a real vault (Electron's `ingestArticleCapture`, `inbox/ingest.ts:72,160`): each new
//! capture, whatever its kind, sends `inbox:captured` once with the item as the inbox list shows
//! it, then `syncInboxCreate`'s `calendar:changed` and Google push request; a repeat URL that
//! enriched a live capture sends `inbox:updated` with its new body and nothing else. A capture
//! sent to a folder of the open vault is filed there (`routeCaptureToFolder`), and its hero image
//! becomes its thumbnail (`downloadHero`).

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::services::capture::folders::vault_id;
use memry_desktop::services::capture::pairing::Pairing;
use memry_desktop::services::capture::{self, CaptureDeps, CaptureServer, Limits};
use memry_desktop::services::web_fetch::{self, WebFetch};
use memry_tauri::events::{CalendarChangedEvent, InboxFiledEvent, InboxUpdatedEvent};
use memry_tauri::shell::capture::{announcer, filer, hero};
use serde_json::{Value, json};
use tauri::Manager;
use tauri_specta::Event;

use crate::inbox::{Fixture, counted_sync, opened, opened_with};
use crate::inbox_batch::{db, get, listen, take};
use crate::inbox_calendar::{polling_google, until};
use crate::sync_account::Secrets;
use crate::task_push::one_push;

const ORIGIN: &str = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const URL: &str = "https://example.com/post";
/// A 1x1 PNG.
const PNG: &str = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

struct Server {
    _server: CaptureServer,
    _config: tempfile::TempDir,
    port: u16,
    token: String,
}

/// The capture server the shell starts (`shell/capture.rs`), on an ephemeral port, with
/// `ORIGIN` paired and the shell's hero download and filing.
fn serve(f: &Fixture) -> Server {
    let app = f.mocked.webview.app_handle().clone();
    // The web client `commands::project_capture::init` manages, without the system proxy.
    app.manage(WebFetch::for_tests(web_fetch::Limits::default(), &[]).unwrap());
    let config = tempfile::tempdir().unwrap();
    let pairing = Arc::new(Pairing::new(
        Arc::new(Secrets::default()),
        Arc::new(AppConfig::load(config.path().join("memry-config.json"))),
    ));
    pairing.open_window_for(Some(ORIGIN), Duration::from_secs(60));
    let token = pairing.claim(ORIGIN).unwrap().unwrap().to_string();
    let deps = CaptureDeps {
        session: f.mocked.session().inner().clone(),
        store: app.state::<Arc<DeviceIdentityStore>>().inner().clone(),
        pairing,
        consent: Arc::new(|_: &str| false),
        version: "1.2.3".to_owned(),
        hero: hero(&app),
        filer: Some(filer(&app)),
        announce: Some(announcer(&app)),
        telemetry: None,
    };
    let server =
        tauri::async_runtime::block_on(capture::start_in(deps, Limits::default(), 0, 1)).unwrap();
    Server {
        port: server.port(),
        _server: server,
        _config: config,
        token,
    }
}

impl Server {
    /// `POST /capture` as the extension's `capture-client.ts` sends it; the item id it answers.
    fn capture(&self, body: &Value) -> String {
        self.answer(body)["itemId"].as_str().unwrap().to_owned()
    }

    /// `POST /capture`'s `200` body.
    fn answer(&self, body: &Value) -> Value {
        let body = body.to_string();
        let request = format!(
            "POST /capture HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {ORIGIN}\r\n\
             Content-Type: application/json\r\nAuthorization: Bearer {token}\r\n\
             X-Memry-Capture: 1\r\nContent-Length: {len}\r\n\r\n{body}",
            port = self.port,
            token = self.token,
            len = body.len(),
        );
        let mut stream = TcpStream::connect(("127.0.0.1", self.port)).unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let (head, body) = answer.split_once("\r\n\r\n").expect("a full answer");
        assert!(head.starts_with("HTTP/1.1 200"), "{answer}");
        serde_json::from_str(body).unwrap()
    }
}

/// A capture as `mapToArticleCapture` and the extension's capture modes build it.
fn clip(mode: &str) -> Value {
    json!({
        "url": URL,
        "mode": mode,
        "contentMarkdown": "# Title\n\nBody text.",
        "excerpt": "Body text.",
        "extractionStatus": "full",
        "properties": { "title": "Title", "source": URL, "created": "2026-11-18" },
        "tags": ["clippings"]
    })
}

/// The capture as `inbox:list` shows it.
fn listed(f: &Fixture, id: &str) -> Value {
    let list = f.list(json!({}));
    let items = list["items"].as_array().unwrap();
    let item = items.iter().find(|item| item["id"] == id);
    item.cloned().expect("the capture in the list")
}

/// Whether the capture's `inbox_snooze` source waits in the Google push queue.
fn push_queued(f: &Fixture, id: &str) -> bool {
    let id = id.to_owned();
    db(f, move |conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM calendar_push_queue
             WHERE source_type = 'inbox_snooze' AND source_id = ?1",
            [id],
            |row| row.get::<_, i64>(0),
        )
    }) > 0
}

fn projection(id: &str) -> Value {
    json!({ "entityType": "projection", "id": format!("inbox:{id}") })
}

#[test]
fn each_extension_capture_kind_sends_inbox_captured_once_then_its_calendar_change() {
    let f = opened();
    let calendar = listen(&f, CalendarChangedEvent::NAME);
    let updated = listen(&f, InboxUpdatedEvent::NAME);
    let server = serve(&f);

    let selection = {
        let mut body = clip("selection");
        body["force"] = json!(true);
        body["contentMarkdown"] = json!("> A quoted line");
        body
    };
    let screenshot = {
        let mut body = clip("screenshot");
        body["force"] = json!(true);
        body["contentMarkdown"] = json!("");
        body["screenshotDataUrl"] = json!(format!("data:image/png;base64,{PNG}"));
        body
    };
    let pdf = {
        let mut body = clip("pdf");
        body["force"] = json!(true);
        body["pdfDataUrl"] = json!("data:application/pdf;base64,JVBERi0xLjQKJcTl8uXrCg==");
        body["pdfFilename"] = json!("paper.pdf");
        body
    };
    for (kind, body, item_type) in [
        ("article", clip("article"), "link"),
        ("selection", selection, "link"),
        ("screenshot", screenshot, "link"),
        ("pdf", pdf, "pdf"),
    ] {
        let id = server.capture(&body);
        let item = listed(&f, &id);
        assert_eq!(item["type"], item_type, "{kind}: {item}");
        assert_eq!(f.heard(), [json!({ "item": item })], "{kind}");
        assert_eq!(take(&calendar), [projection(&id)], "{kind}");
        assert!(take(&updated).is_empty(), "{kind}");
        assert!(push_queued(&f, &id), "{kind}");
    }

    // A repeat URL enriches the live capture: `emitUpdated` with its new body, no capture and no
    // calendar change (`ingest.ts:72`).
    let mut repeat = clip("article");
    repeat["contentMarkdown"] = json!("# Title\n\nNew body.");
    let id = server.capture(&repeat);
    assert_eq!(
        take(&updated),
        [json!({ "id": id, "changes": { "content": "# Title\n\nNew body." } })]
    );
    assert!(f.heard().is_empty());
    assert!(take(&calendar).is_empty());
}

#[test]
fn an_extension_capture_asks_the_polling_google_runner_to_push() {
    let f = opened();
    let runner = polling_google(&f);
    db(&f, |conn| {
        conn.execute("DELETE FROM calendar_push_queue", [])
            .map(drop)
    });
    let server = serve(&f);

    let id = server.capture(&clip("article"));
    // The runner's next tick is an hour away: only the capture's push request drains its row (a
    // capture no snooze routes to Google plans `none`, so it leaves the queue unsent).
    until(|| !push_queued(&f, &id));
    assert!(runner.stop(Duration::from_secs(5)));
}

/// The capture's rows queued in the outbox.
fn queued(f: &Fixture, id: &str) -> i64 {
    let id = id.to_owned();
    db(f, move |conn| {
        conn.query_row(
            "SELECT COUNT(*) FROM outbox WHERE item_type = 'inbox' AND item_id = ?1",
            [id],
            |row| row.get(0),
        )
    })
}

/// Each capture that queued a row asks sync for exactly one push at once, as Electron's queue
/// does on every enqueued row (`runtime.ts:899` `setOnItemEnqueued` -> `requestPush`), so the
/// clip leaves the device after the push debounce, not at the next 60 s tick. Unlike Electron's
/// enrich (`ingest.ts:72`), the core's `enrich_article` syncs a repeat URL's new body, so it
/// queues a row and asks for its push too.
#[test]
fn each_extension_capture_requests_one_push_for_the_row_it_queued() {
    let f = opened();
    let server = serve(&f);
    let passes = counted_sync(&f);

    let id = server.capture(&clip("article"));
    assert_eq!(queued(&f, &id), 1);
    one_push(&passes, 1, "the capture");

    db(&f, |conn| conn.execute("DELETE FROM outbox", []).map(drop));
    let mut repeat = clip("article");
    repeat["contentMarkdown"] = json!("# Title\n\nNew body.");
    assert_eq!(server.capture(&repeat), id);
    assert_eq!(queued(&f, &id), 1);
    one_push(&passes, 2, "the repeat URL");
}

/// The hero's bytes: the download checks only the answer's status and size.
const HERO: &[u8] = b"\x89PNG\r\n\x1a\nhero";

/// Serves `HERO` as `image/png` to every request on an ephemeral loopback port; its URL.
fn hero_image() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!(
        "http://127.0.0.1:{}/hero.png",
        listener.local_addr().unwrap().port()
    );
    std::thread::spawn(move || {
        for mut stream in listener.incoming().flatten() {
            let mut head = [0u8; 4096];
            let _ = stream.read(&mut head);
            let answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\n\
                 Connection: close\r\n\r\n",
                HERO.len()
            );
            let _ = stream.write_all(answer.as_bytes());
            let _ = stream.write_all(HERO);
        }
    });
    url
}

/// Electron answers `{ itemId, filedTo: 'Reading' }` for a capture routed to `Reading` of the
/// open vault (`capture/server.ts:204-216`, `server.test.ts:125`): the capture is filed there as
/// `inbox:file` files it, and the hero it named is downloaded as its thumbnail first.
#[test]
fn a_capture_sent_to_a_folder_of_the_open_vault_is_filed_there_with_its_hero_as_thumbnail() {
    let f = opened_with(&[("Reading/Seed.md", "# Seed\n")]);
    let filed = listen(&f, InboxFiledEvent::NAME);
    let server = serve(&f);
    let vault = f.mocked.session().current().unwrap().path.clone();

    let mut body = clip("article");
    body["heroImage"] = json!(hero_image());
    body["folder"] = json!("Reading");
    body["vaultId"] = json!(vault_id(&vault.to_string_lossy()));
    let answer = server.answer(&body);

    let id = answer["itemId"].as_str().unwrap().to_owned();
    assert_eq!(answer, json!({ "itemId": id, "filedTo": "Reading" }));
    let item = get(&f, &id);
    let thumbnail = format!("attachments/inbox/{id}/thumbnail.png");
    assert_eq!(item["thumbnailPath"], thumbnail, "{item}");
    assert_eq!(std::fs::read(vault.join(&thumbnail)).unwrap(), HERO);
    let note = item["filedTo"].as_str().expect("filed").to_owned();
    assert!(note.starts_with("Reading/"), "{note}");
    assert!(vault.join(&note).is_file(), "{note}");
    assert_eq!(
        take(&filed),
        [json!({ "id": id, "filedTo": note, "filedAction": "folder" })]
    );

    // Another vault's id leaves the capture in the Inbox, as Electron answers it.
    body["force"] = json!(true);
    body["vaultId"] = json!("0".repeat(32));
    let answer = server.answer(&body);
    assert_eq!(answer["filedTo"], Value::Null, "{answer}");
    assert!(take(&filed).is_empty());
}

/// A repeat URL enriches the live capture with that id, which may have synced in from a peer
/// unchecked: an id that is not a plain name downloads no hero, so nothing is written outside
/// `attachments/inbox/`, and the capture still lands.
#[test]
fn a_repeat_url_on_a_capture_whose_id_is_not_a_plain_name_writes_no_hero() {
    let f = opened();
    let server = serve(&f);
    let vault = f.mocked.session().current().unwrap().path.clone();
    let id = server.capture(&clip("article"));
    // `inbox_view` joins the row to its sync payload by id.
    db(&f, move |conn| {
        conn.execute(
            "UPDATE inbox_items SET id = '../escape' WHERE id = ?1",
            [&id],
        )?;
        conn.execute(
            "UPDATE sync_items SET item_id = '../escape' WHERE item_type = 'inbox' AND item_id = ?1",
            [&id],
        )
        .map(drop)
    });

    let mut repeat = clip("article");
    repeat["heroImage"] = json!(hero_image());
    assert_eq!(server.capture(&repeat), "../escape");
    assert!(!vault.join("attachments/escape").exists());
}
