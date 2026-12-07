//! The task builders of `preview/build-change-preview.ts:249-426`: `createTask`, `updateTask`,
//! `taskStateBuilder`, `moveTask`, `convertToSubtask`, `convertToTask`, `duplicateTask`,
//! `deleteTask`, `reorderBuilder('task', 'task_ids')` and `tagBuilder` on a task (`:709`). Each
//! reads the task through [`TasksService::get`], the read its write lands on, as a camelCase
//! record (`asRecord`): a task that is gone reads as no fields and is named by its id.

use memry_core::api::errors::StorageError;
use memry_core::domain::tags::fold;
use serde_json::{Value, json};

use super::format::{display_value, excerpt, field, optional_field};
use super::{
    ChangePreview, ChangePreviewField, ChangePreviewIntent as Intent, ChangePreviewItem,
    ChangePreviewItemType, PreviewKind, loss_preview, preview, text,
};
use crate::tasks::service::TasksService;

/// The task writes this module previews.
pub(super) const TOOLS: [&str; 12] = [
    "vault_create_task",
    "vault_update_task",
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
];

/// The preview of the task write `tool` called with `args`.
pub(super) fn task_preview(
    tasks: &TasksService,
    tool: &str,
    args: &Value,
) -> Result<ChangePreview, StorageError> {
    let read = |key: &str| -> Result<(String, Value), StorageError> {
        let id = text(args, key);
        let task = tasks.get(&id)?.map(|item| item.task);
        let record = task.and_then(|task| serde_json::to_value(task).ok());
        Ok((id, record.unwrap_or(Value::Null)))
    };
    Ok(match tool {
        "vault_create_task" => create(args),
        "vault_update_task" => update(args, read("id")?),
        "vault_delete_task" => delete(read("id")?),
        "vault_complete_task" => state(args, read("id")?, "completed_at", true),
        "vault_uncomplete_task" => state(args, read("id")?, "completed_at", false),
        "vault_archive_task" => state(args, read("id")?, "archived_at", true),
        "vault_unarchive_task" => state(args, read("id")?, "archived_at", false),
        "vault_move_task" => move_task(args, read("task_id")?),
        "vault_reorder_tasks" => reorder(args),
        "vault_duplicate_task" => duplicate(read("id")?),
        "vault_convert_task_to_subtask" => {
            let (id, task) = read("task_id")?;
            let row = field("parent", task.get("parentId"), args.get("parent_id"));
            fields(task_item(&id, &task, false), Intent::Move, [row])
        }
        "vault_convert_subtask_to_task" => {
            let (id, task) = read("id")?;
            let row = field("parent", task.get("parentId"), None);
            fields(task_item(&id, &task, false), Intent::Move, [row])
        }
        "vault_add_tag" | "vault_remove_tag" => tag(args, read("id")?, tool == "vault_add_tag"),
        _ => unreachable!("{tool} is not a task write"),
    })
}

/// `tagBuilder` on a task (`build-change-preview.ts:709`): the tags row, the task's list against
/// it with the tag added, or every spelling that folds to it removed, as the write removes them
/// (Electron's card removes the exact spelling only).
fn tag(args: &Value, (id, task): (String, Value), add: bool) -> ChangePreview {
    let before: Vec<&str> = task
        .get("tags")
        .and_then(Value::as_array)
        .map(|tags| tags.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default();
    let tag = text(args, "tag");
    let after: Vec<&str> = match add {
        true => before.iter().copied().chain([tag.as_str()]).collect(),
        false => before
            .iter()
            .copied()
            .filter(|entry| fold(entry) != fold(&tag))
            .collect(),
    };
    let row = field("tags", Some(&json!(before)), Some(&json!(after)));
    fields(task_item(&id, &task, false), Intent::Update, [row])
}

/// `taskTitle`: the title, or `fallback` when it has none.
fn title(task: &Value, fallback: &str) -> String {
    match task.get("title").and_then(Value::as_str) {
        Some(title) if !title.is_empty() => title.to_owned(),
        _ => fallback.to_owned(),
    }
}

/// The stored task; `in_project` names its project as the context, as most builders do.
fn task_item(id: &str, task: &Value, in_project: bool) -> ChangePreviewItem {
    ChangePreviewItem {
        item_type: ChangePreviewItemType::Task,
        id: Some(id.to_owned()),
        title: title(task, id),
        context: in_project
            .then(|| task.get("projectId").and_then(display_value))
            .flatten(),
    }
}

/// `make({ kind: 'fields', ... })` with the rows that move.
fn fields<const N: usize>(
    item: ChangePreviewItem,
    intent: Intent,
    rows: [Option<ChangePreviewField>; N],
) -> ChangePreview {
    ChangePreview {
        fields: rows.into_iter().flatten().collect(),
        ..preview(PreviewKind::Fields, item, intent)
    }
}

/// `a ?? b`: `a` unless absent or `null`, else `b` as the call carries it.
fn either<'a>(args: &'a Value, key: &str, alias: &str) -> Option<&'a Value> {
    args.get(key)
        .filter(|value| !value.is_null())
        .or_else(|| args.get(alias))
}

fn create(args: &Value) -> ChangePreview {
    let item = ChangePreviewItem {
        item_type: ChangePreviewItemType::Task,
        id: None,
        title: text(args, "title"),
        context: None,
    };
    let new = |key: &str, after: Option<&Value>| optional_field(key, None, after);
    fields(
        item,
        Intent::Create,
        [
            new("project", args.get("project_id")),
            new("status", args.get("status_id")),
            new("parent", args.get("parent_id")),
            new("due_date", either(args, "due_date", "due")),
            new("due_time", args.get("due_time")),
            new("start_date", args.get("start_date")),
            new("priority", args.get("priority")),
            new("tags", args.get("tags")),
            new("description", either(args, "description", "notes")),
        ],
    )
}

fn update(args: &Value, (id, task): (String, Value)) -> ChangePreview {
    let row = |key: &str, column: &str, after: Option<&Value>| {
        optional_field(key, task.get(column), after)
    };
    fields(
        task_item(&id, &task, true),
        Intent::Update,
        [
            row("title", "title", args.get("title")),
            row("status", "statusId", either(args, "status_id", "status")),
            row("project", "projectId", args.get("project_id")),
            row("parent", "parentId", args.get("parent_id")),
            row("due_date", "dueDate", either(args, "due_date", "due")),
            row("due_time", "dueTime", args.get("due_time")),
            row("start_date", "startDate", args.get("start_date")),
            row("priority", "priority", args.get("priority")),
            row(
                "description",
                "description",
                either(args, "description", "notes"),
            ),
            row("tags", "tags", args.get("tags")),
            row("repeat_from", "repeatFrom", args.get("repeat_from")),
        ],
    )
}

/// `taskStateBuilder`: one state column; a set one reads the call's `completed_at`, or `now`.
fn state(args: &Value, (id, task): (String, Value), key: &str, set: bool) -> ChangePreview {
    let column = if key == "completed_at" {
        "completedAt"
    } else {
        "archivedAt"
    };
    let after = set.then(|| {
        let at = args.get("completed_at").and_then(display_value);
        Value::String(at.unwrap_or_else(|| "now".to_owned()))
    });
    let row = field(key, task.get(column), after.as_ref());
    fields(task_item(&id, &task, true), Intent::Update, [row])
}

fn move_task(args: &Value, (id, task): (String, Value)) -> ChangePreview {
    let row = |key: &str, column: &str, after: &str| {
        optional_field(key, task.get(column), args.get(after))
    };
    fields(
        task_item(&id, &task, true),
        Intent::Move,
        [
            row("project", "projectId", "target_project_id"),
            row("status", "statusId", "target_status_id"),
            row("parent", "parentId", "target_parent_id"),
            row("position", "position", "position"),
        ],
    )
}

/// `reorderBuilder`: the count as the title and the new order, never a read per row.
fn reorder(args: &Value) -> ChangePreview {
    let ids = args.get("task_ids").filter(|ids| ids.is_array());
    let count = ids.and_then(Value::as_array).map_or(0, Vec::len);
    let item = ChangePreviewItem {
        item_type: ChangePreviewItemType::Task,
        id: None,
        title: count.to_string(),
        context: None,
    };
    let empty = Value::Array(Vec::new());
    let row = field("order", None, Some(ids.unwrap_or(&empty)));
    fields(item, Intent::Reorder, [row])
}

fn duplicate((id, task): (String, Value)) -> ChangePreview {
    let item = task_item(&id, &task, true);
    let row = field(
        "duplicate_of",
        None,
        Some(&Value::String(item.title.clone())),
    );
    fields(item, Intent::Create, [row])
}

/// `deleteTask`: its description's start and its due date go with it.
fn delete((id, task): (String, Value)) -> ChangePreview {
    let mut loss = Vec::new();
    let description = task.get("description").and_then(display_value);
    if let Some(body) = description.as_deref().and_then(excerpt) {
        loss.push(format!("excerpt:{body}"));
    }
    if let Some(due) = task.get("dueDate").and_then(display_value) {
        loss.push(format!("due:{due}"));
    }
    loss_preview(task_item(&id, &task, true), loss)
}
