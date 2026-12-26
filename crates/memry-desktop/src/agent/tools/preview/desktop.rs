//! `desktopWrite` (`preview/build-change-preview.ts:804-815`): `vault_desktop_write` passes an
//! operation through, so its card names the operation and how many arguments it takes. For a note
//! export (`notes.exportPdf` / `notes.exportHtml`), the card also names the note being exported;
//! the destination file is never supplied by the agent and is picked by the user in the save
//! dialog after approval (#7292).

use serde_json::{Value, json};

use super::format::field;
use super::{
    ChangePreview, ChangePreviewIntent, ChangePreviewItem, ChangePreviewItemType, PreviewError,
    fields_preview,
};
use crate::agent::tools::{export_input, file_export};

/// The card of a `vault_desktop_write` call. `title_of` names a note by id, `None` when no note
/// has it.
pub(super) fn desktop_write(
    args: &Value,
    title_of: impl Fn(&str) -> Result<Option<String>, PreviewError>,
) -> Result<ChangePreview, PreviewError> {
    let operation = args.get("operation");
    let arguments = json!(args["args"].as_array().map_or(0, Vec::len));
    let mut fields: Vec<_> = [
        field("operation", None, operation),
        field("arguments", None, Some(&arguments)),
    ]
    .into_iter()
    .flatten()
    .collect();
    let mut item = ChangePreviewItem {
        item_type: ChangePreviewItemType::Note,
        id: None,
        title: operation
            .and_then(Value::as_str)
            .unwrap_or("desktop")
            .to_owned(),
        context: None,
    };
    if file_export(args).is_some() {
        let input = export_input(args).map_err(PreviewError::Refused)?;
        let id = input["noteId"].as_str().unwrap_or_default();
        let title = title_of(id)?.ok_or_else(|| PreviewError::NoteNotFound(id.to_owned()))?;
        fields.extend(field("note", None, Some(&json!(title))));
        item.id = Some(id.to_owned());
        item.title = title;
    }
    let mut preview = fields_preview(item, ChangePreviewIntent::Update, None);
    preview.fields = fields;
    Ok(preview)
}
