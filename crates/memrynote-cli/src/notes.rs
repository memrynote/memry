//! `notes exists|local-only-count` (`runNotes`, `apps/cli/src/cli-commands-vault.ts:93-340`;
//! `apps/cli/src/app-core/notes.ts`). The other subcommands either print a note record or write
//! through the headless writer, and are not ported yet; anything else prints `runNotes`' usage.

use memry_core::api::vault::Vault;
use memry_core::domain::note_list::ListedNote;
use serde_json::json;

use crate::context::VaultContext;
use crate::folders::normalize_path;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, not_ported};

/// The usage error of `runNotes` (`cli-commands-vault.ts:335-338`); it names every subcommand of it and of `runNoteTools`.
const USAGE: &str = "Usage: memrynote [--vault <path>] notes create|list|get|exists|preview|resolve|links|update|rename|move|set-local-only|local-only-count|delete|attach|attachments|delete-attachment|import-files|export-html|export-pdf|export-markdown|snapshot|versions|version|restore-version|delete-version|aliases|apply-template|unlinked-mentions|link-mention|carried-tasks|similar|suggest-tags|positions|reorder|read-lines|grep|attachment-rename";

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    match parsed.subcommand.as_deref() {
        Some("exists") => {
            let id_or_path = require_first(&parsed.positionals, "note id or path")?;
            let exists = find(&vault.vault, id_or_path)?.is_some();
            print(io, parsed.json, Some(&json!({ "exists": exists })));
            Ok(())
        }
        Some("local-only-count") => {
            let count = vault
                .vault
                .note_files()
                .local_only_count()
                .map_err(|error| CliError(error.to_string()))?;
            print(io, parsed.json, Some(&json!({ "count": count })));
            Ok(())
        }
        Some(subcommand) if usage_names(USAGE, subcommand) => Err(not_ported(parsed)),
        _ => Err(USAGE.into()),
    }
}

/// `getMetadata` (`notes.ts:137-154`): the note or journal day with that id, else the first of
/// these paths that names one's file: the path as given (normalized), with `.md`, under
/// `notes/`, under `journal/`. Its `noteMetadata` holds the days too.
pub fn find(vault: &Vault, id_or_path: &str) -> Result<Option<ListedNote>, CliError> {
    let files = vault.note_files();
    let fail = |error: memry_core::api::errors::StorageError| CliError(error.to_string());
    if let Some(note) = files.entry_by_id(id_or_path).map_err(fail)? {
        return Ok(Some(note));
    }
    let normalized = normalize_path(id_or_path);
    let candidates = [
        normalized.clone(),
        if normalized.ends_with(".md") {
            normalized.clone()
        } else {
            format!("{normalized}.md")
        },
        if normalized.starts_with("notes/") {
            normalized.clone()
        } else {
            format!("notes/{normalized}")
        },
        if normalized.starts_with("journal/") {
            normalized.clone()
        } else {
            format!("journal/{normalized}")
        },
    ];
    for candidate in candidates {
        if let Some(note) = files.entry_by_path(&candidate).map_err(fail)? {
            return Ok(Some(note));
        }
    }
    Ok(None)
}

/// Whether `subcommand` is one of the `a|b|c` names that end `usage`.
pub fn usage_names(usage: &str, subcommand: &str) -> bool {
    usage
        .rsplit(' ')
        .next()
        .is_some_and(|names| names.split('|').any(|name| name == subcommand))
}
