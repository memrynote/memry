//! The note tag, bulk, copy and HTML artifact writes of the agent: `vault_add_html_artifact`,
//! `vault_add_tag` and `vault_remove_tag` (Electron's `tools/write-tools.ts:595-681`), and
//! `vault_bulk_tag_notes`, `vault_bulk_move_notes` and `vault_copy_notes`
//! (`tools/note-action-tools.ts:53-104`), over `notes` of `tools/handles-adapter.ts:259-309`.
//!
//! The registry has validated the arguments and the write gate has approved the call. Every
//! write goes through the notes owner the app's commands use ([`NotesService`]): a tag edit is
//! the editor's header tag edit (`notes_update`), a move and a copy are the owner's move and
//! create, and an artifact is the attachment upload the editor makes, then the agent's append.
//! A bulk call runs its notes one after another and answers every outcome: one note failing
//! does not stop the rest of a batch the user approved as a whole.
//!
//! [`NotesService`]: crate::notes::service::NotesService

use serde_json::{Map, Value, json};

use super::write_notes::{
    NoteWrites, body_warnings, folders_to_create, object, refused, stored_body, stored_note_reply,
    tool_folder, with_warnings,
};
use super::{arg, internal, not_available};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::attachments::{self, AttachmentError};
use crate::import::assets::attachment_markdown;
use crate::notes::agent_update::BodyMerge;
use crate::notes::create::NewNoteFile;
use crate::notes::error::NotesError;
use crate::notes::read;
use crate::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use crate::session::OpenVault;

/// In Electron's tool list order.
pub const TOOLS: [&str; 6] = [
    "vault_add_html_artifact",
    "vault_add_tag",
    "vault_remove_tag",
    "vault_bulk_tag_notes",
    "vault_bulk_move_notes",
    "vault_copy_notes",
];

pub fn call(
    tool: &str,
    args: &Value,
    open: &OpenVault,
    writes: &NoteWrites,
) -> Result<Value, ToolError> {
    let id = arg(args, "id").unwrap_or_default();
    let folder = || tool_folder(arg(args, "folder_path").unwrap_or_default());
    match tool {
        "vault_add_html_artifact" => html_artifact(args, open, writes),
        "vault_add_tag" | "vault_remove_tag" => {
            // The task side lands with the task writes (28-TASK-TOOLS).
            if arg(args, "kind") == Some("task") {
                return Err(not_available(&format!("{tool} on a task")));
            }
            let tag = vec![arg(args, "tag").unwrap_or_default().to_owned()];
            let (add, remove) = match tool {
                "vault_add_tag" => (tag, Vec::new()),
                _ => (Vec::new(), tag),
            };
            edit_tags(open, writes, id, add, remove)?;
            Ok(stored_note_reply(open, id))
        }
        "vault_bulk_tag_notes" => {
            let (add, remove) = (strings(args, "add"), strings(args, "remove"));
            Ok(batch(args, |id| {
                edit_tags(open, writes, id, add.clone(), remove.clone())?;
                Ok(Map::new())
            }))
        }
        "vault_bulk_move_notes" => {
            let folder = folder();
            Ok(batch(args, |id| {
                // `moveToFolder`: the folders this move makes, read before it makes them.
                let created = folders_to_create(open.path.as_path(), &folder);
                writes
                    .notes
                    .move_to_folder(open, id, &folder)
                    .map_err(refused)?;
                Ok(created_folders(created))
            }))
        }
        "vault_copy_notes" => {
            let folder = folder();
            Ok(batch(args, |id| copy(open, writes, id, &folder)))
        }
        _ => Err(internal(format!("{tool} is not a note action"))),
    }
}

/// `notes.addTag` and `notes.removeTag`: `updateNoteCommand({ headerTags })`, the add before
/// the remove as Electron's bulk tag runs them, each a header tag edit of its own.
fn edit_tags(
    open: &OpenVault,
    writes: &NoteWrites,
    id: &str,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<(), ToolError> {
    let edits = [
        HeaderTagEditInput {
            add: Some(add),
            ..HeaderTagEditInput::default()
        },
        HeaderTagEditInput {
            remove: Some(remove),
            ..HeaderTagEditInput::default()
        },
    ];
    for edit in edits {
        if edit.add.iter().chain(&edit.remove).all(Vec::is_empty) {
            continue;
        }
        let input = NoteUpdateInput {
            id: id.to_owned(),
            header_tags: Some(edit),
            ..NoteUpdateInput::default()
        };
        let updated = writes.notes.update(open, input).map_err(refused)?;
        if updated.tags_changed {
            writes.events.tags_changed();
        }
    }
    Ok(())
}

/// `runBatch` (`note-action-tools.ts:34`): each id in turn, then the counts and one result per
/// id, `{ ...extra, id, ok: true }` or `{ id, ok: false, error }`.
fn batch(
    args: &Value,
    mut act: impl FnMut(&str) -> Result<Map<String, Value>, ToolError>,
) -> Value {
    let ids = strings(args, "ids");
    let mut failed = 0;
    let results: Vec<Value> = ids
        .iter()
        .map(|id| match act(id) {
            Ok(mut extra) => {
                extra.insert("id".to_owned(), json!(id));
                extra.insert("ok".to_owned(), json!(true));
                Value::Object(extra)
            }
            Err(error) => {
                failed += 1;
                json!({ "id": id, "ok": false, "error": error.message })
            }
        })
        .collect();
    json!({ "succeeded": ids.len() - failed, "failed": failed, "results": results })
}

/// `notes.copy` (`handles-adapter.ts:288-309`): a new markdown note with the title, body and
/// tags of note `id`, filed in `folder`, the body copied as stored (no checklist line becomes
/// a task or is marked plain). A filed binary is refused, and so is a note too large to read
/// whole, whose body no read returns (Electron copies it empty).
fn copy(
    open: &OpenVault,
    writes: &NoteWrites,
    id: &str,
    folder: &str,
) -> Result<Map<String, Value>, ToolError> {
    refuse_filed(open, id, "Only markdown notes can be copied.")?;
    let source = read::get(open, id, None)
        .map_err(refused)?
        .ok_or_else(|| refused(NotesError::NotFound(id.to_owned())))?;
    if source.content_omitted {
        let message = format!(
            "Note {id} is too large to read whole, so its body cannot be copied. \
             Copy the file in the app instead."
        );
        return Err(validation(id, message, None));
    }
    let created = folders_to_create(open.path.as_path(), folder);
    let note = NewNoteFile {
        title: source.title,
        content: source.content,
        folder: Some(folder.to_owned()),
        tags: source.tags,
        ..NewNoteFile::default()
    };
    let copied = writes.notes.create(open, note).map_err(refused)?;
    if !copied.tags.is_empty() {
        writes.events.tags_changed();
    }
    let mut reply = Map::from_iter([("copy_id".to_owned(), json!(copied.id))]);
    reply.extend(created_folders(created));
    Ok(reply)
}

/// `vault_add_html_artifact`: `notes.saveHtmlAttachment` (`handles-adapter.ts:259-275`), then
/// the file block marker appended to the body as `notes.update` appends, then the note as
/// stored with the attachment's `url`. The file is saved first: a note that turns out not to
/// be writable leaves an unreferenced file, never a block that points at nothing. A note with
/// no row is refused before anything is saved (Electron saves the file, then fails the append).
fn html_artifact(args: &Value, open: &OpenVault, writes: &NoteWrites) -> Result<Value, ToolError> {
    let id = arg(args, "id").unwrap_or_default();
    attachments::writable_note(open, id).map_err(attachment_refused)?;
    refuse_filed(open, id, "")?;
    let title = arg(args, "title").unwrap_or_default();
    let html = arg(args, "html").unwrap_or_default();
    let saved = attachments::upload(open, id, &format!("{title}.html"), html.as_bytes())
        .map_err(attachment_refused)?;
    let marker = attachment_markdown(&saved);
    let (updated, sent) = writes
        .notes
        .update_by_agent(open, id, BodyMerge::Append, marker)
        .map_err(refused)?;
    if updated.tags_changed {
        writes.events.tags_changed();
    }
    let mut reply = object(stored_note_reply(open, id));
    reply.insert("url".to_owned(), json!(saved.path));
    let stored = stored_body(open, id);
    Ok(with_warnings(
        reply,
        body_warnings(&sent, stored.as_deref()),
    ))
}

/// Refuses a note with no row, as `Note not found`, and a filed pdf/image/audio/video, whose
/// file markdown would destroy; `more` follows Electron's refusal text.
fn refuse_filed(open: &OpenVault, id: &str, more: &str) -> Result<(), ToolError> {
    let listed = open.vault.note_files().listed_by_id(id).map_err(internal)?;
    let listed = listed.ok_or_else(|| refused(NotesError::NotFound(id.to_owned())))?;
    let file_type = listed.file_type;
    if file_type == "markdown" {
        return Ok(());
    }
    let message = format!("Note {id} is a filed {file_type} file, not a markdown note. {more}");
    Err(validation(
        id,
        message.trim_end().to_owned(),
        Some(&file_type),
    ))
}

fn validation(id: &str, message: String, file_type: Option<&str>) -> ToolError {
    let mut details = Map::from_iter([("id".to_owned(), json!(id))]);
    if let Some(file_type) = file_type {
        details.insert("file_type".to_owned(), json!(file_type));
    }
    ToolError::new(ToolErrorCode::Validation, message).with_details(details)
}

/// A locked note is a permission error with the lock's text, as `assertNoteWritable` throws;
/// any other refusal of the save is an internal error with its message.
fn attachment_refused(error: AttachmentError) -> ToolError {
    let code = match error {
        AttachmentError::Locked => ToolErrorCode::PermissionDenied,
        _ => ToolErrorCode::Internal,
    };
    ToolError::new(code, error.to_string())
}

/// `createdFoldersReply`: absent when the write made none.
fn created_folders(created: Vec<String>) -> Map<String, Value> {
    let mut reply = Map::new();
    if !created.is_empty() {
        reply.insert("created_folders".to_owned(), json!(created));
    }
    reply
}

fn strings(args: &Value, key: &str) -> Vec<String> {
    args[key]
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}
