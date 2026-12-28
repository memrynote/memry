//! Regression tests for chunked SQLite batching in [`ImportTaskWrites`]:
//! - chunk boundaries (255, 256, 257 tasks) and exact batch counts;
//! - read-your-own-writes (subtasks in same chunk and across chunks, `task_exists`,
//!   `complete_task` and `archive_task` on tasks created in the same chunk);
//! - error isolation (synchronous refusals + mid-batch SQLite trigger abort savepoint rollback);
//! - finish() and Drop safety, and cancellation mid-import;
//! - 100% SQLite table parity across `tasks`, `task_tags`, `task_links`, `sync_items`,
//!   `outbox`, `calendar_push_queue`, and `task_activity`.

use std::sync::{Arc, Mutex};

use memry_desktop::import::sink::{
    ImportedProjectTask, ImportedStatus, ImportedTask, ImportedTickTickTask, StatusKind,
};
use memry_desktop::import::task_writes::{
    IMPORT_TASK_FLUSH_AFTER, ImportTaskWrites, ImportWriteEvent, ImportedChecklistTask,
};
use memry_desktop::import::todoist::TodoistImporter;
use memry_desktop::import::{ImportContext, ImportInput, ImportSink, Importer};
use memry_desktop::tasks::reminder_service::ReminderService;
use memry_desktop::tasks::service::{TaskEvent, TasksService};
use tokio_util::sync::CancellationToken;

use crate::device_key;
use crate::tasks_service::Fixture;

struct BatchEnv {
    fx: Fixture,
    events: Arc<Mutex<Vec<ImportWriteEvent>>>,
}

impl BatchEnv {
    fn new() -> Self {
        let fx = Fixture::new();
        fx.tasks.ensure_inbox().unwrap();
        Self {
            fx,
            events: Arc::default(),
        }
    }

    fn writes(&self, batch_size: Option<usize>) -> ImportTaskWrites {
        let store = device_key::with_device_key();
        let tasks = TasksService::new(self.fx.vault.task_store(&store).unwrap());
        let reminders = ReminderService::new(self.fx.vault.db_handle(), || Ok("device-1".into()));
        let events = self.events.clone();
        let writes = ImportTaskWrites::new(tasks, reminders, move |event| {
            events.lock().unwrap().push(event);
        });
        match batch_size {
            Some(size) => writes.with_batch_size(size),
            None => writes,
        }
    }

    fn batch_events(&self) -> Vec<Vec<TaskEvent>> {
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter_map(|event| match event {
                ImportWriteEvent::TaskBatch(batch) => Some(batch.events.clone()),
                _ => None,
            })
            .collect()
    }

    fn count_sql(&self, sql: &'static str) -> i64 {
        self.fx
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                Ok(conn.query_row(sql, [], |row| row.get::<_, i64>(0)).unwrap())
            })
            .unwrap()
    }
}

fn project_task(project_id: &str, parent_id: Option<String>, pos: usize) -> ImportedProjectTask {
    ImportedProjectTask {
        project_id: project_id.to_owned(),
        parent_id,
        title: format!("Task {pos}"),
        description: None,
        priority: (pos % 5) as u8,
        due_date: Some(format!("2026-06-{:02}", (pos % 28) + 1)),
        due_time: None,
        position: pos,
    }
}

#[test]
fn chunk_boundaries_255_256_257_commit_exact_rows_and_batches() {
    for (count, expected_batches) in [
        (IMPORT_TASK_FLUSH_AFTER - 1, 1usize),
        (IMPORT_TASK_FLUSH_AFTER, 1usize),
        (IMPORT_TASK_FLUSH_AFTER + 1, 2usize),
    ] {
        let env = BatchEnv::new();
        let writes = env.writes(Some(IMPORT_TASK_FLUSH_AFTER));
        let mut ids = Vec::with_capacity(count);
        for i in 0..count {
            let id = writes
                .create_project_task(project_task(&env.fx.project, None, i))
                .unwrap();
            ids.push(id);
        }
        writes.finish().unwrap();

        let batches = env.batch_events();
        assert_eq!(batches.len(), expected_batches, "count={count}");
        let total_created: usize = batches
            .iter()
            .flat_map(|events| events.iter())
            .filter(|event| matches!(event, TaskEvent::Created(_)))
            .count();
        assert_eq!(total_created, count, "count={count}");
        assert_eq!(
            env.count_sql("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL"),
            count as i64,
            "count={count}"
        );
        assert_eq!(
            env.count_sql("SELECT COUNT(*) FROM outbox WHERE item_type = 'task'"),
            count as i64,
            "count={count}"
        );
        assert_eq!(
            env.count_sql("SELECT COUNT(*) FROM task_activity WHERE action = 'created'"),
            count as i64,
            "count={count}"
        );
    }
}

#[test]
fn read_your_own_writes_works_within_and_across_chunks() {
    let env = BatchEnv::new();
    env.fx.nested_subtasks(false);
    // Small chunk size (4 ops) to exercise both intra-chunk and cross-chunk parent links.
    let writes = env.writes(Some(4));

    let parent_a = writes
        .create_project_task(project_task(&env.fx.project, None, 0))
        .unwrap();
    assert!(
        writes.task_exists(&parent_a),
        "pending task visible to task_exists"
    );

    // Child in same uncommitted chunk.
    let child_a = writes
        .create_project_task(project_task(&env.fx.project, Some(parent_a.clone()), 1))
        .unwrap();
    assert!(writes.task_exists(&child_a));

    // Grandchild refused immediately when nested_subtasks is false.
    let refused =
        writes.create_project_task(project_task(&env.fx.project, Some(child_a.clone()), 2));
    assert!(
        refused.is_err(),
        "nested subtask refused synchronously: {refused:?}"
    );

    // Complete & archive parent_a while still in the same chunk (triggers flush at 4 ops!).
    writes
        .complete_task(&parent_a, Some("2026-06-15T10:00:00Z"))
        .unwrap();
    writes.archive_task(&parent_a).unwrap();

    // Cross-chunk child referencing parent_a (now committed in chunk 1).
    let child_b = writes
        .create_project_task(project_task(&env.fx.project, Some(parent_a.clone()), 3))
        .unwrap();
    // Complete child_a across chunk boundary.
    writes
        .complete_task(&child_a, Some("2026-06-16T10:00:00Z"))
        .unwrap();
    writes.finish().unwrap();

    let pa = env.fx.service.get(&parent_a).unwrap().unwrap().task;
    let ca = env.fx.service.get(&child_a).unwrap().unwrap().task;
    let cb = env.fx.service.get(&child_b).unwrap().unwrap().task;
    assert_eq!(pa.completed_at.as_deref(), Some("2026-06-15T10:00:00Z"));
    assert!(pa.archived_at.is_some());
    assert_eq!(ca.parent_id.as_deref(), Some(parent_a.as_str()));
    assert_eq!(ca.completed_at.as_deref(), Some("2026-06-16T10:00:00Z"));
    assert_eq!(cb.parent_id.as_deref(), Some(parent_a.as_str()));
}

#[test]
fn error_isolation_keeps_valid_tasks_on_refusal_and_sqlite_fault() {
    let env = BatchEnv::new();
    // Inject a trigger that aborts ONLY completion of tasks titled "Boom".
    env.fx
        .vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(
                "CREATE TRIGGER fail_boom_complete BEFORE UPDATE ON tasks \
                 WHEN NEW.title = 'Boom' AND NEW.completed_at IS NOT NULL \
                 BEGIN SELECT RAISE(ABORT, 'injected boom'); END",
            )
            .unwrap();
            Ok(())
        })
        .unwrap();

    let writes = env.writes(Some(16));

    // 1. Synchronous refusals fail immediately and poison nothing.
    assert!(
        writes
            .create_project_task(project_task("missing-project", None, 0))
            .is_err()
    );
    assert!(writes.complete_task("missing-task", None).is_err());
    assert!(writes.archive_task("missing-task").is_err());

    // 2. Good task, then "Boom" task whose completion hits the SQLite trigger, then another good task.
    let good_before = writes
        .create_project_task(project_task(&env.fx.project, None, 0))
        .unwrap();
    let boom = writes
        .create_project_task(ImportedProjectTask {
            title: "Boom".into(),
            ..project_task(&env.fx.project, None, 1)
        })
        .unwrap();
    writes
        .complete_task(&boom, Some("2026-06-15T00:00:00Z"))
        .unwrap();
    let good_after = writes
        .create_project_task(project_task(&env.fx.project, Some(good_before.clone()), 2))
        .unwrap();
    writes
        .complete_task(&good_after, Some("2026-06-15T00:00:00Z"))
        .unwrap();
    let err = writes
        .finish()
        .expect_err("mid-batch SQLite fault must surface from finish()");
    assert!(
        err.0.contains("injected boom"),
        "expected injected fault error, got: {err}"
    );

    // All three created tasks committed; only Boom's completion rolled back in its savepoint.
    assert!(env.fx.service.get(&good_before).unwrap().is_some());
    let boom_view = env.fx.service.get(&boom).unwrap().unwrap().task;
    assert!(
        boom_view.completed_at.is_none(),
        "trigger aborted Boom completion only"
    );
    let after_view = env.fx.service.get(&good_after).unwrap().unwrap().task;
    assert_eq!(after_view.parent_id.as_deref(), Some(good_before.as_str()));
    assert_eq!(
        after_view.completed_at.as_deref(),
        Some("2026-06-15T00:00:00Z")
    );
}

#[test]
fn drop_flushes_pending_writes_when_finish_is_not_called() {
    let env = BatchEnv::new();
    let ids = {
        let writes = env.writes(Some(64));
        (0..10)
            .map(|i| {
                writes
                    .create_project_task(project_task(&env.fx.project, None, i))
                    .unwrap()
            })
            .collect::<Vec<_>>()
        // Dropped without calling finish().
    };
    for id in &ids {
        assert!(
            env.fx.service.get(id).unwrap().is_some(),
            "{id} flushed on drop"
        );
    }
    assert_eq!(env.batch_events().len(), 1);
}

#[test]
fn batched_and_unbatched_produce_identical_sqlite_table_parity() {
    #[derive(Debug, PartialEq, Eq)]
    struct TaskRow {
        title: String,
        description: Option<String>,
        priority: i64,
        due_date: Option<String>,
        due_time: Option<String>,
        completed_at: Option<String>,
        archived: bool,
        has_parent: bool,
        position: i64,
    }

    #[derive(Debug, PartialEq, Eq)]
    struct Snapshot {
        tasks: Vec<TaskRow>,
        tags: Vec<(String, String)>,
        links: Vec<(String, String, String)>,
        sync_task_count: i64,
        outbox_task_count: i64,
        outbox_activity_count: i64,
        calendar_push_count: i64,
        activity_actions: Vec<(String, i64)>,
    }

    fn run_workload(batch_size: Option<usize>) -> Snapshot {
        let env = BatchEnv::new();
        let writes = env.writes(batch_size);
        let status_proj = writes
            .create_status_project(
                "Kanban",
                &[
                    ImportedStatus {
                        name: "Todo".into(),
                        color: "#111111".into(),
                        kind: StatusKind::Todo,
                        order: 0,
                    },
                    ImportedStatus {
                        name: "Done".into(),
                        color: "#222222".into(),
                        kind: StatusKind::Done,
                        order: 1,
                    },
                ],
            )
            .unwrap();
        let statuses = writes.project_statuses(&status_proj);
        let todo_id = statuses.iter().find(|s| !s.is_done).unwrap().id.clone();

        let mut parent_id = None;
        for i in 0..40 {
            let id = match i % 4 {
                0 => {
                    let id = writes
                        .create_ticktick_task(ImportedTickTickTask {
                            project_id: status_proj.clone(),
                            title: format!("TT {i}"),
                            description: Some(format!("Desc {i}")),
                            priority: 2,
                            status_id: Some(todo_id.clone()),
                            parent_id: None,
                            position: i,
                            start_date: Some("2026-06-01".into()),
                            due_date: Some(format!("2026-06-{:02}", (i % 25) + 1)),
                            due_time: Some("09:30".into()),
                            repeat: None,
                            tags: vec!["alpha".into(), "beta".into()],
                        })
                        .unwrap();
                    parent_id = Some(id.clone());
                    id
                }
                1 => writes
                    .create_ticktick_task(ImportedTickTickTask {
                        project_id: status_proj.clone(),
                        title: format!("Child {i}"),
                        description: None,
                        priority: 1,
                        status_id: Some(todo_id.clone()),
                        parent_id: parent_id.clone(),
                        position: i,
                        start_date: None,
                        due_date: Some("2026-06-10".into()),
                        due_time: None,
                        repeat: None,
                        tags: vec!["child".into()],
                    })
                    .unwrap(),
                2 => writes
                    .create_checklist_task(ImportedChecklistTask {
                        project_id: env.fx.project.clone(),
                        parent_id: None,
                        title: format!("Check {i}"),
                        tags: vec!["note".into()],
                        note_id: format!("note-{i}"),
                        obsidian: None,
                    })
                    .unwrap(),
                _ => writes
                    .create_task(ImportedTask {
                        project_id: env.fx.project.clone(),
                        title: format!("NP {i}"),
                        due_date: Some("2026-06-20".into()),
                        parent_id: None,
                        source_note_id: format!("src-{i}"),
                    })
                    .unwrap(),
            };
            if i % 3 == 0 {
                writes
                    .complete_task(&id, Some("2026-06-12T08:00:00Z"))
                    .unwrap();
            }
            if i % 5 == 0 {
                writes.archive_task(&id).unwrap();
            }
        }
        writes.finish().unwrap();

        env.fx
            .vault
            .db_handle()
            .call_blocking(|conn| {
                let mut stmt = conn
                    .prepare(
                        "SELECT title, description, priority, due_date, due_time, completed_at, \
                         archived_at IS NOT NULL, parent_id IS NOT NULL, position \
                         FROM tasks WHERE deleted_at IS NULL ORDER BY title",
                    )
                    .unwrap();
                let tasks = stmt
                    .query_map([], |row| {
                        Ok(TaskRow {
                            title: row.get(0)?,
                            description: row.get(1)?,
                            priority: row.get(2)?,
                            due_date: row.get(3)?,
                            due_time: row.get(4)?,
                            completed_at: row.get(5)?,
                            archived: row.get(6)?,
                            has_parent: row.get(7)?,
                            position: row.get(8)?,
                        })
                    })
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();

                let mut stmt = conn
                    .prepare(
                        "SELECT t.title, tt.tag FROM task_tags tt \
                         JOIN tasks t ON t.id = tt.task_id ORDER BY t.title, tt.tag",
                    )
                    .unwrap();
                let tags = stmt
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();

                let mut stmt = conn
                    .prepare(
                        "SELECT t.title, tl.target_type, tl.target_id FROM task_links tl \
                         JOIN tasks t ON t.id = tl.task_id ORDER BY t.title, tl.target_type, tl.target_id",
                    )
                    .unwrap();
                let links = stmt
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();

                let sync_task_count = conn
                    .query_row(
                        "SELECT COUNT(*) FROM sync_items WHERE item_type = 'task' AND deleted_at IS NULL",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                let outbox_task_count = conn
                    .query_row(
                        "SELECT COUNT(*) FROM outbox WHERE item_type = 'task'",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                let outbox_activity_count = conn
                    .query_row(
                        "SELECT COUNT(*) FROM outbox WHERE item_type = 'task_activity'",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();
                let calendar_push_count = conn
                    .query_row(
                        "SELECT COUNT(*) FROM calendar_push_queue WHERE source_type = 'task'",
                        [],
                        |r| r.get(0),
                    )
                    .unwrap();

                let mut stmt = conn
                    .prepare(
                        "SELECT action, COUNT(*) FROM task_activity GROUP BY action ORDER BY action",
                    )
                    .unwrap();
                let activity_actions = stmt
                    .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
                    .unwrap()
                    .map(Result::unwrap)
                    .collect();

                Ok(Snapshot {
                    tasks,
                    tags,
                    links,
                    sync_task_count,
                    outbox_task_count,
                    outbox_activity_count,
                    calendar_push_count,
                    activity_actions,
                })
            })
            .unwrap()
    }

    let unbatched = run_workload(None);
    let batched = run_workload(Some(16));
    assert_eq!(
        batched, unbatched,
        "batched and unbatched SQLite state must match 100%"
    );
}

#[test]
fn cancellation_mid_import_commits_every_reported_task_on_finish() {
    struct BatchedTaskSink(ImportTaskWrites);
    impl ImportSink for BatchedTaskSink {
        fn new_note_id(&self) -> String {
            unreachable!()
        }
        fn save_attachment(
            &self,
            _: &str,
            _: &str,
            _: &[u8],
        ) -> Result<memry_desktop::attachments::SavedAttachment, memry_desktop::import::SinkError>
        {
            unreachable!()
        }
        fn discard_attachments(&self, _: &str, _: &[memry_desktop::attachments::SavedAttachment]) {
            unreachable!()
        }
        fn create_note(
            &self,
            _: memry_desktop::import::ImportedNote,
        ) -> Result<(), memry_desktop::import::SinkError> {
            unreachable!()
        }
        fn create_note_as_written(
            &self,
            _: memry_desktop::import::ImportedNote,
        ) -> Result<(), memry_desktop::import::SinkError> {
            unreachable!()
        }
        fn inbox_project_id(&self) -> Option<String> {
            self.0.inbox_project_id()
        }
        fn nested_subtasks(&self) -> bool {
            self.0.nested_subtasks()
        }
        fn create_task(&self, t: ImportedTask) -> Result<String, memry_desktop::import::SinkError> {
            self.0.create_task(t)
        }
        fn complete_task(
            &self,
            id: &str,
            at: Option<&str>,
        ) -> Result<(), memry_desktop::import::SinkError> {
            self.0.complete_task(id, at)
        }
        fn archive_task(&self, id: &str) -> Result<(), memry_desktop::import::SinkError> {
            self.0.archive_task(id)
        }
        fn journal_entry_id(&self, _: &str) -> Result<String, memry_desktop::import::SinkError> {
            unreachable!()
        }
        fn read_journal_entry(
            &self,
            _: &str,
        ) -> Result<Option<memry_desktop::import::JournalEntry>, memry_desktop::import::SinkError>
        {
            unreachable!()
        }
        fn create_journal_entry(
            &self,
            _: memry_desktop::import::ImportedJournalEntry,
        ) -> Result<(), memry_desktop::import::SinkError> {
            unreachable!()
        }
        fn save_bookmark(
            &self,
            _: memry_desktop::import::ImportedBookmark,
        ) -> Result<(), memry_desktop::import::SinkError> {
            unreachable!()
        }
        fn create_project(&self, name: &str) -> Result<String, memry_desktop::import::SinkError> {
            self.0.create_project(name)
        }
        fn create_project_task(
            &self,
            t: ImportedProjectTask,
        ) -> Result<String, memry_desktop::import::SinkError> {
            self.0.create_project_task(t)
        }
        fn create_status_project(
            &self,
            name: &str,
            statuses: &[ImportedStatus],
        ) -> Result<String, memry_desktop::import::SinkError> {
            self.0.create_status_project(name, statuses)
        }
        fn project_statuses(&self, project_id: &str) -> Vec<memry_desktop::import::ProjectStatus> {
            self.0.project_statuses(project_id)
        }
        fn create_ticktick_task(
            &self,
            t: ImportedTickTickTask,
        ) -> Result<String, memry_desktop::import::SinkError> {
            self.0.create_ticktick_task(t)
        }
        fn create_reminder(
            &self,
            id: &str,
            at: &str,
        ) -> Result<(), memry_desktop::import::SinkError> {
            self.0.create_reminder(id, at)
        }
        fn finish(&self) {
            self.0.finish().unwrap();
        }
    }

    let env = BatchEnv::new();
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("Cancel.csv");
    let mut csv =
        String::from("TYPE,CONTENT,DESCRIPTION,PRIORITY,INDENT,DATE,DATE_LANG,DEADLINE\n");
    for i in 0..400 {
        csv.push_str(&format!("task,Task {i},,1,1,,,\n"));
    }
    std::fs::write(&path, csv).unwrap();

    let token = CancellationToken::new();
    let cancel_at = token.clone();
    let mut ctx = ImportContext::new(
        "cancel-batch",
        token,
        Box::new(move |progress| {
            if progress.completed >= 300 {
                cancel_at.cancel();
            }
        }),
    );
    let sink = BatchedTaskSink(env.writes(Some(IMPORT_TASK_FLUSH_AFTER)));
    TodoistImporter::default()
        .run(
            &ImportInput {
                source_paths: vec![path.display().to_string()],
                options: None,
            },
            &mut ctx,
            &sink,
        )
        .unwrap();
    sink.finish();

    let summary = ctx.summary();
    assert_eq!(summary.imported, 300);
    assert_eq!(
        env.count_sql("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL"),
        300
    );
}

#[test]
fn concurrent_project_deletion_evicts_cached_project_and_surfaces_refusal() {
    let env = BatchEnv::new();
    let writes = env.writes(Some(4));
    let doomed_project = writes.create_project("Ephemeral").unwrap();

    // Queue 2 tasks while the project is still live (caches `doomed_project` in `known_projects`).
    let first = writes
        .create_project_task(project_task(&doomed_project, None, 0))
        .unwrap();
    let _second = writes
        .create_project_task(project_task(&doomed_project, Some(first), 1))
        .unwrap();

    // Concurrently delete the project before the chunk flushes.
    env.fx
        .tasks
        .delete_project(doomed_project.clone(), false)
        .unwrap();

    // Flushing surfaces the mid-batch `ProjectMissing` refusal and evicts the stale project cache.
    let err = writes
        .flush()
        .expect_err("mid-batch refusal on deleted project must surface");
    assert_eq!(err.0, "errors:task.projectMissing");

    // A subsequent write targeting the deleted project now fails synchronously instead of
    // passing against a stale `known_projects` cache entry.
    let refused = writes
        .create_project_task(project_task(&doomed_project, None, 2))
        .expect_err("stale project cache must be evicted after refusal");
    assert_eq!(refused.0, "errors:task.projectMissing");
    assert_eq!(
        env.count_sql("SELECT COUNT(*) FROM tasks WHERE deleted_at IS NULL"),
        0
    );
}
