//! `createImportedNote` ([`create_imported_note`]) behind a sink, with the Markdown importer run
//! by [`ImportRunner`] into a real vault: each checklist line becomes a task in the import
//! target and its `{task:<id>}` line; a note whose write fails takes back exactly the rows it
//! created (their outbox deletes too), and a cancel leaves every written note with its tasks
//! and no task without its line. A task the vault held before is never touched.

use std::sync::{Arc, Mutex, OnceLock};

use memry_core::api::notes_write::NotesWriter;
use memry_core::api::tasks::Tasks;
use memry_core::seams::secure_store::SecureStore;
use memry_desktop::attachments::SavedAttachment;
use memry_desktop::import::core_sink::{CoreSink, ImportInbox};
use memry_desktop::import::imported_note::create_imported_note;
use memry_desktop::import::markdown::MarkdownImporter;
use memry_desktop::import::runner::{ImportRunner, RunRequest, RunTarget};
use memry_desktop::import::task_writes::ImportTaskWrites;
use memry_desktop::import::{
    ImportInput, ImportSink, ImportSummary, ImportedBookmark, ImportedJournalEntry, ImportedNote,
    ImportedProjectTask, ImportedStatus, ImportedTask, ImportedTickTickTask, JournalEntry,
    ProjectStatus, Registry, SinkError,
};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::notes::read;
use memry_desktop::notes::service::NotesService;
use memry_desktop::session::OpenVault;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::TasksService;
use regex::Regex;

use crate::tasks_service::draft;
use crate::vault_env::{Env, env, indexed};

/// The production note write behind the sink the importers take; the Markdown importer
/// writes notes only. `after_note` runs after each note it wrote (the cancel test's hook).
struct NoteSink {
    notes: Arc<NotesService>,
    open: OpenVault,
    writes: ImportTaskWrites,
    written: Mutex<Vec<(String, String)>>,
    after_note: OnceLock<Box<dyn Fn() + Send + Sync>>,
}

impl ImportSink for NoteSink {
    fn new_note_id(&self) -> String {
        NotesWriter::new_note_id()
    }
    fn save_attachment(&self, _: &str, _: &str, _: &[u8]) -> Result<SavedAttachment, SinkError> {
        unreachable!("the test notes hold no attachments")
    }
    fn discard_attachments(&self, _: &str, _: &[SavedAttachment]) {
        unreachable!("the test notes hold no attachments")
    }
    fn create_note(&self, note: ImportedNote) -> Result<(), SinkError> {
        let new = NewNoteFile {
            id: note.id,
            title: note.title,
            content: note.content,
            folder: note.folder,
            tags: note.tags,
            ..NewNoteFile::default()
        };
        let made = create_imported_note(&self.notes, &self.open, &self.writes, new)
            .map_err(|error| SinkError(error.to_string()))?;
        self.written.lock().unwrap().push((made.id, made.path));
        if let Some(hook) = self.after_note.get() {
            hook();
        }
        Ok(())
    }
    fn create_note_as_written(&self, _: ImportedNote) -> Result<(), SinkError> {
        unreachable!("markdown runs the checklist step")
    }
    fn inbox_project_id(&self) -> Option<String> {
        unreachable!()
    }
    fn nested_subtasks(&self) -> bool {
        unreachable!()
    }
    fn create_task(&self, _: ImportedTask) -> Result<String, SinkError> {
        unreachable!()
    }
    fn complete_task(&self, _: &str, _: Option<&str>) -> Result<(), SinkError> {
        unreachable!()
    }
    fn archive_task(&self, _: &str) -> Result<(), SinkError> {
        unreachable!()
    }
    fn journal_entry_id(&self, _: &str) -> Result<String, SinkError> {
        unreachable!()
    }
    fn read_journal_entry(&self, _: &str) -> Result<Option<JournalEntry>, SinkError> {
        unreachable!()
    }
    fn create_journal_entry(&self, _: ImportedJournalEntry) -> Result<(), SinkError> {
        unreachable!()
    }
    fn save_bookmark(&self, _: ImportedBookmark) -> Result<(), SinkError> {
        unreachable!()
    }
    fn create_project(&self, _: &str) -> Result<String, SinkError> {
        unreachable!()
    }
    fn create_project_task(&self, _: ImportedProjectTask) -> Result<String, SinkError> {
        unreachable!()
    }
    fn create_status_project(&self, _: &str, _: &[ImportedStatus]) -> Result<String, SinkError> {
        unreachable!()
    }
    fn project_statuses(&self, _: &str) -> Vec<ProjectStatus> {
        unreachable!()
    }
    fn create_ticktick_task(&self, _: ImportedTickTickTask) -> Result<String, SinkError> {
        unreachable!()
    }
    fn create_reminder(&self, _: &str, _: &str) -> Result<(), SinkError> {
        unreachable!()
    }
}

fn task_writes(open: &OpenVault, store: &Arc<dyn SecureStore>) -> ImportTaskWrites {
    ImportTaskWrites::new(
        TasksService::open(open, store.clone()).unwrap(),
        ReminderService::new(open.vault.db_handle(), || Ok("device-1".into())),
        |_| {},
    )
}

struct Run {
    e: Env,
    tasks: Arc<Tasks>,
    service: TasksService,
    sink: Arc<NoteSink>,
    runner: Arc<ImportRunner>,
    source: tempfile::TempDir,
    project: String,
    store: Arc<dyn SecureStore>,
}

impl Run {
    /// A vault with one project and nothing else, and an empty source folder.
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
        let tasks = open.vault.tasks(store.clone()).unwrap();
        let project = tasks.create_project(draft("Work")).unwrap();
        let service = TasksService::open(&open, store.clone()).unwrap();
        let writes = task_writes(&open, &store);
        let sink = Arc::new(NoteSink {
            notes: NotesService::new(e.tier.clone(), store.clone()),
            open,
            writes,
            written: Mutex::new(Vec::new()),
            after_note: OnceLock::new(),
        });
        let mut registry = Registry::new();
        registry.register(Arc::new(MarkdownImporter)).unwrap();
        Self {
            e,
            tasks,
            service,
            sink,
            runner: Arc::new(ImportRunner::new(Arc::new(registry))),
            source: tempfile::tempdir().unwrap(),
            project,
            store,
        }
    }

    /// The sink the app's import runs write through (`import_start`).
    fn core_sink(&self) -> Arc<CoreSink> {
        let open = self.sink.open.clone();
        let writes = task_writes(&open, &self.store);
        let inbox = ImportInbox {
            inbox: open.vault.inbox(self.store.clone()).unwrap(),
            jobs: None,
        };
        Arc::new(CoreSink::new(self.sink.notes.clone(), open, writes, inbox))
    }

    fn source_file(&self, name: &str, text: &str) {
        std::fs::write(self.source.path().join(name), text).unwrap();
    }

    async fn import(&self) -> ImportSummary {
        self.import_into(self.sink.clone()).await
    }

    async fn import_into(&self, sink: Arc<dyn ImportSink>) -> ImportSummary {
        let request = RunRequest {
            import_id: "import-1".to_owned(),
            importer_id: "markdown".to_owned(),
            input: ImportInput {
                source_paths: vec![self.source.path().display().to_string()],
                options: None,
            },
        };
        let target = RunTarget {
            vault_root: self.e.vault.clone(),
            sink,
            activity: None,
        };
        self.runner.run(request, target, |_| {}).await.unwrap()
    }

    /// Every task row that is not deleted.
    fn live_tasks(&self) -> Vec<String> {
        self.sql_ids("SELECT id FROM tasks WHERE deleted_at IS NULL ORDER BY id")
    }

    fn sql_ids(&self, sql: &'static str) -> Vec<String> {
        self.sink
            .open
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                let mut statement = conn.prepare(sql).unwrap();
                let ids = statement
                    .query_map([], |row| row.get::<_, String>(0))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();
                Ok(ids)
            })
            .unwrap()
    }

    /// The outbox operations queued for `item_id`, oldest first.
    fn outbox_ops(&self, item_id: &str) -> Vec<String> {
        let id = item_id.to_owned();
        self.sink
            .open
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                let mut statement = conn
                    .prepare("SELECT op FROM outbox WHERE item_id = ?1 ORDER BY id")
                    .unwrap();
                let ops = statement
                    .query_map([id], |row| row.get::<_, String>(0))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();
                Ok(ops)
            })
            .unwrap()
    }

    /// The `{task:<id>}` ids each written note's file names, by note id.
    fn task_lines(&self) -> Vec<(String, Vec<String>)> {
        let line = Regex::new(r"\{task:([a-zA-Z0-9_-]+)\}").unwrap();
        self.sink
            .written
            .lock()
            .unwrap()
            .iter()
            .map(|(id, path)| {
                let text = self.e.read(path);
                let ids = line.captures_iter(&text).map(|c| c[1].to_owned()).collect();
                (id.clone(), ids)
            })
            .collect()
    }

    /// Every line names a live task linked to its note, and every live task but `kept` is
    /// named by a line: no line without its task and no task without its line.
    fn assert_lines_and_tasks_agree(&self, kept: &[&str]) {
        let mut named = Vec::new();
        for (note_id, ids) in self.task_lines() {
            let linked: Vec<String> = (self.service.linked_tasks(&note_id).unwrap())
                .into_iter()
                .map(|task| task.id)
                .collect();
            for id in &ids {
                assert!(
                    self.service.get(id).unwrap().is_some(),
                    "{id} of {note_id} exists"
                );
                assert!(linked.contains(id), "{id} is linked to {note_id}");
            }
            named.extend(ids);
        }
        let mut orphans: Vec<String> = self
            .live_tasks()
            .into_iter()
            .filter(|id| !named.contains(id) && !kept.contains(&id.as_str()))
            .collect();
        orphans.sort();
        assert_eq!(
            orphans,
            Vec::<String>::new(),
            "no task is left without its line"
        );
    }

    fn existing_task(&self, title: &str) -> String {
        let id = self.tasks_create(title);
        assert_eq!(self.live_tasks(), vec![id.clone()]);
        id
    }

    fn tasks_create(&self, title: &str) -> String {
        let draft = memry_core::api::tasks_write::NewTaskInput {
            title: title.to_owned(),
            project_id: self.project.clone(),
            status_id: None,
            parent_id: None,
            priority: 0,
            description: None,
            due_date: None,
            due_time: None,
            start_date: None,
            repeat: None,
            repeat_from: None,
            tags: Vec::new(),
            linked_note_ids: Vec::new(),
            linked_canvas_ids: Vec::new(),
            source_note_id: None,
            position: None,
        };
        self.tasks.create(draft).unwrap().created[0].clone()
    }
}

/// `b.md`'s note, which lands at the excluded `Markdown/b.md`: its write is refused after its
/// checklist rows exist.
fn refused_note(run: &Run, existing: &str) -> String {
    run.sink
        .open
        .vault
        .excluded()
        .set(|path| path == "Markdown/b.md");
    format!(
        "- [ ] Doomed parent\n  - [x] Doomed child\n\
         - [ ] Kept {{task:{existing}}}\n  - [ ] Doomed under kept\n"
    )
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_files_each_checklist_line_as_a_task_in_the_target_and_its_line() {
    let run = Run::new();
    let home = run.tasks.create_project(draft("Home")).unwrap();
    run.tasks.set_default_project(Some(home.clone())).unwrap();
    run.source_file("a.md", "# A\n- [ ] Buy milk\n  - [x] Oat\nplain text\n");
    run.source_file("b.md", "- [ ] Call mum\n");

    let summary = run.import().await;

    assert_eq!((summary.imported, summary.failed.len()), (2, 0));
    let lines = run.task_lines();
    assert_eq!(lines.iter().map(|(_, ids)| ids.len()).sum::<usize>(), 3);
    for id in run.live_tasks() {
        let task = run.service.get(&id).unwrap().unwrap().task;
        assert_eq!(
            task.project_id, home,
            "filed in the configured default project"
        );
    }
    run.assert_lines_and_tasks_agree(&[]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_note_whose_write_fails_takes_back_exactly_its_own_tasks() {
    let run = Run::new();
    let existing = run.existing_task("Held before the import");
    run.source_file("a.md", "- [ ] First\n");
    run.source_file("b.md", &refused_note(&run, &existing));
    run.source_file("c.md", "- [ ] Third\n");

    let summary = run.import().await;

    assert_eq!((summary.imported, summary.failed.len()), (2, 1));
    assert_eq!(run.sink.written.lock().unwrap().len(), 2);
    let deleted = run.sql_ids("SELECT id FROM tasks WHERE deleted_at IS NOT NULL ORDER BY id");
    assert_eq!(deleted.len(), 3, "the refused note's three rows are gone");
    for id in &deleted {
        assert_eq!(
            run.outbox_ops(id).last().map(String::as_str),
            Some("delete"),
            "{id}'s delete is queued for sync"
        );
    }
    let held = run
        .service
        .get(&existing)
        .unwrap()
        .expect("the held task stays");
    assert_eq!(held.task.title, "Held before the import");
    assert!(!deleted.contains(&existing));
    run.assert_lines_and_tasks_agree(&[&existing]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_cancelled_import_keeps_each_written_note_with_its_tasks_and_makes_no_others() {
    let run = Run::new();
    let existing = run.existing_task("Held before the import");
    run.source_file("a.md", "- [ ] First\n  - [ ] First child\n");
    run.source_file("b.md", "- [ ] Second\n");
    run.source_file("c.md", "- [ ] Third\n");
    let runner = run.runner.clone();
    let _ = run
        .sink
        .after_note
        .set(Box::new(move || runner.cancel("import-1")));

    let summary = run.import().await;

    assert_eq!(summary.imported, 1, "the run stops after the first note");
    let lines = run.task_lines();
    assert_eq!(lines.len(), 1);
    assert_eq!(lines[0].1.len(), 2);
    assert_eq!(
        run.live_tasks().len(),
        3,
        "the held task and the first note's two"
    );
    assert!(run.service.get(&existing).unwrap().is_some());
    run.assert_lines_and_tasks_agree(&[&existing]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_vault_with_no_project_imports_the_checklist_as_written() {
    let run = Run::new();
    run.tasks
        .delete_project(run.project.clone(), false)
        .unwrap();
    run.source_file("a.md", "- [ ] Stays a checkbox\n");

    let summary = run.import().await;

    assert_eq!(summary.imported, 1);
    assert_eq!(run.live_tasks(), Vec::<String>::new());
    let (_, path) = run.sink.written.lock().unwrap()[0].clone();
    let text = run.e.read(&path);
    assert!(text.contains("- [ ] Stays a checkbox"), "{text}");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_checkbox_free_note_imports_into_a_vault_with_no_project() {
    let run = Run::new();
    run.tasks
        .delete_project(run.project.clone(), false)
        .unwrap();
    run.source_file("a.md", "# Plain\nno checkbox here\n");

    let summary = run.import().await;

    assert_eq!((summary.imported, summary.failed.len()), (1, 0));
    let (_, path) = run.sink.written.lock().unwrap()[0].clone();
    assert!(run.e.read(&path).contains("no checkbox here"));
}

#[tokio::test(flavor = "multi_thread")]
async fn an_import_whose_preset_id_a_note_holds_is_refused_and_overwrites_nothing() {
    let run = Run::new();
    let (notes, open, writes) = (&run.sink.notes, &run.sink.open, &run.sink.writes);
    let held = create_imported_note(
        notes,
        open,
        writes,
        NewNoteFile {
            title: "Held".to_owned(),
            content: "held body\n".to_owned(),
            ..NewNoteFile::default()
        },
    )
    .unwrap();
    let before = run.e.read(&held.path);

    let refused = create_imported_note(
        notes,
        open,
        writes,
        NewNoteFile {
            id: Some(held.id.clone()),
            title: "Intruder".to_owned(),
            content: "- [ ] Intruder task\n  - [ ] Its child\n".to_owned(),
            ..NewNoteFile::default()
        },
    );

    assert!(refused.is_err(), "a held id is never written over");
    assert_eq!(run.e.read(&held.path), before, "the held note is unchanged");
    assert_eq!(
        run.live_tasks(),
        Vec::<String>::new(),
        "its tasks are taken back"
    );
    let deleted = run.sql_ids("SELECT id FROM tasks WHERE deleted_at IS NOT NULL ORDER BY id");
    assert_eq!(
        deleted.len(),
        2,
        "both checklist rows were made, then deleted"
    );
}

/// A title past `NoteCreateSchema`'s 200 UTF-16 units imports whole, through the sink the app
/// imports with: Electron's importers call `createNote`, and the schema runs only at the
/// `notes:create` handler (#6292). The file name is the title cut to 200 units, as
/// `sanitizeFilename` cuts it.
#[tokio::test(flavor = "multi_thread")]
async fn an_imported_title_over_200_units_is_kept_and_its_file_name_cut() {
    let run = Run::new();
    let title = format!("Quarterly plan {}", "x".repeat(215));
    assert_eq!(title.encode_utf16().count(), 230);
    run.source_file("long.md", &format!("---\ntitle: {title}\n---\nBody\n"));

    let summary = run.import_into(run.core_sink()).await;

    assert_eq!(
        (summary.imported, summary.failed.len()),
        (1, 0),
        "{summary:?}"
    );
    let path = format!("Markdown/{}.md", &title[..200]);
    let note = read::get_by_path(&run.sink.open, &path, None)
        .unwrap()
        .expect("the note at the cut name");
    assert_eq!(note.title, title);
    assert!(run.e.read(&path).contains("Body"));
}

/// Tags past `NoteCreateSchema`'s 50 x 50 units import whole: Electron checks the schema only at
/// the `notes:create` handler, never in `createNote`, which its importers call (#6294).
#[tokio::test(flavor = "multi_thread")]
async fn an_import_keeps_more_than_50_tags_and_a_tag_past_50_units() {
    let run = Run::new();
    let long = "t".repeat(70);
    let mut tags: Vec<String> = (0..59).map(|n| format!("tag{n}")).collect();
    tags.push(long.clone());
    let list: String = tags.iter().map(|tag| format!("  - {tag}\n")).collect();
    run.source_file("tagged.md", &format!("---\ntags:\n{list}---\nBody\n"));

    let summary = run.import_into(run.core_sink()).await;

    assert_eq!(
        (summary.imported, summary.failed.len()),
        (1, 0),
        "{summary:?}"
    );
    let note = read::get_by_path(&run.sink.open, "Markdown/tagged.md", None)
        .unwrap()
        .expect("the imported note");
    for tag in &tags {
        assert!(note.tags.contains(tag), "{tag} is missing: {:?}", note.tags);
    }
    assert!(run.e.read("Markdown/tagged.md").contains(&long));
}

/// If flushing a note's batched checklist tasks fails (e.g. a mid-batch SQLite fault on one
/// task), the note file is never written with dangling `{task:<id>}` markers and any tasks
/// that did commit in the same chunk are rolled back.
#[tokio::test(flavor = "multi_thread")]
async fn a_note_whose_checklist_batch_flush_fails_rolls_back_and_writes_no_file() {
    let run = Run::new();
    run.sink
        .open
        .vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER fail_doomed_task BEFORE INSERT ON tasks \
                 WHEN NEW.title = 'Doomed' \
                 BEGIN SELECT RAISE(ABORT, 'injected insert failure'); END",
            )
            .unwrap();
            Ok(())
        })
        .unwrap();
    let writes = task_writes(&run.sink.open, &run.store).with_batching();

    let result = create_imported_note(
        &run.sink.notes,
        &run.sink.open,
        &writes,
        NewNoteFile {
            title: "Checklist".to_owned(),
            content: "- [ ] First\n- [ ] Doomed\n".to_owned(),
            ..NewNoteFile::default()
        },
    );

    assert!(
        result.is_err(),
        "failed checklist flush must fail note write"
    );
    assert!(
        run.e.rows().is_empty(),
        "no note file written on flush failure"
    );
    assert!(
        run.live_tasks().is_empty(),
        "already-committed checklist tasks are rolled back"
    );
}
