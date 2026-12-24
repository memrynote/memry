//! The task writes of `TasksService` over a real vault in a temp dir: Electron's refusal keys
//! with nothing queued, the recurrence roll on complete, bulk writes as one transaction, the
//! outbox rows the sync push reads, and the events in `publisher.ts`'s order.

use memry_desktop::tasks::service::TaskEvent;
use memry_desktop::tasks::write_contract::{
    BulkIdsInput, BulkMoveInput, ConvertToSubtaskInput, TaskActivityListInput, TaskCompleteInput,
    TaskCompletion, TaskCompletionUndo, TaskCreateInput, TaskMoveInput, TaskReorderInput,
    TaskSubtasks,
};
use memry_desktop::tasks::{MOVE_MANY_FAILED, REORDER_FAILED, TASK_NOT_FOUND};
use serde_json::json;

use crate::tasks_service::{Fixture, draft};

fn create(project: &str, extra: serde_json::Value) -> TaskCreateInput {
    let mut input = json!({ "projectId": project, "title": "Plan" });
    input
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    serde_json::from_value(input).unwrap()
}

fn moved(input: serde_json::Value) -> TaskMoveInput {
    serde_json::from_value(input).unwrap()
}

fn ids(ids: &[&str]) -> BulkIdsInput {
    BulkIdsInput {
        ids: ids.iter().map(|id| (*id).to_owned()).collect(),
    }
}

impl Fixture {
    fn status(&self, project: &str, done: bool) -> String {
        self.service
            .statuses(project)
            .unwrap()
            .into_iter()
            .find(|status| status.is_done == done)
            .unwrap()
            .id
    }

    fn view(&self, id: &str) -> memry_desktop::tasks::contract::TaskView {
        self.service.get(id).unwrap().expect("live task").task
    }

    fn subtask(&self, parent: &str) -> String {
        let input = create(
            &self.project,
            json!({ "title": "Step", "parentId": parent }),
        );
        let written = self.service.create(input).unwrap();
        written.mutation.task.unwrap().task.id
    }

    fn daily(&self, title: &str) -> String {
        let input = create(
            &self.project,
            json!({
                "title": title,
                "dueDate": "2026-03-10",
                "repeatConfig": {
                    "frequency": "daily", "interval": 1, "endType": "never",
                    "completedCount": 0, "createdAt": "2026-03-01T00:00:00.000Z"
                }
            }),
        );
        self.service
            .create(input)
            .unwrap()
            .mutation
            .task
            .unwrap()
            .task
            .id
    }
}

#[test]
fn tasks_create_lands_the_task_queues_its_push_and_announces_it_with_its_tags() {
    let f = Fixture::new();
    let written = f
        .service
        .create(create(
            &f.project,
            json!({ "tags": ["home"], "priority": 2 }),
        ))
        .unwrap();

    let task = written.mutation.task.expect("the created task").task;
    assert!(written.mutation.success);
    assert_eq!((task.title.as_str(), task.priority), ("Plan", 2));
    assert_eq!(task.tags, ["home"]);
    assert_eq!(
        written.events,
        [TaskEvent::Created(task.id.clone()), TaskEvent::TagsChanged]
    );
    assert_eq!(f.outbox(&task.id), 1, "one row for the push");
}

#[test]
fn tasks_create_refuses_with_electrons_keys_and_writes_nothing() {
    let f = Fixture::new();
    let parent = f.task("Parent", None, &[]);
    let child = f.subtask(&parent);
    f.nested_subtasks(false);
    f.pushed();

    for (extra, key) in [
        (
            json!({ "projectId": "no-such-project" }),
            "errors:task.projectMissing",
        ),
        (
            json!({ "parentId": "no-such-task" }),
            "errors:task.invalidParent",
        ),
        (json!({ "parentId": child }), "errors:task.invalidParent"),
    ] {
        let written = f.service.create(create(&f.project, extra)).unwrap();
        assert_eq!(written.mutation.error.as_deref(), Some(key));
        assert!(
            !written.mutation.success && written.events.is_empty(),
            "{key}"
        );
    }
    let count = f
        .vault
        .db_handle()
        .read_blocking(|conn| {
            Ok(conn
                .query_row("SELECT COUNT(*) FROM outbox", [], |row| {
                    row.get::<_, i64>(0)
                })
                .unwrap())
        })
        .unwrap();
    assert_eq!(count, 0, "a refusal queues nothing");
    assert!(
        f.service
            .create(create(&f.project, json!({ "title": "" })))
            .is_err(),
        "TaskCreateSchema's title bound"
    );
}

#[test]
fn tasks_complete_rolls_a_repeating_task_and_leaves_its_subtasks_open() {
    let f = Fixture::new();
    let id = f.daily("Water plants");
    let step = f.subtask(&id);

    let written = f
        .service
        .complete(TaskCompleteInput {
            id: id.clone(),
            ..TaskCompleteInput::default()
        })
        .unwrap();

    let next = written
        .mutation
        .next_occurrence
        .expect("the next occurrence")
        .task;
    assert_eq!(next.due_date.as_deref(), Some("2026-03-11"));
    assert_eq!(
        written.events,
        [
            TaskEvent::Completed(id.clone()),
            TaskEvent::Created(next.id)
        ]
    );
    let done = f.view(&id);
    assert!(done.completed_at.is_some());
    assert_eq!(done.status_id, Some(f.status(&f.project, true)));
    assert_eq!(
        f.view(&step).completed_at,
        None,
        "tasks:complete does not cascade"
    );
}

#[test]
fn tasks_undo_completion_restores_the_occurrence_and_deletes_the_next_one() {
    let f = Fixture::new();
    let id = f.daily("Water plants");
    let doing = f.status(&f.project, false);
    let before = f.view(&id);
    assert_eq!(before.status_id.as_deref(), Some(doing.as_str()));

    let completion = f
        .service
        .complete(TaskCompleteInput {
            id: id.clone(),
            ..TaskCompleteInput::default()
        })
        .unwrap()
        .mutation;
    let next = completion
        .next_occurrence
        .expect("the next occurrence")
        .task
        .id;
    let undo = completion
        .undo
        .expect("a landed completion answers its undo");
    assert_eq!(undo.created, std::slice::from_ref(&next));

    let undone = f.service.undo_completion(undo).unwrap();

    assert!(undone.mutation.success);
    assert_eq!(
        undone.events,
        [
            TaskEvent::Updated(id.clone()),
            TaskEvent::Deleted(next.clone())
        ]
    );
    let after = f.view(&id);
    assert_eq!(after.status_id, before.status_id);
    assert_eq!(after.completed_at, None);
    assert_eq!(
        after.repeat_config, before.repeat_config,
        "the series is back"
    );
    assert!(
        f.service.get(&next).unwrap().is_none(),
        "the next occurrence is gone"
    );
}

/// The next occurrence goes with its subtasks, as Electron's `deleteTask(nextOccurrenceId)`
/// takes the branch (`packages/domain-tasks/src/commands.ts:431-452`): none stays live with a
/// `parentId` naming a tombstone.
#[test]
fn tasks_undo_completion_deletes_the_next_occurrences_subtasks() {
    let f = Fixture::new();
    let id = f.daily("Water plants");
    let completion = f
        .service
        .complete(TaskCompleteInput {
            id: id.clone(),
            ..TaskCompleteInput::default()
        })
        .unwrap()
        .mutation;
    let next = completion
        .next_occurrence
        .expect("the next occurrence")
        .task
        .id;
    let step = f.subtask(&next);

    let undone = f
        .service
        .undo_completion(completion.undo.expect("an undo"))
        .unwrap();

    assert_eq!(
        undone.events,
        [
            TaskEvent::Updated(id),
            TaskEvent::Deleted(step.clone()),
            TaskEvent::Deleted(next)
        ]
    );
    assert!(
        f.service.get(&step).unwrap().is_none(),
        "the subtask is gone"
    );
}

#[test]
fn tasks_undo_completion_refuses_a_field_no_undo_restores() {
    let f = Fixture::new();
    let id = f.daily("Water plants");
    let undo: TaskCompletionUndo = serde_json::from_value(json!({
        "changed": [{ "taskId": id, "fields": [{ "field": "id", "value": "other" }] }],
        "created": []
    }))
    .unwrap();

    assert!(f.service.undo_completion(undo).is_err());
    assert_eq!(f.view(&id).id, id);
}

#[test]
fn tasks_complete_record_only_keeps_the_series_and_stamps_the_given_time() {
    let f = Fixture::new();
    let id = f.daily("Water plants");
    let at = "2026-03-09T18:00:00.000Z";

    let written = f
        .service
        .complete(TaskCompleteInput {
            id: id.clone(),
            completed_at: Some(at.to_owned()),
            record_only: Some(true),
        })
        .unwrap();

    assert_eq!(written.mutation.next_occurrence, None);
    assert_eq!(written.events, [TaskEvent::Completed(id.clone())]);
    assert_eq!(f.view(&id).completed_at.as_deref(), Some(at));

    let missing = f
        .service
        .complete(TaskCompleteInput {
            id: "missing".to_owned(),
            ..TaskCompleteInput::default()
        })
        .unwrap();
    assert_eq!(missing.mutation.error.as_deref(), Some(TASK_NOT_FOUND));
    assert!(missing.events.is_empty());
    let bad = TaskCompleteInput {
        id,
        completed_at: Some("yesterday".to_owned()),
        record_only: None,
    };
    assert!(f.service.complete(bad).is_err(), "z.iso.datetime()");
}

/// A daily series due on the fixture's Tuesday, 10 March 2026, with `extra` laid over it.
fn daily_with(f: &Fixture, extra: serde_json::Value) -> String {
    let mut fields = json!({
        "dueDate": "2026-03-10",
        "repeatConfig": {
            "frequency": "daily", "interval": 1, "endType": "never",
            "completedCount": 0, "createdAt": "2026-03-01T00:00:00.000Z"
        }
    });
    fields
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    let written = f.service.create(create(&f.project, fields)).unwrap();
    written.mutation.task.unwrap().task.id
}

fn complete_at(f: &Fixture, id: &str, at: &str) -> TaskCompletion {
    f.service
        .complete(TaskCompleteInput {
            id: id.to_owned(),
            completed_at: Some(at.to_owned()),
            record_only: None,
        })
        .unwrap()
        .mutation
}

#[test]
fn tasks_complete_rolls_a_completion_series_from_the_given_completed_at() {
    let f = Fixture::new();
    let id = daily_with(&f, json!({ "repeatFrom": "completion" }));

    // The fixture's clock reads the 10th. `rollRepeatingSeries(.., completed.completedAt)`
    // anchors on the device-local day of the instant: the 20th from UTC-12 to UTC+11, the
    // 21st from UTC+12 to UTC+14. Either way the next occurrence is the day after it.
    let at = "2026-03-20T12:00:00.000Z";
    let local_day = chrono::DateTime::parse_from_rfc3339(at)
        .unwrap()
        .with_timezone(&chrono::Local)
        .date_naive();

    let done = complete_at(&f, &id, at);

    let next = done.next_occurrence.expect("the next occurrence").task;
    let expected = local_day.succ_opt().unwrap().format("%Y-%m-%d").to_string();
    assert_eq!(next.due_date.as_deref(), Some(expected.as_str()));
}

#[test]
fn tasks_complete_stamps_and_rolls_a_done_task_without_a_completed_at() {
    let f = Fixture::new();
    let done_status = f.status(&f.project, true);
    let id = daily_with(&f, json!({ "statusId": done_status }));
    assert_eq!(f.view(&id).completed_at, None, "filed done, never stamped");
    let at = "2026-03-10T18:00:00.000Z";

    let done = complete_at(&f, &id, at);

    assert!(done.success);
    let task = f.view(&id);
    assert_eq!(
        task.completed_at.as_deref(),
        Some(at),
        "completeTask stamps"
    );
    assert_eq!(task.status_id, Some(done_status));
    let next = done
        .next_occurrence
        .expect("rollRepeatingSeries reads only completedAt");
    assert_eq!(next.task.due_date.as_deref(), Some("2026-03-11"));
}

#[test]
fn uncomplete_archive_and_unarchive_announce_an_update_or_refuse_a_missing_task() {
    let f = Fixture::new();
    let id = f.task("Plan", None, &[]);
    f.service
        .complete(TaskCompleteInput {
            id: id.clone(),
            ..TaskCompleteInput::default()
        })
        .unwrap();

    let reopened = f.service.uncomplete(&id).unwrap();
    assert_eq!(reopened.events, [TaskEvent::Updated(id.clone())]);
    assert_eq!(f.view(&id).completed_at, None);
    assert_eq!(f.view(&id).status_id, Some(f.status(&f.project, false)));

    let archived = f.service.set_archived(&id, true).unwrap();
    assert!(archived.mutation.success);
    assert!(f.view(&id).archived_at.is_some());
    f.service.set_archived(&id, false).unwrap();
    assert_eq!(f.view(&id).archived_at, None);

    assert_eq!(
        f.service
            .uncomplete("missing")
            .unwrap()
            .mutation
            .error
            .as_deref(),
        Some(TASK_NOT_FOUND)
    );
    let missing = f.service.set_archived("missing", true).unwrap();
    assert_eq!(missing.mutation.error.as_deref(), Some(TASK_NOT_FOUND));
    assert!(missing.events.is_empty());
}

#[test]
fn tasks_delete_takes_the_subtasks_and_announces_each_deepest_first() {
    let f = Fixture::new();
    let parent = f.task("Parent", None, &[]);
    let child = f.subtask(&parent);
    f.pushed();

    let written = f.service.delete(&parent, TaskSubtasks::Delete).unwrap();

    assert!(written.mutation.success);
    assert_eq!(
        written.events,
        [
            TaskEvent::Deleted(child.clone()),
            TaskEvent::Deleted(parent.clone())
        ]
    );
    assert!(f.service.get(&child).unwrap().is_none());
    assert_eq!(
        (f.outbox(&parent), f.outbox(&child)),
        (1, 1),
        "a tombstone each"
    );
    let gone = f.service.delete("missing", TaskSubtasks::Delete).unwrap();
    assert!(
        gone.mutation.success,
        "Electron's deleteTask succeeds on a missing id"
    );
    assert_eq!(gone.events, [TaskEvent::Deleted("missing".to_owned())]);
}

/// "Keep subtasks" as one write (#6763): the direct subtasks take the deleted task's place, as
/// Electron's keep path re-points them at `task.parentId` before deleting the parent
/// (`apps/desktop/src/renderer/src/hooks/use-undoable-task-actions.ts:100-106`). A grandchild
/// stays under its parent, which moved up with it. One transaction: no moment where the parent
/// is gone with a subtask still under it, or a delete of the parent can take the kept subtasks.
#[test]
fn tasks_delete_promote_moves_every_direct_subtask_up_and_deletes_only_the_task() {
    let f = Fixture::new();
    f.nested_subtasks(true);
    let top = f.task("Top", None, &[]);
    let parent = f.subtask(&top);
    let first = f.subtask(&parent);
    let second = f.subtask(&parent);
    let grandchild = f.subtask(&first);
    let positions = [&first, &second].map(|id| f.view(id).position);
    f.pushed();

    let written = f.service.delete(&parent, TaskSubtasks::Promote).unwrap();

    assert!(written.mutation.success);
    assert_eq!(
        written.events,
        [
            TaskEvent::Updated(first.clone()),
            TaskEvent::Updated(second.clone()),
            TaskEvent::Deleted(parent.clone())
        ]
    );
    assert!(f.service.get(&parent).unwrap().is_none());
    for (id, position) in [&first, &second].into_iter().zip(positions) {
        let kept = f.view(id);
        assert_eq!(
            kept.parent_id.as_deref(),
            Some(top.as_str()),
            "{id} moved up"
        );
        assert_eq!(kept.position, position, "{id} keeps its position");
    }
    assert_eq!(
        f.view(&grandchild).parent_id.as_deref(),
        Some(first.as_str())
    );
    assert_eq!(
        [&parent, &first, &second, &grandchild].map(|id| f.outbox(id)),
        [1, 1, 1, 0],
        "a tombstone for the task, an update each for the promoted subtasks"
    );

    // A second delete of the task, the default disposal, finds nothing to take.
    let again = f.service.delete(&parent, TaskSubtasks::Delete).unwrap();
    assert!(again.mutation.success);
    assert!(f.service.get(&first).unwrap().is_some());
    assert!(f.service.get(&grandchild).unwrap().is_some());
}

/// A top-level task's subtasks become top-level tasks.
#[test]
fn tasks_delete_promote_makes_a_top_level_tasks_subtasks_top_level() {
    let f = Fixture::new();
    let parent = f.task("Parent", None, &[]);
    let child = f.subtask(&parent);

    f.service.delete(&parent, TaskSubtasks::Promote).unwrap();

    assert!(f.service.get(&parent).unwrap().is_none());
    assert_eq!(f.view(&child).parent_id, None);
}

#[test]
fn tasks_move_keeps_a_named_status_and_takes_the_equivalent_one_otherwise() {
    let f = Fixture::new();
    let home = f.tasks.create_project(draft("Home")).unwrap();
    let home_done = f.status(&home, true);
    let a = f.task("A", None, &[]);
    let b = f.task("B", None, &[]);

    let named = f
        .service
        .move_task(moved(json!({
            "taskId": a, "targetProjectId": home, "targetStatusId": home_done, "position": 3
        })))
        .unwrap();
    let a_view = f.view(&a);
    assert_eq!(named.events, [TaskEvent::Moved(a.clone())]);
    assert_eq!(a_view.project_id, home);
    assert_eq!(
        a_view.status_id.as_ref(),
        Some(&home_done),
        "the named status wins"
    );
    assert!(
        a_view.completed_at.is_some(),
        "a done column completes the task"
    );
    assert_eq!(a_view.position, 3);

    f.service
        .move_task(moved(
            json!({ "taskId": b, "targetProjectId": home, "position": 0 }),
        ))
        .unwrap();
    assert_eq!(
        f.view(&b).status_id,
        Some(f.status(&home, false)),
        "equivalent todo"
    );

    for (input, key) in [
        (
            json!({ "taskId": b, "targetProjectId": "nope", "position": 0 }),
            "errors:task.projectMissing",
        ),
        (
            json!({ "taskId": b, "targetParentId": b, "position": 0 }),
            "errors:task.invalidParent",
        ),
        (
            json!({ "taskId": "missing", "position": 0 }),
            TASK_NOT_FOUND,
        ),
    ] {
        let refused = f.service.move_task(moved(input)).unwrap();
        assert_eq!(refused.mutation.error.as_deref(), Some(key));
        assert!(refused.events.is_empty(), "{key}");
    }
}

#[test]
fn tasks_move_into_a_done_status_rolls_a_repeating_task() {
    let f = Fixture::new();
    let id = f.daily("Water plants");
    let done = f.status(&f.project, true);

    let written = f
        .service
        .move_task(moved(
            json!({ "taskId": id, "targetStatusId": done, "position": 0 }),
        ))
        .unwrap();

    let [TaskEvent::Moved(moved_id), TaskEvent::Created(next)] = written.events.as_slice() else {
        panic!("moved, then the next occurrence: {:?}", written.events);
    };
    assert_eq!(moved_id, &id);
    assert_eq!(f.view(next).due_date.as_deref(), Some("2026-03-11"));
}

#[test]
fn tasks_move_into_a_done_status_announces_tags_changed_for_a_tagged_roll() {
    let f = Fixture::new();
    let id = daily_with(&f, json!({ "title": "Review", "tags": ["work"] }));
    let done = f.status(&f.project, true);

    let written = f
        .service
        .move_task(moved(
            json!({ "taskId": id, "targetStatusId": done, "position": 0 }),
        ))
        .unwrap();

    let [
        TaskEvent::Moved(moved_id),
        TaskEvent::Created(next),
        TaskEvent::TagsChanged,
    ] = written.events.as_slice()
    else {
        panic!(
            "moved, the next occurrence, then its tags: {:?}",
            written.events
        );
    };
    assert_eq!(moved_id, &id);
    assert_eq!(f.view(next).tags, ["work"]);
}

#[test]
fn tasks_reorder_refuses_lists_of_different_lengths_and_lists_each_reordered_id() {
    let f = Fixture::new();
    let a = f.task("A", None, &[]);
    f.pushed();

    let refused = f
        .service
        .reorder(TaskReorderInput {
            task_ids: vec![a.clone()],
            positions: vec![],
        })
        .unwrap();
    assert_eq!(refused.mutation.error.as_deref(), Some(REORDER_FAILED));
    assert_eq!(f.outbox(&a), 0);

    let written = f
        .service
        .reorder(TaskReorderInput {
            task_ids: vec![a.clone(), "missing".to_owned()],
            positions: vec![7, 8],
        })
        .unwrap();
    assert!(written.mutation.success);
    assert_eq!(
        written.events,
        [TaskEvent::Reordered(vec![a.clone(), "missing".to_owned()])],
        "one event for the whole reorder"
    );
    assert_eq!(f.view(&a).position, 7);
}

/// A reorder changes no text `fts_tasks` holds, so it writes no row of `index.db`. Each
/// reordered task's row was rewritten before, and a 200-task reorder spent its tail in that
/// commit (#3538). A rename after it still reaches the index.
#[test]
fn a_reorder_writes_nothing_to_the_search_index_and_a_rename_still_does() {
    let f = Fixture::new();
    let (search, _) = f.vault.search_reporting(None).unwrap();
    let ids: Vec<String> = (0..20)
        .map(|i| f.task(&format!("Plan {i}"), None, &[]))
        .collect();
    let index = search.index_handle();
    let changes = || {
        index
            .call_blocking(|conn| Ok(conn.total_changes()))
            .unwrap()
    };

    let before = changes();
    let written = f
        .service
        .reorder(TaskReorderInput {
            task_ids: ids.clone(),
            positions: (0..20).rev().collect(),
        })
        .unwrap();
    assert!(written.mutation.success);
    assert_eq!(f.view(&ids[0]).position, 19);
    assert_eq!(changes() - before, 0, "index.db rows a reorder wrote");

    f.tasks
        .set_title(ids[3].clone(), "Prune the quince".to_owned())
        .unwrap();
    let found = search.search("quince".to_owned(), None, 10).unwrap();
    let titles: Vec<_> = found.tasks.into_iter().map(|task| task.title).collect();
    assert_eq!(titles, ["Prune the quince"]);
}

/// `fts_tasks` holds a task's title, description and tags, and the refresh skips a row only
/// when all three match: a description edit and a tag change each reach search, the old word
/// gone and the new one found. A deleted task its undo restores is found again (#7178).
#[test]
fn a_description_or_tag_edit_and_a_restore_each_reach_the_search_index() {
    let f = Fixture::new();
    let (search, _) = f.vault.search_reporting(None).unwrap();
    let id = f.task("Plan", None, &[]);
    let found = |query: &str| -> Vec<String> {
        let groups = search.search(query.to_owned(), None, 10).unwrap();
        groups.tasks.into_iter().map(|task| task.id).collect()
    };

    for (patch, word) in [
        (json!({ "description": "Prune the quince" }), "quince"),
        (json!({ "description": "Water the medlar" }), "medlar"),
        (json!({ "tags": ["orchard"] }), "orchard"),
        (json!({ "tags": ["meadow"] }), "meadow"),
    ] {
        let written = f.service.update(f.update(&id, patch)).unwrap();
        assert!(written.mutation.success);
        assert_eq!(found(word), [id.as_str()], "{word} after its edit");
    }
    assert!(found("quince").is_empty(), "the replaced description");
    assert!(found("orchard").is_empty(), "the replaced tag");

    f.service.delete(&id, TaskSubtasks::Delete).unwrap();
    assert!(found("medlar").is_empty(), "a deleted task");
    let restored = f.service.restore(ids(&[&id])).unwrap();
    assert_eq!(restored.mutation.count, 1);
    assert_eq!(found("medlar"), [id.as_str()], "the restored task");
}

#[test]
fn duplicate_and_the_subtask_conversions_announce_what_they_wrote() {
    let f = Fixture::new();
    let parent = f.task("Parent", None, &[]);
    f.subtask(&parent);
    let other = f.task("Other", None, &[]);

    let copy = f.service.duplicate(&parent).unwrap();
    let copy_task = copy.mutation.task.expect("the copy").task;
    assert_eq!(copy_task.title, "Copy of Parent");
    assert_eq!(copy.events.len(), 2, "the copy and its subtask's copy");
    assert_eq!(copy.events[0], TaskEvent::Created(copy_task.id));

    let input = ConvertToSubtaskInput {
        task_id: other.clone(),
        parent_id: parent.clone(),
    };
    let under = f.service.convert_to_subtask(input).unwrap();
    assert_eq!(under.events, [TaskEvent::Updated(other.clone())]);
    assert_eq!(f.view(&other).parent_id.as_ref(), Some(&parent));
    f.service.convert_to_task(&other).unwrap();
    assert_eq!(f.view(&other).parent_id, None);

    let refused = f
        .service
        .convert_to_subtask(ConvertToSubtaskInput {
            task_id: other.clone(),
            parent_id: other.clone(),
        })
        .unwrap();
    assert_eq!(
        refused.mutation.error.as_deref(),
        Some("errors:task.invalidParent")
    );
    assert_eq!(
        f.service
            .duplicate("missing")
            .unwrap()
            .mutation
            .error
            .as_deref(),
        Some(TASK_NOT_FOUND)
    );
}

#[test]
fn bulk_writes_answer_their_count_and_announce_each_selected_task() {
    let f = Fixture::new();
    let home = f.tasks.create_project(draft("Home")).unwrap();
    let a = f.task("A", None, &[]);
    let b = f.task("B", None, &[]);

    let completed = f.service.bulk_complete(ids(&[&a, &b, "missing"])).unwrap();
    assert_eq!(completed.mutation.count, 2);
    assert_eq!(
        completed.events,
        [
            TaskEvent::Completed(a.clone()),
            TaskEvent::Completed(b.clone())
        ]
    );

    let input = BulkMoveInput {
        ids: vec![a.clone()],
        project_id: home.clone(),
    };
    let moved = f.service.bulk_move(input).unwrap();
    assert_eq!(moved.events, [TaskEvent::Updated(a.clone())]);
    assert_eq!(f.view(&a).project_id, home);
    let nowhere = BulkMoveInput {
        ids: vec![b.clone()],
        project_id: "nope".to_owned(),
    };
    let refused = f.service.bulk_move(nowhere).unwrap();
    assert_eq!(refused.mutation.error.as_deref(), Some(MOVE_MANY_FAILED));
    assert!(refused.events.is_empty());

    let archived = f.service.bulk_archive(ids(&[&b])).unwrap();
    assert_eq!(archived.mutation.count, 1);
    let deleted = f.service.bulk_delete(ids(&[&a, &b])).unwrap();
    assert_eq!(deleted.mutation.count, 2);
    assert_eq!(
        deleted.events,
        [TaskEvent::Deleted(a), TaskEvent::Deleted(b)]
    );
}

/// #3538: the undo of a bulk delete restores the same tasks, subtasks included, from the
/// `deletedIds` the delete answered, queues one upsert each, and announces each as created.
#[test]
fn tasks_restore_brings_a_bulk_delete_back_under_the_same_ids() {
    let f = Fixture::new();
    let a = f.task("A", None, &["note-1"]);
    let tagged = create(&f.project, json!({ "title": "B", "tags": ["home"] }));
    let b = f
        .service
        .create(tagged)
        .unwrap()
        .mutation
        .task
        .unwrap()
        .task
        .id;
    let step = f.subtask(&a);
    let before = [f.view(&a), f.view(&b), f.view(&step)];
    f.pushed();

    let deleted = f.service.bulk_delete(ids(&[&a, &b])).unwrap().mutation;
    assert_eq!(deleted.count, 2);
    assert_eq!(deleted.deleted_ids, [step.clone(), a.clone(), b.clone()]);
    f.pushed();

    let restored = f
        .service
        .restore(BulkIdsInput {
            ids: deleted.deleted_ids,
        })
        .unwrap();

    assert_eq!(restored.mutation.count, 3);
    assert_eq!(
        restored.events,
        [
            TaskEvent::Created(step.clone()),
            TaskEvent::Created(a.clone()),
            TaskEvent::Created(b.clone()),
            TaskEvent::TagsChanged
        ]
    );
    let after = [f.view(&a), f.view(&b), f.view(&step)];
    for (was, now) in before.iter().zip(&after) {
        assert_eq!(
            (&now.id, &now.parent_id, &now.project_id, now.position),
            (&was.id, &was.parent_id, &was.project_id, was.position)
        );
        assert_eq!(
            (&now.tags, &now.linked_note_ids),
            (&was.tags, &was.linked_note_ids)
        );
    }
    assert_eq!((f.outbox(&a), f.outbox(&b), f.outbox(&step)), (1, 1, 1));
}

#[test]
fn a_bulk_write_that_fails_midway_writes_none_of_the_selection() {
    let f = Fixture::new();
    let a = f.task("A", None, &[]);
    let b = f.task("B", None, &[]);
    f.pushed();
    let fail_on = b.clone();
    f.vault
        .db_handle()
        .call_blocking(move |conn| {
            conn.execute_batch(&format!(
                "CREATE TEMP TRIGGER fail_b BEFORE INSERT ON outbox WHEN NEW.item_id = '{fail_on}'
                 BEGIN SELECT RAISE(ABORT, 'disk full'); END;"
            ))
            .unwrap();
            Ok(())
        })
        .unwrap();

    assert!(f.service.bulk_archive(ids(&[&a, &b])).is_err());

    assert_eq!(
        f.view(&a).archived_at,
        None,
        "the first task rolled back with the second"
    );
    assert_eq!(f.outbox(&a), 0);
}

#[test]
fn tasks_get_activity_reads_the_feed_inside_the_schema_bounds() {
    let f = Fixture::new();
    let written = f.service.create(create(&f.project, json!({}))).unwrap();
    let id = written.mutation.task.unwrap().task.id;
    f.service
        .update(f.update(&id, json!({ "title": "Renamed" })))
        .unwrap();

    let input = |limit: Option<i64>| TaskActivityListInput {
        task_id: id.clone(),
        limit,
        ..TaskActivityListInput::default()
    };
    let page = f.service.activity(input(None)).unwrap();
    assert!(page.entries.len() >= 2, "created and the title edit");
    assert!(page.entries.iter().all(|entry| entry.is_this_device));
    assert!(!page.entries[0].created_at.is_empty());
    assert!(f.service.activity(input(Some(0))).is_err());
    assert!(f.service.activity(input(Some(201))).is_err());
}
