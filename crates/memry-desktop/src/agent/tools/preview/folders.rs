//! The folder builders of `preview/build-change-preview.ts`: `createFolder` (`:211`),
//! `renameFolder` (`:220`) and `deleteFolder` (`:229`). The paths print as the call spells them.

use serde_json::Value;

use super::format::field;
use super::{
    ChangePreview, ChangePreviewIntent as Intent, ChangePreviewItem, ChangePreviewItemType,
    fields_preview, loss_preview, text,
};

fn folder_item(title: String) -> ChangePreviewItem {
    ChangePreviewItem {
        item_type: ChangePreviewItemType::Folder,
        id: None,
        title,
        context: None,
    }
}

/// `createFolder`: the new path.
pub(super) fn create_folder(args: &Value) -> ChangePreview {
    let row = field("path", None, args.get("path"));
    fields_preview(folder_item(text(args, "path")), Intent::Create, row)
}

/// `renameFolder`: the path row, named by the new path.
pub(super) fn rename_folder(args: &Value) -> ChangePreview {
    let row = field("path", args.get("old_path"), args.get("new_path"));
    fields_preview(folder_item(text(args, "new_path")), Intent::Move, row)
}

/// `deleteFolder`: how many notes, files and folders go with it, from `entries`, the
/// recursive `vault_list_folder` listing of the folder.
pub(super) fn delete_folder(args: &Value, entries: &[Value]) -> ChangePreview {
    let count = |kind: &str| {
        entries
            .iter()
            .filter(|entry| entry.get("kind").and_then(Value::as_str) == Some(kind))
            .count()
    };
    let loss = [("notes", "note"), ("files", "file"), ("folders", "folder")]
        .into_iter()
        .map(|(label, kind)| (label, count(kind)))
        .filter(|(_, held)| *held > 0)
        .map(|(label, held)| format!("{label}:{held}"))
        .collect();
    loss_preview(folder_item(text(args, "path")), loss)
}
