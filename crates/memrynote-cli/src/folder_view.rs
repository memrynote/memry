//! `folder-view` (`runFolderView`, `apps/cli/src/cli-commands-vault.ts:456-528`; the service is
//! `apps/cli/src/app-core/folder-view.ts`). A folder's views, formulas and summaries live in its
//! `.folder.md`, which `memry_desktop::vault::folder_file` owns: the reads take what it parses,
//! and `set-config`, `set-view` and `delete-view` edit the file through its update, under its
//! lock and its check that no other writer changed the file since it was read. The rows are the
//! `notes list` records ([`crate::notes::list`]).

use std::cmp::Ordering;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io::Write as _;

use memry_core::domain::note_properties::StoredProperty;
use memry_core::domain::task_filter::locale_compare;
use memry_core::markdown::frontmatter::js_trim;
use memry_desktop::folder_view::{with_view, without_view};
use memry_desktop::vault::folder_file::{self, FolderFile, FolderFileError};
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, storage_error};
use crate::folders::{normalize_path, walk_tree};
use crate::note_record::{frontmatter_properties, read_parallel, record};
use crate::notes::{self, find};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, parse_object_value, require_first};
use crate::vault::vault_folder;
use crate::{CliError, CliIo, CliResult};

/// The usage error of `runFolderView` (`cli-commands-vault.ts:524-526`).
const USAGE: &str = "Usage: memrynote [--vault <path>] folder-view config|set-config|views|set-view|delete-view|list|properties|suggestions|exists";

/// The action `folderConfigFile` names in its refusals.
const ACTION: &str = "open folder view";

/// The most rows `properties` and `suggestions` read (`limit: 10000`).
const ALL_ROWS: f64 = 10000.0;

impl From<FolderFileError> for CliError {
    fn from(error: FolderFileError) -> Self {
        CliError(error.to_string())
    }
}

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let folder_arg = || require_first(&parsed.positionals, "folder path");
    let success = json!({ "success": true });
    let value = match parsed.subcommand.as_deref() {
        Some("config") => config(vault, folder_arg()?)?,
        Some("set-config") => {
            let folder = folder_arg()?;
            let next = parse_object_value(second(parsed), "folder view config")?;
            let folder = vault_folder(&vault.root, folder, ACTION)?;
            folder_file::try_update(&vault.root, &folder, |file| {
                file.merge(&next).map_err(CliError)
            })?;
            success
        }
        Some("views") => views(vault, folder_arg()?)?,
        Some("set-view") => {
            let folder = folder_arg()?;
            let view = Value::Object(parse_object_value(second(parsed), "folder view")?);
            set_view(vault, folder, view)?;
            success
        }
        Some("delete-view") => {
            let folder = vault_folder(&vault.root, folder_arg()?, ACTION)?;
            let name = second(parsed).unwrap_or_default();
            folder_file::try_update(&vault.root, &folder, |file| {
                file.set_views(&without_view(file.view_list(), name));
                Ok::<_, CliError>(())
            })?;
            success
        }
        Some("list") => {
            let folder = folder_arg()?;
            let limit = parse_number(parsed.flags.get("limit"), 100.0)?;
            let offset = parse_number(parsed.flags.get("offset"), 0.0)?;
            list(vault, folder, limit, offset)?
        }
        Some("properties") => properties(vault, folder_arg()?)?,
        Some("suggestions") => {
            let id = require_first(&parsed.positionals, "note id")?;
            json!({ "suggestions": suggestions(vault, id)? })
        }
        Some("exists") => {
            let folder = folder_arg()?;
            let exists = vault.root.join(normalize_path(folder)).is_dir();
            json!({ "exists": exists })
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn second(parsed: &ParsedCli) -> Option<&str> {
    parsed.positionals.get(1).map(String::as_str)
}

/// `DEFAULT_VIEW`, shown for a folder with no saved view.
fn default_view() -> Value {
    json!({
        "name": "Default",
        "type": "table",
        "default": true,
        "columns": [
            { "id": "title", "width": 250 },
            { "id": "folder", "width": 120 },
            { "id": "tags", "width": 150 },
            { "id": "modified", "width": 130 },
        ],
    })
}

/// `readConfig`: the folder's file, checked as `folderConfigFile` checks it; a file that is
/// missing or cannot be read is none, as its `catch` reads it. One that cannot be read is
/// named on stderr, past the command's output, as `ensureVaultLayout`'s warnings are.
fn read(vault: &VaultContext, folder: &str) -> Result<Option<FolderFile>, CliError> {
    let folder = vault_folder(&vault.root, folder, ACTION)?;
    match folder_file::read(&vault.root, &folder) {
        Ok(file) => Ok(file),
        Err(error) => {
            let _ = writeln!(
                std::io::stderr().lock(),
                "Warning: {error}; read as a folder with no settings, and left as it is."
            );
            Ok(None)
        }
    }
}

/// `normalizeConfig`: the modelled keys a file holds, `path` first. `inherit` is shown only when
/// the file names it.
fn normalized(folder: &str, file: &FolderFile) -> Map<String, Value> {
    let config = file.config();
    let mut out = Map::new();
    out.insert("path".into(), folder.into());
    let keys = [
        ("icon", config.icon.map(Value::from)),
        ("template", config.template.map(Value::from)),
        (
            "inherit",
            file.names_inherit().then_some(config.inherit.into()),
        ),
        ("views", config.views),
        ("formulas", config.formulas),
        ("properties", config.properties),
        ("summaries", config.summaries),
    ];
    for (key, value) in keys {
        if let Some(value) = value {
            out.insert(key.into(), value);
        }
    }
    out
}

/// The saved views when there is at least one.
fn saved_views(file: Option<&FolderFile>) -> Option<Vec<Value>> {
    file.map(FolderFile::view_list)
        .filter(|views| !views.is_empty())
}

/// `getConfig`.
fn config(vault: &VaultContext, folder: &str) -> Result<Value, CliError> {
    let file = read(vault, folder)?;
    Ok(
        match file.as_ref().filter(|f| saved_views(Some(f)).is_some()) {
            Some(file) => json!({ "config": normalized(folder, file), "isDefault": false }),
            None => json!({
                "config": { "path": folder, "views": [default_view()] },
                "isDefault": true,
            }),
        },
    )
}

/// `getViews`: the saved views, else the default one, and the first marked `default`.
fn views(vault: &VaultContext, folder: &str) -> Result<Value, CliError> {
    let views = saved_views(read(vault, folder)?.as_ref()).unwrap_or_else(|| vec![default_view()]);
    let default_index = views
        .iter()
        .position(|view| view.get("default").is_some_and(truthy))
        .unwrap_or(0);
    Ok(json!({ "views": views, "defaultIndex": default_index }))
}

/// `setView`: a view needs a name with text; it replaces the view of that name or goes last.
fn set_view(vault: &VaultContext, folder: &str, view: Value) -> CliResult {
    let named = view
        .get("name")
        .and_then(Value::as_str)
        .is_some_and(|name| !js_trim(name).is_empty());
    if !named {
        return Err("Folder view name is required".into());
    }
    let folder = vault_folder(&vault.root, folder, ACTION)?;
    folder_file::try_update(&vault.root, &folder, |file| {
        let views =
            with_view(file.view_list(), view, None).map_err(|error| CliError(error.to_string()))?;
        file.set_views(&views);
        Ok::<_, CliError>(())
    })?;
    Ok(())
}

/// JavaScript truthiness of a JSON value.
fn truthy(value: &Value) -> bool {
    match value {
        Value::Null => false,
        Value::Bool(flag) => *flag,
        Value::Number(number) => number.as_f64().is_some_and(|n| n != 0.0),
        Value::String(text) => !text.is_empty(),
        Value::Array(_) | Value::Object(_) => true,
    }
}

/// `listWithProperties`: `limit` rows from `offset` of the `notes list` rows under `folder`,
/// one more read to tell whether more follow.
fn list(vault: &VaultContext, folder: &str, limit: f64, offset: f64) -> Result<Value, CliError> {
    let rows = notes::list(vault, Some(folder), offset + limit + 1.0)?;
    let (start, end) = (
        js_index(offset, rows.len()),
        js_index(offset + limit, rows.len()),
    );
    let selected: Vec<Value> = rows
        .get(start..end.max(start))
        .unwrap_or_default()
        .iter()
        .map(|note| {
            let field = |key: &str| note.get(key).cloned().unwrap_or(Value::Null);
            let path = note.get("path").and_then(Value::as_str).unwrap_or_default();
            json!({
                "id": field("id"),
                "path": path,
                "title": field("title"),
                "folder": relative_folder(path, folder),
                "tags": field("tags"),
                "created": field("createdAt"),
                "modified": field("modifiedAt"),
                "wordCount": field("wordCount"),
                "properties": field("properties"),
            })
        })
        .collect();
    let has_more = rows.len() as f64 > offset + limit;
    Ok(json!({ "notes": selected, "total": rows.len(), "hasMore": has_more }))
}

/// The index `Array.prototype.slice` takes for `at`: truncated, from the end when negative,
/// within `0..=len`.
fn js_index(at: f64, len: usize) -> usize {
    let at = at.trunc();
    if at < 0.0 {
        (len as f64 + at).max(0.0) as usize
    } else {
        at.min(len as f64) as usize
    }
}

/// `path.posix.dirname`.
fn dirname(path: &str) -> &str {
    let trimmed = path.trim_end_matches('/');
    if path.is_empty() {
        return ".";
    }
    if trimmed.is_empty() {
        return "/";
    }
    match trimmed.rfind('/') {
        None => ".",
        Some(at) => match trimmed[..at].trim_end_matches('/') {
            "" => "/",
            dir => dir,
        },
    }
}

/// `relativeFolder`: where a listed note sits below `folder`, as `/` or `/<sub>`. The row's
/// path loses a leading `notes`, as the TypeScript's `^notes\/?` does.
fn relative_folder(path: &str, folder: &str) -> String {
    let folder = normalize_path(folder);
    let without_root = match path.strip_prefix("notes") {
        Some(rest) => rest.strip_prefix('/').unwrap_or(rest),
        None => path,
    };
    let dir = dirname(without_root);
    if folder.is_empty() {
        return format!("/{dir}");
    }
    if dir == folder {
        return "/".into();
    }
    match dir.strip_prefix(&format!("{folder}/")) {
        Some(below) => format!("/{below}"),
        None => "/".into(),
    }
}

/// `inferPropertyType`.
fn property_type(value: &Value) -> &'static str {
    match value {
        Value::Number(_) => "number",
        Value::Bool(_) => "checkbox",
        Value::Array(_) => "multiselect",
        Value::String(text) if is_date(text) => "date",
        _ => "text",
    }
}

/// `/^\d{4}-\d{2}-\d{2}/`.
fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() >= 10
        && bytes[..10].iter().enumerate().all(|(at, byte)| match at {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

/// Returns `Some(kind)` when `prop` from `index.db` `note_properties` uniquely determines
/// [`property_type`]'s raw-YAML kind, and `None` when a disk frontmatter read is needed to
/// disambiguate (for example, `"[1, 2]"` vs `[1, 2]`, quoted `"42"` under a `number` definition,
/// quoted `"true"` under a `checkbox` definition, or numeric/bool YAML under `text`/`project`).
fn unambiguous_indexed_type(
    prop: &StoredProperty,
    typed_with: Option<&BTreeMap<String, String>>,
) -> Option<&'static str> {
    let Some(text) = prop.text.as_deref() else {
        return Some("text");
    };
    if text.starts_with('[') {
        return None;
    }
    let has_definition =
        prop.name == "project" || typed_with.is_none_or(|defs| defs.contains_key(&prop.name));
    if !has_definition {
        return match prop.type_name.as_str() {
            "number" => Some("number"),
            "checkbox" => Some("checkbox"),
            "date" => Some("date"),
            "relation" => Some("multiselect"),
            "url" => Some("text"),
            "text" => Some(if is_date(text) { "date" } else { "text" }),
            _ => None,
        };
    }
    if matches!(prop.type_name.as_str(), "number" | "checkbox") {
        return None;
    }
    if text == "true" || text == "false" || text.trim().parse::<f64>().is_ok() {
        return None;
    }
    if is_date(text) {
        return Some("date");
    }
    Some("text")
}

/// `getAvailableProperties`: the built-in columns, each property the folder's notes hold (most
/// used first, typed by its first value) and the folder's formulas.
/// Satisfied from `index.db` `note_properties` when fresh, falling back to parallel
/// frontmatter-only reads on disk for stale/unindexed notes and for the first-seen note of any
/// property whose indexed `(value, type)` is ambiguous with raw YAML types.
fn properties(vault: &VaultContext, folder: &str) -> Result<Value, CliError> {
    let normalized_folder = normalize_path(folder);
    let filter = (!normalized_folder.is_empty()).then_some(normalized_folder.as_str());
    let loaded = vault
        .vault
        .folder_note_properties(filter, ALL_ROWS as i64)
        .map_err(storage_error)?;
    let rows = loaded.rows;
    let typed_with = loaded.typed_with.as_ref();

    let mut disk_indices: Vec<usize> = Vec::new();
    let mut seen_first: HashSet<&str> = HashSet::new();
    for (idx, row) in rows.iter().enumerate() {
        let Some(indexed) = &row.indexed_properties else {
            disk_indices.push(idx);
            continue;
        };
        let mut needs_disk = false;
        for prop in indexed {
            if seen_first.insert(prop.name.as_str())
                && unambiguous_indexed_type(prop, typed_with).is_none()
            {
                needs_disk = true;
            }
        }
        if needs_disk {
            disk_indices.push(idx);
        }
    }
    let disk_props: HashMap<usize, Map<String, Value>> = if disk_indices.is_empty() {
        HashMap::new()
    } else {
        let parsed = read_parallel(&disk_indices, |&idx| {
            frontmatter_properties(&vault.root, &rows[idx].path)
        })?;
        disk_indices.into_iter().zip(parsed).collect()
    };

    let mut counts: Vec<(String, u64, &'static str)> = Vec::new();
    for (idx, row) in rows.iter().enumerate() {
        if let Some(indexed) = &row.indexed_properties {
            let disambiguated = disk_props.get(&idx);
            for prop in indexed {
                if let Some((_, count, _)) = counts.iter_mut().find(|(seen, ..)| seen == &prop.name)
                {
                    *count += 1;
                } else {
                    let kind = unambiguous_indexed_type(prop, typed_with)
                        .or_else(|| {
                            disambiguated
                                .and_then(|map| map.get(&prop.name))
                                .map(property_type)
                        })
                        .unwrap_or("text");
                    counts.push((prop.name.clone(), 1, kind));
                }
            }
        } else if let Some(map) = disk_props.get(&idx) {
            for (name, value) in map {
                if let Some((_, count, _)) = counts.iter_mut().find(|(seen, ..)| seen == name) {
                    *count += 1;
                } else {
                    counts.push((name.clone(), 1, property_type(value)));
                }
            }
        }
    }
    counts.sort_by_key(|count| std::cmp::Reverse(count.1));
    let formulas = match read(vault, folder)?.and_then(|file| file.config().formulas) {
        Some(Value::Object(map)) => map.into_iter().collect(),
        Some(Value::Array(items)) => items
            .into_iter()
            .enumerate()
            .map(|(at, item)| (at.to_string(), item))
            .collect(),
        _ => Vec::new(),
    };
    let built_in = [
        ("title", "Title", "text"),
        ("folder", "Folder", "text"),
        ("tags", "Tags", "multiselect"),
        ("created", "Created", "date"),
        ("modified", "Modified", "date"),
        ("wordCount", "WordCount", "number"),
    ];
    Ok(json!({
        "builtIn": built_in
            .iter()
            .map(|(id, name, kind)| json!({ "id": id, "displayName": name, "type": kind }))
            .collect::<Vec<_>>(),
        "properties": counts
            .into_iter()
            .map(|(name, count, kind)| json!({ "name": name, "usageCount": count, "type": kind }))
            .collect::<Vec<_>>(),
        "formulas": formulas
            .into_iter()
            .map(|(id, expression)| json!({ "id": id, "expression": expression }))
            .collect::<Vec<_>>(),
    }))
}

/// `getFolderSuggestions`: the three tree folders other than the note's own that hold the most
/// notes, ties by path.
fn suggestions(vault: &VaultContext, id: &str) -> Result<Vec<Value>, CliError> {
    let Some(row) = find(&vault.vault, id)? else {
        return Ok(Vec::new());
    };
    // `notes.get` reads the note's file, and fails as it fails.
    record(&vault.root, &row)?;
    let current = match dirname(&row.path) {
        "." => String::new(),
        dir => normalize_path(dir),
    };
    let mut found = Vec::new();
    for folder in walk_tree(vault)? {
        if folder == current {
            continue;
        }
        let count = notes::list(vault, Some(&folder), ALL_ROWS)?.len();
        let confidence = f64::min(0.8, 0.4 + count as f64 * 0.05);
        let reason = if count == 1 {
            "Contains 1 note".to_owned()
        } else {
            format!("Contains {count} notes")
        };
        found.push((folder, confidence, reason));
    }
    found.sort_by(|a, b| {
        b.1.partial_cmp(&a.1)
            .unwrap_or(Ordering::Equal)
            .then_with(|| locale_compare(&a.0, &b.0))
    });
    Ok(found
        .into_iter()
        .take(3)
        .map(|(path, confidence, reason)| {
            json!({ "path": path, "confidence": confidence, "reason": reason })
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The expected values are Node's `path.posix.dirname` and the TypeScript `relativeFolder`.
    #[test]
    fn folders_read_as_the_typescript_reads_them() {
        for (path, want) in [
            ("a/b/c.md", "a/b"),
            ("c.md", "."),
            ("", "."),
            ("/c.md", "/"),
            ("a//b.md", "a"),
        ] {
            assert_eq!(dirname(path), want, "{path:?}");
        }
        assert_eq!(relative_folder("Projects/a.md", "Projects"), "/");
        assert_eq!(relative_folder("Projects/Sub/a.md", "/Projects/"), "/Sub");
        assert_eq!(relative_folder("Other/a.md", "Projects"), "/");
        assert_eq!(relative_folder("notes/Work/a.md", "Work"), "/");
        assert_eq!(relative_folder("a.md", "/"), "/.");
    }

    #[test]
    fn slices_and_types_follow_javascript() {
        assert_eq!(js_index(1.9, 5), 1);
        assert_eq!(js_index(-2.0, 5), 3);
        assert_eq!(js_index(9.0, 5), 5);
        assert_eq!(property_type(&json!("2026-01-02 x")), "date");
        assert_eq!(property_type(&json!("2026-1-02")), "text");
        assert_eq!(property_type(&json!(["a"])), "multiselect");
        assert_eq!(property_type(&json!(false)), "checkbox");
        assert!(!truthy(&json!(0)) && truthy(&json!("x")) && !truthy(&json!("")));
    }

    /// `folder-view` needs no device.
    #[test]
    fn folder_view_opens_to_read() {
        assert!(matches!(
            crate::opener_of("folder-view set-view"),
            Some(crate::Opener::Read(_))
        ));
    }
}
