//! `desktopWrite` (`preview/build-change-preview.ts:804-815`): `vault_desktop_write` passes an
//! operation through, so its card names the operation and how many arguments it takes. Tauri-only
//! (#3551): a file export also names the note and the file it creates, the target the export
//! writes ([`export_request`]), so the user approves the file, not only the operation.

use std::path::Path;

use serde_json::{Value, json};

use super::format::field;
use super::{
    ChangePreview, ChangePreviewIntent, ChangePreviewItem, ChangePreviewItemType, PreviewError,
    fields_preview,
};
use crate::agent::tools::{export_request, file_export};

/// The card of a `vault_desktop_write` call. `title_of` names a note by id, `None` when no note
/// has it; `vault_root` and `data_dir` confine an export's file as the write does.
pub(super) fn desktop_write(
    args: &Value,
    vault_root: &Path,
    data_dir: &Path,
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
    if let Some(format) = file_export(args) {
        let request =
            export_request(args, format, vault_root, data_dir).map_err(PreviewError::Refused)?;
        let id = request.input["noteId"].as_str().unwrap_or_default();
        let title = title_of(id)?.ok_or_else(|| PreviewError::NoteNotFound(id.to_owned()))?;
        let path = json!(request.target.to_string_lossy());
        fields.extend(field("outputPath", None, Some(&path)));
        fields.extend(field("note", None, Some(&json!(title))));
        item.id = Some(id.to_owned());
        item.title = title;
    }
    let mut preview = fields_preview(item, ChangePreviewIntent::Update, None);
    preview.fields = fields;
    Ok(preview)
}
