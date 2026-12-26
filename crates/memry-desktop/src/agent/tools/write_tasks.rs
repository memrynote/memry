//! The task writes of the agent in Electron's `WRITE_TOOL_NAMES` (`tools/schemas.ts:684-694` and
//! `vault_update_task`, `:717`): the handlers of `tools/write-tools.ts:166-300` and `:620-632`
//! over `tasks` of `tools/handles-adapter.ts:410-539`, and `vault_add_tag` and `vault_remove_tag`
//! on a task (`write-tools.ts:634-681` over `handles-adapter.ts:540-557`).
//!
//! The registry has validated the arguments and the write gate has approved the call. Every
//! write is one call of [`TasksService`], the owner the app's `tasks_*` commands use, so its
//! activity rows, outbox rows and note effects land as theirs do, and the app hears the events
//! it lists ([`TaskWriteEvents`]). A write the service refuses answers `INTERNAL` with its
//! error, or the handle's fallback text, as `assertSuccess` does.

use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::api::task_store::NewDesktopTask;
use memry_core::domain::tags::fold;
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Value, json};

use super::{arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::session::OpenVault;
use crate::tasks::contract::{TaskMutation, TaskUpdateInput};
use crate::tasks::service::{TaskEvent, TaskWritten, TasksService};
use crate::tasks::write_contract::{
    ConvertToSubtaskInput, TaskAck, TaskCompleteInput, TaskMoveInput, TaskReorderInput,
    TaskSubtasks,
};

/// In Electron's tool list order.
pub const TOOLS: [&str; 12] = [
    "vault_create_task",
    "vault_delete_task",
    "vault_complete_task",
    "vault_uncomplete_task",
    "vault_archive_task",
    "vault_unarchive_task",
    "vault_move_task",
    "vault_reorder_tasks",
    "vault_duplicate_task",
    "vault_convert_task_to_subtask",
    "vault_convert_subtask_to_task",
    "vault_update_task",
];

/// What the app hears of a landed task write: the events the service listed, which the app's
/// `tasks_*` commands announce (and track) after the same call.
pub trait TaskWriteEvents: Send + Sync {
    fn task_written(&self, events: &[TaskEvent]);
}

pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    events: &dyn TaskWriteEvents,
) -> Result<Value, ToolError> {
    let service = TasksService::open(open, identity).map_err(internal)?;
    let tasks = Tasks {
        service: &service,
        events,
    };
    let id = arg(args, "id").unwrap_or_default();
    match tool {
        "vault_create_task" => {
            let written = service
                .create_unchecked(new_task(&service, args)?)
                .map_err(internal)?;
            events.task_written(&written.events);
            // `!result.success || !result.task`: the domain's refusal text is not passed on.
            let created = (written.mutation.success)
                .then_some(written.mutation.task)
                .flatten()
                .ok_or_else(|| internal("Failed to create task"))?;
            Ok(tasks.stored(&created.task.id))
        }
        "vault_delete_task" => {
            tasks.ack(
                service.delete(id, TaskSubtasks::Delete),
                "Failed to delete task",
            )?;
            Ok(json!({ "id": id }))
        }
        "vault_complete_task" => {
            tasks.complete(id, string(args, "completed_at"))?;
            Ok(tasks.stored(id))
        }
        "vault_uncomplete_task" => {
            tasks.task(service.uncomplete(id), "Failed to reopen task")?;
            Ok(tasks.stored(id))
        }
        "vault_archive_task" | "vault_unarchive_task" => {
            let archived = tool == "vault_archive_task";
            let fallback = if archived {
                "Failed to archive task"
            } else {
                "Failed to unarchive task"
            };
            tasks.ack(service.set_archived(id, archived), fallback)?;
            Ok(tasks.stored(id))
        }
        "vault_move_task" => {
            let task_id = arg(args, "task_id").unwrap_or_default();
            let input = TaskMoveInput {
                task_id: task_id.to_owned(),
                target_project_id: string(args, "target_project_id"),
                target_status_id: present(args, "target_status_id"),
                target_parent_id: present(args, "target_parent_id"),
                position: args["position"].as_i64().unwrap_or_default(),
            };
            tasks.task(service.move_task(input), "Failed to move task")?;
            Ok(tasks.stored(task_id))
        }
        "vault_reorder_tasks" => {
            let input = TaskReorderInput {
                task_ids: strings(args, "task_ids").unwrap_or_default(),
                positions: integers(args, "positions"),
            };
            let ids = input.task_ids.clone();
            tasks.ack(service.reorder(input), "Failed to reorder tasks")?;
            let stored: Vec<Value> = ids.iter().map(|id| tasks.stored(id)).collect();
            Ok(json!({ "ids": ids, "tasks": stored }))
        }
        "vault_duplicate_task" => {
            let copy = tasks.task(service.duplicate(id), "Failed to duplicate task")?;
            Ok(tasks.stored(copy.task.as_ref().map_or(id, |copy| &copy.task.id)))
        }
        "vault_convert_task_to_subtask" => {
            let task_id = arg(args, "task_id").unwrap_or_default();
            let input = ConvertToSubtaskInput {
                task_id: task_id.to_owned(),
                parent_id: arg(args, "parent_id").unwrap_or_default().to_owned(),
            };
            let converted = service.convert_to_subtask(input);
            tasks.task(converted, "Failed to convert task to subtask")?;
            Ok(tasks.stored(task_id))
        }
        "vault_convert_subtask_to_task" => {
            let converted = service.convert_to_task(id);
            tasks.task(converted, "Failed to convert subtask to task")?;
            Ok(tasks.stored(id))
        }
        "vault_update_task" => {
            tasks.update(id, args)?;
            Ok(tasks.stored(id))
        }
        "vault_add_tag" | "vault_remove_tag" => {
            let tag = arg(args, "tag").unwrap_or_default();
            tasks.tag(id, tag, tool == "vault_add_tag")?;
            Ok(tasks.stored(id))
        }
        _ => Err(internal(format!("{tool} is not a task write"))),
    }
}

/// `tasks.create`'s `createTask` input (`handles-adapter.ts:410-439`): the Inbox project when
/// the call names none, and the `due`/`notes` aliases behind `due_date`/`description`.
fn new_task(service: &TasksService, args: &Value) -> Result<NewDesktopTask, ToolError> {
    let project_id = match string(args, "project_id") {
        Some(id) => id,
        None => service
            .inbox_project_id()
            .map_err(internal)?
            .ok_or_else(|| internal("No project available for task creation"))?,
    };
    Ok(NewDesktopTask {
        title: arg(args, "title").unwrap_or_default().to_owned(),
        project_id,
        status_id: string(args, "status_id"),
        parent_id: string(args, "parent_id"),
        priority: args["priority"].as_i64().unwrap_or_default(),
        description: string(args, "description").or_else(|| string(args, "notes")),
        due_date: string(args, "due_date").or_else(|| string(args, "due")),
        due_time: string(args, "due_time"),
        duration_minutes: None,
        start_date: string(args, "start_date"),
        repeat_config: given(args, "repeat_config").cloned(),
        repeat_from: string(args, "repeat_from"),
        tags: strings(args, "tags").unwrap_or_default(),
        linked_note_ids: strings(args, "linked_note_ids").unwrap_or_default(),
        linked_canvas_ids: Vec::new(),
        source_note_id: string(args, "source_note_id"),
        position: args["position"].as_i64(),
        fields: None,
    })
}

/// One vault's task owner and who hears its writes.
struct Tasks<'a> {
    service: &'a TasksService,
    events: &'a dyn TaskWriteEvents,
}

impl Tasks<'_> {
    /// A write answering a task: told when it landed, refused with its error or `fallback`.
    fn task(
        &self,
        written: Result<TaskWritten<TaskMutation>, StorageError>,
        fallback: &str,
    ) -> Result<TaskMutation, ToolError> {
        let written = written.map_err(internal)?;
        self.events.task_written(&written.events);
        let mutation = written.mutation;
        if !mutation.success {
            return Err(refused(mutation.error, fallback));
        }
        Ok(mutation)
    }

    /// A write answering `{ success, error? }`, told and refused as [`Self::task`].
    fn ack(
        &self,
        written: Result<TaskWritten<TaskAck>, StorageError>,
        fallback: &str,
    ) -> Result<(), ToolError> {
        let written = written.map_err(internal)?;
        self.events.task_written(&written.events);
        if !written.mutation.success {
            return Err(refused(written.mutation.error, fallback));
        }
        Ok(())
    }

    fn complete(&self, id: &str, completed_at: Option<String>) -> Result<(), ToolError> {
        let input = TaskCompleteInput {
            id: id.to_owned(),
            completed_at,
            record_only: None,
        };
        let written = self.service.complete(input).map_err(internal)?;
        self.events.task_written(&written.events);
        if !written.mutation.success {
            return Err(refused(written.mutation.error, "Failed to complete task"));
        }
        Ok(())
    }

    /// `tasks.update` (`handles-adapter.ts:440-480`): `status` `completed` or `open` completes or
    /// reopens the task and leaves every other field alone; otherwise the patch, where
    /// `status_id ?? status` and `project_id` never clear, and `due_date`/`description` win over
    /// their aliases when the call carries them, `null` included.
    fn update(&self, id: &str, args: &Value) -> Result<(), ToolError> {
        match arg(args, "status") {
            Some("completed") => return self.complete(id, None),
            Some("open") => {
                let reopened = self.service.uncomplete(id);
                return self.task(reopened, "Failed to reopen task").map(drop);
            }
            _ => {}
        }
        let aliased = |key: &str, alias: &str| {
            if args.get(key).is_some() {
                present(args, key)
            } else {
                present(args, alias)
            }
        };
        let input = TaskUpdateInput {
            id: id.to_owned(),
            title: string(args, "title"),
            description: aliased("description", "notes"),
            priority: args["priority"].as_i64(),
            project_id: string(args, "project_id"),
            status_id: string(args, "status_id")
                .or_else(|| string(args, "status"))
                .map(Some),
            parent_id: present(args, "parent_id"),
            due_date: aliased("due_date", "due"),
            due_time: present(args, "due_time"),
            start_date: present(args, "start_date"),
            repeat_config: args
                .get("repeat_config")
                .map(|config| Some(config.clone()).filter(|config| !config.is_null())),
            repeat_from: present(args, "repeat_from"),
            tags: strings(args, "tags"),
            linked_note_ids: strings(args, "linked_note_ids"),
            ..TaskUpdateInput::default()
        };
        self.task(self.service.update(input), "Failed to update task")
            .map(drop)
    }

    /// `tasks.addTag` and `tasks.removeTag` (`handles-adapter.ts:540-557`) for `vault_add_tag`
    /// and `vault_remove_tag` on a task: the tag appended unless the task holds that exact
    /// spelling, or every tag that folds to it removed, written as the task's whole tag list.
    fn tag(&self, id: &str, tag: &str, add: bool) -> Result<(), ToolError> {
        let task = self.service.get(id).map_err(internal)?;
        let task = task.ok_or_else(|| internal(format!("Task not found: {id}")))?;
        let mut tags = task.task.tags;
        if !add {
            let folded = fold(tag);
            tags.retain(|existing| fold(existing) != folded);
        } else if !tags.iter().any(|existing| existing == tag) {
            tags.push(tag.to_owned());
        }
        let input = TaskUpdateInput {
            id: id.to_owned(),
            tags: Some(tags),
            ..TaskUpdateInput::default()
        };
        let fallback = match add {
            true => "Failed to add task tag",
            false => "Failed to remove task tag",
        };
        self.task(self.service.update(input), fallback).map(drop)
    }

    /// `storedTask`: the task as `vault_get_task` reads it after the write, `{ id }` when it is
    /// gone, and a warning instead of an error when the read fails (the write has landed).
    fn stored(&self, id: &str) -> Value {
        match self.service.get(id) {
            Ok(Some(task)) => serde_json::to_value(task).unwrap_or_else(|_| json!({ "id": id })),
            Ok(None) => json!({ "id": id }),
            Err(error) => json!({
                "id": id,
                "warnings": [format!(
                    "The write landed, but reading it back failed ({error}). \
                     Read the record to see what was stored."
                )],
            }),
        }
    }
}

fn refused(error: Option<String>, fallback: &str) -> ToolError {
    ToolError::new(
        ToolErrorCode::Internal,
        error.unwrap_or_else(|| fallback.to_owned()),
    )
}

/// `args[key]` unless absent or `null`, as JavaScript's `??` reads it.
fn given<'a>(args: &'a Value, key: &str) -> Option<&'a Value> {
    args.get(key).filter(|value| !value.is_null())
}

fn string(args: &Value, key: &str) -> Option<String> {
    given(args, key).and_then(Value::as_str).map(str::to_owned)
}

/// A key the call carries: `Some(None)` for `null`, `None` when absent.
fn present(args: &Value, key: &str) -> Option<Option<String>> {
    args.get(key).map(|value| value.as_str().map(str::to_owned))
}

fn strings(args: &Value, key: &str) -> Option<Vec<String>> {
    let entries = given(args, key)?.as_array()?;
    Some(
        entries
            .iter()
            .filter_map(Value::as_str)
            .map(str::to_owned)
            .collect(),
    )
}

fn integers(args: &Value, key: &str) -> Vec<i64> {
    args[key]
        .as_array()
        .map(|entries| entries.iter().filter_map(Value::as_i64).collect())
        .unwrap_or_default()
}
