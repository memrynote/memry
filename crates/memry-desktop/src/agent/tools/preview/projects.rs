//! The project and status builders of `preview/build-change-preview.ts:415-536`:
//! `createProject`, `updateProject`, `archiveProject`, `deleteProject`, `createStatus`,
//! `updateStatus`, `deleteStatus` and `reorderBuilder` for both lists. A project is read through
//! [`TasksService::project`], the read its write lands on, as a camelCase record (`asRecord`): a
//! project that is gone reads as no fields and is named by its id. The status builders read
//! nothing, as Electron's do.

use memry_core::api::errors::StorageError;
use serde_json::Value;

use super::format::{display_value, field, optional_field};
use super::{
    ChangePreview, ChangePreviewField, ChangePreviewIntent as Intent, ChangePreviewItem,
    ChangePreviewItemType as Type, PreviewKind, loss_preview, preview, text,
};
use crate::session::OpenVault;
use crate::tasks::service::TasksService;

/// The project and status writes this module previews.
pub(super) const TOOLS: [&str; 9] = [
    "vault_create_project",
    "vault_update_project",
    "vault_delete_project",
    "vault_archive_project",
    "vault_reorder_projects",
    "vault_create_status",
    "vault_update_status",
    "vault_delete_status",
    "vault_reorder_statuses",
];

/// The preview of the project or status write `tool` called with `args`.
pub(super) fn project_preview(
    tasks: &TasksService,
    open: &OpenVault,
    tool: &str,
    args: &Value,
) -> Result<ChangePreview, StorageError> {
    let read = || -> Result<(String, Value), StorageError> {
        let id = text(args, "id");
        let project = tasks.project(&id)?;
        let record = project.and_then(|project| serde_json::to_value(project).ok());
        Ok((id, record.unwrap_or(Value::Null)))
    };
    let new = |key: &str| optional_field(key, None, args.get(key));
    Ok(match tool {
        "vault_create_project" => fields(
            item(Type::Project, None, text(args, "name"), None),
            Intent::Create,
            [new("description"), new("color"), new("icon")],
        ),
        "vault_update_project" => {
            let (id, project) = read()?;
            let row = |key: &str| optional_field(key, project.get(key), args.get(key));
            fields(
                project_item(id, &project),
                Intent::Update,
                [row("name"), row("description"), row("color"), row("icon")],
            )
        }
        "vault_archive_project" => {
            let (id, project) = read()?;
            let now = Value::String("now".to_owned());
            let row = field("archived_at", project.get("archivedAt"), Some(&now));
            fields(project_item(id, &project), Intent::Update, [row])
        }
        "vault_delete_project" => delete_project(tasks, open, text(args, "id"))?,
        "vault_reorder_projects" => reorder(args, Type::Project, "project_ids"),
        "vault_create_status" => {
            let context = args.get("project_id").and_then(display_value);
            fields(
                item(Type::Status, None, text(args, "name"), context),
                Intent::Create,
                [new("color"), new("is_done")],
            )
        }
        "vault_update_status" => {
            let id = text(args, "id");
            let title = args.get("name").and_then(display_value);
            fields(
                item(Type::Status, Some(id.clone()), title.unwrap_or(id), None),
                Intent::Update,
                [
                    new("name"),
                    new("color"),
                    new("position"),
                    new("is_default"),
                    new("is_done"),
                ],
            )
        }
        "vault_delete_status" => {
            let id = text(args, "id");
            loss_preview(item(Type::Status, Some(id.clone()), id, None), Vec::new())
        }
        "vault_reorder_statuses" => reorder(args, Type::Status, "status_ids"),
        _ => unreachable!("{tool} is not a project or status write"),
    })
}

fn item(
    item_type: Type,
    id: Option<String>,
    title: String,
    context: Option<String>,
) -> ChangePreviewItem {
    ChangePreviewItem {
        item_type,
        id,
        title,
        context,
    }
}

/// The stored project, titled by its name or, when it has none, its id.
fn project_item(id: String, project: &Value) -> ChangePreviewItem {
    let title = project.get("name").and_then(display_value);
    item(Type::Project, Some(id.clone()), title.unwrap_or(id), None)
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

/// `reorderBuilder`: the count as the title and the new order, never a read per row.
fn reorder(args: &Value, item_type: Type, key: &str) -> ChangePreview {
    let ids = args.get(key).filter(|ids| ids.is_array());
    let count = ids.and_then(Value::as_array).map_or(0, Vec::len);
    let empty = Value::Array(Vec::new());
    let row = field("order", None, Some(ids.unwrap_or(&empty)));
    fields(
        item(item_type, None, count.to_string(), None),
        Intent::Reorder,
        [row],
    )
}

/// `deleteProject`: the tasks and the linked notes, files and events it takes, counted as
/// `vault_list_projects` counts them. A project that list does not hold (gone or archived) is
/// named by its id and lists no loss, as Electron's does.
fn delete_project(
    tasks: &TasksService,
    open: &OpenVault,
    id: String,
) -> Result<ChangePreview, StorageError> {
    let listed = tasks.projects()?.projects;
    let Some(stats) = listed.into_iter().find(|stats| stats.project.id == id) else {
        return Ok(loss_preview(
            item(Type::Project, Some(id.clone()), id, None),
            Vec::new(),
        ));
    };
    let counts = tasks.project_contents(&id, &open.vault, &open.path)?.counts;
    let loss = [
        ("tasks", stats.task_count),
        ("notes", counts.notes),
        ("files", counts.files),
        ("events", counts.events),
    ]
    .into_iter()
    .filter(|(_, count)| *count > 0)
    .map(|(what, count)| format!("{what}:{count}"))
    .collect();
    let title = stats.project.name;
    Ok(loss_preview(
        item(Type::Project, Some(id), title, None),
        loss,
    ))
}
