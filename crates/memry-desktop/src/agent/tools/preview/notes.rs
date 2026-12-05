//! The note builders of `preview/build-change-preview.ts`: `createNote` (`:109`), `renameNote`
//! (`:159`), `moveNote` (`:173`) and `deleteNote` (`:187`). Each takes the note as `notes.read`
//! hands it over ([`StoredNote`]), `None` when it is gone; only the update refuses a missing one.

use serde_json::Value;

use super::format::{count_words, display_value, excerpt, field};
use super::{
    ChangePreview, ChangePreviewIntent as Intent, ChangePreviewItem, ChangePreviewItemType,
    StoredNote, body_preview, fields_preview, loss_preview, text,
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
    if note.tags > 0 {
        loss.push(format!("tags:{}", note.tags));
    }
    if let Some(body) = excerpt(&note.body) {
        loss.push(format!("excerpt:{body}"));
    }
    loss_preview(note_item(Some(id), note.title, note.context), loss)
}
