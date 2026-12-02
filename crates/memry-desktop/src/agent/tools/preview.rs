//! The preview an approval card draws for a pending write (`agent:previewDiff`): the port of
//! Electron's `agent/preview/` (`buildPreviewDiffResponse`, `preview/index.ts:16`) for the
//! in-page review tools, `vault_update_note` and `vault_update_journal_entry`. Each builder reads
//! the item through the owner its write uses, so the "before" is what the write lands on. The
//! other tools have no builder here yet and answer [`PreviewError::NotPorted`].

use serde::Serialize;
use serde_json::Value;
use thiserror::Error;

use super::arg;
use super::read_notes::folder_of;
use crate::agent::runtime::PreviewKind;
use crate::journal;
use crate::notes::agent_update::BodyMerge;
use crate::notes::error::NotesError;
use crate::notes::read;
use crate::notes::service::NotesService;
use crate::session::OpenVault;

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
}

/// `buildPreviewDiffResponse`: the preview of `tool` called with `args` over the open vault.
pub fn preview_diff(
    open: &OpenVault,
    notes: &NotesService,
    tool: &str,
    args: &Value,
) -> Result<PreviewDiffResponse, PreviewError> {
    let preview = match tool {
        "vault_update_note" => {
            let id = arg(args, "id").unwrap_or_default();
            let note = read::get(open, id, None)?.map(|note| StoredNote {
                context: folder_of(&note.path),
                title: note.title,
                body: note.content,
            });
            update_note(args, note)?
        }
        "vault_update_journal_entry" => {
            let day = notes.journal(open)?;
            let entry = journal::entry(open, &day, arg(args, "date").unwrap_or_default())?;
            update_journal_entry(args, entry.map(|entry| (entry.id, entry.content)))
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
    let fields = optional_field("tags", &Value::Null, args.get("tags"));
    body_preview(
        ChangePreviewItem {
            item_type: ChangePreviewItemType::Journal,
            id,
            title: arg(args, "date").unwrap_or_default().to_owned(),
            context: None,
        },
        fields.into_iter().collect(),
        current,
        candidate,
    )
}

fn body_preview(
    item: ChangePreviewItem,
    fields: Vec<ChangePreviewField>,
    current: String,
    candidate: String,
) -> ChangePreview {
    ChangePreview {
        kind: PreviewKind::Body,
        item,
        intent: ChangePreviewIntent::Update,
        fields,
        body: Some(ChangePreviewBody { current, candidate }),
        loss: Vec::new(),
        destructive: false,
    }
}

/// `optionalField` (`preview/format.ts:61`): no row for a key the call left out.
fn optional_field(key: &str, before: &Value, after: Option<&Value>) -> Option<ChangePreviewField> {
    let (before, after) = (display_value(before), display_value(after?));
    (before != after).then(|| ChangePreviewField {
        key: key.to_owned(),
        before,
        after,
    })
}

/// `displayValue` (`preview/format.ts:26`): a value as a field row prints it, `None` for unset.
fn display_value(value: &Value) -> Option<String> {
    match value {
        Value::Null | Value::Object(_) => None,
        Value::String(text) => Some(text.trim().to_owned()).filter(|text| !text.is_empty()),
        Value::Number(number) => Some(js_number(number)),
        Value::Bool(flag) => Some(flag.to_string()),
        Value::Array(entries) => {
            let parts: Vec<String> = entries.iter().filter_map(display_value).collect();
            (!parts.is_empty()).then(|| parts.join(", "))
        }
    }
}

/// `String(n)` for a JSON number: an integral float prints without its `.0`.
fn js_number(number: &serde_json::Number) -> String {
    match number.as_f64() {
        Some(float) if number.is_f64() && float.fract() == 0.0 && float.abs() < 1e15 => {
            format!("{}", float as i64)
        }
        _ => number.to_string(),
    }
}

#[cfg(test)]
#[path = "preview_tests.rs"]
mod tests;
