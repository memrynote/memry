//! `folders list` (`runFolders`, `apps/cli/src/cli-commands-vault.ts:342-372`; `list` of
//! `apps/cli/src/app-core/folders.ts:107-109`). `create`, `rename` and `delete` write through the
//! headless writer and are not ported yet; anything else prints `runFolders`' usage.

use std::path::Path;

use memry_desktop::vault::layout::{ATTACHMENTS_DIR, CANVAS_DIR};
use serde_json::{Map, Value, json};

use crate::context::VaultContext;
use crate::notes::usage_names;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::{CliError, CliIo, CliResult, not_ported, vault};

/// The usage error of `runFolders` (`cli-commands-vault.ts:371-374`).
const USAGE: &str = "Usage: memrynote [--vault <path>] folders list|create|rename|delete|template";

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    match parsed.subcommand.as_deref() {
        Some("list") => {
            let listed = tree_folders(vault)?
                .into_iter()
                .map(|path| json!({ "path": path }))
                .collect();
            print(io, parsed.json, Some(&Value::Array(listed)));
            Ok(())
        }
        Some(subcommand) if usage_names(USAGE, subcommand) => Err(not_ported(parsed)),
        _ => Err(USAGE.into()),
    }
}

/// `listTreeFolders`: the vault's folders the desktop notes tree lists, depth first, each
/// folder's entries in `readdir` order: libuv sorts them by byte value on Unix and keeps the
/// file system's order on Windows, the order `read_dir` gives there.
fn tree_folders(vault: &VaultContext) -> Result<Vec<String>, CliError> {
    let listed = tree_filter(&vault::held_config(vault));
    let mut found = Vec::new();
    walk(&vault.root, Path::new(""), &listed, &mut found)?;
    Ok(found)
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
    let read = |error: std::io::Error| CliError(format!("{}: {error}", dir.display()));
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
