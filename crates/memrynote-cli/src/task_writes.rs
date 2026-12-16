//! `tasks archive|unarchive|move|reorder|bulk-done|bulk-complete|bulk-archive|bulk-move|bulk-delete`
//! (`runTasks`, `apps/cli/src/cli-commands-work.ts:128-219`): each through the app's task owner
//! (`memry_desktop::tasks::TasksService`) on the headless writer, and `undo-done` (#7712, no
//! TypeScript counterpart) through the core's task store, with the notes the write
//! reaches carried into their files as for the other task writes ([`tasks::held`],
//! [`tasks::follow`], [`tasks::carry`]).

use std::io::Write;

use memry_desktop::session::HeadlessWriter;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::tasks::write_contract::{
    BulkIdsInput, BulkMoveInput, TaskMoveInput, TaskReorderInput, TaskSubtasks,
};
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::{Flags, ParsedCli};
use crate::tasks::{self, APP_NOTICE, landed, nullable, record};
use crate::values::{parse_number, parse_position_flags, require_first};
use crate::{CliError, CliIo, CliResult};

/// The subcommands this module writes.
pub(crate) const WRITES: [&str; 10] = [
    "archive",
    "unarchive",
    "move",
    "reorder",
    "bulk-done",
    "bulk-complete",
    "bulk-archive",
    "bulk-move",
    "bulk-delete",
    "undo-done",
];

pub(crate) fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    let flags = &parsed.flags;
    // `runTasks` reads its arguments before the service runs.
    let ids: Vec<String> = match subcommand {
        "archive" | "unarchive" | "move" | "undo-done" => {
            vec![require_first(&parsed.positionals, "task id")?.to_owned()]
        }
        _ => parsed.positionals.clone(),
    };
    let project = flags.get("project").filter(|project| !project.is_empty());
    if subcommand == "bulk-move" && project.is_none() {
        return Err("Pass --project to bulk-move tasks".into());
    }
    if subcommand == "bulk-delete" && !flags.has("yes") {
        return Err("Pass --yes to delete tasks".into());
    }
    let positions = match subcommand {
        "reorder" => positions(&ids, flags)?,
        "move" if flags.has("position") => vec![position(flags.get("position"))?],
        _ => Vec::new(),
    };
    let next = match subcommand {
        "undo-done" => given(flags, "next")?,
        _ => None,
    };
    let tasks = TasksService::open_for(&writer.open, &writer.local_device);
    let reaches: Vec<String> = ids.iter().cloned().chain(next.clone()).collect();
    let vouched = tasks::held(writer, &tasks, subcommand, &reaches, parsed)?;
    let reached = tasks::follow(&writer.open);
    let value = match subcommand {
        "archive" | "unarchive" => {
            let id = &ids[0];
            let archived = tasks
                .set_archived(id, subcommand == "archive")
                .map_err(storage_error)?;
            match tasks.get(id).map_err(storage_error)? {
                Some(item) if archived.mutation.success => record(&item.task),
                _ => return Err(format!("Task not found: {id}").into()),
            }
        }
        "move" => move_task(&tasks, &ids[0], positions.first().copied(), flags)?,
        "undo-done" => undo_done(writer, &tasks, &ids[0], next, given(flags, "status")?)?,
        "reorder" => {
            let input = TaskReorderInput {
                task_ids: ids,
                positions,
            };
            tasks.reorder(input).map_err(storage_error)?;
            json!({ "success": true })
        }
        _ => json!({ "count": bulk(&tasks, subcommand, &ids, project, flags)? }),
    };
    tasks::carry(writer, &reached, &vouched, io);
    // Straight to the process's stderr, as `warn_config` warns: stdout keeps the TypeScript's.
    let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `undo-done <id> [--next <id>] [--status <id>]`: undoes `tasks done` (#7712). `--next` is the
/// `nextOccurrence.id` that `tasks done` printed for a repeating task; `--status` the status the
/// task had before, else the project's default open status. Answers the reopened task.
fn undo_done(
    writer: &HeadlessWriter,
    tasks: &TasksService,
    id: &str,
    next: Option<String>,
    status: Option<String>,
) -> Result<Value, CliError> {
    let store = writer.open.vault.task_store_for(&writer.local_device);
    let undone = store
        .undo_complete(id.to_owned(), next, status)
        .map_err(storage_error)?;
    match (undone, tasks.get(id).map_err(storage_error)?) {
        (Some(_), Some(item)) => Ok(record(&item.task)),
        _ => Err(format!("Task not found: {id}").into()),
    }
}

/// A flag that names an id: absent, or a non-empty value.
fn given(flags: &Flags, key: &str) -> Result<Option<String>, CliError> {
    match (flags.has(key), flags.get(key)) {
        (false, _) => Ok(None),
        (true, Some(value)) if !value.is_empty() => Ok(Some(value.to_owned())),
        _ => Err(format!("Pass a task id to --{key}").into()),
    }
}

/// `move`: the project, status, parent and position given; without `--position`, one past the
/// largest of the target project's tasks (`nextTaskPosition`). The app's move decides the rest:
/// a project change takes the equivalent status, a done status completes the task.
fn move_task(
    tasks: &TasksService,
    id: &str,
    position: Option<i64>,
    flags: &Flags,
) -> Result<Value, CliError> {
    let Some(existing) = tasks.get(id).map_err(storage_error)? else {
        return Err(format!("Task not found: {id}").into());
    };
    let project = flags.get("project").map(str::to_owned);
    let position = match position {
        Some(position) => position,
        None => {
            let target = project.as_deref().unwrap_or(&existing.task.project_id);
            let all = tasks::every(tasks, true, true)?;
            let held = all.iter().filter(|task| task.project_id == target);
            held.map(|task| task.position).max().unwrap_or(-1) + 1
        }
    };
    let input = TaskMoveInput {
        task_id: id.to_owned(),
        target_project_id: project,
        target_status_id: nullable(flags, "status"),
        target_parent_id: nullable(flags, "parent"),
        position,
    };
    let moved = tasks.move_task(input).map_err(storage_error)?.mutation;
    landed(id, moved.task.map(|item| item.task), moved.error)
}

/// A bulk write over the ids a vault holds, and how many distinct ids that was
/// (`existingTaskIds`), counted before the write as the TypeScript counted them.
fn bulk(
    tasks: &TasksService,
    subcommand: &str,
    ids: &[String],
    project: Option<&str>,
    flags: &Flags,
) -> Result<usize, CliError> {
    let mut held: Vec<String> = Vec::new();
    for id in ids {
        if !held.contains(id) && tasks.get(id).map_err(storage_error)?.is_some() {
            held.push(id.clone());
        }
    }
    let count = held.len();
    if count == 0 {
        return Ok(0);
    }
    let input = BulkIdsInput { ids: held };
    match subcommand {
        "bulk-archive" => {
            tasks.bulk_archive(input).map_err(storage_error)?;
        }
        "bulk-move" => {
            let input = BulkMoveInput {
                ids: input.ids,
                project_id: project.unwrap_or_default().to_owned(),
            };
            let moved = tasks.bulk_move(input).map_err(storage_error)?.mutation;
            if !moved.success {
                return Err("Project not found".into());
            }
        }
        // The app's bulk delete takes the subtasks; keeping them is its one-task delete, in turn.
        "bulk-delete" if flags.has("keep-subtasks") => {
            for id in &input.ids {
                tasks
                    .delete(id, TaskSubtasks::Promote)
                    .map_err(storage_error)?;
            }
        }
        "bulk-delete" => {
            tasks.bulk_delete(input).map_err(storage_error)?;
        }
        _ => {
            tasks.bulk_complete(input).map_err(storage_error)?;
        }
    }
    Ok(count)
}

/// `parsePositionFlags`, one per id (`Task ids and positions must match`), each a whole number.
fn positions(ids: &[String], flags: &Flags) -> Result<Vec<i64>, CliError> {
    let numbers = parse_position_flags(flags)?;
    if numbers.len() != ids.len() {
        return Err("Task ids and positions must match".into());
    }
    flags
        .list("position")
        .iter()
        .map(|text| position(Some(text)))
        .collect()
}

/// A position the app can hold: a whole number. The TypeScript stored `1.5` as written.
fn position(text: Option<&str>) -> Result<i64, CliError> {
    let number = parse_number(text, 0.0)?;
    // `Number.MAX_SAFE_INTEGER`: past it a double holds no exact whole number.
    if number.fract() == 0.0 && number.abs() <= 9_007_199_254_740_991.0 {
        return Ok(number as i64);
    }
    Err(format!(
        "Position must be a whole number: {}",
        text.unwrap_or_default()
    )
    .into())
}

#[cfg(test)]
mod tests {
    /// Every write of this module runs on the headless writer, so the notes it reaches follow.
    #[test]
    fn writes_open_the_writer() {
        for line in [
            "tasks archive x",
            "tasks unarchive x",
            "tasks move x",
            "tasks reorder",
            "tasks bulk-done",
            "tasks bulk-complete",
            "tasks bulk-archive",
            "tasks bulk-move",
            "tasks bulk-delete",
            "tasks undo-done x",
        ] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Writer(_))),
                "{line}"
            );
        }
    }
}
