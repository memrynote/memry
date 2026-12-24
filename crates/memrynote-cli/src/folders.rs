//! `folders` (`runFolders`, `apps/cli/src/cli-commands-vault.ts:342-372`;
//! `apps/cli/src/app-core/folders.ts:107-140`). `list` reads the vault; `create`, `rename` and
//! `delete` are the app's folder operations on the headless writer, and so is `template`
//! (`runFolderTools`, `apps/cli/src/commands/note-tools.ts:183-200`); anything else prints
//! `runFolders`' usage.

use std::path::Path;

use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::folders;
use memry_desktop::session::HeadlessWriter;
use memry_desktop::vault::config::{self, ConfigRead};
use memry_desktop::vault::layout::{ATTACHMENTS_DIR, CANVAS_DIR};
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, notes_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener, templates, vault};

/// The subcommands that write, which open the vault through the headless writer.
const WRITES: [&str; 3] = ["create", "rename", "delete"];
/// `template` sets a folder's template on the app's folder owners, under the device, and reads
/// it from the folder files with no device.
const TEMPLATE: &str = "template";

/// The usage error of `runFolders` (`cli-commands-vault.ts:371-374`).
const USAGE: &str = "Usage: memrynote [--vault <path>] folders list|create|rename|delete|template";

/// The [`WRITES`] and a template set or clear run on the headless writer, the rest on a read
/// open.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    if subcommand == TEMPLATE && template_id(parsed).is_none() && !parsed.flags.has("clear") {
        Opener::Read(template_of)
    } else if subcommand == TEMPLATE {
        Opener::Writer(set_template)
    } else if WRITES.contains(&subcommand) {
        Opener::Writer(write)
    } else {
        Opener::Read(run)
    }
}

fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    match parsed.subcommand.as_deref() {
        Some("list") => {
            let listed = tree_folders(vault)?
                .into_iter()
                .map(|path| json!({ "path": path }))
                .collect();
            print(io, parsed.json, Some(&Value::Array(listed)));
            Ok(())
        }
        _ => Err(USAGE.into()),
    }
}

/// `folders template <folder>` (`getFolderTemplate`, `apps/cli/src/app-core/note-tools.ts:434-447`):
/// the template a new note in the folder takes, from the nearest folder that names one
/// (`notes:get-folder-template`). `.` is the vault root.
fn template_of(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let folder = template_folder(parsed)?;
    let template = folders::template(&vault.root, &folder).map_err(notes_error)?;
    print_template(parsed, io, folder, template);
    Ok(())
}

/// `folders template <folder> <template id>|--clear` (`setFolderTemplate`, `note-tools.ts:449-471`):
/// the folder's own template set or cleared in its `.folder.md`, its icon and `inherit` kept
/// (`NotesService::set_folder_template`).
fn set_template(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let folder = template_folder(parsed)?;
    let template = template_id(parsed).filter(|_| !parsed.flags.has("clear"));
    if let Some(id) = template {
        templates::require_custom(vault, id)?;
    }
    writer
        .notes
        .set_folder_template(&writer.open, &folder, template.cloned())
        .map_err(notes_error)?;
    print_template(parsed, io, folder, template.cloned());
    Ok(())
}

fn template_folder(parsed: &ParsedCli) -> Result<String, CliError> {
    let given = require_first(
        &parsed.positionals,
        "folder path (use . for the vault root)",
    )?;
    Ok(match normalize_path(given).as_str() {
        "." => String::new(),
        folder => folder.to_owned(),
    })
}

fn template_id(parsed: &ParsedCli) -> Option<&String> {
    parsed.positionals.get(1).filter(|id| !id.is_empty())
}

fn print_template(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    folder: String,
    template: Option<String>,
) {
    print(
        io,
        parsed.json,
        Some(&json!({ "folder": folder, "template": template })),
    );
}

/// `create`, `rename` and `delete` (`folders.ts:110-140`): each reads its folders through
/// [`normalize_path`], as `vaultFolder` does (`paths.ts:71`), and prints the folder so
/// normalized, or `{ success: true }`.
fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let (notes, open) = (&writer.notes, &writer.open);
    let printed = match parsed.subcommand.as_deref() {
        Some("create") => {
            let folder = require_first(&parsed.positionals, "folder path")?;
            notes
                .create_folder(open, &normalize_path(folder))
                .map_err(notes_error)?;
            json!({ "path": normalize_path(folder) })
        }
        Some("rename") => {
            let old = require_first(&parsed.positionals, "old folder path")?;
            let new = parsed.positionals.get(1).map_or("", String::as_str);
            notes
                .rename_folder(open, &normalize_path(old), &normalize_path(new), |_| {})
                .map_err(notes_error)?;
            json!({ "path": normalize_path(new) })
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a folder".into());
            }
            let folder = require_first(&parsed.positionals, "folder path")?;
            match notes.delete_folder(open, &normalize_path(folder)) {
                // `fs.rm(..., { force: true })`: a folder that is not there is deleted.
                Ok(()) => {}
                Err(NotesError::FolderNotFound)
                    if !vault.root.join(normalize_path(folder)).exists() => {}
                // There under another spelling, as a case-blind disk answers it (#5648).
                Err(NotesError::FolderNotFound) => {
                    return Err(CliError(format!(
                        "Refusing to delete folder \"{folder}\": the disk spells it differently, so it would delete another folder with all of its notes. Pass the path exactly as \"memrynote folders list\" prints it."
                    )));
                }
                Err(error) => return Err(notes_error(error)),
            }
            json!({ "success": true })
        }
        _ => unreachable!("folders::opener routes only the WRITES here"),
    };
    print(io, parsed.json, Some(&printed));
    Ok(())
}

/// `listTreeFolders`: the vault's folders the desktop notes tree lists, depth first, each
/// folder's entries in `readdir` order: libuv sorts them by byte value on Unix and keeps the
/// file system's order on Windows, the order `read_dir` gives there.
fn tree_folders(vault: &VaultContext) -> Result<Vec<String>, CliError> {
    known_exclude_patterns(vault)?;
    walk_tree(vault)
}

/// [`tree_folders`] without its check of `config.json`, as `listTreeFolders` itself walks.
pub(crate) fn walk_tree(vault: &VaultContext) -> Result<Vec<String>, CliError> {
    let listed = tree_filter(&vault::held_config(vault));
    let mut found = Vec::new();
    walk(&vault.root, Path::new(""), &listed, &mut found)?;
    Ok(found)
}

/// `knownExcludePatterns` (`apps/cli/src/app-core/paths.ts:191-198`): the folders the tree
/// hides are unknown while `config.json` cannot be read, is not a JSON object or holds an
/// `excludePatterns` that is not a list, so the list fails rather than show them.
fn known_exclude_patterns(vault: &VaultContext) -> Result<(), CliError> {
    let path = config::config_path(&vault.root);
    let reason = match config::read_checked(&vault.root) {
        ConfigRead::Missing => return Ok(()),
        ConfigRead::Object(map) => match map.get("excludePatterns") {
            None | Some(Value::Array(_)) => return Ok(()),
            Some(_) => format!(
                "{} has an excludePatterns that is not a list",
                path.display()
            ),
        },
        ConfigRead::Unusable(message) => {
            format!("{} cannot be read ({message})", path.display())
        }
    };
    Err(CliError(format!(
        "{reason}; the folders it excludes are unknown. Fix the file and retry."
    )))
}

/// `createTreeFolderFilter` (`folders.ts:32-43`): the attachments and canvases folders and the
/// first segment of each exclude pattern hide by first segment; the journal folder hides as a
/// subtree unless the journal shows in the sidebar.
fn tree_filter(config: &Map<String, Value>) -> impl Fn(&str) -> bool + use<> {
    let patterns = config
        .get("excludePatterns")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(Value::as_str);
    let hidden: Vec<String> = [ATTACHMENTS_DIR, CANVAS_DIR]
        .into_iter()
        .chain(patterns)
        .filter(|pattern| !pattern.is_empty())
        .map(|pattern| {
            let trimmed = pattern.trim_end_matches('/');
            trimmed.split('/').next().unwrap_or(trimmed).to_owned()
        })
        .collect();
    let journal = match config.get("journalShowInSidebar") {
        Some(Value::Bool(true)) => String::new(),
        _ => config
            .get("journalFolder")
            .and_then(Value::as_str)
            .unwrap_or_default()
            .to_owned(),
    };
    move |path: &str| {
        let first = path.split('/').next().unwrap_or(path);
        !hidden.iter().any(|hidden| hidden == first)
            && !(!journal.is_empty()
                && (path == journal || path.starts_with(&format!("{journal}/"))))
    }
}

/// `walkFolders` (`folders.ts:45-63`): directories only (a link is not one), names starting with
/// `.` skipped, and a hidden folder's subtree skipped with it. The raw name is walked, so a
/// POSIX folder named `a\b` is reported as `a/b`, as desktop reports it.
fn walk(
    root: &Path,
    current: &Path,
    listed: &dyn Fn(&str) -> bool,
    found: &mut Vec<String>,
) -> Result<(), CliError> {
    let dir = root.join(current);
    let read = |error: std::io::Error| node_error(&error, "scandir", &dir);
    let mut entries = Vec::new();
    for entry in std::fs::read_dir(&dir).map_err(read)? {
        let entry = entry.map_err(read)?;
        if entry.file_type().map_err(read)?.is_dir() {
            entries.push(entry.file_name());
        }
    }
    #[cfg(not(windows))]
    entries.sort();
    for name in entries {
        if name.to_string_lossy().starts_with('.') {
            continue;
        }
        let fs_relative = current.join(&name);
        let relative = normalize_path(&fs_relative.to_string_lossy());
        if !listed(&relative) {
            continue;
        }
        found.push(relative);
        walk(root, &fs_relative, listed, found)?;
    }
    Ok(())
}

/// `normalizePath` (`apps/cli/src/app-core/paths.ts:40-49`): backslashes to slashes, outer
/// slashes trimmed.
pub fn normalize_path(value: &str) -> String {
    value.replace('\\', "/").trim_matches('/').to_owned()
}

/// The message Node gives a failed file call: `EACCES: permission denied, scandir '<path>'`.
/// An error with no code Node names keeps the system's words.
pub fn node_error(error: &std::io::Error, call: &str, path: &Path) -> CliError {
    use std::io::ErrorKind;
    #[cfg(unix)]
    let eperm = error.raw_os_error() == Some(libc::EPERM);
    #[cfg(not(unix))]
    let eperm = false;
    let named = match error.kind() {
        ErrorKind::PermissionDenied if eperm => Some(("EPERM", "operation not permitted")),
        ErrorKind::PermissionDenied => Some(("EACCES", "permission denied")),
        ErrorKind::NotFound => Some(("ENOENT", "no such file or directory")),
        ErrorKind::AlreadyExists => Some(("EEXIST", "file already exists")),
        ErrorKind::NotADirectory => Some(("ENOTDIR", "not a directory")),
        ErrorKind::IsADirectory => Some(("EISDIR", "illegal operation on a directory")),
        _ => None,
    };
    match named {
        Some((code, words)) => CliError(format!("{code}: {words}, {call} '{}'", path.display())),
        None => CliError(format!("{error}, {call} '{}'", path.display())),
    }
}
