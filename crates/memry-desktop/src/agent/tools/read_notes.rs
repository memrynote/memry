//! The note search and folder listing tools: `notes.search` and `folders.list` of Electron's
//! `tools/handles-adapter.ts`, over the grouped search and the note list the `search:*` and
//! `notes:*` commands use.

use memry_core::domain::search::grouped::GroupedQuery;
use memry_core::domain::search::{SearchFilter, SearchType};
use serde_json::{Map, Value, json};

use super::{arg, internal};
use crate::agent::mcp::{ToolError, ToolErrorCode};
use crate::notes::view::NoteListOptions;
use crate::notes::{folders, read};
use crate::search::view::{self, SearchResultMetadata, Tags};
use crate::session::OpenVault;
use crate::vault::file_types::FileType;

pub const TOOLS: [&str; 2] = ["vault_search_notes", "vault_list_folder"];

/// `listNotes`'s page in Electron's folder listing.
const FOLDER_NOTES: u32 = 1000;

pub fn call(tool: &str, args: &Value, open: &OpenVault) -> Result<Vec<Value>, ToolError> {
    match tool {
        "vault_search_notes" => search(args, open),
        "vault_list_folder" => list_folder(args, open),
        _ => unreachable!("{tool} is not a note read tool"),
    }
}

/// Whether a reply item of [`call`] is a note, so it carries a sync state.
pub fn is_note(tool: &str, item: &Value) -> bool {
    tool != "vault_list_folder" || item.get("kind").and_then(Value::as_str) == Some("note")
}

/// `normalizeFolderPath`: no leading or trailing slashes.
fn normalized(path: &str) -> &str {
    path.trim_matches('/')
}

/// `folderPathFromNotePath`: the note's folder, `None` at the vault root.
pub(super) fn folder_of(note_path: &str) -> Option<String> {
    let parent = note_path.rsplit_once('/').map_or("", |(parent, _)| parent);
    Some(normalized(parent).to_owned()).filter(|folder| !folder.is_empty())
}

/// `isDirectChild`.
fn is_direct_child(base: &str, candidate: &str) -> bool {
    let (base, candidate) = (normalized(base), normalized(candidate));
    if base.is_empty() {
        return !candidate.contains('/');
    }
    candidate
        .strip_prefix(base)
        .and_then(|rest| rest.strip_prefix('/'))
        .is_some_and(|rest| !rest.contains('/'))
}

fn file_type_name(file_type: Option<FileType>) -> Value {
    serde_json::to_value(file_type.unwrap_or(FileType::Markdown)).unwrap_or(json!("markdown"))
}

fn with_icon(mut item: Map<String, Value>, icon: Option<String>) -> Value {
    if let Some(icon) = icon.filter(|icon| !icon.is_empty()) {
        item.insert("icon".to_owned(), Value::String(icon));
    }
    Value::Object(item)
}

fn search(args: &Value, open: &OpenVault) -> Result<Vec<Value>, ToolError> {
    let note_file_types = args
        .get("file_types")
        .and_then(Value::as_array)
        .map(|types| {
            types
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default();
    let limit = args.get("limit").and_then(Value::as_u64).unwrap_or(10);
    let query = GroupedQuery {
        text: arg(args, "query").unwrap_or_default().to_owned(),
        filter: SearchFilter {
            types: vec![SearchType::Note],
            modified: None,
            tags: Vec::new(),
        },
        project_id: None,
        folder_path: arg(args, "folder_id")
            .map(normalized)
            .filter(|folder| !folder.is_empty())
            .map(str::to_owned),
        note_file_types,
        limit: usize::try_from(limit).unwrap_or(usize::MAX),
    };
    let response = open.search.grouped(&query, &[]).map_err(internal)?;
    // A note read that failed is the tool's error, never "no notes": the index needs the app's
    // repair, and the agent must not take the empty list as the vault's answer.
    if let Some((_, error)) = response.failed.first() {
        return Err(internal(format!(
            "The search index cannot be read: {error}"
        )));
    }
    let notes = response
        .groups
        .into_iter()
        .filter(|group| group.kind == SearchType::Note)
        .flat_map(|group| group.results)
        .map(|found| {
            let note = view::item(found, &Tags::new());
            let (folder_path, file_type, icon) = match note.metadata {
                SearchResultMetadata::Note(meta) => {
                    (folder_of(&meta.path), meta.file_type, meta.emoji)
                }
                _ => (None, "markdown".to_owned(), None),
            };
            let mut item = Map::new();
            item.insert("id".to_owned(), json!(note.id));
            item.insert("title".to_owned(), json!(note.title));
            item.insert("snippet".to_owned(), json!(note.snippet));
            item.insert("folder_path".to_owned(), json!(folder_path));
            item.insert("file_type".to_owned(), json!(file_type));
            with_icon(item, icon)
        })
        .collect();
    Ok(notes)
}

fn list_folder(args: &Value, open: &OpenVault) -> Result<Vec<Value>, ToolError> {
    let base = normalized(
        arg(args, "path")
            .or_else(|| arg(args, "id"))
            .unwrap_or_default(),
    );
    let recursive = args.get("recursive").and_then(Value::as_bool) == Some(true);
    let folders: Vec<String> = folders::list(open)
        .map_err(internal)?
        .into_iter()
        .map(|folder| normalized(&folder.path).to_owned())
        .filter(|folder| !folder.is_empty())
        .collect();
    if !base.is_empty() && !folders.iter().any(|folder| folder == base) {
        let mut details = Map::new();
        details.insert("path".to_owned(), json!(base));
        return Err(ToolError::new(
            ToolErrorCode::NotFound,
            format!(
                "Folder not found: {base}. List the vault root (omit path) to see the folders that exist."
            ),
        )
        .with_details(details));
    }
    let mut entries: Vec<Value> = folders
        .into_iter()
        .filter(|folder| match (base.is_empty(), recursive) {
            (true, true) => true,
            (false, true) => folder.starts_with(&format!("{base}/")),
            (_, false) => is_direct_child(base, folder),
        })
        .map(|folder| {
            let name = folder.rsplit('/').next().unwrap_or_default().to_owned();
            json!({ "kind": "folder", "id": folder, "name": name, "path": folder })
        })
        .collect();
    let options = NoteListOptions {
        folder: Some(base.to_owned()).filter(|folder| !folder.is_empty()),
        limit: Some(FOLDER_NOTES),
        offset: Some(0),
        ..NoteListOptions::default()
    };
    let notes = read::list(open, &options).map_err(internal)?.notes;
    for note in notes {
        let path = normalized(&note.path).to_owned();
        if !recursive && !is_direct_child(base, &path) {
            continue;
        }
        let markdown = matches!(note.file_type, None | Some(FileType::Markdown));
        let mut item = Map::new();
        item.insert(
            "kind".to_owned(),
            json!(if markdown { "note" } else { "file" }),
        );
        item.insert("id".to_owned(), json!(note.id));
        item.insert("name".to_owned(), json!(note.title));
        item.insert("path".to_owned(), json!(path));
        item.insert("file_type".to_owned(), file_type_name(note.file_type));
        entries.push(with_icon(item, note.emoji));
    }
    Ok(entries)
}

#[cfg(test)]
mod tests {
    use super::{folder_of, is_direct_child};

    #[test]
    fn folder_paths_follow_electron() {
        assert_eq!(folder_of("Work/Plans/a.md").as_deref(), Some("Work/Plans"));
        assert_eq!(folder_of("a.md"), None);
        assert!(is_direct_child("", "Work"));
        assert!(!is_direct_child("", "Work/Plans"));
        assert!(is_direct_child("Work", "Work/a.md"));
        assert!(!is_direct_child("Work", "Work/Plans/a.md"));
        assert!(!is_direct_child("Work", "Workshop/a.md"));
    }
}
