//! The production import sink's task writes ([`ImportTaskWrites`]) over a real vault: the
//! Todoist and TickTick importers run end to end into `TasksService`, every row lands with the
//! fields the export gave it, its outbox entry and its event, and nothing the vault held is
//! written over. The writes skip the `tasks:*` commands' bounds where Electron's domain calls
//! do (impossible dates, TickTick's completion text).

use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_desktop::attachments::SavedAttachment;
use memry_desktop::import::obsidian_tasks::build_obsidian_task_import;
use memry_desktop::import::task_writes::{
    ImportTaskWrites, ImportWriteEvent, ImportedChecklistTask,
};
use memry_desktop::import::todoist::TodoistImporter;
use memry_desktop::import::{
    ImportContext, ImportInput, ImportSink, ImportSummary, ImportedBookmark, ImportedJournalEntry,
    ImportedNote, ImportedProjectTask, ImportedStatus, ImportedTask, ImportedTickTickTask,
    Importer, JournalEntry, ProjectStatus, SinkError,
};
use memry_desktop::tasks::contract::TaskView;
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::{TaskEvent, TasksService};
use memry_desktop::tasks::write_contract::{TaskActivityEntryView, TaskActivityListInput};
use serde_json::json;
use tokio_util::sync::CancellationToken;

use crate::device_key;
use crate::importer_ticktick::{backup, importer as ticktick, row, write};
use crate::tasks_service::Fixture;

const TODOIST_HEADER: &str = "TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE,DATE_LANG,DEADLINE";

/// The TickTick tests' run start, 2026-06-15T00:00:00Z.
fn ticktick_now() -> i64 {
    1_781_481_600_000
}

/// [`ImportTaskWrites`] behind the [`ImportSink`] the importers take; Todoist and TickTick
/// write no notes, so the note half is never reached.
struct TaskSink(ImportTaskWrites);

impl ImportSink for TaskSink {
    fn new_note_id(&self) -> String {
        unreachable!("task importers write no notes")
    }
    fn save_attachment(&self, _: &str, _: &str, _: &[u8]) -> Result<SavedAttachment, SinkError> {
        unreachable!("task importers write no notes")
    }
    fn discard_attachments(&self, _: &str, _: &[SavedAttachment]) {
        unreachable!("task importers write no notes")
    }
    fn create_note(&self, _: ImportedNote) -> Result<(), SinkError> {
        unreachable!("task importers write no notes")
    }
    fn create_note_as_written(&self, _: ImportedNote) -> Result<(), SinkError> {
        unreachable!("task importers write no notes")
    }
    fn inbox_project_id(&self) -> Option<String> {
        self.0.inbox_project_id()
    }
    fn nested_subtasks(&self) -> bool {
        self.0.nested_subtasks()
    }
    fn create_task(&self, task: ImportedTask) -> Result<String, SinkError> {
        self.0.create_task(task)
    }
    fn complete_task(&self, id: &str, completed_at: Option<&str>) -> Result<(), SinkError> {
        self.0.complete_task(id, completed_at)
    }
    fn archive_task(&self, id: &str) -> Result<(), SinkError> {
        self.0.archive_task(id)
    }
    fn journal_entry_id(&self, _: &str) -> Result<String, SinkError> {
        unreachable!("task importers write no journal")
    }
    fn read_journal_entry(&self, _: &str) -> Result<Option<JournalEntry>, SinkError> {
        unreachable!("task importers write no journal")
    }
    fn create_journal_entry(&self, _: ImportedJournalEntry) -> Result<(), SinkError> {
        unreachable!("task importers write no journal")
    }
    fn save_bookmark(&self, _: ImportedBookmark) -> Result<(), SinkError> {
        unreachable!("task importers write no inbox items")
    }
    fn create_project(&self, name: &str) -> Result<String, SinkError> {
        self.0.create_project(name)
    }
    fn create_project_task(&self, task: ImportedProjectTask) -> Result<String, SinkError> {
        self.0.create_project_task(task)
    }
    fn create_status_project(
        &self,
        name: &str,
        statuses: &[ImportedStatus],
    ) -> Result<String, SinkError> {
        self.0.create_status_project(name, statuses)
    }
    fn project_statuses(&self, project_id: &str) -> Vec<ProjectStatus> {
        self.0.project_statuses(project_id)
    }
    fn create_ticktick_task(&self, task: ImportedTickTickTask) -> Result<String, SinkError> {
        self.0.create_ticktick_task(task)
    }
    fn create_reminder(&self, task_id: &str, remind_at: &str) -> Result<(), SinkError> {
        self.0.create_reminder(task_id, remind_at)
    }
}

struct Env {
    fx: Fixture,
    events: Arc<Mutex<Vec<ImportWriteEvent>>>,
}

impl Env {
    fn new() -> Self {
        let fx = Fixture::new();
        fx.tasks.ensure_inbox().unwrap();
        Self {
            fx,
            events: Arc::default(),
        }
    }

    fn writes(&self) -> ImportTaskWrites {
        let store = device_key::with_device_key();
        let tasks = TasksService::new(self.fx.vault.task_store(&store).unwrap());
        let reminders = ReminderService::new(self.fx.vault.db_handle(), || Ok("device-1".into()));
        let events = self.events.clone();
        ImportTaskWrites::new(tasks, reminders, move |event| {
            events.lock().unwrap().push(event);
        })
        .with_clock(ticktick_now)
    }

    fn run(&self, importer: &dyn Importer, paths: &[PathBuf]) -> ImportSummary {
        let input = ImportInput {
            source_paths: paths.iter().map(|p| p.display().to_string()).collect(),
            options: None,
        };
        let mut ctx = ImportContext::new("tasks", CancellationToken::new(), Box::new(|_| {}));
        importer
            .run(&input, &mut ctx, &TaskSink(self.writes()))
            .unwrap();
        ctx.summary()
    }

    fn created(&self) -> Vec<TaskView> {
        let events = self.events.lock().unwrap();
        events
            .iter()
            .filter_map(|event| match event {
                ImportWriteEvent::Task(TaskEvent::Created(id)) => Some(id.clone()),
                _ => None,
            })
            .map(|id| self.task(&id))
            .collect()
    }

    fn task(&self, id: &str) -> TaskView {
        self.fx
            .service
            .get(id)
            .unwrap()
            .expect("a stored task")
            .task
    }
}

#[test]
fn a_todoist_export_lands_whole_beside_the_projects_and_tasks_the_vault_holds() {
    let env = Env::new();
    let existing = env.fx.task("Plan", Some("2026-01-01"), &[]);
    let before = env.task(&existing);
    env.fx.pushed();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Work.csv");
    std::fs::write(
        &path,
        format!(
            "{TODOIST_HEADER}\ntask,Plan,the week,4,1,2026-02-01 14:30,en,\ntask,Book,,3,2,,,\n"
        ),
    )
    .unwrap();
    let importer = TodoistImporter {
        today: chrono::NaiveDate::from_ymd_opt(2026, 1, 14),
        ..TodoistImporter::default()
    };

    let summary = env.run(&importer, &[path]);

    assert_eq!((summary.imported, summary.failed.len()), (2, 0));
    let created = env.created();
    let [plan, book] = created.as_slice() else {
        panic!("two tasks, got {created:?}")
    };
    assert_ne!(
        plan.project_id, env.fx.project,
        "a new project, not the vault's Work"
    );
    assert_ne!(plan.id, existing);
    assert_eq!(
        (
            plan.title.as_str(),
            plan.description.as_deref(),
            plan.priority
        ),
        ("Plan", Some("the week"), 4)
    );
    assert_eq!(
        (plan.due_date.as_deref(), plan.due_time.as_deref()),
        (Some("2026-02-01"), Some("14:30"))
    );
    assert_eq!(
        (
            book.parent_id.as_deref(),
            book.priority,
            book.project_id.as_str()
        ),
        (Some(plan.id.as_str()), 3, plan.project_id.as_str())
    );
    assert_eq!(
        env.task(&existing),
        before,
        "the vault's own task is untouched"
    );
    for id in [&plan.id, &book.id, &plan.project_id] {
        assert_eq!(env.fx.outbox(id), 1, "{id} is queued for sync once");
    }
    let events = env.events.lock().unwrap();
    assert!(
        events.contains(&ImportWriteEvent::Task(TaskEvent::ProjectCreated(
            plan.project_id.clone()
        )))
    );
}

#[test]
fn a_ticktick_backup_lands_statuses_completion_repeat_tags_and_reminders() {
    let env = Env::new();
    let dir = tempfile::tempdir().unwrap();
    let path = write(
        dir.path(),
        "TickTick.csv",
        &backup(&[
            row(&[
                ("Title", "Buy milk"),
                ("Tags", "home, errands"),
                ("Due Date", "2026-07-01T08:00:00+0000"),
                ("Reminder", "-PT1440M"),
                ("Repeat", "FREQ=WEEKLY;INTERVAL=2"),
                ("Priority", "5"),
            ]),
            row(&[
                ("Title", "Paid"),
                ("Status", "2"),
                ("Completed Time", "2020-04-22T10:00:00+0000"),
            ]),
        ]),
    );

    let summary = env.run(&ticktick(), &[path]);

    assert_eq!((summary.imported, summary.failed.len()), (2, 0));
    let created = env.created();
    let [milk, paid] = created.as_slice() else {
        panic!("two tasks, got {created:?}")
    };
    let inbox = env.fx.service.inbox_project_id().unwrap().unwrap();
    assert_eq!(
        (milk.project_id.as_str(), milk.priority),
        (inbox.as_str(), 3)
    );
    assert_eq!(milk.tags, ["home", "errands"]);
    assert_eq!(milk.repeat_from.as_deref(), Some("due"));
    assert_eq!(
        milk.repeat_config,
        Some(json!({
            "frequency": "weekly", "interval": 2, "endType": "never",
            "completedCount": 0, "createdAt": "2026-06-15T00:00:00.000Z",
        }))
    );
    // TickTick's completion text is stored as exported, as Electron's domain call does.
    assert_eq!(
        paid.completed_at.as_deref(),
        Some("2020-04-22T10:00:00+0000")
    );
    let done = env.fx.service.statuses(&inbox).unwrap();
    let done = done.iter().find(|s| s.is_done).unwrap();
    assert_eq!(paid.status_id.as_deref(), Some(done.id.as_str()));
    let events = env.events.lock().unwrap();
    let reminders: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            ImportWriteEvent::ReminderCreated { reminder, .. } => Some(reminder),
            _ => None,
        })
        .collect();
    assert_eq!(reminders.len(), 1);
    for id in [&milk.id, &paid.id, &reminders[0].id] {
        assert_eq!(env.fx.outbox(id), 1, "{id} is queued for sync once");
    }
    assert_eq!(
        (
            reminders[0].target_id.as_str(),
            reminders[0].remind_at.as_str()
        ),
        (milk.id.as_str(), "2026-06-30T08:00:00.000Z")
    );
}

#[test]
fn an_imported_task_keeps_a_date_the_command_bounds_refuse() {
    let env = Env::new();
    let writes = env.writes();

    let id = writes
        .create_task(ImportedTask {
            project_id: env.fx.project.clone(),
            title: "Pay rent".into(),
            due_date: Some("2026-02-30".into()),
            parent_id: None,
            source_note_id: "note-1".into(),
        })
        .unwrap();

    let task = env.task(&id);
    assert_eq!(task.due_date.as_deref(), Some("2026-02-30"));
    assert_eq!(task.source_note_id.as_deref(), Some("note-1"));
}

#[test]
fn a_write_the_domain_refuses_is_the_items_error_and_writes_nothing() {
    let env = Env::new();
    let writes = env.writes();

    let refused = writes.create_task(ImportedTask {
        project_id: "no-such-project".into(),
        title: "Lost".into(),
        due_date: None,
        parent_id: None,
        source_note_id: "note-1".into(),
    });

    assert!(refused.is_err(), "{refused:?}");
    assert!(writes.archive_task("no-such-task").is_err());
    assert!(writes.complete_task("no-such-task", None).is_err());
    assert!(env.events.lock().unwrap().is_empty());
}

#[test]
fn archiving_an_imported_task_stamps_it_archived() {
    let env = Env::new();
    let writes = env.writes();
    let id = writes
        .create_project_task(ImportedProjectTask {
            project_id: env.fx.project.clone(),
            parent_id: None,
            title: "Old".into(),
            description: None,
            priority: 0,
            due_date: Some("0-06-20".into()),
            due_time: None,
            position: 0,
        })
        .unwrap();

    writes.archive_task(&id).unwrap();

    let task = env.task(&id);
    assert!(task.archived_at.is_some());
    assert_eq!(task.due_date.as_deref(), Some("0-06-20"));
}

#[test]
fn an_obsidian_task_line_lands_with_its_fields_linked_to_its_note_and_done() {
    let env = Env::new();
    let writes = env.writes();
    let line = "Pay rent \u{23eb} \u{1f4c5} 2026-02-30 \u{1f6eb} 2026-02-01 \u{1f501} every week \u{2705} 2026-02-02";
    let now = chrono::DateTime::parse_from_rfc3339("2026-01-14T00:00:00Z")
        .unwrap()
        .with_timezone(&chrono::Utc);
    let obsidian = build_obsidian_task_import(line, now, &chrono::Utc).expect("plugin fields");

    let id = writes
        .create_checklist_task(ImportedChecklistTask {
            project_id: env.fx.project.clone(),
            parent_id: None,
            title: obsidian.title.clone(),
            tags: vec!["home".into()],
            note_id: "note-1".into(),
            obsidian: Some(obsidian.clone()),
        })
        .unwrap();
    writes
        .complete_task(&id, obsidian.completed_at.as_deref())
        .unwrap();

    let task = env.task(&id);
    assert_eq!(task.title, "Pay rent");
    assert_eq!(task.priority, i64::from(obsidian.priority.unwrap()));
    assert_eq!(task.due_date.as_deref(), Some("2026-02-30"));
    assert_eq!(task.start_date.as_deref(), Some("2026-02-01"));
    assert_eq!(task.repeat_from.as_deref(), Some("due"));
    assert_eq!(task.repeat_config.as_ref().unwrap()["frequency"], "weekly");
    assert_eq!(
        task.description.as_deref(),
        Some(obsidian.description.as_str())
    );
    assert_eq!(task.tags, ["home"]);
    assert_eq!(task.linked_note_ids, ["note-1"]);
    assert!(task.completed_at.is_some());
    assert_eq!(task.completed_at, obsidian.completed_at);
    assert_eq!(
        env.fx.outbox(&id),
        1,
        "the create and the completion share one row"
    );
}

#[test]
fn project_and_status_names_past_the_command_bounds_import_as_written() {
    let env = Env::new();
    let dir = tempfile::tempdir().unwrap();
    let list = "l".repeat(120);
    let column = "c".repeat(60);
    let ticktick_path = write(
        dir.path(),
        "TickTick.csv",
        &backup(&[
            row(&[
                ("List Name", &list),
                ("Title", "One"),
                ("Column Name", &column),
            ]),
            row(&[
                ("List Name", &list),
                ("Title", "Two"),
                ("Column Name", "Done"),
            ]),
        ]),
    );
    let todoist_path = dir.path().join(format!("{}.csv", "t".repeat(120)));
    std::fs::write(
        &todoist_path,
        format!("{TODOIST_HEADER}\ntask,Three,,1,1,,,\n"),
    )
    .unwrap();
    let todoist = TodoistImporter {
        today: chrono::NaiveDate::from_ymd_opt(2026, 1, 14),
        ..TodoistImporter::default()
    };

    let ticktick_summary = env.run(&ticktick(), &[ticktick_path]);
    let todoist_summary = env.run(&todoist, &[todoist_path]);

    assert_eq!(
        (ticktick_summary.imported, ticktick_summary.failed.len()),
        (2, 0)
    );
    assert_eq!(
        (todoist_summary.imported, todoist_summary.failed.len()),
        (1, 0)
    );
    let created = env.created();
    let [one, two, three] = created.as_slice() else {
        panic!("three tasks, got {created:?}")
    };
    assert_eq!(one.project_id, two.project_id);
    let project = env.fx.service.project(&one.project_id).unwrap().unwrap();
    assert_eq!(project.project.name, list);
    let status = project
        .statuses
        .iter()
        .find(|s| s.name == column)
        .expect("the long column");
    assert_eq!(one.status_id.as_deref(), Some(status.id.as_str()));
    let todoist_project = env.fx.service.project(&three.project_id).unwrap().unwrap();
    assert_eq!(todoist_project.project.name, "t".repeat(120));
    for id in [
        &one.id,
        &two.id,
        &three.id,
        &one.project_id,
        &three.project_id,
    ] {
        assert_eq!(env.fx.outbox(id), 1, "{id} is queued for sync once");
    }
}

impl Env {
    /// The task's `created` activity rows, as `tasks:get-activity` reads them.
    fn created_rows(&self, id: &str) -> Vec<TaskActivityEntryView> {
        let page = self
            .fx
            .service
            .activity(TaskActivityListInput {
                task_id: id.to_owned(),
                limit: Some(200),
                ..TaskActivityListInput::default()
            })
            .unwrap();
        page.entries
            .into_iter()
            .filter(|entry| entry.action == "created")
            .collect()
    }
}

/// Electron's import writes go through `createDesktopTasksDomain` with `createTasksPublisher`,
/// whose `taskCreated` records one `created` row (`publisher.ts:43`) with the user as actor
/// (`activity-log.ts:130`): completing or archiving it after the create adds no second one.
#[test]
fn every_imported_task_gets_one_created_activity_row_by_the_user() {
    let env = Env::new();
    let dir = tempfile::tempdir().unwrap();
    let todoist_path = dir.path().join("Work.csv");
    std::fs::write(
        &todoist_path,
        format!("{TODOIST_HEADER}\ntask,Plan,,4,1,,,\ntask,Book,,1,2,,,\n"),
    )
    .unwrap();
    let todoist = TodoistImporter {
        today: chrono::NaiveDate::from_ymd_opt(2026, 1, 14),
        ..TodoistImporter::default()
    };
    let ticktick_path = write(
        dir.path(),
        "TickTick.csv",
        &backup(&[
            row(&[("Title", "Milk")]),
            row(&[
                ("List Name", "Books"),
                ("Title", "Paid"),
                ("Status", "2"),
                ("Completed Time", "2020-04-22T10:00:00+0000"),
            ]),
            row(&[
                ("List Name", "Books"),
                ("Title", "Dropped"),
                ("Status", "-1"),
            ]),
        ]),
    );

    assert_eq!(env.run(&todoist, &[todoist_path]).imported, 2);
    assert_eq!(env.run(&ticktick(), &[ticktick_path]).imported, 3);
    let writes = env.writes();
    let now = chrono::DateTime::parse_from_rfc3339("2026-01-14T00:00:00Z")
        .unwrap()
        .with_timezone(&chrono::Utc);
    let obsidian = build_obsidian_task_import("Pay rent \u{2705} 2026-02-02", now, &chrono::Utc)
        .expect("plugin fields");
    let checklist = writes
        .create_checklist_task(ImportedChecklistTask {
            project_id: env.fx.project.clone(),
            parent_id: None,
            title: obsidian.title.clone(),
            tags: Vec::new(),
            note_id: "note-1".into(),
            obsidian: Some(obsidian.clone()),
        })
        .unwrap();
    writes
        .complete_task(&checklist, obsidian.completed_at.as_deref())
        .unwrap();

    let created = env.created();
    let titles: Vec<&str> = created.iter().map(|task| task.title.as_str()).collect();
    assert_eq!(
        titles,
        ["Plan", "Book", "Milk", "Paid", "Dropped", "Pay rent"]
    );
    for task in &created {
        let rows = env.created_rows(&task.id);
        assert_eq!(rows.len(), 1, "{}: {rows:?}", task.title);
        assert_eq!(rows[0].actor, "user", "{}", task.title);
        assert_eq!(
            rows[0].new_value.as_deref(),
            Some(&*format!("\"{}\"", task.title))
        );
    }
}

/// `mapRows` marks the `Inbox` list `useExistingInbox` (`map-rows.ts:73,118`) and `applyPlan`
/// files its tasks under `getInboxProjectId()` (`apply-plan.ts:83-87`): no project is created.
#[test]
fn a_ticktick_inbox_list_lands_in_the_vault_inbox_and_creates_no_project() {
    let env = Env::new();
    let inbox = env.fx.service.inbox_project_id().unwrap().unwrap();
    let projects_before = env.fx.service.projects().unwrap().projects.len();
    let dir = tempfile::tempdir().unwrap();
    let path = write(
        dir.path(),
        "TickTick.csv",
        &backup(&[
            row(&[("Title", "Milk")]),
            row(&[("List Name", ""), ("Title", "Unfiled")]),
        ]),
    );

    let summary = env.run(&ticktick(), &[path]);

    assert_eq!((summary.imported, summary.failed.len()), (2, 0));
    let created = env.created();
    assert_eq!(created.len(), 2);
    assert!(created.iter().all(|task| task.project_id == inbox));
    assert_eq!(
        env.fx.service.projects().unwrap().projects.len(),
        projects_before
    );
    let events = env.events.lock().unwrap();
    assert!(
        !events
            .iter()
            .any(|event| matches!(event, ImportWriteEvent::Task(TaskEvent::ProjectCreated(_)))),
        "{events:?}"
    );
}
