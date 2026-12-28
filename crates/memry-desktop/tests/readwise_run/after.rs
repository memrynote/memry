//! The run after its books (stage 33d2): the journal day sections, the Reader pass, the status
//! other devices read and the run's live status, plus the writer's content guards.
//!
//! | Test                                                               | Electron                              |
//! | ------------------------------------------------------------------ | ------------------------------------- |
//! | new arrivals reach their journal day; the first import backfills none | `sync-service.journal.test.ts`, D17 |
//! | an open journal day stays pending until it closes                  | `journal-sync.ts` `flushJournal`, D6  |
//! | a saved Reader document becomes one note, a covered one none       | `sync-service.reader.test.ts`, D11    |
//! | a failed Reader list keeps its cursor and the v2 work              | `sync-service.ts` step 4              |
//! | the status follows changes and the token error                     | `sync-service.status.test.ts`, D18    |
//! | a panicking observer leaves the engine free                        | `sync-service.ts` `finally`           |
//! | an edit during an image download is not written over               | `note-writer.ts` `commit`, D6         |
//! | a start marker without its end marker stays touched                | `note-writer.ts` append, D5           |
//! | an append trims JavaScript white space only                        | `note-writer.ts` `trimEnd`            |
//! | a note that names a document is adopted                            | `reader-notes.ts`, D11                |
//! | a large note that names a document is adopted; the cursor moves    | `reader-notes.ts`, D11                |
//! | a failed Reader document holds the Reader cursor                   | `sync-service.ts` step 4              |
//! | a Reader article gets its cover image                              | `reader-notes.ts`, D14                |
//! | a Reader document cancelled mid image download is written next pass | - (Electron cannot cancel it)      |
//! | an unreadable features setting keeps the owed journal days         | `journal-sync.ts` `flushJournal`      |

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::atomic::AtomicUsize;

use memry_desktop::journal::update::DayUpdate;
use memry_desktop::journal::{JournalEntryView, entry};
use memry_desktop::readwise::run_types::RunError;
use memry_desktop::readwise::section::SectionRead;

use super::*;

#[path = "cover_retry.rs"]
mod cover_retry;

const DAY: &str = "2026-10-23";

impl Vault {
    /// Writes one synced setting, as another device's change would arrive.
    pub(super) fn set(&self, path: &str, value: &str) {
        let settings = self
            .library
            .open
            .vault
            .settings(self.store.clone())
            .unwrap();
        settings.set(path.to_owned(), value.to_owned()).unwrap();
    }

    fn day(&self, date: &str) -> Option<JournalEntryView> {
        let journal = self.library.open.vault.journal(self.store.clone()).unwrap();
        entry(&self.library.open, &journal, date).unwrap()
    }

    pub(super) fn add_highlight(&self, id: i64, text: &str, at: &str) {
        self.with_book(1, |book| {
            book["highlights"]
                .as_array_mut()
                .unwrap()
                .push(highlight(id, text, at));
        });
    }

    /// The run gate (33d3) waits for the property index; here the test does. `url` is the
    /// note's id once the index lists it.
    fn until_named(&self, url: &str) -> String {
        let named = || {
            let values = self.library.open.search.property_values("readwise_url");
            (values.ok()?.into_iter()).find_map(|(id, value)| (value == url).then_some(id))
        };
        self.until("the property index", || named().is_some());
        named().unwrap()
    }

    fn status_group(&self) -> Value {
        let group = self.library.store().settings_group().unwrap();
        group.get("status").cloned().unwrap_or(Value::Null)
    }
}

fn journal_vault() -> Vault {
    let v = vault(&[], two_highlights());
    v.set("readwise.journalHighlights", "true");
    let first = v.run();
    assert_eq!(first.counts.added, 1);
    v
}

#[test]
fn new_arrivals_reach_their_journal_day_and_the_first_import_backfills_none() {
    let v = journal_vault();
    assert!(
        v.day("2026-10-22").is_none(),
        "the first import fills the index only"
    );
    assert!(v.state().highlight_index_ready().unwrap());

    v.add_highlight(13, "Third idea", "2026-10-23T09:00:00.000Z");
    let second = v.run();
    assert_eq!(second.counts.updated, 1);
    let day = v.day(DAY).expect("the day's entry");
    assert!(
        day.content.contains("<!-- readwise-day:start -->"),
        "{}",
        day.content
    );
    assert!(
        day.content.contains("- [[Book 1]]: 1 highlight\n"),
        "{}",
        day.content
    );
    assert!(v.state().journal_pending().unwrap().is_empty());

    let third = v.run();
    assert_eq!(changed(&third.counts), 0);
    assert_eq!(v.day(DAY).unwrap().content, day.content);
}

#[test]
fn an_open_journal_day_stays_pending_until_it_closes() {
    let v = journal_vault();
    let update = DayUpdate {
        date: DAY.to_owned(),
        content: Some("Morning notes".to_owned()),
        ..DayUpdate::default()
    };
    let made = v.library.notes.update_day(&v.library.open, update).unwrap();
    let window = v.open_window(&made.entry.id);

    v.add_highlight(13, "Third idea", "2026-10-23T09:00:00.000Z");
    v.run();
    assert_eq!(v.day(DAY).unwrap().content, "Morning notes");
    assert!(v.state().journal_pending().unwrap().contains_key(DAY));

    v.host.close(&made.entry.id, "main");
    drop(window);
    v.until("the day to close", || {
        !(v.host).is_busy(&v.library.open.path, &made.entry.id, BUSY_WINDOW)
    });
    v.run();
    let content = v.day(DAY).unwrap().content;
    assert!(
        content.starts_with("Morning notes\n\n<!-- readwise-day:start -->"),
        "{content}"
    );
    assert!(content.contains("- [[Book 1]]: 1 highlight"), "{content}");
    assert!(v.state().journal_pending().unwrap().is_empty());
}

pub(super) fn reader_vault(files: &[(&str, &str)]) -> Vault {
    let v = vault(files, two_highlights());
    v.with_book(1, |book| book["external_id"] = json!("covered"));
    v.set("readwise.readerDocuments", "true");
    *v.docs.lock().unwrap() = vec![
        json!({"id": "doc1", "title": " Saved article ", "category": "article",
               "updated_at": "2026-10-22T10:00:00.000Z"}),
        json!({"id": "covered", "title": "Has a book", "category": "article",
               "updated_at": "2026-10-22T11:00:00.000Z"}),
    ];
    v
}

#[test]
fn a_saved_reader_document_becomes_one_note_and_a_covered_one_none() {
    let v = reader_vault(&[]);
    let first = v.run();
    assert_eq!((first.counts.added, first.documents), (1, 1));
    let link = v.library.store().link_by_reader_document("doc1").unwrap();
    let note = read::get(&v.library.open, &link.unwrap().note_id, None)
        .unwrap()
        .expect("the Reader note");
    assert_eq!(note.title, "Saved article");
    assert!(note.path.starts_with("Readwise/Reader/"), "{}", note.path);
    let file = String::from_utf8(v.file(&note)).unwrap();
    assert!(
        file.contains("https://read.readwise.io/read/doc1"),
        "{file}"
    );
    assert!(file.contains(SECTION_START), "{file}");
    assert_eq!(v.markdown_files(), 2);
    assert_eq!(
        v.state().reader_cursor().unwrap().as_deref(),
        Some("2026-10-22T10:59:59.000Z")
    );

    let second = v.run();
    assert_eq!(second.documents, 0);
    assert_eq!(v.markdown_files(), 2);
}

#[test]
fn a_failed_reader_list_keeps_its_cursor_and_the_v2_work() {
    let v = reader_vault(&[]);
    *v.fail.lock().unwrap() = Some(("/api/v3/", 404));
    let run = v.run();
    assert_eq!(
        (run.counts.added, run.counts.failed, run.documents),
        (1, 1, 0)
    );
    assert!(v.state().cursor().unwrap().is_some());
    assert_eq!(v.state().reader_cursor().unwrap(), None);
    assert_eq!(v.markdown_files(), 1);
}

#[test]
fn the_status_follows_changes_and_the_token_error() {
    let v = vault(&[], two_highlights());
    let notices = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&notices);
    v.engine.status().on_change(move || {
        counted.fetch_add(1, Ordering::SeqCst);
    });
    v.run();
    let status = v.status_group();
    let at = status["lastChangeAt"]
        .as_str()
        .expect("lastChangeAt")
        .to_owned();
    assert!(status.get("error").is_none(), "{status}");
    assert!(
        notices.load(Ordering::SeqCst) >= 3,
        "waiting, reading, writing"
    );
    assert_eq!(v.engine.status().progress(), None);

    std::thread::sleep(Duration::from_millis(5));
    v.run();
    assert_eq!(
        v.status_group()["lastChangeAt"],
        json!(at),
        "an unchanged run sends nothing"
    );

    *v.fail.lock().unwrap() = Some(("/api/v2/", 401));
    let error = v
        .engine
        .run(&v.library, "token", &Unobserved, &CancellationToken::new());
    assert!(matches!(error, Err(RunError::Readwise(_))), "{error:?}");
    assert_eq!(v.status_group()["error"], json!("invalid-token"));
    assert_eq!(v.engine.status().failure().unwrap().kind, "invalid-token");

    *v.fail.lock().unwrap() = None;
    v.run();
    assert_eq!(
        v.status_group().get("error"),
        Some(&Value::Null),
        "a cleared error is an explicit null"
    );
    assert_eq!(v.engine.status().failure(), None);
}

struct Panics;
impl RunObserver for Panics {
    fn planned(&self, _total: usize) {
        panic!("the observer failed");
    }
}

#[test]
fn a_panicking_observer_leaves_the_engine_free() {
    let v = vault(&[], two_highlights());
    let panicked = catch_unwind(AssertUnwindSafe(|| {
        v.run_with(&Panics, &CancellationToken::new())
    }));
    assert!(panicked.is_err());
    assert!(!v.engine.is_running());
    assert_eq!(v.engine.status().progress(), None);
    assert_eq!(v.run().counts.added, 1);
}

#[test]
fn a_busy_image_lease_retries_the_linked_book_but_a_remote_miss_does_not() {
    let v = vault(&[], Vec::new());
    let image = |name: &str| format!("![]({}/img/{name}.png)", v.server_url);
    *v.books.lock().unwrap() = vec![book(
        1,
        vec![highlight(11, &image("gone"), "2026-10-22T18:05:00.000Z")],
    )];
    *v.fail.lock().unwrap() = Some(("/img/gone.png", 404));
    let remote = v.run();
    assert_eq!((remote.counts.added, remote.counts.failed), (1, 0));
    assert!(v.state().retry_list().unwrap().is_empty());
    assert!(v.attachment_files(&v.note(1).id).is_empty());

    let stage = ImageStaging::new(v.e._dir.path());
    let lease = fs::File::options()
        .read(true)
        .write(true)
        .open(stage.root().join("memry-readwise-image-lease-v1"))
        .unwrap();
    lease.try_lock().unwrap();
    // A newer book moves the export cursor past book 2. Only retry-by-id
    // can recover its image on the next pass.
    *v.books.lock().unwrap() = vec![
        book(
            2,
            vec![highlight(21, &image("local"), "2026-10-22T18:06:00.000Z")],
        ),
        book(3, vec![highlight(31, "later", "2026-10-22T18:07:00.000Z")]),
    ];
    let busy = v.run();
    drop(lease);
    assert_eq!(busy.counts.failed, 1);
    assert!(ms(&v.state().cursor().unwrap().unwrap()) > ms("2026-10-22T18:06:00.000Z"));
    let retry = v.state().retry_list().unwrap();
    assert_eq!(retry.len(), 1);
    assert_eq!(retry[0].readwise_book_id, 2);
    let note = v.note(2);
    let files = v.markdown_files();
    assert!(v.attachment_files(&note.id).is_empty());

    let recovered = v.run();
    assert_eq!(recovered.counts.failed, 0);
    assert!(v.state().retry_list().unwrap().is_empty());
    let updated = v.note(2);
    assert_eq!(updated.id, note.id);
    let attachments = v.attachment_files(&note.id);
    assert_eq!(attachments.len(), 1);
    assert!(updated.content.contains(&attachments[0]));
    assert_eq!(v.markdown_files(), files);
}

#[test]
fn an_edit_during_an_image_download_is_not_written_over() {
    let v = vault(&[], two_highlights());
    v.run();
    let note = v.note(1);
    let path = v.e.vault.join(&note.path);
    let image = format!("![]({}/img/a.png)", v.server_url);
    v.add_highlight(13, &image, "2026-10-23T09:00:00.000Z");
    *v.image.lock().unwrap() = Some(Box::new(move || {
        let text = fs::read_to_string(&path).unwrap();
        fs::write(&path, format!("{text}\nUser edit\n")).unwrap();
    }));

    let run = v.run();
    assert_eq!((run.counts.updated, run.counts.deferred), (0, 1));
    let file = String::from_utf8(v.file(&note)).unwrap();
    assert!(file.contains("User edit"), "{file}");
    assert!(!file.contains("img/a.png"), "{file}");
    let retry = v.state().retry_list().unwrap();
    assert_eq!(
        retry.iter().map(|e| e.readwise_book_id).collect::<Vec<_>>(),
        [1]
    );
}

#[test]
fn a_start_marker_without_its_end_marker_stays_touched() {
    let v = vault(&[], two_highlights());
    v.run();
    let note = v.note(1);
    let kept: Vec<&str> = (note.content.lines())
        .filter(|line| !line.starts_with(END_PREFIX))
        .collect();
    v.edit(&note, format!("{}\n\nMy own words", kept.join("\n")));

    // Without its end marker the floor is the note's creation: later highlights only.
    v.add_highlight(13, "Third idea", "2030-01-01T09:00:00.000Z");
    assert_eq!(v.run().counts.appended, 1);
    let content = v.note(1).content;
    assert!(
        matches!(
            read_section(&content),
            SectionRead::Found {
                untouched: false,
                ..
            }
        ),
        "{content}"
    );

    v.add_highlight(14, "Fourth idea", "2030-01-02T10:00:00.000Z");
    let run = v.run();
    assert_eq!((run.counts.appended, run.counts.updated), (1, 0));
    let content = v.note(1).content;
    for kept in ["My own words", "Third idea", "Fourth idea"] {
        assert!(content.contains(kept), "{kept}: {content}");
    }
}

/// `trimEnd` is ECMAScript white space: U+0085 is kept and U+FEFF goes, where Rust's
/// `trim_end` does the opposite.
#[test]
fn an_append_trims_javascript_white_space_only() {
    let v = vault(&[], two_highlights());
    v.run();
    let note = v.note(1);
    let kept: Vec<&str> = (note.content.lines())
        .filter(|line| !line.starts_with(END_PREFIX))
        .collect();
    v.edit(
        &note,
        format!("{}\n\nMy own words\u{85}\u{feff}", kept.join("\n")),
    );

    v.add_highlight(13, "Third idea", "2030-01-01T09:00:00.000Z");
    assert_eq!(v.run().counts.appended, 1);
    let content = v.note(1).content;
    assert!(content.contains("My own words\u{85}\n\n"), "{content:?}");
}

const DOC1: &str = "https://read.readwise.io/read/doc1";
const NAMES_DOC1: &str = "---\nreadwise_url: https://read.readwise.io/read/doc1\n---\n\n";

/// The note arrives after the first run, so no link row names it: the writer finds it by its
/// `readwise_url` and links it instead of writing a second note.
#[test]
fn a_note_that_names_a_document_is_adopted() {
    let v = reader_vault(&[]);
    let docs = std::mem::take(&mut *v.docs.lock().unwrap());
    v.run();
    let mine = format!("{NAMES_DOC1}Kept as I wrote it\n");
    let path = v.e.vault.join("Mine/Saved.md");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, &mine).unwrap();
    v.until_named(DOC1);
    *v.docs.lock().unwrap() = docs;
    let run = v.run();
    assert_eq!((run.documents, run.counts.failed), (0, 0));
    assert_eq!(v.markdown_files(), 2);
    let link = v.library.store().link_by_reader_document("doc1").unwrap();
    let note = read::get(&v.library.open, &link.unwrap().note_id, None)
        .unwrap()
        .expect("the adopted note");
    assert_eq!(note.path, "Mine/Saved.md");
    assert_eq!(fs::read_to_string(&path).unwrap(), mine);
}

/// A note that names the document arrives after the first run (no link row) and grows large.
/// Adoption only links it and never writes it, so its size does not matter: the cursor moves.
#[test]
fn a_large_note_that_names_a_document_is_adopted_and_the_cursor_moves() {
    let v = reader_vault(&[]);
    let docs = std::mem::take(&mut *v.docs.lock().unwrap());
    v.run();
    let held = v.state().reader_cursor().unwrap();
    assert!(held.is_some());

    let path = v.e.vault.join("Mine/Big.md");
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, format!("{NAMES_DOC1}Small at first\n")).unwrap();
    let id = v.until_named(DOC1);
    let big = format!("{NAMES_DOC1}{}\n", "x".repeat(130 * 1024));
    fs::write(&path, &big).unwrap();
    v.until("the note to turn large", || {
        read::get(&v.library.open, &id, None)
            .unwrap()
            .is_some_and(|note| note.content_omitted)
    });

    *v.docs.lock().unwrap() = later(docs);
    let run = v.run();
    assert_eq!((run.documents, run.counts.failed), (0, 0));
    assert_ne!(v.state().reader_cursor().unwrap(), held);
    let link = v.library.store().link_by_reader_document("doc1").unwrap();
    assert_eq!(link.unwrap().note_id, id);
    assert_eq!(v.markdown_files(), 2);
    assert_eq!(fs::read_to_string(&path).unwrap(), big);
}

/// Saved after the first run's cursor, so a pass that moved past them would move it.
fn later(mut docs: Vec<Value>) -> Vec<Value> {
    for doc in &mut docs {
        doc["updated_at"] = json!("2030-01-01T10:00:00.000Z");
    }
    docs
}

/// A file where the Reader folder goes: the note cannot be created, so the document fails and
/// the Reader cursor holds until a pass writes it.
#[test]
fn a_failed_reader_document_holds_the_reader_cursor() {
    let v = reader_vault(&[]);
    let docs = std::mem::take(&mut *v.docs.lock().unwrap());
    v.run();
    let held = v.state().reader_cursor().unwrap();
    assert!(held.is_some());

    let blocker = v.e.vault.join("Readwise/Reader");
    fs::write(&blocker, "not a folder").unwrap();
    *v.docs.lock().unwrap() = later(docs);
    for _ in 0..2 {
        let run = v.run();
        assert_eq!((run.documents, run.counts.failed), (0, 1));
        assert_eq!(v.state().reader_cursor().unwrap(), held);
    }

    fs::remove_file(&blocker).unwrap();
    assert_eq!(v.run().documents, 1);
    assert_ne!(v.state().reader_cursor().unwrap(), held);
}

#[test]
fn a_reader_article_gets_its_cover_image() {
    let v = reader_vault(&[]);
    v.docs.lock().unwrap()[0]["image_url"] = json!(format!("{}/img/cover.png", v.server_url));
    assert_eq!(v.run().documents, 1);
    let link = v.library.store().link_by_reader_document("doc1").unwrap();
    let note = read::get(&v.library.open, &link.unwrap().note_id, None)
        .unwrap()
        .expect("the Reader note");
    let file = String::from_utf8(v.file(&note)).unwrap();
    assert!(file.contains("\ncover: "), "{file}");
}

/// A stop during a Reader article's cover download writes no note and keeps the Reader cursor.
/// The next pass creates the note whole, cover included: D11 never writes a note twice, so a
/// note created before the stop would keep its section without the cover for good.
#[test]
fn a_reader_document_cancelled_in_its_image_download_is_written_whole_next_pass() {
    let v = reader_vault(&[]);
    v.docs.lock().unwrap()[0]["image_url"] = json!(format!("{}/img/cover.png", v.server_url));
    let cancel = CancellationToken::new();
    let stop = cancel.clone();
    *v.image.lock().unwrap() = Some(Box::new(move || stop.cancel()));

    let run = v.run_with(&Unobserved, &cancel);
    assert!(run.cancelled, "{run:?}");
    let store = v.library.store();
    assert!(
        store.link_by_reader_document("doc1").unwrap().is_none(),
        "no note"
    );

    *v.image.lock().unwrap() = None;
    assert_eq!(v.run().documents, 1);
    let link = store.link_by_reader_document("doc1").unwrap();
    let note = read::get(&v.library.open, &link.unwrap().note_id, None)
        .unwrap()
        .expect("the Reader note");
    let file = String::from_utf8(v.file(&note)).unwrap();
    assert!(file.contains("\ncover: "), "{file}");
    assert_eq!(v.attachment_files(&note.id).len(), 1);
}

/// The features group cannot be read: the journal is neither on nor off. The day is not
/// written, and the arrival stays owed until a run can read the setting.
#[test]
fn an_unreadable_features_setting_keeps_the_owed_journal_days() {
    let v = journal_vault();
    let data = v.e.vault.join(".memry/core/data.db");
    let rename = |from: &str, to: &str| {
        let flags = rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE;
        let conn = rusqlite::Connection::open_with_flags(&data, flags).unwrap();
        conn.execute_batch(&format!("ALTER TABLE {from} RENAME TO {to}"))
            .unwrap();
    };

    v.add_highlight(13, "Third idea", "2026-10-23T09:00:00.000Z");
    rename("local_settings", "local_settings_away");
    v.run();
    rename("local_settings_away", "local_settings");
    assert!(v.day(DAY).is_none());
    assert!(v.state().journal_pending().unwrap().contains_key(DAY));

    v.run();
    let day = v.day(DAY).expect("the day's entry");
    assert!(
        day.content.contains("- [[Book 1]]: 1 highlight"),
        "{}",
        day.content
    );
    assert!(v.state().journal_pending().unwrap().is_empty());
}

/// `book_title` reads note metadata without parsing the markdown body, and keeps `read::get`'s
/// exact fallback behavior: a linked book whose file is missing on disk is skipped cleanly, and
/// a book with an empty title links as `[[Untitled]]`.
#[test]
fn journal_flush_skips_missing_book_file_and_handles_empty_title() {
    use chrono_tz::UTC;
    use memry_desktop::readwise::journal_sync::{FlushOptions, flush_journal};
    use std::collections::{BTreeMap, HashSet};

    let v = journal_vault();
    let book_note = v.note(1);
    let abs_path = v.e.vault.join(&book_note.path);

    // Seed one highlight on `DAY` in the highlight index and mark `DAY` pending for book 1.
    v.add_highlight(13, "Third idea", "2026-10-23T09:00:00.000Z");
    v.run();
    assert!(v.day(DAY).is_some());

    // 1. Delete the book's `.md` file while the Readwise link is still `linked`:
    //    `book_title` must return `None` (matching `read::get`), so flushing a fresh day with
    //    only that missing book writes no journal entry.
    let missing_day = "2026-10-24";
    fs::remove_file(&abs_path).unwrap();
    let mut pending = BTreeMap::new();
    pending.insert(
        missing_day.to_owned(),
        BTreeMap::from([("1".to_owned(), 1u64)]),
    );
    v.state().set_journal_pending(&pending).unwrap();
    let retry = HashSet::new();
    let opts = FlushOptions {
        time_zone: UTC,
        retry_book_ids: &retry,
    };
    flush_journal(&v.library, &v.state(), &opts, &mut || false).unwrap();
    assert!(
        v.day(missing_day).is_none(),
        "missing book file must not write a broken journal entry"
    );

    // 2. Restore the file and blank the note's title in `data.db`:
    //    `book_title` returns `Some("")`, which `journal::line` formats as `[[Untitled]]`.
    fs::write(&abs_path, "---\ntitle: \"\"\n---\nbody\n").unwrap();
    let data_path = v.e.vault.join(".memry/core/data.db");
    let conn = rusqlite::Connection::open(&data_path).unwrap();
    conn.execute(
        "UPDATE notes SET title = '' WHERE id = ?1",
        rusqlite::params![book_note.id],
    )
    .unwrap();
    drop(conn);

    let mut pending_day = BTreeMap::new();
    pending_day.insert(DAY.to_owned(), BTreeMap::from([("1".to_owned(), 1u64)]));
    v.state().set_journal_pending(&pending_day).unwrap();
    flush_journal(&v.library, &v.state(), &opts, &mut || false).unwrap();
    let day = v.day(DAY).expect("journal day written");
    assert!(
        day.content.contains("- [[Untitled]]: 1 highlight"),
        "{}",
        day.content
    );
}
