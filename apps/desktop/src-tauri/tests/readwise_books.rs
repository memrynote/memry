//! The Readwise book commands (Electron's `import:readwise:{reimport-book, refresh-book,
//! list-deleted, restore-book}`, `readwise/book-commands.ts`) through the IPC a renderer calls,
//! over a real vault and a local Readwise stand-in. The book note is written the way a run
//! writes it (the run's `Writer`), and edited the way the user edits it (`NotesService`).

use std::collections::BTreeMap;
use std::io::{BufRead as _, BufReader, Write as _};
use std::net::TcpListener;
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::readwise::{Fixture, TOKEN, fixture_at};
use memry_core::domain::readwise::{LinkKey, LinkState};
use memry_desktop::i18n::{self, Args};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::read;
use memry_desktop::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use memry_desktop::notes::view::NoteView;
use memry_desktop::readwise::options::ReadwiseOptions;
use memry_desktop::readwise::plan_note::BookPlan;
use memry_desktop::readwise::run_state::RunState;
use memry_desktop::readwise::run_types::system_time_zone;
use memry_desktop::readwise::types::{CategorySwitches, ReadwiseBook, SavedImages};
use memry_desktop::readwise::writer::{Outcome, PlanBase, UpsertOptions, Writer};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

/// Readwise: the export answers the books its `ids=` names, Reader's list the document its `id=`
/// names. Both lists can change between calls; every request target is recorded.
type Served = Arc<Mutex<Vec<Value>>>;

struct Readwise {
    origin: url::Url,
    books: Served,
    documents: Served,
    requests: Arc<Mutex<Vec<String>>>,
}

fn query<'a>(target: &'a str, key: &str) -> Option<&'a str> {
    let query = target.split_whitespace().nth(1)?.split_once('?')?.1;
    query
        .split('&')
        .find_map(|pair| pair.strip_prefix(key)?.strip_prefix('='))
}

fn readwise() -> Readwise {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let origin = url::Url::parse(&format!("http://{}", listener.local_addr().unwrap())).unwrap();
    let (books, documents) = (Arc::default(), Arc::default());
    let requests = Arc::new(Mutex::new(Vec::new()));
    let (served_books, served_documents): (Served, Served) =
        (Arc::clone(&books), Arc::clone(&documents));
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
            let token = head.iter().any(|line| {
                line.to_ascii_lowercase().starts_with("authorization:") && line.contains(TOKEN)
            });
            let results: Vec<Value> = if target.contains("/api/v2/export/") {
                let ids = query(&target, "ids").unwrap_or("").replace("%2C", ",");
                let ids: Vec<&str> = ids.split(',').collect();
                (served_books.lock().unwrap().iter())
                    .filter(|book| ids.contains(&book["user_book_id"].to_string().as_str()))
                    .cloned()
                    .collect()
            } else {
                let id = query(&target, "id").unwrap_or("");
                (served_documents.lock().unwrap().iter())
                    .filter(|document| document["id"] == id)
                    .cloned()
                    .collect()
            };
            let (status, body) = match token {
                false => ("401 Unauthorized", String::new()),
                true => (
                    "200 OK",
                    json!({ "results": results, "nextPageCursor": null }).to_string(),
                ),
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
        books,
        documents,
        requests,
    }
}

fn highlight(id: i64, text: &str) -> Value {
    json!({ "id": id, "text": text, "highlighted_at": "2026-01-02T10:00:00Z", "updated_at": "2026-01-02T10:00:00Z" })
}

fn book_1(highlights: Vec<Value>, tags: &[&str]) -> Value {
    let tags: Vec<Value> = tags.iter().map(|name| json!({ "name": name })).collect();
    json!({
        "user_book_id": 1,
        "title": "Book 1",
        "author": "Ann",
        "category": "books",
        "source": "kindle",
        "book_tags": tags,
        "highlights": highlights,
    })
}

/// Readwise and the vault, with this device holding the claim and the token stored.
fn connected() -> (Fixture, Readwise) {
    let readwise = readwise();
    let f = fixture_at(readwise.origin.clone());
    f.claim(Some(("dev-b", None)));
    f.store_token(TOKEN);
    (f, readwise)
}

fn sentence(key: &str) -> String {
    i18n::t("en", key, &Args::new())
}

impl Fixture {
    /// The book's note as a run writes it.
    fn seed(&self, book: &Value) -> String {
        let book: ReadwiseBook = serde_json::from_value(book.clone()).unwrap();
        let library = self.runs.library();
        let options = ReadwiseOptions::from_group(&library.store().settings_group().unwrap());
        let base = PlanBase {
            root: options.root_folder,
            folder_layout: options.folder_layout,
            categories: CategorySwitches::default(),
            time_zone: system_time_zone().unwrap(),
        };
        let BookPlan::Note(plan) = base.plan(&book, &SavedImages::new()).unwrap() else {
            panic!("the book plans no note");
        };
        let state = RunState::new(library.store());
        let writer = Writer {
            library,
            state: &state,
            base: &base,
            cancel: &CancellationToken::new(),
        };
        match writer.upsert(&book, &plan, UpsertOptions::default()) {
            Outcome::Created(id) => id,
            other => panic!("the run did not create the note: {other:?}"),
        }
    }

    fn note(&self, id: &str) -> Option<NoteView> {
        read::get(&self.runs.library().open, id, None).unwrap()
    }

    fn edit(&self, input: NoteUpdateInput) {
        let library = self.runs.library();
        library.notes.update(&library.open, input).unwrap();
    }

    fn book_command(&self, name: &str, args: Value) -> Result<Value, Value> {
        self.mocked.invoke(name, args)
    }

    /// Every link row and every vault file outside `.memry`, with its bytes.
    fn vault_state(&self) -> Value {
        let links = self.runs.library().store().links(None).unwrap();
        let links: Vec<Value> = links
            .iter()
            .map(|l| {
                json!([
                    l.readwise_book_id,
                    l.reader_document_id,
                    l.note_id,
                    l.state.as_str()
                ])
            })
            .collect();
        let root = self.mocked.session().current().unwrap().path;
        let mut files = BTreeMap::new();
        collect(&root, &root, &mut files);
        json!({ "links": links, "files": files })
    }
}

fn collect(root: &Path, dir: &Path, files: &mut BTreeMap<String, String>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.file_name().is_some_and(|name| name == ".memry") {
            continue;
        }
        if path.is_dir() {
            collect(root, &path, files);
        } else {
            let name = path
                .strip_prefix(root)
                .unwrap()
                .to_string_lossy()
                .into_owned();
            files.insert(name, std::fs::read_to_string(&path).unwrap_or_default());
        }
    }
}

fn count(haystack: &str, needle: &str) -> usize {
    haystack.matches(needle).count()
}

#[test]
fn reimport_rewrites_only_the_section_and_writes_each_highlight_once() {
    let (f, readwise) = connected();
    let book = book_1(
        vec![highlight(11, "First line"), highlight(12, "Second line")],
        &[],
    );
    let id = f.seed(&book);
    let seeded = f.note(&id).unwrap();

    // The user writes around the section, edits a highlight inside it and sets a property.
    let edited = format!(
        "My own intro\n\n{}\n\nMy notes after",
        seeded.content.replace("First line", "First line, my edit")
    );
    f.edit(NoteUpdateInput {
        id: id.clone(),
        content: Some(edited),
        frontmatter: Some(serde_json::Map::from_iter([(
            "rating".to_owned(),
            json!(5),
        )])),
        ..NoteUpdateInput::default()
    });
    readwise.books.lock().unwrap().push(book_1(
        vec![
            highlight(11, "First line"),
            highlight(12, "Second line"),
            highlight(13, "Third line"),
        ],
        &[],
    ));

    let done = f.book_command("import_readwise_reimport_book", json!({ "noteId": id }));
    assert_eq!(done, Ok(Value::Null));
    let note = f.note(&id).unwrap();
    assert!(
        note.content.starts_with("My own intro\n\n"),
        "{}",
        note.content
    );
    assert!(
        note.content.trim_end().ends_with("My notes after"),
        "{}",
        note.content
    );
    assert!(
        !note.content.contains("my edit"),
        "the section is Readwise's again"
    );
    for line in ["First line", "Second line", "Third line"] {
        assert_eq!(count(&note.content, line), 1, "{line} in {}", note.content);
    }
    assert_eq!(note.properties["rating"], json!(5));
    assert_eq!((&note.path, &note.title), (&seeded.path, &seeded.title));

    // Again: nothing new, nothing written twice.
    let before = f.vault_state();
    let again = f.book_command("import_readwise_reimport_book", json!({ "noteId": id }));
    assert_eq!(again, Ok(Value::Null));
    assert_eq!(f.vault_state(), before);
    f.runs.stop();
}

#[test]
fn refresh_writes_the_book_info_and_leaves_the_body_and_the_users_tags() {
    let (f, readwise) = connected();
    let id = f.seed(&book_1(vec![highlight(11, "First line")], &["history"]));
    f.edit(NoteUpdateInput {
        id: id.clone(),
        header_tags: Some(HeaderTagEditInput {
            add: Some(vec!["mine".to_owned()]),
            ..HeaderTagEditInput::default()
        }),
        ..NoteUpdateInput::default()
    });
    let before = f.note(&id).unwrap();
    let mut changed = book_1(
        vec![highlight(11, "First line"), highlight(12, "Second line")],
        &["History", "philosophy"],
    );
    changed["author"] = json!("Ann B");
    readwise.books.lock().unwrap().push(changed);

    let done = f.book_command("import_readwise_refresh_book", json!({ "noteId": id }));
    assert_eq!(done, Ok(Value::Null));
    let note = f.note(&id).unwrap();
    assert_eq!(note.properties["author"], json!("Ann B"));
    assert_eq!(note.properties["source"], json!("kindle"));
    let folded: Vec<String> = note.header_tags.iter().map(|t| t.to_lowercase()).collect();
    for tag in ["mine", "history", "philosophy"] {
        assert_eq!(folded.iter().filter(|t| *t == tag).count(), 1, "{folded:?}");
    }
    assert_eq!(
        note.content, before.content,
        "refresh never touches the body"
    );
    assert!(!note.content.contains("Second line"));
    assert_eq!((&note.path, &note.title), (&before.path, &before.title));
    f.runs.stop();
}

#[test]
fn restore_brings_a_deleted_book_back_at_its_path_and_the_list_writes_nothing() {
    let (f, readwise) = connected();
    let mut gone = highlight(13, "Discarded line");
    gone["is_discard"] = json!(true);
    let book = book_1(
        vec![
            highlight(11, "First line"),
            highlight(12, "Second line"),
            gone,
        ],
        &[],
    );
    let id = f.seed(&book);
    let seeded = f.note(&id).unwrap();
    let library = f.runs.library();
    library.notes.delete(&library.open, &id, false).unwrap();
    // The next run finds the note gone and marks the book (D9).
    let store = library.store();
    store
        .mark_link_state(LinkKey::Book(1), LinkState::NoteDeleted)
        .unwrap();
    readwise.books.lock().unwrap().push(book);

    let before = f.vault_state();
    let listed = f
        .book_command("import_readwise_list_deleted", json!({}))
        .unwrap();
    assert_eq!(f.vault_state(), before, "the list writes nothing");
    let row = &listed.as_array().unwrap()[0];
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(row["readwiseBookId"], 1);
    assert_eq!(row["readerDocumentId"], Value::Null);
    assert_eq!(row["title"], "Book 1");
    assert_eq!(row["highlightCount"], 2);
    assert!(row["deletedAt"].as_str().unwrap().ends_with('Z'));

    let restored = f.book_command(
        "import_readwise_restore_book",
        json!({ "readwiseBookId": 1 }),
    );
    assert_eq!(restored, Ok(Value::Null));
    let link = store.link_for_book(1, None).unwrap().unwrap();
    assert_eq!(link.state, LinkState::Linked);
    let note = f.note(&link.note_id).unwrap();
    assert_eq!(note.path, seeded.path);
    assert_eq!(note.content, seeded.content);
    assert_eq!(
        note.properties["readwise_url"],
        seeded.properties["readwise_url"]
    );
    let listed = f.book_command("import_readwise_list_deleted", json!({}));
    assert_eq!(listed, Ok(json!([])));

    let again = f
        .book_command(
            "import_readwise_restore_book",
            json!({ "readwiseBookId": 1 }),
        )
        .unwrap_err();
    assert_eq!(again["code"], "readwise_book_command_failed");
    assert_eq!(
        again["message"],
        sentence("errors:importer.readwiseNotDeleted")
    );
    f.runs.stop();
}

/// The user put another note at the deleted book's path: the restore creates the book's note
/// beside it, as a new book gets one (`generateUniquePath`), and leaves the other note as it is.
#[test]
fn restore_into_an_occupied_path_takes_the_next_free_name_and_leaves_the_other_note() {
    let (f, readwise) = connected();
    let book = book_1(vec![highlight(11, "First line")], &[]);
    let id = f.seed(&book);
    let seeded = f.note(&id).unwrap();
    let library = f.runs.library();
    library.notes.delete(&library.open, &id, false).unwrap();
    let store = library.store();
    store
        .mark_link_state(LinkKey::Book(1), LinkState::NoteDeleted)
        .unwrap();
    readwise.books.lock().unwrap().push(book);
    let folder = Path::new(&seeded.path).parent().unwrap();
    let other = library
        .notes
        .create(
            &library.open,
            NewNoteFile {
                title: seeded.title.clone(),
                content: "My own note".to_owned(),
                folder: Some(folder.to_string_lossy().into_owned()),
                ..NewNoteFile::default()
            },
        )
        .unwrap();
    assert_eq!(
        other.path, seeded.path,
        "the other note took the book's path"
    );
    let root = f.mocked.session().current().unwrap().path;
    let other_bytes = std::fs::read(root.join(&other.path)).unwrap();

    let restored = f.book_command(
        "import_readwise_restore_book",
        json!({ "readwiseBookId": 1 }),
    );
    assert_eq!(restored, Ok(Value::Null));
    let link = store.link_for_book(1, None).unwrap().unwrap();
    assert_eq!(link.state, LinkState::Linked);
    assert_ne!(link.note_id, other.id, "the restore adopted the other note");
    let note = f.note(&link.note_id).unwrap();
    let stem = seeded.path.strip_suffix(".md").unwrap();
    assert_eq!(note.path, format!("{stem} 1.md"));
    assert!(note.content.contains("First line"), "{}", note.content);
    assert_eq!(std::fs::read(root.join(&other.path)).unwrap(), other_bytes);
    f.runs.stop();
}

#[test]
fn restore_brings_a_deleted_reader_document_back() {
    let (f, readwise) = connected();
    let store = f.runs.library().store();
    store
        .upsert_link(None, Some("doc-1"), "gone-note", LinkState::NoteDeleted)
        .unwrap();
    readwise.documents.lock().unwrap().push(json!({
        "id": "doc-1",
        "url": "https://read.readwise.io/read/doc-1",
        "title": "Saved article",
        "category": "article",
        "location": "later",
        "source_url": "https://example.com/a",
        "updated_at": "2026-01-02T10:00:00Z",
    }));

    let listed = f
        .book_command("import_readwise_list_deleted", json!({}))
        .unwrap();
    assert_eq!(
        listed[0],
        json!({
            "readwiseBookId": null,
            "readerDocumentId": "doc-1",
            "title": "Saved article",
            "deletedAt": listed[0]["deletedAt"],
            "highlightCount": 0,
        })
    );

    let restored = f.book_command(
        "import_readwise_restore_book",
        json!({ "readerDocumentId": "doc-1" }),
    );
    assert_eq!(restored, Ok(Value::Null));
    let link = store.link_by_reader_document("doc-1").unwrap().unwrap();
    assert_eq!(link.state, LinkState::Linked);
    let note = f.note(&link.note_id).unwrap();
    assert_eq!(note.title, "Saved article");
    f.runs.stop();
}

/// `restoreDocument` with `readerFullText` on: the document is read with its article, and the
/// note comes back with the article below the section.
#[test]
fn restore_writes_the_reader_article_when_full_text_is_on() {
    let (f, readwise) = connected();
    let open = f.mocked.session().current().unwrap();
    let settings = open.vault.settings(f.mocked.store.clone()).unwrap();
    settings
        .set("readwise.readerFullText".to_owned(), "true".to_owned())
        .unwrap();
    let store = f.runs.library().store();
    // Not `doc-1`: one restore per document runs at a time process-wide (`RESTORING`), and the
    // test above restores `doc-1` on another thread of this binary.
    store
        .upsert_link(None, Some("doc-2"), "gone-note", LinkState::NoteDeleted)
        .unwrap();
    readwise.documents.lock().unwrap().push(json!({
        "id": "doc-2",
        "url": "https://read.readwise.io/read/doc-2",
        "title": "Saved article",
        "category": "article",
        "updated_at": "2026-01-02T10:00:00Z",
        "html_content": "<h2>The article</h2><p>Body <em>text</em>.</p>",
    }));

    let restored = f.book_command(
        "import_readwise_restore_book",
        json!({ "readerDocumentId": "doc-2" }),
    );
    assert_eq!(restored, Ok(Value::Null));
    let requests = readwise.requests.lock().unwrap().clone();
    assert!(
        requests.iter().any(|r| r.contains("withHtmlContent=true")),
        "{requests:?}"
    );
    let link = store.link_by_reader_document("doc-2").unwrap().unwrap();
    let content = f.note(&link.note_id).unwrap().content;
    assert!(
        content
            .trim_end()
            .ends_with("-->\n\n## The article\n\nBody *text*."),
        "{content}"
    );
    f.runs.stop();
}

#[test]
fn another_device_holding_the_claim_refuses_every_book_command_and_nothing_moves() {
    let (f, readwise) = connected();
    let id = f.seed(&book_1(vec![highlight(11, "First line")], &[]));
    readwise.books.lock().unwrap().push(book_1(
        vec![highlight(11, "First line"), highlight(12, "New")],
        &["x"],
    ));
    f.claim(Some(("dev-a", Some("Desk Mac"))));
    let before = f.vault_state();

    for (command, args) in [
        ("import_readwise_reimport_book", json!({ "noteId": id })),
        ("import_readwise_refresh_book", json!({ "noteId": id })),
        ("import_readwise_list_deleted", json!({})),
        (
            "import_readwise_restore_book",
            json!({ "readwiseBookId": 1 }),
        ),
        (
            "import_readwise_restore_book",
            json!({ "readerDocumentId": "doc-1" }),
        ),
    ] {
        let refused = f.book_command(command, args).unwrap_err();
        assert_eq!(refused["code"], "readwise_book_command_failed", "{command}");
        assert_eq!(
            refused["message"],
            sentence("errors:importer.readwiseSyncsElsewhere"),
            "{command}"
        );
    }
    assert_eq!(f.vault_state(), before);
    assert!(
        readwise.requests.lock().unwrap().is_empty(),
        "nothing asked Readwise"
    );
    f.runs.stop();
}

#[test]
fn book_commands_answer_electrons_sentences() {
    let (f, readwise) = connected();
    let id = f.seed(&book_1(vec![highlight(11, "First line")], &[]));
    let library = f.runs.library();
    let plain = library
        .notes
        .create(
            &library.open,
            NewNoteFile {
                title: "Plain".to_owned(),
                ..NewNoteFile::default()
            },
        )
        .unwrap()
        .id;
    let refused = |command: &str, args: Value| {
        let error = f.book_command(command, args).unwrap_err();
        assert_eq!(error["code"], "readwise_book_command_failed", "{command}");
        error["message"].as_str().unwrap().to_owned()
    };

    // The book is gone from Readwise (the stand-in has no book 1).
    let reimport = refused("import_readwise_reimport_book", json!({ "noteId": id }));
    assert_eq!(reimport, sentence("errors:importer.readwiseBookGone"));
    let plain = refused("import_readwise_refresh_book", json!({ "noteId": plain }));
    assert_eq!(plain, sentence("errors:importer.readwiseNotLinked"));
    let invalid = f
        .book_command(
            "import_readwise_restore_book",
            json!({ "readwiseBookId": 1, "readerDocumentId": "doc-1" }),
        )
        .unwrap_err();
    assert_eq!(invalid["code"], "invalid_input");

    f.keychain.0.lock().unwrap().clear();
    let disconnected = refused("import_readwise_list_deleted", json!({}));
    assert_eq!(
        disconnected,
        sentence("errors:importer.readwiseNotConnected")
    );
    drop(readwise);
    f.runs.stop();
}
