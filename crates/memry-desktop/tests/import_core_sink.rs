//! The production sink's journal and bookmark writes ([`CoreSink`]), with the NotePlan and
//! Raindrop importers run by [`ImportRunner`] into a real vault: a NotePlan calendar note makes
//! its day, or goes below a day's own text under `## Imported from NotePlan` with the day's tags
//! and properties kept; a save that lands between the importer's read and its write is kept; a
//! Raindrop row becomes a complete `link` with its tags and one outbox row, and only an
//! `http(s)` link queues its article job.

use std::sync::{Arc, Mutex};

use memry_core::markdown::frontmatter::YamlMap;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::runner::{ImportRunner, RunRequest, RunTarget};
use memry_desktop::import::task_writes::{ImportTaskWrites, ImportWriteEvent};
use memry_desktop::import::{
    ImportInput, ImportSink, ImportSummary, ImportedJournalEntry, Registry,
};
use memry_desktop::journal::JournalEntryView;
use memry_desktop::journal::update::DayUpdate;
use memry_desktop::journal::write::NewDay;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;
use memry_desktop::services::inbox_jobs::InboxJobs;
use memry_desktop::services::web_fetch::{Limits, WebFetch};
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use serde_json::{Map, Value, json};

use crate::vault_env::{Env, env, indexed};

const DAY: &str = "2024-01-15";

struct Run {
    _e: Env,
    open: OpenVault,
    notes: Arc<NotesService>,
    store: Arc<dyn SecureStore>,
    sink: Arc<CoreSink>,
    events: Arc<Mutex<Vec<ImportWriteEvent>>>,
    source: tempfile::TempDir,
}

impl Run {
    fn new() -> Self {
        let mut kept: Option<Arc<dyn SecureStore>> = None;
        let mut e = env(|store| {
            kept = Some(store.clone());
            Some(NotesIdentity::new(store))
        });
        e.open();
        e.facts_until(indexed);
        let store = kept.expect("the store");
        let open = e.session.current().expect("an open vault");
        let notes = NotesService::new(e.tier.clone(), store.clone());
        let events: Arc<Mutex<Vec<ImportWriteEvent>>> = Arc::default();
        let heard = events.clone();
        let writes = ImportTaskWrites::new(
            TasksService::open(&open, store.clone()).unwrap(),
            ReminderService::open(&open, store.clone()),
            move |event| heard.lock().unwrap().push(event),
        );
        // A runner that is never started: `enqueue` only writes the job row.
        let jobs = InboxJobs::new(
            WebFetch::for_tests(Limits::default(), &[]).unwrap(),
            tokio::runtime::Handle::current(),
            store.clone(),
            Box::new(|_| {}),
        );
        let inbox = ImportInbox {
            inbox: open.vault.inbox(store.clone()).unwrap(),
            jobs: Some(jobs),
        };
        let sink = Arc::new(CoreSink::new(notes.clone(), open.clone(), writes, inbox));
        Self {
            _e: e,
            open,
            notes,
            store,
            sink,
            events,
            source: tempfile::tempdir().unwrap(),
        }
    }

    fn source_file(&self, rel: &str, text: &str) {
        let path = self.source.path().join(rel);
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    async fn import(&self, importer: &str, source: String) -> ImportSummary {
        let runner = ImportRunner::new(Arc::new(Registry::builtin()));
        let request = RunRequest {
            import_id: "import-1".to_owned(),
            importer_id: importer.to_owned(),
            input: ImportInput {
                source_paths: vec![source],
                options: None,
            },
        };
        let target = RunTarget {
            vault_root: self.open.path.clone(),
            sink: self.sink.clone(),
            activity: None,
        };
        runner.run(request, target, |_| {}).await.unwrap()
    }

    fn day(&self, date: &str) -> Option<JournalEntryView> {
        let journal = self.notes.journal(&self.open).unwrap();
        self.notes.day_entry(&self.open, &journal, date).unwrap()
    }

    fn sql_rows(&self, sql: &'static str) -> Vec<(String, String)> {
        self.open
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                let mut statement = conn.prepare(sql).unwrap();
                let rows = statement
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();
                Ok(rows)
            })
            .unwrap()
    }
}

fn properties(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => unreachable!(),
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn a_noteplan_calendar_note_makes_its_day_or_goes_below_the_days_own_text() {
    let run = Run::new();
    run.notes
        .create_day(
            &run.open,
            NewDay {
                date: DAY.to_owned(),
                content: "My own words".to_owned(),
                tags: vec!["mine".to_owned()],
                properties: properties(json!({ "mood": "calm" })),
            },
        )
        .unwrap();
    run.source_file(
        "Calendar/20240115.md",
        "---\nweather: sunny\n---\nDid things\n",
    );
    run.source_file("Calendar/20240116.md", "Fresh day\n");

    let summary = run
        .import("noteplan", run.source.path().display().to_string())
        .await;

    assert_eq!(summary.imported, 2, "{summary:?}");
    assert!(summary.failed.is_empty(), "{summary:?}");
    let merged = run.day(DAY).expect("the day");
    assert_eq!(
        merged.content,
        "My own words\n\n## Imported from NotePlan\n\nDid things"
    );
    assert_eq!(merged.tags, ["mine"]);
    let kept = merged.properties.expect("the properties");
    assert_eq!(kept.get("mood"), Some(&json!("calm")));
    assert_eq!(kept.get("weather"), Some(&json!("sunny")));
    let made = run.day("2024-01-16").expect("the new day");
    assert_eq!(made.content, "Fresh day");
    assert_eq!(made.id, "j2024-01-16");
    let days: Vec<(String, bool)> = (run.events.lock().unwrap().iter())
        .filter_map(|event| match event {
            ImportWriteEvent::JournalDay(day) => Some((day.entry.date.clone(), day.created)),
            _ => None,
        })
        .collect();
    assert_eq!(
        days,
        [(DAY.to_owned(), false), ("2024-01-16".to_owned(), true)]
    );
}

/// Two calendar files of one date in one run: the second goes below the day the first made,
/// though that day's row waits for its batch's sync.
#[tokio::test(flavor = "multi_thread")]
async fn two_noteplan_calendar_files_of_one_date_both_reach_the_day() {
    let run = Run::new();
    run.source_file("Calendar/20240116.md", "From the markdown file\n");
    run.source_file("Calendar/20240116.txt", "From the text file\n");

    let summary = run
        .import("noteplan", run.source.path().display().to_string())
        .await;

    assert_eq!(summary.imported, 2, "{summary:?}");
    assert!(summary.failed.is_empty(), "{summary:?}");
    let day = run.day("2024-01-16").expect("the day").content;
    assert!(day.contains("From the markdown file"), "{day:?}");
    assert!(day.contains("From the text file"), "{day:?}");
}

/// The importer reads the day, a save lands, then the importer writes the entry it built over
/// the text it read: the save stays, the import below it.
#[tokio::test(flavor = "multi_thread")]
async fn a_save_between_the_read_and_the_write_is_kept() {
    let run = Run::new();
    run.notes
        .create_day(
            &run.open,
            NewDay {
                date: DAY.to_owned(),
                content: "Morning".to_owned(),
                ..NewDay::default()
            },
        )
        .unwrap();
    let read = run.sink.read_journal_entry(DAY).unwrap().expect("the day");
    assert_eq!(read.content, "Morning");
    run.notes
        .update_day(
            &run.open,
            DayUpdate {
                date: DAY.to_owned(),
                content: Some("Morning\n\nTyped meanwhile".to_owned()),
                ..DayUpdate::default()
            },
        )
        .unwrap();

    run.sink
        .create_journal_entry(ImportedJournalEntry {
            date: DAY.to_owned(),
            content: format!("{}\n\n## Imported from NotePlan\n\nImported", read.content),
            tags: Vec::new(),
            properties: None::<YamlMap>,
        })
        .unwrap();

    assert_eq!(
        run.day(DAY).unwrap().content,
        "Morning\n\nTyped meanwhile\n\n## Imported from NotePlan\n\nImported"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn a_raindrop_row_lands_as_a_complete_link_and_only_a_web_link_fetches_its_article() {
    let run = Run::new();
    run.source_file(
        "raindrop.csv",
        "id,title,note,excerpt,url,folder,tags,created,cover,highlights,favorite\n\
         1,Secure,a note,an excerpt,https://a.example/post,Reading,\"rust, sync\",2023-05-01T10:00:00.000Z,,,true\n\
         2,Plain,,,HTTP://b.example/,Unsorted,,2023-05-02T10:00:00.000Z,,,false\n\
         3,Mail,,,mailto:someone@example.com,Unsorted,,,,,false\n",
    );

    let summary = run
        .import(
            "raindrop",
            run.source.path().join("raindrop.csv").display().to_string(),
        )
        .await;

    assert_eq!(summary.imported, 3, "{summary:?}");
    let inbox = run.open.vault.inbox(run.store.clone()).unwrap();
    let mut items = inbox.list(true).unwrap();
    items.sort_by(|a, b| a.title.cmp(&b.title));
    let titles: Vec<&str> = items.iter().map(|item| item.title.as_str()).collect();
    assert_eq!(titles, ["Mail", "Plain", "Secure"]);
    for item in &items {
        assert_eq!(item.item_type, "link");
        assert_eq!(item.processing_status.as_deref(), Some("complete"));
        assert_eq!(item.capture_source.as_deref(), Some("api"));
    }
    let secure = &items[2];
    assert_eq!(secure.source_url.as_deref(), Some("https://a.example/post"));
    assert_eq!(secure.created_at_ms, 1_682_935_200_000);
    let mut tags = secure.tags.clone();
    tags.sort();
    assert_eq!(tags, ["Reading", "rust", "sync"]);
    assert_eq!(secure.content.as_deref(), Some("a note\n\nan excerpt"));
    let metadata: Value = serde_json::from_str(secure.metadata_json.as_deref().unwrap()).unwrap();
    assert_eq!(metadata["folder"], json!("Reading"));
    assert_eq!(metadata["favorite"], json!(true));
    assert_eq!(metadata["note"], json!("a note"));

    let mut outbox =
        run.sql_rows("SELECT item_id, op FROM outbox WHERE item_type = 'inbox' ORDER BY item_id");
    let mut expected: Vec<(String, String)> = items
        .iter()
        .map(|item| (item.id.clone(), "upsert".to_owned()))
        .collect();
    outbox.sort();
    expected.sort();
    assert_eq!(outbox, expected);

    let mut jobs = run.sql_rows("SELECT item_id, type FROM inbox_jobs ORDER BY item_id");
    let mut web: Vec<(String, String)> = items[1..]
        .iter()
        .map(|item| (item.id.clone(), "article-extract".to_owned()))
        .collect();
    jobs.sort();
    web.sort();
    assert_eq!(jobs, web);

    let captured = (run.events.lock().unwrap().iter())
        .filter(|event| matches!(event, ImportWriteEvent::InboxCaptured { .. }))
        .count();
    assert_eq!(captured, 3);
}

/// #7424: an Evernote note with an empty title is written as Electron's `createNote` writes
/// it (`notes-crud.ts:296` checks no title; `sanitizeFilename`, `file-ops.ts:506-509`, names
/// the file `untitled`, and `generateUniquePath` numbers the next one), its title kept empty.
#[tokio::test(flavor = "multi_thread")]
async fn an_evernote_note_with_an_empty_title_lands_as_untitled() {
    let run = Run::new();
    let note = |title: &str| {
        format!(
            "<note><title>{title}</title><content><![CDATA[<en-note><div>body</div></en-note>]]></content></note>"
        )
    };
    run.source_file(
        "Notes.enex",
        &format!(
            "<?xml version=\"1.0\" encoding=\"UTF-8\"?><en-export>{}{}{}</en-export>",
            note(""),
            note("   "),
            note("Kept"),
        ),
    );

    let summary = run
        .import(
            "evernote",
            run.source.path().join("Notes.enex").display().to_string(),
        )
        .await;

    assert_eq!(summary.imported, 3, "{summary:?}");
    assert!(summary.failed.is_empty(), "{summary:?}");
    let rows = run._e.rows();
    let paths: Vec<&str> = rows.iter().map(|(_, path)| path.as_str()).collect();
    assert_eq!(
        paths,
        [
            "Evernote/Notes/Kept.md",
            "Evernote/Notes/untitled 1.md",
            "Evernote/Notes/untitled.md",
        ]
    );
    let titles: Vec<String> = (rows.iter())
        .map(|(id, _)| read::title(&run.open, id).unwrap().unwrap())
        .collect();
    assert_eq!(titles, ["Kept", "", ""]);
    assert_eq!(run._e.read("Evernote/Notes/untitled.md"), "body\n");
}
