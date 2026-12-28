//! The project and status writes of the agent in Electron's `WRITE_TOOL_NAMES`
//! (`tools/schemas.ts:388-428`): the handlers of `tools/write-tools.ts:304-414` over `projects`
//! and `statuses` of `tools/handles-adapter.ts:560-641`.
//!
//! The registry has validated the arguments, filled their defaults, and the write gate has
//! approved the call. Every write is one call of [`TasksService`], the owner the app's
//! `tasks_project_*` and `tasks_status_*` commands use. Project and status writes send the events
//! those commands send ([`TaskWriteEvents`]), and a rename or delete writes the project's name
//! into or out of its linked markdown notes through the notes owner, in the commands' order
//! ([`ProjectWrite::finish`]). A write the service refuses answers `INTERNAL` with its error, or
//! the handle's fallback text, as `assertSuccess` does.

use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::seams::secure_store::SecureStore;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

use super::{TaskWriteEvents, arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::tasks::contract::{
    StatusCreateInput, StatusMutation, StatusReorderInput, StatusUpdateInput,
};
use crate::tasks::project_contract::{ProjectMutation, ProjectReorderInput};
use crate::tasks::project_notes::ProjectWrite;
use crate::tasks::service::{TaskWritten, TasksService};

/// In Electron's tool list order.
pub const TOOLS: [&str; 9] = [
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

/// The owners a project or status write lands through, and who hears it.
pub struct ProjectWrites<'a> {
    pub open: &'a OpenVault,
    pub notes: &'a Arc<NotesService>,
    pub events: &'a dyn TaskWriteEvents,
}

pub fn call(
    tool: &str,
    args: &Value,
    identity: Arc<dyn SecureStore>,
    writes: &ProjectWrites<'_>,
) -> Result<Value, ToolError> {
    let service = TasksService::open(writes.open, identity).map_err(internal)?;
    let id = arg(args, "id").unwrap_or_default();
    // The project and status inputs spell their keys as the tool schemas do, `statuses` too.
    let project = |written: Result<ProjectWrite, StorageError>, fallback| {
        let mutation = written
            .map_err(internal)?
            .finish(writes.notes, writes.open, |written| {
                writes.events.task_written(&written.events);
            });
        landed(mutation, fallback)
    };
    let quiet = |written: Result<_, StorageError>, fallback| {
        project(written.map(ProjectWrite::without_notes), fallback)
    };
    let status = |written: Result<TaskWritten<StatusMutation>, StorageError>, fallback: &str| {
        let written = written.map_err(internal)?;
        if !written.mutation.success {
            return Err(refused(written.mutation.error, fallback));
        }
        writes.events.task_written(&written.events);
        Ok(written.mutation.status)
    };
    match tool {
        "vault_create_project" => {
            let created = quiet(
                service.create_project(input(args)?),
                "Failed to create project",
            )?;
            let id = created.project.map(|project| project.project.id);
            let id = id.unwrap_or_default();
            Ok(stored(service.project(&id), &id))
        }
        "vault_update_project" => {
            project(
                service.update_project(input(args)?),
                "Failed to update project",
            )?;
            Ok(stored(service.project(id), id))
        }
        "vault_delete_project" => {
            project(service.delete_project(id), "Failed to delete project")?;
            Ok(json!({ "id": id }))
        }
        "vault_archive_project" => {
            quiet(service.archive_project(id), "Failed to archive project")?;
            Ok(stored(service.project(id), id))
        }
        "vault_reorder_projects" => {
            let input = ProjectReorderInput {
                project_ids: strings(args, "project_ids"),
                positions: integers(args, "positions"),
            };
            let ids = input.project_ids.clone();
            quiet(
                service.reorder_projects(input),
                "Failed to reorder projects",
            )?;
            let projects: Vec<Value> = ids
                .iter()
                .map(|id| stored(service.project(id), id))
                .collect();
            Ok(json!({ "ids": ids, "projects": projects }))
        }
        "vault_create_status" => {
            let input = StatusCreateInput {
                project_id: arg(args, "project_id").unwrap_or_default().to_owned(),
                name: arg(args, "name").unwrap_or_default().to_owned(),
                color: arg(args, "color").map(str::to_owned),
                is_done: args["is_done"].as_bool(),
            };
            let created = status(service.create_status(input), "Failed to create status")?;
            Ok(created.map_or_else(|| json!({ "id": "" }), record))
        }
        "vault_update_status" => {
            let input = StatusUpdateInput {
                id: id.to_owned(),
                name: arg(args, "name").map(str::to_owned),
                color: arg(args, "color").map(str::to_owned),
                position: args["position"].as_i64(),
                is_default: args["is_default"].as_bool(),
                is_done: args["is_done"].as_bool(),
            };
            let updated = status(service.update_status(input), "Failed to update status")?;
            let mut reply = updated.map_or_else(|| json!({}), record);
            reply["id"] = json!(id);
            Ok(reply)
        }
        "vault_delete_status" => {
            status(service.delete_status(id), "Failed to delete status")?;
            Ok(json!({ "id": id }))
        }
        "vault_reorder_statuses" => {
            let input = StatusReorderInput {
                status_ids: strings(args, "status_ids"),
                positions: integers(args, "positions"),
            };
            let ids = input.status_ids.clone();
            status(
                service.reorder_statuses(input),
                "Failed to reorder statuses",
            )?;
            let statuses: Vec<Value> = ids
                .iter()
                .map(|id| stored(service.status(id), id))
                .collect();
            Ok(json!({ "ids": ids, "statuses": statuses }))
        }
        _ => Err(internal(format!("{tool} is not a project or status write"))),
    }
}

/// The project or status input the call's arguments spell.
fn input<T: DeserializeOwned>(args: &Value) -> Result<T, ToolError> {
    serde_json::from_value(args.clone()).map_err(internal)
}

fn landed(mutation: ProjectMutation, fallback: &str) -> Result<ProjectMutation, ToolError> {
    if !mutation.success {
        return Err(refused(mutation.error, fallback));
    }
    Ok(mutation)
}

/// `assertSuccess`: the service's error, or `fallback`. An `errors:` key is the envelope text
/// the renderer translates, which the agent cannot read, so it gets `fallback` instead.
fn refused(error: Option<String>, fallback: &str) -> ToolError {
    let error = error.filter(|error| !error.starts_with("errors:"));
    ToolError::new(
        ToolErrorCode::Internal,
        error.unwrap_or_else(|| fallback.to_owned()),
    )
}

fn record(value: impl Serialize) -> Value {
    serde_json::to_value(value).unwrap_or_else(|_| json!({}))
}

/// `afterWrite`: the record as its read tool reads it after the write, `{ id }` when it is gone,
/// and a warning instead of an error when the read fails (the write has landed).
fn stored<T: Serialize>(read: Result<Option<T>, StorageError>, id: &str) -> Value {
    match read {
        Ok(Some(found)) => serde_json::to_value(found).unwrap_or_else(|_| json!({ "id": id })),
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

fn strings(args: &Value, key: &str) -> Vec<String> {
    args[key]
        .as_array()
        .map(|ids| {
            ids.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn integers(args: &Value, key: &str) -> Vec<i64> {
    args[key]
        .as_array()
        .map(|entries| entries.iter().filter_map(Value::as_i64).collect())
        .unwrap_or_default()
}
