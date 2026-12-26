//! What the Readwise import costs (#3550 Design: Performance). Measurements, not tests: each
//! prints and asserts no time. Hosted by `extract_bench.rs`, which builds as its own binary.
//!
//! ```text
//! cargo test -p memry-desktop --release --test extract_bench readwise_ -- --ignored --nocapture
//! ```
//!
//! | Report                          | What it times                                         | Electron                                     |
//! | ------------------------------- | ----------------------------------------------------- | -------------------------------------------- |
//! | `readwise_section_hash_report`  | `hash_section_body` on a 200 KB section, 1000 calls   | `packages/importers/src/readwise/section.ts:31` |
//! | `readwise_full_read_report`     | a first run: 3000 highlights in 300 books, new notes  | `sync-service.ts:277` `run`                  |
//! | `readwise_noop_run_report`      | the run after it on an unchanged library              | `sync-service.test.ts:718` (writes nothing)  |
//!
//! The runs go through `Engine::run` on a temp vault under the running tier, against the local
//! stand-in for the Readwise API (`readwise_server`). The no-op report's one assert is that the
//! second run writes no vault file.

#[path = "../readwise_server/mod.rs"]
mod readwise_server;
#[path = "../vault_env/mod.rs"]
mod vault_env;

use std::collections::BTreeMap;
use std::fs;
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime};

use chrono::{DateTime, SecondsFormat, TimeZone as _, Utc};
use memry_desktop::attachments::RemoteImages;
use memry_desktop::editor::EditorHost;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::index::NoteIndex;
use memry_desktop::notes::service::NotesService;
use memry_desktop::readwise::engine::Engine;
use memry_desktop::readwise::image_staging::ImageStaging;
use memry_desktop::readwise::library::Library;
use memry_desktop::readwise::limiter::RequestLimiter;
use memry_desktop::readwise::run_types::{RunResult, Ungated, Unobserved};
use memry_desktop::readwise::section::hash_section_body;
use memry_desktop::vault::activity::ActivityLog;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use readwise_server::{Reply, Seen, Server};
use vault_env::{Env, QUIET, WAIT, env_named, indexed};

const SECTION_BYTES: usize = 200 * 1024;
const HASH_CALLS: usize = 1000;
const BOOKS: i64 = 300;
const HIGHLIGHTS_PER_BOOK: i64 = 10;

/// A section body of at least `bytes`: highlight lines with a location link, some of them
/// outside ASCII, since the hash runs over UTF-16 code units.
fn section_body(bytes: usize) -> String {
    let mut body = String::with_capacity(bytes + 256);
    let mut n = 0;
    while body.len() < bytes {
        n += 1;
        body.push_str(&format!(
            "- Highlight {n}: the reader's note on a passage, \u{201c}quoted\u{201d} with \u{00e9}t\u{00e9} \
             and \u{65e5}\u{672c}\u{8a9e}. ([Location {n}](https://readwise.io/to_kindle?location={n}))\n"
        ));
    }
    body
}

#[test]
#[ignore = "report-only timing; run in release mode"]
fn readwise_section_hash_report() {
    let body = section_body(SECTION_BYTES);
    let mut times: Vec<Duration> = (0..HASH_CALLS)
        .map(|_| {
            let started = Instant::now();
            let hash = hash_section_body(black_box(&body));
            let elapsed = started.elapsed();
            black_box(hash);
            elapsed
        })
        .collect();
    times.sort();
    let at = |q: usize| times[(times.len() * q / 100).min(times.len() - 1)];
    println!(
        "hash_section_body, {} bytes x {HASH_CALLS}: p50 {:?}, p95 {:?}, max {:?}",
        body.len(),
        at(50),
        at(95),
        times[times.len() - 1]
    );
}

#[test]
#[ignore = "report-only timing; run in release mode"]
fn readwise_full_read_report() {
    let mut v = vault(library());
    let started = Instant::now();
    let run = v.run();
    let elapsed = started.elapsed();
    assert_eq!(run.counts.added, BOOKS as u64, "{:?}", run.counts);
    assert_eq!(run.counts.highlights, (BOOKS * HIGHLIGHTS_PER_BOOK) as u64);
    assert_eq!(run.counts.failed, 0);
    println!(
        "first run, {} highlights in {BOOKS} books: {elapsed:?} ({} notes written)",
        BOOKS * HIGHLIGHTS_PER_BOOK,
        v.settled().len()
    );
}

#[test]
#[ignore = "report-only timing; run in release mode"]
fn readwise_noop_run_report() {
    let mut v = vault(library());
    let first = v.run();
    assert_eq!(first.counts.added, BOOKS as u64, "{:?}", first.counts);
    let before = v.settled();

    let started = Instant::now();
    let run = v.run();
    let elapsed = started.elapsed();
    let after = v.settled();
    let written: Vec<&PathBuf> = after
        .iter()
        .filter(|(path, stat)| before.get(*path) != Some(*stat))
        .map(|(path, _)| path)
        .chain(before.keys().filter(|path| !after.contains_key(*path)))
        .collect();
    println!(
        "second run on an unchanged library of {BOOKS} books: {elapsed:?} ({} books read, {} files written)",
        run.counts.books,
        written.len()
    );
    assert!(written.is_empty(), "the no-op run wrote {written:?}");
}

/// `BOOKS` books of `HIGHLIGHTS_PER_BOOK` highlights each, every highlight a minute after the
/// one before.
fn library() -> Vec<Value> {
    let start = Utc.with_ymd_and_hms(2026, 10, 1, 0, 0, 0).unwrap();
    (1..=BOOKS)
        .map(|book| {
            let highlights: Vec<Value> = (1..=HIGHLIGHTS_PER_BOOK)
                .map(|n| {
                    let id = book * 1000 + n;
                    let at = (start + chrono::Duration::minutes(book * HIGHLIGHTS_PER_BOOK + n))
                        .to_rfc3339_opts(SecondsFormat::Millis, true);
                    json!({
                        "id": id,
                        "text": format!("Highlight {n} of book {book}: a passage worth keeping, long enough to read like a real one."),
                        "note": if n % 3 == 0 { "A thought on it." } else { "" },
                        "location": n * 10,
                        "location_type": "location",
                        "highlighted_at": at,
                        "created_at": at,
                        "updated_at": at,
                    })
                })
                .collect();
            json!({
                "user_book_id": book,
                "title": format!("Book {book}"),
                "author": "Ann Author",
                "category": "books",
                "source": "kindle",
                "readwise_url": format!("https://readwise.io/bookreview/{book}"),
                "highlights": highlights,
            })
        })
        .collect()
}

fn ms(iso: &str) -> i64 {
    DateTime::parse_from_rfc3339(iso)
        .unwrap()
        .timestamp_millis()
}

/// The token check, an empty Reader list, and `GET /api/v2/export/`: `updatedAfter` answers
/// the books with a newer highlight (only those highlights), nothing else the whole library.
fn serve(books: &[Value], seen: &Seen) -> Reply {
    match seen.path() {
        "/api/v2/auth/" => Reply::status(204),
        "/api/v3/list/" => Reply::page(json!([]), None),
        "/api/v2/export/" => {
            let Some(after) = seen.param("updatedAfter") else {
                return Reply::page(Value::Array(books.to_vec()), None);
            };
            let after = ms(&after);
            let changed = books.iter().filter_map(|book| {
                let newer: Vec<Value> = book["highlights"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .filter(|h| ms(h["updated_at"].as_str().unwrap()) > after)
                    .cloned()
                    .collect();
                (!newer.is_empty()).then(|| {
                    let mut book = book.clone();
                    book["highlights"] = Value::Array(newer);
                    book
                })
            });
            Reply::page(Value::Array(changed.collect()), None)
        }
        _ => Reply::status(404),
    }
}

struct Vault {
    e: Env,
    library: Library,
    engine: Engine,
    _host: Arc<EditorHost>,
    _server: Server,
    // Last: the library's handle must not outlive it.
    _rt: tokio::runtime::Runtime,
}

fn vault(books: Vec<Value>) -> Vault {
    let rt = tokio::runtime::Runtime::new().unwrap();
    let kept = Mutex::new(None);
    let mut e = env_named("vault", |store| {
        *kept.lock().unwrap() = Some(store.clone());
        Some(NotesIdentity::new(store))
    });
    let store = kept.into_inner().unwrap().expect("the store");
    let host = EditorHost::new(store.clone(), |_| {});
    host.register(&e.session);
    e.tier.set_editor_host(&host);
    NoteIndex::new(e.tier.clone(), |_| {}, |_| {}, |_| {}).register(&e.session);
    e.open();
    e.facts_until(indexed);
    let notes = NotesService::new(e.tier.clone(), store.clone());
    let server = rt.block_on(Server::start(move |seen, _| serve(&books, seen)));
    let images = RemoteImages::new(memry_desktop::http::builder().no_proxy()).unwrap();
    let activity = ActivityLog::new();
    let open = e.session.current().unwrap();
    activity.open(&open.path);
    let library = Library::new(
        open,
        notes,
        store.clone(),
        Arc::clone(&host),
        Arc::new(images),
        ImageStaging::new(e._dir.path()),
        Arc::new(|| false),
        rt.handle().clone(),
        activity,
    );
    let engine = Engine::new(
        server.client(),
        Arc::new(Ungated),
        Arc::new(|| Utc::now().timestamp_millis()),
        Arc::new(|| Ok(chrono_tz::UTC)),
    )
    .with_reader_limiter(Arc::new(RequestLimiter::new(1000, Duration::from_secs(1))));
    Vault {
        e,
        library,
        engine,
        _host: host,
        _server: server,
        _rt: rt,
    }
}

/// A vault file's size and modified time: a write changes one or both.
type Stat = (u64, SystemTime);

impl Vault {
    fn run(&self) -> RunResult {
        self.engine
            .run(
                &self.library,
                "token",
                &Unobserved,
                &CancellationToken::new(),
            )
            .expect("the run")
    }

    /// Every vault file outside the dot folders, once two looks `QUIET` apart agree: what the
    /// run started (index write-backs) has landed.
    fn settled(&mut self) -> BTreeMap<PathBuf, Stat> {
        let deadline = Instant::now() + WAIT;
        let mut last = files(&self.e.vault);
        loop {
            std::thread::sleep(QUIET);
            self.e.drain();
            let now = files(&self.e.vault);
            if now == last {
                return now;
            }
            assert!(Instant::now() < deadline, "the vault never settled");
            last = now;
        }
    }
}

fn files(root: &Path) -> BTreeMap<PathBuf, Stat> {
    fn walk(root: &Path, dir: &Path, out: &mut BTreeMap<PathBuf, Stat>) {
        for entry in fs::read_dir(dir).unwrap().flatten() {
            if entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            let path = entry.path();
            let meta = entry.metadata().unwrap();
            if meta.is_dir() {
                walk(root, &path, out);
            } else {
                let rel = path.strip_prefix(root).unwrap().to_path_buf();
                out.insert(rel, (meta.len(), meta.modified().unwrap()));
            }
        }
    }
    let mut out = BTreeMap::new();
    walk(root, root, &mut out);
    out
}
