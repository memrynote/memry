//! The note and folder writes of the agent in Electron's `WRITE_TOOL_NAMES` (`tools/schemas.ts:677`):
//! `vault_create_note`, `vault_rename_note`, `vault_delete_note`, `vault_create_folder`,
//! `vault_rename_folder` and `vault_delete_folder` (`:678-683`), then `vault_update_note` (`:715`)
//! and `vault_move_to_folder` (`:720`), the handlers of `tools/write-tools.ts:84-166`, `:571-592`
//! and `:682-698` over `notes` and `folders` of `tools/handles-adapter.ts:183-374`.
//!
//! The registry has validated the arguments and the write gate has approved the call. Every
//! write goes through the owner the app's own commands use ([`NotesService`]), which keeps the
//! file, the record, the row, the locks and the note's document in step, and refuses a path
//! that leaves the vault. Nothing here writes a file itself.

use std::path::Path;
use std::sync::Arc;

use chrono::{Local, Utc};
use memry_core::markdown::shared::checklist_plain::{
    lines_already_in, mark_added_checklist_lines_plain,
};
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::read_note::file_spelled;
use super::read_notes::folder_of;
use super::{arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::import::checklist::{CreatedChecklistTask, convert_checklists_to_tasks};
use crate::import::imported_note::create_with_checklist_tasks;
use crate::import::task_writes::{ImportTaskWrites, ImportWriteEvent};
use crate::journal::update::DayUpdated;
use crate::locks::Refused;
use crate::notes::agent_update::BodyMerge;
use crate::notes::create::NewNoteFile;
use crate::notes::error::NotesError;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::OpenVault;
use crate::tasks::reminder_service::ReminderService;
use crate::tasks::service::TasksService;
use crate::vault::app_edit::Kept;
use crate::vault::config::settings::vault_settings;
use crate::vault::config::{VaultConfig, read_vault_config};

/// In Electron's tool list order.
pub const TOOLS: [&str; 8] = [
    "vault_create_note",
    "vault_rename_note",
    "vault_delete_note",
    "vault_create_folder",
    "vault_rename_folder",
    "vault_delete_folder",
    "vault_update_note",
    "vault_move_to_folder",
];

/// What the app hears of an agent's write besides the row facts every note write publishes:
/// the effects the app's own commands send after the same owner calls.
pub trait NoteWriteEvents: Send + Sync {
    /// `notes:tags-changed`: a new note carried tags (`commands/notes.rs` `notes_create`).
    fn tags_changed(&self);
    /// The vault settings changed: a journal folder setting followed a folder move or delete
    /// (`commands/folders.rs` `announce_followed`).
    fn settings_changed(&self, settings: &VaultConfig);
    /// `settings:changed`: the `fields` of the app settings `group` were written: folder
    /// shortcuts followed a folder move (`commands/folders.rs` `notes_rename_folder`).
    fn app_settings_changed(&self, group: &str, fields: Vec<String>);
    /// A task or reminder the body's checklist lines became (`commands/import.rs`).
    fn checklist_written(&self, event: ImportWriteEvent);
    /// The call landed outbox rows (a created note, its checklist's task writes): sync pushes
    /// them once.
    fn rows_landed(&self);
    /// A day the agent saved or made, told as the app's `journal_update_entry` tells it:
    /// `before` is the vault settings before the write, `rewrites_file` whether the call named
    /// a body, tags or properties.
    fn day_saved(
        &self,
        open: &OpenVault,
        before: &VaultConfig,
        rewrites_file: bool,
        saved: &DayUpdated,
    );
}

/// The notes owner the app manages and the events of its writes.
#[derive(Clone)]
pub struct NoteWrites {
    pub notes: Arc<NotesService>,
    pub events: Arc<dyn NoteWriteEvents>,
}

pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    writes: &NoteWrites,
    identity: Arc<dyn SecureStore>,
) -> Result<Value, ToolError> {
    let notes = &*writes.notes;
    let text = |key: &str| arg(args, key).unwrap_or_default();
    match tool {
        "vault_create_note" => create_note(args, open, writes, identity),
        "vault_rename_note" => {
            let id = text("id");
            notes.rename(open, id, text("title")).map_err(refused)?;
            Ok(stored_note_reply(open, id))
        }
        "vault_delete_note" => {
            let id = text("id");
            // The agent never deletes past a trash that refuses the file (`permanent`).
            notes.delete(open, id, false).map_err(refused)?;
            Ok(json!({ "id": id }))
        }
        "vault_create_folder" => {
            let path = tool_folder(text("path"));
            notes.create_folder(open, &path).map_err(refused)?;
            Ok(json!({ "path": path }))
        }
        "vault_rename_folder" => {
            let (old, new) = (tool_folder(text("old_path")), tool_folder(text("new_path")));
            let root = open.path.as_path();
            let before = vault_settings(Some(root));
            let mut announced = false;
            let moved = notes.rename_folder(open, &old, &new, |settings| {
                announced = true;
                writes.events.settings_changed(settings);
            });
            if !announced {
                announce_followed(writes, root, &before);
            }
            if let Some(change) = moved.map_err(refused)? {
                writes
                    .events
                    .app_settings_changed(&change.group, change.fields);
            }
            Ok(json!({ "path": new }))
        }
        "vault_delete_folder" => {
            let path = tool_folder(text("path"));
            let root = open.path.as_path();
            let before = vault_settings(Some(root));
            let deleted = notes.delete_folder(open, &path);
            announce_followed(writes, root, &before);
            deleted.map_err(refused)?;
            Ok(json!({ "path": path }))
        }
        "vault_update_note" => update_note(args, open, writes, identity),
        "vault_move_to_folder" => {
            // `moveToFolder` (`handles-adapter.ts:282`): the owner keeps the id, numbers the
            // name when the folder holds it (nothing is written over) and makes the folder.
            let id = text("id");
            let folder = tool_folder(text("folder_path"));
            let created_folders = folders_to_create(open.path.as_path(), &folder);
            notes.move_to_folder(open, id, &folder).map_err(refused)?;
            let mut reply = object(stored_note_reply(open, id));
            if !created_folders.is_empty() {
                reply.insert("created_folders".to_owned(), json!(created_folders));
            }
            Ok(Value::Object(reply))
        }
        _ => Err(internal(format!("{tool} is not a note write"))),
    }
}

/// `notes.create`: the note in its folder (the default note folder when none), its checklist
/// lines made tasks or marked plain as the editor setting says, then the note as stored, the
/// tasks and folders the write created, and a warning when the stored body is not the one sent.
fn create_note(
    args: &Value,
    open: &OpenVault,
    writes: &NoteWrites,
    identity: Arc<dyn SecureStore>,
) -> Result<Value, ToolError> {
    let folder = Some(tool_folder(arg(args, "folder_path").unwrap_or_default()))
        .filter(|folder| !folder.is_empty());
    let content = arg(args, "content_markdown").unwrap_or_default().to_owned();
    let tags: Vec<String> = args["tags"]
        .as_array()
        .map(|tags| {
            tags.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let root = open.path.as_path();
    let target = folder
        .clone()
        .unwrap_or_else(|| read_vault_config(root).default_note_folder);
    let created_folders = folders_to_create(root, &target);
    let become_tasks = checklists_become_tasks(open, Arc::clone(&identity));
    let note = NewNoteFile {
        title: arg(args, "title").unwrap_or_default().to_owned(),
        content: content.clone(),
        folder,
        tags,
        plain_checklists: !become_tasks,
        ..NewNoteFile::default()
    };
    let (created, sent, tasks) = if become_tasks {
        let task_writes = task_writes(open, writes, identity)?;
        let created = create_with_checklist_tasks(&writes.notes, open, &task_writes, note);
        if created.is_err() {
            // The rollback's task deletes.
            push_landed(writes, &task_writes);
        }
        created.map_err(refused)?
    } else {
        // What the write sends: the body with its checklist lines marked plain.
        let sent = mark_added_checklist_lines_plain(&content, "");
        let note = writes.notes.create(open, note).map_err(refused)?;
        (note, sent, Vec::new())
    };
    // One push for the note's record row and its checklist's task rows, as Electron's queue asks
    // on each row it enqueues (`notes/runtime-effects.ts:52`, `runtime.ts:899`).
    writes.events.rows_landed();
    if !created.tags.is_empty() {
        writes.events.tags_changed();
    }
    let mut reply = object(stored_note_reply(open, &created.id));
    insert_created_tasks(&mut reply, &tasks);
    if !created_folders.is_empty() {
        reply.insert("created_folders".to_owned(), json!(created_folders));
    }
    let stored = stored_body(open, &created.id);
    Ok(with_warnings(
        reply,
        body_warnings(&sent, stored.as_deref()),
    ))
}

/// `notes.update` (`handles-adapter.ts:224-254`) and its handler (`write-tools.ts:571-592`): a
/// filed binary refused, the body's checklist lines made tasks or marked plain as for a new
/// note (for a replace, lines the body already held stay as they are), the body joined to the
/// note's in its write turn ([`NotesService::update_by_agent`]), then the note as stored with
/// the tags the write added and removed, the tasks it created, and a warning when the stored
/// body is not the one sent.
fn update_note(
    args: &Value,
    open: &OpenVault,
    writes: &NoteWrites,
    identity: Arc<dyn SecureStore>,
) -> Result<Value, ToolError> {
    let id = arg(args, "id").unwrap_or_default();
    let markdown = arg(args, "content_markdown").unwrap_or_default();
    let merge = match arg(args, "mode") {
        Some("append") => BodyMerge::Append,
        Some("prepend") => BodyMerge::Prepend,
        _ => BodyMerge::Replace,
    };
    // A filed pdf/image/audio/video indexes as a note; markdown over it would destroy the file.
    let Some(listed) = open.vault.note_files().listed_by_id(id).map_err(internal)? else {
        return Err(refused(NotesError::NotFound(id.to_owned())));
    };
    let file_type = listed.file_type;
    if file_type != "markdown" {
        let details = Map::from_iter([
            ("id".to_owned(), json!(id)),
            ("file_type".to_owned(), json!(file_type)),
        ]);
        let message = format!(
            "Note {id} is a filed {file_type} file, not a markdown note. \
             Writing markdown to it would destroy the file."
        );
        return Err(ToolError::new(ToolErrorCode::Validation, message).with_details(details));
    }
    let before = stored_note(open, id).ok().flatten();
    // `writeAgentBody`'s `previous`: what a replace writes over.
    let previous = match merge {
        BodyMerge::Replace => stored_body(open, id).unwrap_or_default(),
        BodyMerge::Append | BodyMerge::Prepend => String::new(),
    };
    let (updated, tasks) = if checklists_become_tasks(open, Arc::clone(&identity)) {
        let task_writes = task_writes(open, writes, identity)?;
        let kept = lines_already_in(markdown, &previous);
        let planned = convert_checklists_to_tasks(
            &task_writes,
            || task_writes.import_target(),
            id,
            markdown,
            |index| kept.contains(&index),
            Utc::now(),
            &Local,
        );
        let created = planned.created;
        let updated = writes
            .notes
            .update_by_agent(open, id, merge, planned.markdown)
            .inspect_err(|_| task_writes.delete_imported_tasks(id, &created));
        push_landed(writes, &task_writes);
        (updated, created)
    } else {
        let plain = mark_added_checklist_lines_plain(markdown, &previous);
        let updated = writes.notes.update_by_agent(open, id, merge, plain);
        (updated, Vec::new())
    };
    let (updated, sent) = updated.map_err(refused)?;
    if updated.tags_changed {
        writes.events.tags_changed();
    }
    let mut reply = object(stored_note_reply(open, id));
    // `tagChanges`: only when the note read back before and after.
    if let (Some(before), Some(Value::Array(after))) = (before, reply.get("tags").cloned()) {
        let before = before["tags"].as_array().cloned().unwrap_or_default();
        let added: Vec<&Value> = after.iter().filter(|tag| !before.contains(tag)).collect();
        let removed: Vec<&Value> = before.iter().filter(|tag| !after.contains(tag)).collect();
        reply.insert("tags_added".to_owned(), json!(added));
        reply.insert("tags_removed".to_owned(), json!(removed));
    }
    insert_created_tasks(&mut reply, &tasks);
    let stored = stored_body(open, id);
    Ok(with_warnings(
        reply,
        body_warnings(&sent, stored.as_deref()),
    ))
}

/// The task writes a body's checklist lines become, each event sent as an import's is.
pub(super) fn task_writes(
    open: &OpenVault,
    writes: &NoteWrites,
    identity: Arc<dyn SecureStore>,
) -> Result<ImportTaskWrites, ToolError> {
    let events = Arc::clone(&writes.events);
    let tasks = TasksService::open(open, Arc::clone(&identity)).map_err(internal)?;
    Ok(ImportTaskWrites::new(
        tasks,
        ReminderService::open(open, identity),
        move |event| events.checklist_written(event),
    ))
}

/// One push for every task row the call's checklist wrote, its rollback deletes included, as
/// Electron's queue asks on each row it enqueues (`runtime.ts:899`).
pub(super) fn push_landed(writes: &NoteWrites, task_writes: &ImportTaskWrites) {
    if task_writes.wrote_tasks() {
        writes.events.rows_landed();
    }
}

/// `createdTasksReply`: absent when the write created none.
pub(super) fn insert_created_tasks(reply: &mut Map<String, Value>, tasks: &[CreatedChecklistTask]) {
    if tasks.is_empty() {
        return;
    }
    let tasks: Vec<Value> = tasks
        .iter()
        .map(|task| json!({ "id": task.id, "title": task.title }))
        .collect();
    reply.insert("created_tasks".to_owned(), Value::Array(tasks));
}

/// `getEditorSettings().convertAgentChecklistsToTasks`; unreadable or unset reads `false`, the
/// default.
pub(super) fn checklists_become_tasks(open: &OpenVault, identity: Arc<dyn SecureStore>) -> bool {
    open.vault
        .app_settings(identity)
        .ok()
        .and_then(|settings| {
            settings
                .get_path("editor.convertAgentChecklistsToTasks")
                .ok()
        })
        .flatten()
        .and_then(|value| value.as_bool())
        .unwrap_or(false)
}

/// `normalizeFolderPath`: a tool path without its leading and trailing slashes.
fn tool_folder(path: &str) -> String {
    path.trim_matches('/').to_owned()
}

/// `foldersToCreate`: the folders, shallowest first, that a write into `folder` creates. Read
/// before the write, since the write creates them.
fn folders_to_create(root: &Path, folder: &str) -> Vec<String> {
    let segments: Vec<&str> = folder.split('/').filter(|part| !part.is_empty()).collect();
    let mut missing = Vec::new();
    for depth in 1..=segments.len() {
        let relative = segments[..depth].join("/");
        if !missing.is_empty() || !root.join(&relative).exists() {
            missing.push(relative);
        }
    }
    missing
}

/// Every window hears the settings when the journal folder changed from `before`.
pub(super) fn announce_followed(writes: &NoteWrites, root: &Path, before: &VaultConfig) {
    let after = vault_settings(Some(root));
    if after.journal_folder != before.journal_folder {
        writes.events.settings_changed(&after);
    }
}

/// `storedNoteReply`: the note as a read returns it after the write, or `{id}` when none reads
/// back. The write landed, so a failed read is a warning, never an error an agent would retry.
fn stored_note_reply(open: &OpenVault, id: &str) -> Value {
    match stored_note(open, id) {
        Ok(Some(note)) => note,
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

/// `readStoredNote` (`tools/stored-records.ts:33`): `None` for a filed binary or no note.
fn stored_note(open: &OpenVault, id: &str) -> Result<Option<Value>, ToolError> {
    let Some(note) = read::get(open, id, None).map_err(internal)? else {
        return Ok(None);
    };
    let icon = note.emoji.clone().or_else(|| {
        note.frontmatter
            .get("emoji")
            .and_then(Value::as_str)
            .map(str::to_owned)
    });
    let mut reply = Map::new();
    reply.insert("id".to_owned(), json!(note.id));
    reply.insert("title".to_owned(), json!(note.title));
    reply.insert("folder_path".to_owned(), json!(folder_of(&note.path)));
    reply.insert("tags".to_owned(), json!(note.tags));
    reply.insert(
        "properties".to_owned(),
        Value::Object(file_spelled(note.properties)),
    );
    if note.content_omitted {
        reply.insert("body_bytes".to_owned(), Value::Null);
        reply.insert("body_sha256".to_owned(), Value::Null);
    } else {
        reply.insert("body_bytes".to_owned(), json!(note.content.len()));
        let digest = Sha256::digest(note.content.as_bytes());
        reply.insert("body_sha256".to_owned(), json!(hex::encode(digest)));
    }
    if let Some(icon) = icon.filter(|icon| !icon.is_empty()) {
        reply.insert("icon".to_owned(), json!(icon));
    }
    Ok(Some(Value::Object(reply)))
}

/// `storedNoteBody`: the body a read returns now, `None` when it does not read.
fn stored_body(open: &OpenVault, id: &str) -> Option<String> {
    match read::get(open, id, None) {
        Ok(Some(note)) if !note.content_omitted => Some(note.content),
        Ok(_) => None,
        Err(error) => {
            tracing::warn!(
                scope = "AgentVaultHandles",
                %error,
                "could not read back the body a write stored"
            );
            None
        }
    }
}

/// `bodyWarnings` (`tools/write-replies.ts:47`): says so when the stored body is not the one
/// sent. Line endings count; only the final newlines the file adds do not.
pub(super) fn body_warnings(sent: &str, stored: Option<&str>) -> Vec<String> {
    let Some(stored) = stored else {
        return Vec::new();
    };
    let comparable = |body: &str| body.trim_end_matches(['\r', '\n']).to_owned();
    if comparable(sent) == comparable(stored) {
        return Vec::new();
    }
    vec![format!(
        "The stored body is not the body this write sent. Sent {} bytes, stored {} bytes. \
         Read it back to see what was stored.",
        sent.len(),
        stored.len()
    )]
}

/// `withWarnings`: `warnings` first, so a reply the size cap cuts still starts with them.
pub(super) fn with_warnings(reply: Map<String, Value>, warnings: Vec<String>) -> Value {
    if warnings.is_empty() {
        return Value::Object(reply);
    }
    let mut out = Map::new();
    let mut rest = reply;
    let existing = rest.remove("warnings");
    let mut all: Vec<Value> = match existing {
        Some(Value::Array(list)) if list.iter().all(Value::is_string) => list,
        Some(other) => {
            rest.insert("warnings".to_owned(), other);
            return json!({ "warnings": warnings, "result": rest });
        }
        None => Vec::new(),
    };
    all.extend(warnings.into_iter().map(Value::String));
    out.insert("warnings".to_owned(), Value::Array(all));
    out.extend(rest);
    Value::Object(out)
}

pub(super) fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        other => Map::from_iter([("result".to_owned(), other)]),
    }
}

/// `toAgentToolError`: a lock and a path outside the vault are permission errors, with the
/// lock's fixed text; anything else is an internal error carrying the owner's message.
pub(super) fn refused(error: NotesError) -> ToolError {
    let code = match &error {
        NotesError::Locked(Refused::Note | Refused::Folder)
        | NotesError::EditKept(Kept::Locked)
        | NotesError::Outside => ToolErrorCode::PermissionDenied,
        _ => ToolErrorCode::Internal,
    };
    ToolError::new(code, error.to_string())
}
