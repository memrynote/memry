//! `projects` (`runProjects`, `apps/cli/src/cli-commands-work.ts:241-353`; the service is
//! `tasks.projects` of `packages/app-core/src/tasks.ts:575-713`) and the `pin` and `unpin` of
//! `runProjectLinks` (`apps/cli/src/commands/project-links.ts:98-108`), on the app's project
//! owner, [`TasksService`]. `update` and `delete` run on the headless writer, because a rename
//! or a delete reaches each linked markdown note's `project` property through the app's note
//! writer ([`memry_desktop::tasks::project_notes`]); the rest run on the domain open. The other
//! link verbs (`link`, `contents`, ...) are [`crate::project_links`].

use memry_core::api::auth::LocalDevice;
use memry_core::api::task_store::NoteNames;
use memry_core::api::vault::Vault;
use memry_core::domain::projects::NameEdit;
use memry_desktop::session::{HeadlessDomain, HeadlessWriter};
use memry_desktop::tasks::PROJECT_NOT_FOUND;
use memry_desktop::tasks::contract::{
    StatusCreateInput, StatusReorderInput, StatusUpdateInput, StatusView,
};
use memry_desktop::tasks::project_contract::{
    ProjectCreateInput, ProjectMutation, ProjectReorderInput, ProjectSetLinkPinnedInput,
    ProjectUpdateInput, ProjectView, ProjectWithStatusesView,
};
use memry_desktop::tasks::project_notes::ProjectWrite;
use memry_desktop::tasks::service::TasksService;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_boolean_flag, parse_number, parse_position_flags, require_first};
use crate::{CliError, CliIo, CliResult, Opener, project_links};

/// The usage error of `runProjects` (`cli-commands-work.ts:349-351`); it names the subcommands
/// of `runProjectLinks` too.
const USAGE: &str = "Usage: memrynote [--vault <path>] projects list|get|create|update|archive|unarchive|delete|reorder|statuses|status-create|status-update|status-delete|status-reorder|link|unlink|links|for-item|pin|unpin|contents|set-home-note|capture-url|import-files";

/// The ported subcommands that run on the domain open.
const DOMAIN: [&str; 13] = [
    "list",
    "get",
    "create",
    "archive",
    "unarchive",
    "reorder",
    "statuses",
    "status-create",
    "status-update",
    "status-delete",
    "status-reorder",
    "pin",
    "unpin",
];

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref().unwrap_or_default() {
        "update" | "delete" => Opener::Writer(write),
        subcommand if DOMAIN.contains(&subcommand) => Opener::domain(run),
        subcommand if project_links::WRITES.contains(&subcommand) => {
            Opener::Writer(project_links::write)
        }
        subcommand if project_links::DOMAIN.contains(&subcommand) => {
            Opener::domain(project_links::run)
        }
        _ => Opener::Read(usage),
    }
}

fn usage(_: &ParsedCli, _: &mut dyn CliIo, _: &VaultContext) -> CliResult {
    Err(USAGE.into())
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let service = service(&domain.open.vault, &domain.local_device)?;
    let first = |label: &str| require_first(&parsed.positionals, label);
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "list" => Value::Array(
            service
                .all_projects()
                .map_err(storage_error)?
                .into_iter()
                .map(project)
                .collect(),
        ),
        "get" => read_back(&service, first("project id")?)?,
        "create" => {
            let input = ProjectCreateInput {
                name: first("project name")?.to_owned(),
                description: flag(parsed, "description"),
                color: flag(parsed, "color"),
                icon: flag(parsed, "icon"),
                statuses: None,
            };
            let created = service.create_project(input).map_err(storage_error)?;
            succeeded(created.mutation)?.map_or(Value::Null, |view| project(view.project))
        }
        "archive" => {
            let id = first("project id")?;
            landed(
                service.archive_project(id).map_err(storage_error)?.mutation,
                id,
            )?;
            read_back(&service, id)?
        }
        "unarchive" => {
            let id = first("project id")?;
            landed(
                service
                    .unarchive_project(id)
                    .map_err(storage_error)?
                    .mutation,
                id,
            )?;
            read_back(&service, id)?
        }
        "reorder" => {
            let positions = positions(parsed, "Project ids and positions must match")?;
            let input = ProjectReorderInput {
                project_ids: parsed.positionals.clone(),
                positions,
            };
            let reordered = service.reorder_projects(input).map_err(storage_error)?;
            succeeded(reordered.mutation)?;
            json!({ "success": true })
        }
        "statuses" => Value::Array(
            service
                .statuses(first("project id")?)
                .map_err(storage_error)?
                .into_iter()
                .map(status)
                .collect(),
        ),
        "status-create" => {
            let project_id = first("project id")?;
            let input = StatusCreateInput {
                project_id: project_id.to_owned(),
                name: parsed.positionals.get(1).cloned().unwrap_or_default(),
                color: flag(parsed, "color"),
                is_done: parse_boolean_flag(&parsed.flags, "done")?,
            };
            let created = service
                .create_status(input)
                .map_err(storage_error)?
                .mutation;
            match created.status {
                Some(created) => status(created),
                // The app's refusal of a status for a project no vault holds.
                None => return Err(format!("{PROJECT_NOT_FOUND}: {project_id}").into()),
            }
        }
        "status-update" => {
            let input = StatusUpdateInput {
                id: first("status id")?.to_owned(),
                name: flag(parsed, "name"),
                color: flag(parsed, "color"),
                position: match parsed.flags.get("position") {
                    Some(value) => Some(whole(parse_number(Some(value), 0.0)?, value)?),
                    None => None,
                },
                is_default: parse_boolean_flag(&parsed.flags, "default")?,
                is_done: parse_boolean_flag(&parsed.flags, "done")?,
            };
            // `updateStatus` answers `null` for an id no project holds.
            let updated = service
                .update_status(input)
                .map_err(storage_error)?
                .mutation;
            updated.status.map_or(Value::Null, status)
        }
        "status-delete" => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a status".into());
            }
            service
                .delete_status(first("status id")?)
                .map_err(storage_error)?;
            json!({ "success": true })
        }
        "status-reorder" => {
            let positions = positions(parsed, "Status ids and positions must match")?;
            let input = StatusReorderInput {
                status_ids: parsed.positionals.clone(),
                positions,
            };
            service.reorder_statuses(input).map_err(storage_error)?;
            json!({ "success": true })
        }
        pin @ ("pin" | "unpin") => {
            let input = ProjectSetLinkPinnedInput {
                project_id: first("project id")?.to_owned(),
                item_id: require_first(&parsed.positionals[1..], "item id")?.to_owned(),
                pinned: pin == "pin",
            };
            let pinned = service
                .set_project_link_pinned(input)
                .map_err(storage_error)?;
            succeeded(pinned.mutation)?;
            json!({ "success": true })
        }
        _ => unreachable!("projects::opener routes only DOMAIN here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `update` and `delete`: the project write, then its linked notes' files.
fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let service = service(&writer.open.vault, &writer.local_device)?;
    let finish = |written: ProjectWrite| -> Result<ProjectMutation, CliError> {
        match written.finish_waiting(&writer.notes, &writer.open) {
            (_, Some(unwritten)) => Err(unwritten_notes(&unwritten)),
            (mutation, None) => Ok(mutation),
        }
    };
    let value = match parsed.subcommand.as_deref() {
        Some("update") => {
            let id = require_first(&parsed.positionals, "project id")?;
            let input = ProjectUpdateInput {
                id: id.to_owned(),
                name: flag(parsed, "name"),
                description: flag(parsed, "description").map(Some),
                color: flag(parsed, "color"),
                icon: flag(parsed, "icon").map(Some),
                statuses: None,
            };
            let updated = service.update_project(input).map_err(storage_error)?;
            landed(finish(updated)?, id)?;
            read_back(&service, id)?
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a project".into());
            }
            let id = require_first(&parsed.positionals, "project id")?;
            succeeded(finish(service.delete_project(id).map_err(storage_error)?)?)?;
            json!({ "success": true })
        }
        _ => unreachable!("projects::opener routes only update and delete here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The failure of a rename or delete that landed while some linked notes' files did not take
/// it after every try: names those notes and what to change in each, since nothing tries them
/// again (the app's open repair follows a file, never writes one).
fn unwritten_notes(unwritten: &NoteNames) -> CliError {
    let ids = unwritten.note_ids.join(", ");
    let (done, from, fix) = match &unwritten.edit {
        NameEdit::Rename { from, to } => (
            "renamed",
            from,
            format!("change their project from \"{from}\" to \"{to}\""),
        ),
        NameEdit::Remove(name) => (
            "deleted",
            name,
            format!("remove \"{name}\" from their project"),
        ),
        NameEdit::Add(name) => ("linked", name, format!("add \"{name}\" to their project")),
    };
    CliError(format!(
        "The project was {done}, but these notes could not be written and still name \"{from}\": {ids}. Open MemryNote and {fix}."
    ))
}

/// The project owner under `device`, on a vault that holds the Inbox: the app seeds it at every
/// open (`memry_desktop::tasks::defaults`), and so did the TypeScript CLI's open, so a vault
/// the app never opened gets it here (no clock, no outbox row, as the app's seed).
pub(crate) fn service(vault: &Vault, device: &LocalDevice) -> Result<TasksService, CliError> {
    vault
        .tasks_for(device)
        .ensure_inbox()
        .map_err(storage_error)?;
    Ok(TasksService::new(vault.task_store_for(device)))
}

fn flag(parsed: &ParsedCli, key: &str) -> Option<String> {
    parsed.flags.get(key).map(str::to_owned)
}

/// The project as `get` prints it, `null` when no vault holds the id.
pub(crate) fn read_back(service: &TasksService, id: &str) -> Result<Value, CliError> {
    let found = service.project(id).map_err(storage_error)?;
    Ok(found.map_or(Value::Null, |view| project(view.project)))
}

/// A project write's envelope: the project on success; a project no vault holds is the
/// TypeScript's `Project not found: <id>`, any other refusal the app's words.
fn landed(
    mutation: ProjectMutation,
    id: &str,
) -> Result<Option<ProjectWithStatusesView>, CliError> {
    match mutation.error.as_deref() {
        Some(PROJECT_NOT_FOUND) if !mutation.success => {
            Err(format!("{PROJECT_NOT_FOUND}: {id}").into())
        }
        _ => succeeded(mutation),
    }
}

/// `succeed` of `project-links.ts`: a refusal's own words.
pub(crate) fn succeeded(
    mutation: ProjectMutation,
) -> Result<Option<ProjectWithStatusesView>, CliError> {
    if mutation.success {
        return Ok(mutation.project);
    }
    Err(mutation
        .error
        .unwrap_or_else(|| "Project link operation failed".to_owned())
        .into())
}

/// The `--position` values of a reorder, one per id. The app keeps whole positions.
fn positions(parsed: &ParsedCli, mismatch: &str) -> Result<Vec<i64>, CliError> {
    let numbers = parse_position_flags(&parsed.flags)?;
    if numbers.len() != parsed.positionals.len() {
        return Err(mismatch.into());
    }
    numbers
        .into_iter()
        .zip(parsed.flags.list("position"))
        .map(|(number, text)| whole(number, text))
        .collect()
}

/// A position the app can hold: a whole number. The TypeScript stored `1.5` as written.
fn whole(number: f64, text: &str) -> Result<i64, CliError> {
    // `Number.MAX_SAFE_INTEGER`: past it a double holds no exact whole number.
    if number.fract() == 0.0 && number.abs() <= 9_007_199_254_740_991.0 {
        return Ok(number as i64);
    }
    Err(format!("Position must be a whole number: {text}").into())
}

/// `ProjectRecord` (`toProject`, `packages/app-core/src/tasks.ts:127-140`).
fn project(view: ProjectView) -> Value {
    json!({
        "id": view.id,
        "name": view.name,
        "description": view.description,
        "color": view.color,
        "icon": view.icon,
        "position": view.position,
        "isInbox": view.is_inbox,
        "createdAt": view.created_at,
        "modifiedAt": view.modified_at,
        "archivedAt": view.archived_at,
    })
}

/// `StatusRecord` (`toStatus`, `packages/app-core/src/tasks.ts:142-153`).
fn status(view: StatusView) -> Value {
    json!({
        "id": view.id,
        "projectId": view.project_id,
        "name": view.name,
        "color": view.color,
        "position": view.position,
        "isDefault": view.is_default,
        "isDone": view.is_done,
        "createdAt": view.created_at,
    })
}

#[cfg(test)]
mod tests {
    /// Projects open the domain owners; a rename or a delete reaches the linked notes' files through the note writer.
    #[test]
    fn projects_open_by_command_line() {
        for line in [
            "projects list",
            "projects status-create p Done",
            "projects pin p i",
            "projects links p",
            "projects for-item --note n",
            "projects contents p",
            "projects set-home-note p n",
        ] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Domain(_))),
                "{line}"
            );
        }
        for line in [
            "projects update p --name N",
            "projects delete p --yes",
            "projects link p --note n",
            "projects unlink p --note n",
            "projects capture-url p u",
            "projects import-files p f",
        ] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Writer(_))),
                "{line}"
            );
        }
        assert!(matches!(
            crate::opener_of("projects nope"),
            Some(crate::Opener::Read(_))
        ));
    }
}
