//! `notes import-files` (`apps/cli/src/cli-commands-vault.ts:237-245`; `importFiles` of
//! `app-core/note-files.ts:566-619`): the app's own copy into the vault
//! (`NotesService::import_files`), into `--folder` or the vault's default note folder. The paths
//! are the ones the user typed, so each is granted as a pick of the app's import dialog is.
//!
//! The copy touches no note row, as in the app: its watcher, or its next open's walk, indexes
//! each file. Until then the command line does not find an imported note, and says so on stderr.

use std::path::{Path, PathBuf};

use memry_desktop::import::source_paths::ImportGrants;
use memry_desktop::notes::import_files::{ImportFilesResult, import_folder};
use memry_desktop::session::HeadlessWriter;

use crate::context::{VaultContext, notes_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::{CliError, CliIo, CliResult};

/// Said on stderr after an import that copied a file: the command line's reads find it only
/// once the app indexed it.
pub const INDEXED_LATER: &str = "MemryNote adds the imported files to this vault's notes when it next sees them; until then the command line does not find them.";

pub fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let folder = import_folder(&writer.open, parsed.flags.get("folder")).map_err(notes_error)?;
    let mut result = ImportFilesResult {
        success: true,
        imported: 0,
        failed: 0,
        errors: Vec::new(),
        imported_files: Vec::new(),
    };
    for path in &parsed.positionals {
        let one = match admitted(path) {
            Ok(grants) => {
                match grants.admit(&no_staging(&writer.open.path), std::slice::from_ref(path)) {
                    Ok(sources) => writer
                        .notes
                        .import_files(&writer.open, &folder, sources, false),
                    Err(error) => failed(path, &error.to_string()),
                }
            }
            Err(message) => failed(path, &message),
        };
        result.success &= one.success;
        result.imported += one.imported;
        result.failed += one.failed;
        result.errors.extend(one.errors);
        result.imported_files.extend(one.imported_files);
    }
    let value = serde_json::to_value(&result).map_err(|error| CliError(error.to_string()))?;
    print(io, parsed.json, Some(&value));
    if result.imported > 0 {
        io.err(INDEXED_LATER);
    }
    Ok(())
}

/// The grant of one typed path, as the app's import dialog grants what it returned; the reason
/// when the path names no file.
pub(crate) fn admitted(path: &str) -> Result<ImportGrants, String> {
    let picked = PathBuf::from(path);
    picked.canonicalize().map_err(|error| error.to_string())?;
    let grants = ImportGrants::default();
    grants.grant(&[picked]);
    Ok(grants)
}

/// A drop staging folder that never exists, so no typed path is taken for a dropped file: the
/// command line copies only what it was given.
pub(crate) fn no_staging(vault: &Path) -> PathBuf {
    vault.join(".memry").join("cli-no-drop-staging")
}

/// The file name of a typed path, the path itself when it has none.
pub(crate) fn base(path: &str) -> String {
    Path::new(path).file_name().map_or_else(
        || path.to_owned(),
        |name| name.to_string_lossy().into_owned(),
    )
}

/// `Failed to import <name>: <message>`, the result of a path that could not be read.
fn failed(path: &str, message: &str) -> ImportFilesResult {
    ImportFilesResult {
        success: false,
        imported: 0,
        failed: 1,
        errors: vec![format!("Failed to import {}: {message}", base(path))],
        imported_files: Vec::new(),
    }
}
