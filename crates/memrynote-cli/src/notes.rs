//! `notes` (`runNotes`, `apps/cli/src/cli-commands-vault.ts:93-340`;
//! `apps/cli/src/app-core/notes.ts`): `exists`, `local-only-count`, `get` and `list` read the
//! vault; `export-html|export-pdf|export-markdown` write a file outside it ([`crate::export`]);
//! the [`WRITES`] go through the headless writer ([`crate::notes_write`]); the note tools go
//! to [`crate::note_tools`], the attachments to [`crate::note_attachments`], the versions to
//! [`crate::note_versions`], `import-files` to [`crate::note_import`]; anything else prints
//! `runNotes`' usage.

use std::path::Path;

use memry_core::api::vault::Vault;
use memry_core::domain::note_list::{ListedNote, NoteListQuery, NoteSort};
use serde_json::{Value, json};

use crate::context::VaultContext;
use crate::folders::normalize_path;
use crate::note_record::record;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{
    CliError, CliIo, CliResult, Opener, export, not_ported, note_attachments, note_import,
    note_tools, note_versions, notes_write,
};

/// The usage error of `runNotes` (`cli-commands-vault.ts:335-338`); it names every subcommand of it and of `runNoteTools`.
const USAGE: &str = "Usage: memrynote [--vault <path>] notes create|list|get|exists|preview|resolve|links|update|rename|move|set-local-only|local-only-count|delete|attach|attachments|delete-attachment|import-files|export-html|export-pdf|export-markdown|snapshot|versions|version|restore-version|delete-version|aliases|apply-template|unlinked-mentions|link-mention|carried-tasks|similar|suggest-tags|positions|reorder|read-lines|grep|attachment-rename";

/// The subcommands that write, which open the vault through the headless writer.
const WRITES: [&str; 6] = [
    "create",
    "update",
    "rename",
    "move",
    "delete",
    "set-local-only",
];

/// The [`WRITES`] run on the headless writer ([`notes_write::run`]), the note tools and the
/// versions as their openers decide, the attachment writes and `import-files` on the headless
/// writer, an attachment listing on the domain open, the rest on a read open.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    let subcommand = parsed.subcommand.as_deref().unwrap_or_default();
    if WRITES.contains(&subcommand) {
        Opener::Writer(notes_write::run)
    } else if note_tools::TOOLS.contains(&subcommand) {
        note_tools::opener(parsed)
    } else if note_attachments::ATTACHMENTS.contains(&subcommand) {
        match note_attachments::writes(subcommand) {
            true => Opener::Writer(note_attachments::write),
            false => Opener::Domain(note_attachments::list),
        }
    } else if note_versions::VERSIONS.contains(&subcommand) {
        note_versions::opener(parsed)
    } else if subcommand == "import-files" {
        Opener::Writer(note_import::run)
    } else {
        Opener::Read(run)
    }
}

fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    if let Some(result) = export::run(parsed, io, vault) {
        return result;
    }
    match parsed.subcommand.as_deref() {
        Some("get") => {
            let id_or_path = require_first(&parsed.positionals, "note id or path")?;
            let note = match find(&vault.vault, id_or_path)? {
                Some(row) => record(&vault.root, &row)?,
                None => Value::Null,
            };
            print(io, parsed.json, Some(&note));
            Ok(())
        }
        Some("list") => {
            let limit = parse_number(parsed.flags.get("limit"), 100.0)?;
            let notes = list(vault, parsed.flags.get("folder"), limit)?;
            print(io, parsed.json, Some(&Value::Array(notes)));
            Ok(())
        }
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

/// `list` (`notes.ts:340-352`, `listNoteMetadata`): the notes, last modified first, under
/// `folder` when one is given (as given, normalized), at most `limit`; no journal days.
pub(crate) fn list(
    vault: &VaultContext,
    folder: Option<&str>,
    limit: f64,
) -> Result<Vec<Value>, CliError> {
    let query = NoteListQuery {
        folder: folder
            .map(normalize_path)
            .filter(|folder| !folder.is_empty()),
        sort: NoteSort::Modified,
        ascending: false,
        // SQLite's `LIMIT` of a negative number is no limit.
        limit: if limit < 0.0 { u32::MAX } else { limit as u32 },
        ..NoteListQuery::default()
    };
    let page = vault
        .vault
        .note_files()
        .list_notes(query)
        .map_err(|error| CliError(error.to_string()))?;
    records(&vault.root, &page.notes)
}

/// The most threads [`records`] reads note files on.
const READERS: usize = 8;

/// [`record`] of each row, in order. Each one opens, reads and parses its file, and the guarded
/// open is most of a record's time, so a long list reads its files on up to [`READERS`]
/// threads. The error is the first row's in order, as one thread reading the rows in turn gives.
fn records(root: &Path, rows: &[ListedNote]) -> Result<Vec<Value>, CliError> {
    let readers = std::thread::available_parallelism().map_or(1, |n| n.get().min(READERS));
    let chunk = rows.len().div_ceil(readers).max(1);
    let parts: Vec<Result<Vec<Value>, CliError>> = std::thread::scope(|scope| {
        let threads: Vec<_> = rows
            .chunks(chunk)
            .map(|part| scope.spawn(move || part.iter().map(|row| record(root, row)).collect()))
            .collect();
        threads
            .into_iter()
            .map(|thread| {
                thread
                    .join()
                    .unwrap_or_else(|panic| std::panic::resume_unwind(panic))
            })
            .collect()
    });
    let mut out = Vec::with_capacity(rows.len());
    for part in parts {
        out.extend(part?);
    }
    Ok(out)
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
