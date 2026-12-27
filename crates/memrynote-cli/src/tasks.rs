//! `tasks` (`runTasks`, `apps/cli/src/cli-commands-work.ts:22-226`; the service is
//! `createTasksService` of `packages/app-core/src/tasks.ts` behind `withHeaderStatusSync` of
//! `apps/cli/src/app-core/note-header-status.ts`): every command runs through the app's task
//! owner (`memry_desktop::tasks::TasksService` on the core task store) under the device
//! `device-id.pub` names. Reads open the domain ([`crate::context::open_domain`]); the
//! [`WRITES`] open the headless writer, whose notes service carries what a write did to a note
//! into its file ([`follow`]), once every note it can reach was found [`held`]. The day views
//! and the activity feed are [`crate::task_reads`], the archive, move, reorder and bulk writes
//! [`crate::task_writes`].

use std::collections::HashMap;
use std::io::Write;
use std::sync::{Arc, Mutex, PoisonError};

use memry_core::api::auth::LocalDevice;
use memry_core::domain::task_filter::locale_compare;
use memry_desktop::session::{HeadlessWriter, OpenVault};
use memry_desktop::tasks::contract::{TaskListInput, TaskUpdateInput, TaskView};
use memry_desktop::tasks::service::TasksService;
use memry_desktop::tasks::write_contract::{
    ConvertToSubtaskInput, TaskCompleteInput, TaskCreateInput, TaskSubtasks,
};
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, notes_error, storage_error};
use crate::output::print;
use crate::parse::{Flags, ParsedCli};
use crate::values::{js_number, parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener, task_reads, task_writes};

/// The usage error of `runTasks` (`cli-commands-work.ts:221-223`).
const USAGE: &str = "Usage: memrynote [--vault <path>] tasks create|list|get|update|done|reopen|archive|unarchive|move|get-subtasks|get-linked-tasks|today|upcoming|overdue|stats|tags|convert-to-subtask|convert-to-task|duplicate|bulk-done|bulk-archive|bulk-move|bulk-delete|reorder|delete|activity";

/// The ported subcommands that read.
const READS: [&str; 5] = ["list", "get", "get-subtasks", "get-linked-tasks", "tags"];

/// The ported subcommands that write.
const WRITES: [&str; 9] = [
    "create",
    "update",
    "done",
    "complete",
    "reopen",
    "convert-to-subtask",
    "convert-to-task",
    "duplicate",
    "delete",
];

/// The process cannot tell whether the app is open, so a write always says this. The app's task
/// lists refetch on its own task events, a sync, or the window becoming visible again
/// (`use-task-queries.ts`); a write from another process sends no event, so a restart is the
/// reload the user can count on, and any task change made in the app reloads them too.
pub(crate) const APP_NOTICE: &str = "If MemryNote is open, its task lists show this change after you restart MemryNote or change a task there.";

/// The ported subcommands open the vault; anything else is the usage error before any open asks
/// for the device.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    if READS.contains(&subcommand) {
        Opener::domain_data(read)
    } else if task_reads::READS.contains(&subcommand) {
        Opener::domain_data(task_reads::read)
    } else if WRITES.contains(&subcommand) {
        Opener::Writer(write)
    } else if task_writes::WRITES.contains(&subcommand) {
        Opener::Writer(task_writes::write)
    } else {
        Opener::Read(|_, _, _| Err(USAGE.into()))
    }
}

fn read(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    device: &LocalDevice,
) -> CliResult {
    let tasks = TasksService::new(vault.vault.task_store_for(device));
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "get" => get(&tasks, require_first(&parsed.positionals, "task id")?)?,
        "list" => Value::Array(list(&tasks, &parsed.flags)?),
        "get-subtasks" => {
            let parent = require_first(&parsed.positionals, "task id")?;
            let subtasks = tasks.subtasks(parent).map_err(storage_error)?;
            Value::Array(subtasks.iter().map(|item| record(&item.task)).collect())
        }
        "get-linked-tasks" => {
            let note = require_first(&parsed.positionals, "note id")?;
            let linked = tasks.linked_tasks(note).map_err(storage_error)?;
            Value::Array(linked.iter().map(record).collect())
        }
        _ => {
            // `getTags` orders by `localeCompare`.
            let mut counts = tasks.tags().map_err(storage_error)?;
            counts.sort_by(|a, b| locale_compare(&a.tag, &b.tag));
            Value::Array(
                counts
                    .into_iter()
                    .map(|count| json!({ "tag": count.tag, "count": count.count }))
                    .collect(),
            )
        }
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    // `runTasks` checks its arguments before the service runs, `--yes` first.
    if subcommand == "delete" && !parsed.flags.has("yes") {
        return Err("Pass --yes to delete a task".into());
    }
    // `TaskUpdateInput` has no source note: the TypeScript sent `sourceNoteId`
    // (`cli-commands-work.ts:99`), which the app never changes after a create.
    if subcommand == "update" && parsed.flags.has("source-note") {
        return Err("--source-note cannot be changed after a task is created".into());
    }
    let id = match subcommand {
        "create" => require_first(&parsed.positionals, "task title")?,
        _ => require_first(&parsed.positionals, "task id")?,
    };
    let tasks = TasksService::open_for(&writer.open, &writer.local_device);
    let vouched = held(writer, &tasks, subcommand, &[id.to_owned()], parsed)?;
    let reached = follow(&writer.open);
    let value = match subcommand {
        "create" => create(writer, &tasks, id, &parsed.flags)?,
        "update" => update(&tasks, id, &parsed.flags)?,
        "done" | "complete" => {
            let input = TaskCompleteInput {
                id: id.to_owned(),
                completed_at: None,
                record_only: None,
            };
            let done = tasks.complete(input).map_err(storage_error)?.mutation;
            let undo = task_writes::undo_input(id, &done);
            let next = done.next_occurrence.map(|item| record(&item.task));
            let mut value = landed(id, done.task.map(|item| item.task), done.error)?;
            // Added after the TypeScript record (#7712): what `tasks undo-done` takes back.
            value["nextOccurrence"] = next.unwrap_or(Value::Null);
            value["undo"] = undo;
            value
        }
        "reopen" => {
            let reopened = tasks.uncomplete(id).map_err(storage_error)?.mutation;
            landed(id, reopened.task.map(|item| item.task), reopened.error)?
        }
        "convert-to-subtask" => {
            let input = ConvertToSubtaskInput {
                task_id: id.to_owned(),
                parent_id: parsed.positionals.get(1).cloned().unwrap_or_default(),
            };
            let moved = tasks.convert_to_subtask(input).map_err(storage_error)?;
            landed(
                id,
                moved.mutation.task.map(|item| item.task),
                moved.mutation.error,
            )?
        }
        "convert-to-task" => {
            let moved = tasks.convert_to_task(id).map_err(storage_error)?.mutation;
            landed(id, moved.task.map(|item| item.task), moved.error)?
        }
        "duplicate" => {
            let copy = tasks.duplicate(id).map_err(storage_error)?.mutation;
            landed(id, copy.task.map(|item| item.task), copy.error)?
        }
        _ => {
            let subtasks = match parsed.flags.has("keep-subtasks") {
                true => TaskSubtasks::Promote,
                false => TaskSubtasks::Delete,
            };
            tasks.delete(id, subtasks).map_err(storage_error)?;
            json!({ "success": true })
        }
    };
    carry(writer, &reached, &vouched, io);
    // Straight to the process's stderr, as `warn_config` warns: stdout keeps the TypeScript's.
    let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The notes the write can reach (the source and linked notes of the tasks, of the subtasks a
/// delete or a bulk move takes, and those a create or update names), each with the hash of its
/// file [`NotesService::task_file_held`] found held. A note whose file holds a change the app has
/// not taken refuses the whole write before anything is written: the app's feed of that file
/// would undo the task write in the note.
///
/// [`NotesService::task_file_held`]: memry_desktop::notes::service::NotesService::task_file_held
pub(crate) fn held(
    writer: &HeadlessWriter,
    tasks: &TasksService,
    subcommand: &str,
    ids: &[String],
    parsed: &ParsedCli,
) -> Result<HashMap<String, String>, CliError> {
    let flags = &parsed.flags;
    let mut notes: Vec<String> = flags.list("link-note").to_vec();
    if subcommand == "create" {
        notes.extend(nullable(flags, "source-note").flatten());
    } else {
        let mut tasks_of = Vec::new();
        for id in ids {
            if let Some(item) = tasks.get(id).map_err(storage_error)? {
                tasks_of.push(item.task);
            }
        }
        let subtasks_go = matches!(subcommand, "delete" | "bulk-delete" | "bulk-move")
            && !flags.has("keep-subtasks");
        if subcommand == "convert-to-subtask"
            && let Some(parent) = parsed.positionals.get(1)
            && let Some(item) = tasks.get(parent).map_err(storage_error)?
        {
            tasks_of.push(item.task);
        }
        let mut at = 0;
        while at < tasks_of.len() {
            let task = &tasks_of[at];
            notes.extend(task.source_note_id.iter().cloned());
            notes.extend(task.linked_note_ids.iter().cloned());
            if subtasks_go {
                let subtasks = tasks.subtasks(&task.id).map_err(storage_error)?;
                for sub in subtasks {
                    if !tasks_of.iter().any(|known| known.id == sub.task.id) {
                        tasks_of.push(sub.task);
                    }
                }
            }
            at += 1;
        }
    }
    let mut vouched = HashMap::new();
    for note in notes {
        if vouched.contains_key(&note) {
            continue;
        }
        match writer.notes.task_file_held(&writer.open, &note) {
            Ok(Some(hash)) => {
                vouched.insert(note, hash);
            }
            Ok(None) => {}
            Err(error) => {
                let CliError(message) = notes_error(error);
                return Err(format!("Note {note}: {message}").into());
            }
        }
    }
    Ok(vouched)
}

/// The notes a task write reached, from the vault's follower
/// (`memry_core::api::vault::Vault::follow_task_status`), the one the app installs.
type Reached = Arc<Mutex<Vec<String>>>;

/// Installs the follower that collects the notes. It runs on the vault's writer inside the
/// write, so it only records them; [`carry`] writes their files after the write returned.
pub(crate) fn follow(open: &OpenVault) -> Reached {
    let reached = Reached::default();
    let into = reached.clone();
    open.vault.follow_task_status(Arc::new(move |notes| {
        let mut reached = into.lock().unwrap_or_else(PoisonError::into_inner);
        for note in notes {
            if !reached.contains(&note) {
                reached.push(note);
            }
        }
    }));
    reached
}

/// Each reached note's file takes the checkbox lines and the header status the write gave its
/// note (`NotesService::follow_task_status_in_file`), as `withHeaderStatusSync` wrote the
/// status, over the file [`held`] vouched for. The task write stands when a file does not take
/// it (a lock, a busy vault, a file edited between [`held`] and the write), and stderr says
/// which.
pub(crate) fn carry(
    writer: &HeadlessWriter,
    reached: &Reached,
    vouched: &HashMap<String, String>,
    io: &mut dyn CliIo,
) {
    let notes = std::mem::take(&mut *reached.lock().unwrap_or_else(PoisonError::into_inner));
    for note in notes {
        let hash = vouched.get(&note).map(String::as_str);
        if let Err(error) = writer
            .notes
            .follow_task_status_in_file(&writer.open, &note, hash)
        {
            io.err(&format!(
                "Warning: note {note} keeps its file until MemryNote updates it: {error}"
            ));
        }
    }
}

/// `get`: the task, or `null`.
fn get(tasks: &TasksService, id: &str) -> Result<Value, CliError> {
    let task = tasks.get(id).map_err(storage_error)?;
    Ok(task.map_or(Value::Null, |item| record(&item.task)))
}

/// A write's answer: the task, or the error `createTasksService` threw.
pub(crate) fn landed(
    id: &str,
    task: Option<TaskView>,
    error: Option<String>,
) -> Result<Value, CliError> {
    match (task, error) {
        (Some(task), None) => Ok(record(&task)),
        (_, Some(error)) if error != "Task not found" => Err(refusal(&error)),
        _ => Err(format!("Task not found: {id}").into()),
    }
}

/// The app's refusal of a write, in words: the TypeScript wrote whatever it was given.
fn refusal(key: &str) -> CliError {
    match key {
        "errors:task.projectMissing" => "Project not found".into(),
        "errors:task.invalidParent" => {
            "A task cannot be its own parent, a subtask of its subtask, or nested deeper than the vault allows".into()
        }
        other => CliError(other.to_owned()),
    }
}

/// `create`: in the Inbox unless `--project` names another, which `ensureDefaultTaskProject`
/// seeds on every open of the TypeScript CLI; here the app's seed runs before the write.
fn create(
    writer: &HeadlessWriter,
    tasks: &TasksService,
    title: &str,
    flags: &Flags,
) -> Result<Value, CliError> {
    writer
        .open
        .vault
        .tasks_for(&writer.local_device)
        .ensure_inbox()
        .map_err(storage_error)?;
    let input = TaskCreateInput {
        project_id: flags.get("project").unwrap_or("inbox").to_owned(),
        title: title.to_owned(),
        description: flags.get("description").map(str::to_owned),
        priority: Some(whole(flags.get("priority"), 0)?),
        status_id: nullable(flags, "status").flatten(),
        parent_id: nullable(flags, "parent").flatten(),
        due_date: flags.get("due").map(str::to_owned),
        due_time: flags.get("due-time").map(str::to_owned),
        duration_minutes: duration(flags)?.flatten(),
        start_date: flags.get("start").map(str::to_owned),
        repeat_config: repeat(flags).flatten(),
        repeat_from: nullable(flags, "repeat-from").flatten(),
        tags: Some(flags.list("tag").to_vec()),
        linked_note_ids: Some(flags.list("link-note").to_vec()),
        linked_canvas_ids: Some(flags.list("link-canvas").to_vec()),
        source_note_id: nullable(flags, "source-note").flatten(),
        fields: fields(flags)?,
        ..TaskCreateInput::default()
    };
    let created = tasks.create(input).map_err(storage_error)?.mutation;
    match (created.task, created.error) {
        (Some(item), None) => Ok(record(&item.task)),
        (_, error) => Err(refusal(error.as_deref().unwrap_or_default())),
    }
}

/// `update`: the flags given, `null` clearing the nullable ones.
fn update(tasks: &TasksService, id: &str, flags: &Flags) -> Result<Value, CliError> {
    let text = |key: &str| flags.get(key).map(str::to_owned);
    let list = |key: &str| flags.has(key).then(|| flags.list(key).to_vec());
    let input = TaskUpdateInput {
        id: id.to_owned(),
        title: text("title"),
        description: text("description").map(Some),
        priority: match flags.has("priority") {
            true => Some(whole(flags.get("priority"), 0)?),
            false => None,
        },
        project_id: text("project"),
        status_id: nullable(flags, "status"),
        parent_id: nullable(flags, "parent"),
        due_date: nullable(flags, "due"),
        due_time: nullable(flags, "due-time"),
        duration_minutes: duration(flags)?,
        start_date: nullable(flags, "start"),
        repeat_config: repeat(flags),
        repeat_from: nullable(flags, "repeat-from"),
        tags: list("tag"),
        linked_note_ids: list("link-note"),
        linked_canvas_ids: list("link-canvas"),
        fields: fields(flags)?,
        ..TaskUpdateInput::default()
    };
    if tasks.get(id).map_err(storage_error)?.is_none() {
        return Err(format!("Task not found: {id}").into());
    }
    let updated = tasks.update(input).map_err(storage_error)?.mutation;
    landed(id, updated.task.map(|item| item.task), updated.error)
}

/// The app's pages of every task, the completed and the archived ones only when asked.
pub(crate) fn every(
    tasks: &TasksService,
    completed: bool,
    archived: bool,
) -> Result<Vec<TaskView>, CliError> {
    let mut found: Vec<TaskView> = Vec::new();
    loop {
        let input = TaskListInput {
            include_completed: Some(completed),
            include_archived: Some(archived),
            limit: Some(1000),
            offset: Some(found.len() as i64),
            ..TaskListInput::default()
        };
        let page = tasks.list(input).map_err(storage_error)?;
        found.extend(page.tasks.into_iter().map(|item| item.task));
        if !page.has_more {
            return Ok(found);
        }
    }
}

/// `list` (`createTasksService.list`): [`every`] task the `--completed` and `--archived`
/// switches let through, then the TypeScript's filters, order and slice.
fn list(tasks: &TasksService, flags: &Flags) -> Result<Vec<Value>, CliError> {
    let mut found = every(tasks, flags.has("completed"), flags.has("archived"))?;
    let project = flags.get("project");
    let (status, parent) = (nullable(flags, "status"), nullable(flags, "parent"));
    let (before, after) = (flags.get("due-before"), flags.get("due-after"));
    let tags: Vec<&str> = flags.list("tag").iter().map(|tag| tag.trim()).collect();
    let search = flags.get("search").map(str::to_lowercase);
    found.retain(|task| {
        let due = task.due_date.as_deref().unwrap_or_default();
        project.is_none_or(|project| task.project_id == project)
            && status
                .as_ref()
                .is_none_or(|status| task.status_id == *status)
            && parent
                .as_ref()
                .is_none_or(|parent| task.parent_id == *parent)
            && before.is_none_or(|before| due <= before)
            && after.is_none_or(|after| due >= after)
            && tags
                .iter()
                .all(|tag| task.tags.iter().any(|held| held == tag))
            && search.as_deref().is_none_or(|search| {
                task.title.to_lowercase().contains(search)
                    || task
                        .description
                        .as_deref()
                        .is_some_and(|text| text.to_lowercase().contains(search))
            })
    });
    let descending = flags.get("sort-order") == Some("desc");
    found.sort_by(|left, right| {
        let order = match flags.get("sort-by") {
            Some("created") => left.created_at.cmp(&right.created_at),
            Some("modified") => left.modified_at.cmp(&right.modified_at),
            Some("priority") => left.priority.cmp(&right.priority),
            Some("dueDate") => left.due_date.cmp(&right.due_date),
            _ => left.position.cmp(&right.position),
        };
        if descending { order.reverse() } else { order }
    });
    let offset = match flags.has("offset") {
        true => parse_number(flags.get("offset"), 0.0)?.max(0.0) as usize,
        false => 0,
    };
    let limit = match flags.has("limit") {
        true => parse_number(flags.get("limit"), 100.0)?.max(0.0) as usize,
        false => found.len(),
    };
    Ok(found.iter().skip(offset).take(limit).map(record).collect())
}

/// The `TaskRecord` of `createTasksService`, in its key order.
pub(crate) fn record(task: &TaskView) -> Value {
    json!({
        "id": task.id,
        "projectId": task.project_id,
        "statusId": task.status_id,
        "parentId": task.parent_id,
        "title": task.title,
        "description": task.description,
        "priority": task.priority,
        "position": task.position,
        "dueDate": task.due_date,
        "dueTime": task.due_time,
        "durationMinutes": task.duration_minutes,
        "startDate": task.start_date,
        "repeatConfig": task.repeat_config,
        "repeatFrom": task.repeat_from,
        "sourceNoteId": task.source_note_id,
        "completedAt": task.completed_at,
        "archivedAt": task.archived_at,
        "createdAt": task.created_at,
        "modifiedAt": task.modified_at,
        "tags": task.tags,
        "linkedNoteIds": task.linked_note_ids,
        "linkedCanvasIds": task.linked_canvas_ids,
        "fields": task.fields,
    })
}

/// `parseNullableFlag`: absent, `null` for the word `null`, else the value.
pub(crate) fn nullable(flags: &Flags, key: &str) -> Option<Option<String>> {
    flags.has(key).then(|| {
        flags
            .get(key)
            .filter(|value| *value != "null")
            .map(str::to_owned)
    })
}

/// `parseNumber` for a field the app stores as a whole number.
pub(crate) fn whole(value: Option<&str>, fallback: i64) -> Result<i64, CliError> {
    let number = parse_number(value, fallback as f64)?;
    match number.fract() == 0.0 {
        true => Ok(number as i64),
        false => Err(format!("Invalid number: {}", value.unwrap_or_default()).into()),
    }
}

/// `parseDurationFlag` (`commands/task-fields.ts:11-20`): a positive whole number of minutes,
/// or `null` to clear.
fn duration(flags: &Flags) -> Result<Option<Option<i64>>, CliError> {
    if !flags.has("duration") {
        return Ok(None);
    }
    let raw = flags.get("duration").unwrap_or_default();
    if raw == "null" {
        return Ok(Some(None));
    }
    let minutes = js_number(raw);
    if minutes.fract() != 0.0 || minutes <= 0.0 || !minutes.is_finite() {
        return Err(
            format!("Invalid --duration: {raw}. Use a positive whole number of minutes").into(),
        );
    }
    Ok(Some(Some(minutes as i64)))
}

/// `--repeat`: `parseCliValue` of the value, `null` clearing it.
fn repeat(flags: &Flags) -> Option<Option<Value>> {
    flags.has("repeat").then(|| {
        Some(cli_value(flags.get("repeat").unwrap_or("null"))).filter(|value| !value.is_null())
    })
}

/// `parseFieldFlags` (`commands/task-fields.ts:27-45`): `--field name=value`, each value read
/// by `parseCliValue`. The app's `TaskFieldsSchema` bounds are checked by its owner.
fn fields(flags: &Flags) -> Result<Option<Map<String, Value>>, CliError> {
    let entries = flags.list("field");
    if entries.is_empty() {
        return Ok(None);
    }
    let mut fields = Map::new();
    for entry in entries {
        match entry.find('=') {
            Some(at) if at > 0 => {
                fields.insert(entry[..at].to_owned(), cli_value(&entry[at + 1..]));
            }
            _ => return Err(format!("Invalid --field: {entry}. Use name=value").into()),
        }
    }
    Ok(Some(fields))
}

/// `parseCliValue`: `true`, `false`, `null`, a finite number, JSON, or the text itself.
fn cli_value(value: &str) -> Value {
    match value {
        "true" => return Value::Bool(true),
        "false" => return Value::Bool(false),
        "null" => return Value::Null,
        _ => {}
    }
    let number = js_number(value);
    if !value.is_empty() && number.is_finite() {
        return match number.fract() == 0.0 && number.abs() < 9_007_199_254_740_992.0 {
            true => json!(number as i64),
            false => json!(number),
        };
    }
    serde_json::from_str(value).unwrap_or_else(|_| Value::String(value.to_owned()))
}
