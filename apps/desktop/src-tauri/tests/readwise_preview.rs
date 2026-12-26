//! The first-import preview (`import_readwise_preview`, Electron's `import:preview` for
//! `importerId: 'readwise'`) and the pulling device the status names, through the IPC a renderer
//! calls, over a real vault and a local Readwise stand-in. The preview is read-only: it never
//! claims Readwise, writes a note or moves the run cursor.

use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::path::Path;
use std::sync::mpsc;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::readwise::{Fixture, TOKEN, fixture_at};
use memry_desktop::readwise::connection::ReadwiseOptionsInput;
use memry_desktop::readwise::run_state::RunState;
use serde_json::{Value, json};

/// The token the stand-in answers HTTP 500 for.
const BROKEN: &str = "broken-token";

/// Readwise: `books` on the export and `documents` in Reader's `new` location. A wrong token is
/// refused, [`BROKEN`] fails. Every request target is recorded; with `held`, an export request
/// gets no answer until the sender is dropped.
pub(crate) struct Readwise {
    pub(crate) origin: url::Url,
    pub(crate) requests: Arc<Mutex<Vec<String>>>,
    pub(crate) release: Option<mpsc::Sender<()>>,
}

pub(crate) fn readwise(books: Value, documents: Value, held: bool) -> Readwise {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = url::Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let requests = Arc::new(Mutex::new(Vec::new()));
    let (release, hold) = mpsc::channel::<()>();
    let seen = Arc::clone(&requests);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { return };
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut head = Vec::new();
            loop {
                let mut line = String::new();
                if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                    break;
                }
                head.push(line);
            }
            let target = head.first().cloned().unwrap_or_default();
            seen.lock().unwrap().push(target.clone());
            let auth = head
                .iter()
                .find(|line| line.to_ascii_lowercase().starts_with("authorization:"))
                .cloned()
                .unwrap_or_default();
            if held && target.contains("/api/v2/export/") {
                let _ = hold.recv_timeout(Duration::from_secs(30));
            }
            let (status, body) = if auth.contains(BROKEN) {
                ("500 Internal Server Error", String::new())
            } else if !auth.contains(TOKEN) {
                ("401 Unauthorized", String::new())
            } else {
                let results = match target.contains("/api/v2/export/") {
                    true => books.clone(),
                    false if target.contains("location=new") => documents.clone(),
                    false => json!([]),
                };
                (
                    "200 OK",
                    json!({ "results": results, "nextPageCursor": null }).to_string(),
                )
            };
            let reply = format!(
                "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(reply.as_bytes());
        }
    });
    Readwise {
        origin,
        requests,
        release: held.then_some(release),
    }
}

impl Readwise {
    pub(crate) fn asked(&self, path: &str) -> bool {
        self.requests
            .lock()
            .unwrap()
            .iter()
            .any(|target| target.contains(path))
    }
}

pub(crate) fn book(id: i64, category: &str, title: &str, highlights: Value) -> Value {
    json!({ "user_book_id": id, "category": category, "title": title, "highlights": highlights })
}

pub(crate) fn live(id: i64) -> Value {
    json!({ "id": id, "text": "kept" })
}

impl Fixture {
    fn preview(&self, import_id: &str) -> Result<Value, Value> {
        self.mocked
            .invoke("import_readwise_preview", json!({ "importId": import_id }))
    }

    fn reader_documents(&self, on: bool) {
        let input = ReadwiseOptionsInput {
            reader_documents: Some(on),
            ..ReadwiseOptionsInput::default()
        };
        self.runs.set_options(&input).unwrap();
    }

    /// What a run would leave behind: the claim, the run state, the links, the synced options
    /// and every file outside `.memry`.
    fn written(&self) -> Value {
        let store = self.runs.library().store();
        let state = RunState::new(self.runs.library().store());
        let root = self.mocked.session().current().unwrap().path;
        json!({
            "claim": self.holder(),
            "cursor": state.cursor().unwrap(),
            "lastRun": state.last_run().unwrap().is_some(),
            "links": store.links(None).unwrap().len(),
            "settings": store.settings_group().unwrap(),
            "files": files(&root, &root),
        })
    }
}

pub(crate) fn files(root: &Path, dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.file_name().is_some_and(|name| name == ".memry") {
            continue;
        }
        if path.is_dir() {
            found.extend(files(root, &path));
        } else {
            found.push(path.strip_prefix(root).unwrap().display().to_string());
        }
    }
    found.sort();
    found
}

fn group(label: &str, books: usize, highlights: usize, titles: &[&str]) -> Value {
    json!({
        "label": label,
        "counts": [
            { "labelKey": "import.preview.readwise.books", "value": books },
            { "labelKey": "import.preview.readwise.highlights", "value": highlights },
        ],
        "sampleTitles": titles,
    })
}

fn error_group(code: &str, message: &str) -> Value {
    json!({ "groups": [{ "label": "Readwise", "counts": [], "error": { "code": code, "message": message } }] })
}

#[test]
fn preview_counts_the_library_per_category_and_writes_nothing() {
    let books = json!([
        book(1, "books", "Dune", json!([live(1), { "id": 2, "is_discard": true }])),
        book(2, "books", "Emma", json!([live(3)])),
        book(3, "books", "Faust", json!([])),
        book(4, "books", "Gilgamesh", json!([live(4)])),
        { "user_book_id": 5, "category": " Articles ", "readable_title": "", "title": "Essay",
          "highlights": [{ "id": 5, "is_deleted": true }] },
        { "user_book_id": 6, "category": "tweets", "readable_title": "  ", "title": "Thread",
          "highlights": [live(6)] },
        { "user_book_id": 7, "category": "books", "is_deleted": true, "title": "Gone",
          "highlights": [live(7)] },
        { "user_book_id": 8, "category": "podcast", "title": "Show", "external_id": "doc-1",
          "highlights": [live(8), live(9)] },
    ]);
    let documents = json!([
        { "id": "doc-1", "title": "Show" },
        { "id": "doc-2", "title": " Saved " },
        { "id": "doc-3" },
    ]);
    let server = readwise(books, documents, false);
    let f = fixture_at(server.origin.clone());
    f.store_token(TOKEN);
    f.reader_documents(true);
    let before = f.written();

    let preview = f.preview("first-import").expect("the preview");

    let reader = json!({
        "label": "reader",
        "counts": [{ "labelKey": "import.preview.readwise.documents", "value": 2 }],
        "sampleTitles": ["Saved", "Untitled"],
    });
    assert_eq!(
        preview,
        json!({ "groups": [
            group("books", 4, 3, &["Dune", "Emma", "Faust"]),
            group("articles", 1, 0, &["Essay"]),
            group("tweets", 1, 1, &["Untitled"]),
            group("podcasts", 0, 0, &[]),
            group("supplementals", 0, 0, &[]),
            group("other", 1, 2, &["Show"]),
            reader,
        ]})
    );
    assert_eq!(f.written(), before, "the preview wrote something");
    assert_eq!(f.holder(), None, "the preview claimed Readwise");
    f.runs.stop();
}

#[test]
fn preview_leaves_out_other_and_reader_when_absent() {
    let server = readwise(
        json!([book(1, "books", "Dune", json!([live(1)]))]),
        json!([]),
        false,
    );
    let f = fixture_at(server.origin.clone());
    f.store_token(TOKEN);

    let preview = f.preview("first-import").expect("the preview");

    let labels: Vec<&str> = preview["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        labels,
        ["books", "articles", "tweets", "podcasts", "supplementals"]
    );
    assert!(server.asked("/api/v2/export/"));
    assert!(
        !server.asked("/api/v3/list/"),
        "Reader was asked with the switch off"
    );
    f.runs.stop();
}

#[test]
fn preview_answers_electrons_error_group() {
    let server = readwise(json!([]), json!([]), false);
    let f = fixture_at(server.origin.clone());
    f.reader_documents(true);
    let before = f.written();

    let missing = f.preview("a").expect("an error group, not a failure");
    assert_eq!(
        missing,
        error_group("readwise.tokenMissing", "Readwise is not connected")
    );
    assert!(
        !server.asked("/api/"),
        "a preview with no token asked Readwise"
    );

    f.store_token("revoked-token");
    let refused = f.preview("b").expect("an error group, not a failure");
    assert_eq!(
        refused,
        error_group("readwise.tokenInvalid", "Readwise rejected the token")
    );

    f.store_token(BROKEN);
    let down = f.preview("c").expect("an error group, not a failure");
    assert_eq!(
        down,
        error_group("readwise.unreachable", "Could not reach Readwise")
    );
    assert_eq!(f.written(), before, "a failed preview wrote something");
    f.runs.stop();
}

#[test]
fn import_cancel_stops_the_preview_with_its_import_id() {
    let mut server = readwise(
        json!([book(1, "books", "Dune", json!([]))]),
        json!([]),
        true,
    );
    let f = fixture_at(server.origin.clone());
    f.store_token(TOKEN);
    let before = f.written();

    let webview = f.mocked.webview.clone();
    let preview = std::thread::spawn(move || {
        crate::support::invoke_on(
            &webview,
            "import_readwise_preview",
            json!({ "importId": "held" }),
        )
    });
    while !server.asked("/api/v2/export/") {
        std::thread::sleep(Duration::from_millis(10));
    }
    let twice = f.preview("held").unwrap_err();
    assert_eq!(
        twice["code"], "import_failed",
        "a second preview took the same id"
    );

    f.mocked
        .invoke("import_cancel", json!({ "input": { "importId": "held" } }))
        .expect("the cancel");
    let cancelled = preview.join().unwrap().unwrap_err();
    assert_eq!(cancelled["code"], "readwise_preview_cancelled");
    assert_eq!(f.written(), before, "a cancelled preview wrote something");
    drop(server.release.take());

    // The id is free again once the preview ended.
    let again = f.preview("held").expect("a later preview with the id");
    assert_eq!(again["groups"][0]["counts"][0]["value"], 1);
    f.runs.stop();
}

/// `thisDevicePulls` and `pullingDeviceName` in the status say what the pull gate does: the
/// device the status names as pulling is the one `can_pull` lets run.
#[test]
fn status_names_the_device_the_gate_lets_pull() {
    let server = readwise(json!([]), json!([]), false);
    let f = fixture_at(server.origin.clone());
    let cases = [
        (Some(("dev-b", Some("This Mac"))), true, Value::Null),
        (Some(("dev-a", Some("Desk Mac"))), false, json!("Desk Mac")),
        (Some(("dev-a", None)), false, Value::Null),
        (None, true, Value::Null),
    ];
    for (holder, pulls_here, name) in cases {
        f.claim(holder);

        let status = f
            .mocked
            .invoke("import_readwise_status", json!({}))
            .expect("the status");

        assert_eq!(status["thisDevicePulls"], pulls_here, "{holder:?}");
        assert_eq!(status["pullingDeviceName"], name, "{holder:?}");
        assert_eq!(f.runs.can_pull(), pulls_here, "{holder:?}");
    }
    f.runs.stop();
}
