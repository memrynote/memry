//! The preview an approval card draws for a pending write (`agent:previewDiff`): the port of
//! Electron's `agent/preview/` (`buildPreviewDiffResponse`, `preview/index.ts:16`) for the write
//! tools this build runs: the note, folder, task, project, status, inbox and canvas writes,
//! `vault_insert_at_cursor`, the tag, bulk, copy and artifact writes, the journal writes, and
//! `vault_desktop_write` ([`preview_desktop_write`]).
//! Each builder reads the item through the owner its write uses, so the "before" is what the
//! write lands on. The other tools have no builder here yet and answer
//! [`PreviewError::NotPorted`].

mod canvas;
mod desktop;
mod folders;
mod format;
mod inbox;
mod note_actions;
mod notes;
mod projects;
mod tasks;

use std::path::Path;
use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::domain::note_list::ListedNote;
use memry_core::seams::secure_store::SecureStore;
use serde::Serialize;
use serde_json::Value;
use thiserror::Error;

use self::format::optional_field;
use super::arg;
use super::read_notes::{self, folder_of};
use super::{now_ms, read_inbox, vault_roots};
use crate::agent::mcp::ToolError;
use crate::agent::runtime::PreviewKind;
use crate::journal;
use crate::notes::agent_update::BodyMerge;
use crate::notes::error::NotesError;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::registry::VaultRegistry;
use crate::session::OpenVault;
use crate::tasks::service::TasksService;

/// `PreviewDiffResponseSchema` (`ipc-agent.ts:676`). `title`, `current` and `candidate` are the
/// legacy note-body triple, filled from `preview`.
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct PreviewDiffResponse {
    pub title: String,
    pub current: String,
    pub candidate: String,
    pub preview: ChangePreview,
}

/// `ChangePreviewSchema` (`ipc-agent.ts:660`).
#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ChangePreview {
    pub kind: PreviewKind,
    pub item: ChangePreviewItem,
    pub intent: ChangePreviewIntent,
    pub fields: Vec<ChangePreviewField>,
    pub body: Option<ChangePreviewBody>,
    /// What a delete takes with it, as already-humanized counts.
    pub loss: Vec<String>,
    pub destructive: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, specta::Type)]
pub struct ChangePreviewItem {
    #[serde(rename = "type")]
    pub item_type: ChangePreviewItemType,
    /// `None` for a create, which has no id until the write lands.
    pub id: Option<String>,
    pub title: String,
    /// Where the item lives: folder path, project name, journal date.
    pub context: Option<String>,
}

/// `ChangePreviewItemTypeSchema` (`ipc-agent.ts:620`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ChangePreviewItemType {
    Note,
    Folder,
    Task,
    Journal,
    Inbox,
    Project,
    Status,
    Canvas,
}

/// `ChangePreviewIntentSchema` (`ipc-agent.ts:632`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum ChangePreviewIntent {
    Create,
    Update,
    Delete,
    Move,
    Reorder,
}

/// `ChangePreviewFieldSchema`: one metadata change, `None` for unset.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ChangePreviewField {
    pub key: String,
    pub before: Option<String>,
    pub after: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct ChangePreviewBody {
    pub current: String,
    pub candidate: String,
}

#[derive(Debug, Error)]
pub enum PreviewError {
    /// Electron's `Note not found: <id>`.
    #[error("Note not found: {0}")]
    NoteNotFound(String),
    #[error("No preview is available for {0} in this build yet.")]
    NotPorted(String),
    #[error(transparent)]
    Read(#[from] NotesError),
    /// The folder listing a folder delete counts, refused as `vault_list_folder` refuses it.
    #[error(transparent)]
    Listing(#[from] ToolError),
    /// The task a task write's card names could not be read.
    #[error(transparent)]
    TaskRead(#[from] StorageError),
    /// The inbox item an inbox write's card names could not be read.
    #[error("{}", .0.message)]
    InboxRead(ToolError),
    /// The canvas a canvas write's card names, refused as `vault_read_canvas` refuses it.
    #[error(transparent)]
    Canvas(ToolError),
    /// A file export the write would refuse (`desktop_export::export_request`): its card offers
    /// nothing to approve.
    #[error("{}", .0.message)]
    Refused(ToolError),
}

/// Whether `tool` called with `args` is a task write, previewed by [`preview_task_diff`] over
/// the vault's tasks: a task tool, or a tag edit on a task.
pub fn is_task_write(tool: &str, args: &Value) -> bool {
    tasks::TOOLS.contains(&tool) || super::is_task_tag(tool, args)
}

/// `buildPreviewDiffResponse` for a task write: the task read through `tasks`, the owner the
/// write lands through.
pub fn preview_task_diff(
    tasks: &TasksService,
    tool: &str,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    Ok(response(tasks::task_preview(tasks, tool, args)?))
}

/// Whether `tool` is a project or status write, previewed by [`preview_project_diff`].
pub fn is_project_write(tool: &str) -> bool {
    projects::TOOLS.contains(&tool)
}

/// `buildPreviewDiffResponse` for a project or status write, read through `tasks`, the owner
/// the write lands through; a project delete counts its linked items in `open`.
pub fn preview_project_diff(
    tasks: &TasksService,
    open: &OpenVault,
    tool: &str,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    Ok(response(projects::project_preview(
        tasks, open, tool, args,
    )?))
}

/// Whether `tool` is an inbox write, previewed by [`preview_inbox_diff`].
pub fn is_inbox_write(tool: &str) -> bool {
    inbox::TOOLS.contains(&tool)
}

/// `buildPreviewDiffResponse` for an inbox write: the item read as `vault_get_inbox_item` reads
/// it, through the inbox the write lands in; `identity` opens it, as for the write.
pub fn preview_inbox_diff(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    tool: &str,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    let read = |id: &str| {
        let args = serde_json::json!({ "id": id });
        read_inbox::call("vault_get_inbox_item", &args, open, identity, now_ms())
    };
    let preview = inbox::inbox_preview(tool, args, read).map_err(PreviewError::InboxRead)?;
    Ok(response(preview))
}

/// Whether `tool` is a canvas write, previewed by [`preview_canvas_diff`] over the canvases.
pub fn is_canvas_write(tool: &str) -> bool {
    canvas::TOOLS.contains(&tool)
}

/// `buildPreviewDiffResponse` for a canvas write: the canvas read as `vault_read_canvas` reads
/// it, `identity` opening the vault's settings and canvases.
pub fn preview_canvas_diff(
    open: &OpenVault,
    identity: Arc<dyn SecureStore>,
    tool: &str,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    let preview = canvas::canvas_preview(open, identity, tool, args);
    Ok(response(preview.map_err(PreviewError::Canvas)?))
}

/// `buildPreviewDiffResponse` for `vault_desktop_write`: the operation, and for a file export the
/// note and the file it creates, kept out of every vault of `registry` and out of `data_dir` as the
/// write is.
pub fn preview_desktop_write(
    open: &OpenVault,
    registry: &VaultRegistry,
    data_dir: &Path,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    let title_of = |id: &str| Ok(read_note(open, id)?.map(|note| note.title));
    let roots = vault_roots(&open.path, registry);
    let preview = desktop::desktop_write(args, &roots, data_dir, title_of)?;
    Ok(response(preview))
}

/// `buildPreviewDiffResponse`: the preview of `tool` called with `args` over the open vault.
pub fn preview_diff(
    open: &OpenVault,
    notes: &NotesService,
    tool: &str,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    let note = || read_note(open, arg(args, "id").unwrap_or_default());
    let preview = match tool {
        "vault_create_note" => notes::create_note(args),
        "vault_update_note" => update_note(args, note()?)?,
        "vault_rename_note" => notes::rename_note(args, note()?),
        "vault_move_to_folder" => notes::move_note(args, note()?),
        "vault_delete_note" => {
            let id = arg(args, "id").unwrap_or_default();
            notes::delete_note(args, delete_target(open, id)?)
        }
        "vault_insert_at_cursor" => {
            notes::insert_at_cursor(args, |id| Ok(read_note(open, id)?.map(|note| note.title)))?
        }
        "vault_create_folder" => folders::create_folder(args),
        "vault_rename_folder" => folders::rename_folder(args),
        "vault_delete_folder" => {
            let listing = serde_json::json!({ "path": text(args, "path"), "recursive": true });
            let entries = read_notes::call("vault_list_folder", &listing, open)?;
            folders::delete_folder(args, &entries)
        }
        "vault_update_journal_entry" => {
            let day = notes.journal(open)?;
            let entry = journal::entry(open, &day, arg(args, "date").unwrap_or_default())?;
            update_journal_entry(args, entry.map(|entry| (entry.id, entry.content)))
        }
        _ if note_actions::TOOLS.contains(&tool) => {
            note_actions::preview_of(open, notes, tool, args)?
        }
        _ => return Err(PreviewError::NotPorted(tool.to_owned())),
    };
    Ok(response(preview))
}

fn response(preview: ChangePreview) -> PreviewDiffResponse {
    let body = preview.body.clone();
    PreviewDiffResponse {
        title: preview.item.title.clone(),
        current: body.as_ref().map(|b| b.current.clone()).unwrap_or_default(),
        candidate: body.map(|b| b.candidate).unwrap_or_default(),
        preview,
    }
}

/// The note as `notes.read` hands it to the builder.
struct StoredNote {
    title: String,
    context: Option<String>,
    body: String,
    tags: Vec<String>,
}

/// `notes.read` (`handles-adapter.ts:141`): a filed binary reads as its row with no body and no
/// tags, a markdown note as `vault_read_note` reads it; `None` when no note has the id.
fn read_note(open: &OpenVault, id: &str) -> Result<Option<StoredNote>, PreviewError> {
    let listed = open
        .vault
        .note_files()
        .listed_by_id(id)
        .map_err(NotesError::from)?;
    listed.map_or(Ok(None), |listed| stored(open, listed))
}

/// What `vault_delete_note` trashes: the row its write takes (`notes/delete.rs`, a note's or a
/// journal day's), read as `notes.read` reads it, so a day's card lists the day's words as
/// Electron's one `note_cache` lookup does. `None` when no row has the id, which the delete
/// refuses; a row with no live note or day has nothing to name, so no card is drawn for it.
fn delete_target(open: &OpenVault, id: &str) -> Result<Option<StoredNote>, PreviewError> {
    let files = open.vault.note_files();
    if files.by_id(id).map_err(NotesError::from)?.is_none() {
        return Ok(None);
    }
    let listed = files.entry_by_id(id).map_err(NotesError::from)?;
    let listed = listed.ok_or_else(|| PreviewError::NoteNotFound(id.to_owned()))?;
    stored(open, listed)
}

/// The listed note or day as `notes.read` hands it over.
fn stored(open: &OpenVault, listed: ListedNote) -> Result<Option<StoredNote>, PreviewError> {
    if !matches!(listed.file_type.as_str(), "" | "markdown") {
        return Ok(Some(StoredNote {
            context: folder_of(&listed.path),
            title: listed.title,
            body: String::new(),
            tags: Vec::new(),
        }));
    }
    Ok(read::get_entry(open, &listed.id)?.map(|note| StoredNote {
        context: folder_of(&note.path),
        title: note.title,
        body: note.content,
        tags: note.tags,
    }))
}

/// `str`: the argument when it is a string, else empty.
fn text(args: &Value, key: &str) -> String {
    arg(args, key).unwrap_or_default().to_owned()
}

/// `updateNote`: the stored body against it joined with the agent's text. The join is the
/// write's own ([`BodyMerge`]), so the candidate is the body the write lands.
fn update_note(args: &Value, note: Option<StoredNote>) -> Result<ChangePreview, PreviewError> {
    let id = arg(args, "id").unwrap_or_default();
    let note = note.ok_or_else(|| PreviewError::NoteNotFound(id.to_owned()))?;
    let merge = match arg(args, "mode") {
        Some("append") => BodyMerge::Append,
        Some("prepend") => BodyMerge::Prepend,
        _ => BodyMerge::Replace,
    };
    let candidate = merge.merged(
        &note.body,
        arg(args, "content_markdown").unwrap_or_default(),
    );
    Ok(body_preview(
        ChangePreviewItem {
            item_type: ChangePreviewItemType::Note,
            id: Some(id.to_owned()),
            title: note.title,
            context: note.context,
        },
        ChangePreviewIntent::Update,
        Vec::new(),
        note.body,
        candidate,
    ))
}

/// `updateJournalEntry`: the day's body against the agent's, or against itself when the call
/// only tags the day. `entry` is the day's `(id, body)`, `None` for a day with no file.
fn update_journal_entry(args: &Value, entry: Option<(String, String)>) -> ChangePreview {
    let (id, current) = entry.map_or((None, String::new()), |(id, body)| (Some(id), body));
    let candidate = match args.get("content_markdown") {
        None => current.clone(),
        Some(next) => next.as_str().unwrap_or_default().to_owned(),
    };
    let fields = optional_field("tags", None, args.get("tags"));
    body_preview(
        ChangePreviewItem {
            item_type: ChangePreviewItemType::Journal,
            id,
            title: arg(args, "date").unwrap_or_default().to_owned(),
            context: None,
        },
        ChangePreviewIntent::Update,
        fields.into_iter().collect(),
        current,
        candidate,
    )
}

fn body_preview(
    item: ChangePreviewItem,
    intent: ChangePreviewIntent,
    fields: Vec<ChangePreviewField>,
    current: String,
    candidate: String,
) -> ChangePreview {
    ChangePreview {
        body: Some(ChangePreviewBody { current, candidate }),
        fields,
        ..preview(PreviewKind::Body, item, intent)
    }
}

/// A metadata change: its one row, none when the write would not move the value.
fn fields_preview(
    item: ChangePreviewItem,
    intent: ChangePreviewIntent,
    row: Option<ChangePreviewField>,
) -> ChangePreview {
    ChangePreview {
        fields: row.into_iter().collect(),
        ..preview(PreviewKind::Fields, item, intent)
    }
}

/// A delete, with what it takes along.
fn loss_preview(item: ChangePreviewItem, loss: Vec<String>) -> ChangePreview {
    ChangePreview {
        loss,
        destructive: true,
        ..preview(PreviewKind::Loss, item, ChangePreviewIntent::Delete)
    }
}

/// `make`: the preview with no rows, body or loss.
fn preview(
    kind: PreviewKind,
    item: ChangePreviewItem,
    intent: ChangePreviewIntent,
) -> ChangePreview {
    ChangePreview {
        kind,
        item,
        intent,
        fields: Vec::new(),
        body: None,
        loss: Vec::new(),
        destructive: false,
    }
}

#[cfg(test)]
#[path = "preview_tests.rs"]
mod tests;

#[cfg(test)]
mod write_tests;
