//! The note and folder writes of the agent, the first group of Electron's `WRITE_TOOL_NAMES`
//! (`tools/schemas.ts:677-683`): `vault_create_note`, `vault_rename_note`, `vault_delete_note`,
//! `vault_create_folder`, `vault_rename_folder` and `vault_delete_folder`, the handlers of
//! `tools/write-tools.ts:84-166` over `notes` and `folders` of `tools/handles-adapter.ts:183-374`.
//!
//! The registry has validated the arguments and the write gate has approved the call. Every
//! write goes through the owner the app's own commands use ([`NotesService`]), which keeps the
//! file, the record, the row, the locks and the note's document in step, and refuses a path
//! that leaves the vault. Nothing here writes a file itself.

use std::path::Path;
use std::sync::Arc;

use memry_core::markdown::shared::checklist_plain::mark_added_checklist_lines_plain;
use memry_core::seams::secure_store::SecureStore;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};

use super::read_note::file_spelled;
use super::read_notes::folder_of;
use super::{arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::import::imported_note::create_with_checklist_tasks;
use crate::import::task_writes::{ImportTaskWrites, ImportWriteEvent};
use crate::locks::Refused;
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
pub const TOOLS: [&str; 6] = [
    "vault_create_note",
    "vault_rename_note",
    "vault_delete_note",
    "vault_create_folder",
    "vault_rename_folder",
    "vault_delete_folder",
];

/// What the app hears of an agent's write besides the row facts every note write publishes:
/// the effects the app's own commands send after the same owner calls.
pub trait NoteWriteEvents: Send + Sync {
    /// `notes:tags-changed`: a new note carried tags (`commands/notes.rs` `notes_create`).
    fn tags_changed(&self);
    /// The vault settings changed: a journal folder setting followed a folder move or delete
    /// (`commands/folders.rs` `announce_followed`).
    fn settings_changed(&self, settings: &VaultConfig);
    /// A task or reminder the body's checklist lines became (`commands/import.rs`).
    fn checklist_written(&self, event: ImportWriteEvent);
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
            moved.map_err(refused)?;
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
        let events = Arc::clone(&writes.events);
        let tasks = TasksService::open(open, Arc::clone(&identity)).map_err(internal)?;
        let task_writes =
            ImportTaskWrites::new(tasks, ReminderService::open(open, identity), move |event| {
                events.checklist_written(event)
            });
        create_with_checklist_tasks(&writes.notes, open, &task_writes, note).map_err(refused)?
    } else {
        // What the write sends: the body with its checklist lines marked plain.
        let sent = mark_added_checklist_lines_plain(&content, "");
        let note = writes.notes.create(open, note).map_err(refused)?;
        (note, sent, Vec::new())
    };
    if !created.tags.is_empty() {
        writes.events.tags_changed();
    }
    let mut reply = object(stored_note_reply(open, &created.id));
    if !tasks.is_empty() {
        let tasks: Vec<Value> = tasks
            .iter()
            .map(|task| json!({ "id": task.id, "title": task.title }))
            .collect();
        reply.insert("created_tasks".to_owned(), Value::Array(tasks));
    }
    if !created_folders.is_empty() {
        reply.insert("created_folders".to_owned(), json!(created_folders));
    }
    let stored = stored_body(open, &created.id);
    Ok(with_warnings(
        reply,
        body_warnings(&sent, stored.as_deref()),
    ))
}

/// `getEditorSettings().convertAgentChecklistsToTasks`; unreadable or unset reads `false`, the
/// default.
fn checklists_become_tasks(open: &OpenVault, identity: Arc<dyn SecureStore>) -> bool {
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
fn announce_followed(writes: &NoteWrites, root: &Path, before: &VaultConfig) {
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
fn body_warnings(sent: &str, stored: Option<&str>) -> Vec<String> {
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
fn with_warnings(reply: Map<String, Value>, warnings: Vec<String>) -> Value {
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

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        other => Map::from_iter([("result".to_owned(), other)]),
    }
}

/// `toAgentToolError`: a lock and a path outside the vault are permission errors, with the
/// lock's fixed text; anything else is an internal error carrying the owner's message.
fn refused(error: NotesError) -> ToolError {
    let code = match &error {
        NotesError::Locked(Refused::Note | Refused::Folder)
        | NotesError::EditKept(Kept::Locked)
        | NotesError::Outside => ToolErrorCode::PermissionDenied,
        _ => ToolErrorCode::Internal,
    };
    ToolError::new(code, error.to_string())
}
