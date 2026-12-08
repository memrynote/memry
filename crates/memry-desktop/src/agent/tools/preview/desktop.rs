//! `desktopWrite` (`preview/build-change-preview.ts:804-815`): `vault_desktop_write` passes an
//! operation through, so its card names the operation and how many arguments it takes. Tauri-only
//! (#3551): a file export also names the note and the file it creates, the target the export
//! writes ([`export_request`]), so the user approves the file, not only the operation.

use std::path::{Path, PathBuf};

use serde_json::{Value, json};

use super::format::field;
use super::{
    ChangePreview, ChangePreviewIntent, ChangePreviewItem, ChangePreviewItemType, PreviewError,
    fields_preview,
};
use crate::agent::tools::{export_request, file_export};

/// The card of a `vault_desktop_write` call. `title_of` names a note by id, `None` when no note
/// has it; `vault_roots` and `data_dir` confine an export's file as the write does.
pub(super) fn desktop_write(
    args: &Value,
    vault_roots: &[PathBuf],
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
            export_request(args, format, vault_roots, data_dir).map_err(PreviewError::Refused)?;
        let id = request.input["noteId"].as_str().unwrap_or_default();
        let title = title_of(id)?.ok_or_else(|| PreviewError::NoteNotFound(id.to_owned()))?;
        let path = json!(shown(&request.target));
        fields.extend(field("outputPath", None, Some(&path)));
        fields.extend(field("note", None, Some(&json!(title))));
        item.id = Some(id.to_owned());
        item.title = title;
    }
    let mut preview = fields_preview(item, ChangePreviewIntent::Update, None);
    preview.fields = fields;
    Ok(preview)
}

/// `path` as the user reads it: a Windows path without the `\\?\` verbatim prefix `canonicalize`
/// adds, a UNC share as `\\server\share`. Display only; the write keeps the verbatim path.
fn shown(path: &Path) -> String {
    let path = path.to_string_lossy();
    if let Some(share) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{share}")
    } else if let Some(local) = path.strip_prefix(r"\\?\") {
        local.to_owned()
    } else {
        path.into_owned()
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::shown;

    #[test]
    fn the_card_shows_a_windows_path_without_its_verbatim_prefix() {
        for (path, card) in [
            (r"\\?\C:\Users\kaan\plan.pdf", r"C:\Users\kaan\plan.pdf"),
            (r"\\?\UNC\nas\docs\plan.pdf", r"\\nas\docs\plan.pdf"),
            ("/Users/kaan/plan.pdf", "/Users/kaan/plan.pdf"),
        ] {
            assert_eq!(shown(Path::new(path)), card);
        }
    }
}
