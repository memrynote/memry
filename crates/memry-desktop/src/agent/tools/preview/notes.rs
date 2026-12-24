//! The note builders of `preview/build-change-preview.ts`: `createNote` (`:109`), `renameNote`
//! (`:159`), `moveNote` (`:173`) and `deleteNote` (`:187`), and `insertAtCursor` of
//! `note-action-previews.ts`. Each takes the note as `notes.read` hands it over ([`StoredNote`]),
//! `None` when it is gone; only the update refuses a missing one.

use serde_json::Value;

use super::format::{count_words, display_value, excerpt, field};
use super::{
    ChangePreview, ChangePreviewIntent as Intent, ChangePreviewItem, ChangePreviewItemType,
    PreviewError, StoredNote, body_preview, fields_preview, loss_preview, text,
};

fn note_item(id: Option<String>, title: String, context: Option<String>) -> ChangePreviewItem {
    ChangePreviewItem {
        item_type: ChangePreviewItemType::Note,
        id,
        title,
        context,
    }
}

/// `createNote`: the new body against nothing, and the tags it starts with.
pub(super) fn create_note(args: &Value) -> ChangePreview {
    let context = args.get("folder_path").and_then(display_value);
    body_preview(
        note_item(None, text(args, "title"), context),
        Intent::Create,
        field("tags", None, args.get("tags")).into_iter().collect(),
        String::new(),
        text(args, "content_markdown"),
    )
}

/// `renameNote`: the title row; a note that is gone is named by the new title.
pub(super) fn rename_note(args: &Value, note: Option<StoredNote>) -> ChangePreview {
    let before = note.as_ref().map(|note| Value::String(note.title.clone()));
    let row = field("title", before.as_ref(), args.get("title"));
    let (title, context) = note.map_or_else(
        || (text(args, "title"), None),
        |note| (note.title, note.context),
    );
    let item = note_item(Some(text(args, "id")), title, context);
    fields_preview(item, Intent::Update, row)
}

/// `moveNote`: the folder row; a note that is gone is named by its id.
pub(super) fn move_note(args: &Value, note: Option<StoredNote>) -> ChangePreview {
    let id = text(args, "id");
    let before = note
        .as_ref()
        .and_then(|note| note.context.clone())
        .map(Value::String);
    let row = field("folder", before.as_ref(), args.get("folder_path"));
    let (title, context) =
        note.map_or_else(|| (id.clone(), None), |note| (note.title, note.context));
    fields_preview(note_item(Some(id), title, context), Intent::Move, row)
}

/// `deleteNote`: what goes with the note, its word and tag counts and the start of its body.
pub(super) fn delete_note(args: &Value, note: Option<StoredNote>) -> ChangePreview {
    let id = text(args, "id");
    let Some(note) = note else {
        return loss_preview(note_item(Some(id.clone()), id, None), Vec::new());
    };
    let mut loss = vec![format!("words:{}", count_words(&note.body))];
    if !note.tags.is_empty() {
        loss.push(format!("tags:{}", note.tags.len()));
    }
    if let Some(body) = excerpt(&note.body) {
        loss.push(format!("excerpt:{body}"));
    }
    loss_preview(note_item(Some(id), note.title, note.context), loss)
}

/// `insertAtCursor` (`note-action-previews.ts:84-106`): the text the insert adds, each note link
/// as `[[title]]`; `title_of` names a note, `None` when it is gone, which shows its id instead.
pub(super) fn insert_at_cursor(
    args: &Value,
    title_of: impl Fn(&str) -> Result<Option<String>, PreviewError>,
) -> Result<ChangePreview, PreviewError> {
    let items = args.get("items").and_then(Value::as_array);
    let mut parts = Vec::new();
    for item in items.into_iter().flatten() {
        if item.get("type").and_then(Value::as_str) == Some("text") {
            parts.push(text(item, "text"));
            continue;
        }
        let note_id = text(item, "note_id");
        let title = title_of(&note_id)?.unwrap_or(note_id);
        parts.push(format!("[[{title}]]"));
    }
    let id = text(args, "id");
    let title = title_of(&id)?.unwrap_or_else(|| id.clone());
    let row = field("insert", None, Some(&Value::String(parts.join(" "))));
    Ok(fields_preview(
        note_item(Some(id), title, None),
        Intent::Update,
        row,
    ))
}
