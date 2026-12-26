//! A note's versions (`snapshot`, `versions`, `version`, `restore-version`, `delete-version` of
//! `runNotes`, `apps/cli/src/cli-commands-vault.ts:291-333`; `app-core/versions.ts`), kept where
//! the app keeps them (core `Vault::versions`, `data.db`) under the app's rules
//! (`memry_core::domain::note_snapshots`). A restore is the app's own
//! (`memry_desktop::editor::versions::restore`): the text it replaces is kept as the newest
//! version first, and a note whose file and document are not in step refuses it.

use memry_core::domain::note_snapshots::{Kept, Listed, Reason};
use memry_desktop::editor::versions;
use memry_desktop::session::{HeadlessDomain, HeadlessWriter};
use serde_json::{Value, json};

use crate::context::{VaultContext, notes_error, storage_error};
use crate::note_record::{read_raw, record};
use crate::note_tools::existing;
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener};

/// The subcommands this module answers.
pub const VERSIONS: [&str; 5] = [
    "snapshot",
    "versions",
    "version",
    "restore-version",
    "delete-version",
];

/// A restore on the headless writer, the other writes on the domain open, the reads on a read
/// open.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref() {
        Some("restore-version") => Opener::Writer(restore),
        Some("snapshot" | "delete-version") => Opener::Domain(write),
        _ => Opener::Read(read),
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("versions") => {
            let note_ref = require_first(&parsed.positionals, "note id")?;
            let limit = parse_number(parsed.flags.get("limit"), 50.0)?;
            let note_id =
                find(&vault.vault, note_ref)?.map_or_else(|| note_ref.to_owned(), |note| note.id);
            let listed = vault
                .vault
                .versions()
                .list(&note_id)
                .map_err(storage_error)?;
            // SQLite's `LIMIT` of a negative number is no limit.
            let limit = if limit < 0.0 {
                usize::MAX
            } else {
                limit as usize
            };
            Value::Array(listed.into_iter().take(limit).map(list_item).collect())
        }
        _ => {
            let id = require_first(&parsed.positionals, "snapshot id")?;
            let kept = vault.vault.versions().get(id).map_err(storage_error)?;
            kept.map_or(Value::Null, detail)
        }
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    _domain: &HeadlessDomain,
) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("snapshot") => {
            let note_ref = require_first(&parsed.positionals, "note id")?;
            let reason = reason(parsed.flags.get("reason").unwrap_or("manual"))?;
            snapshot(vault, note_ref, reason, parsed.flags.has("force"))?
        }
        _ => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a snapshot".into());
            }
            let id = require_first(&parsed.positionals, "snapshot id")?;
            vault.vault.versions().delete(id).map_err(storage_error)?;
            json!({ "success": true })
        }
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `SnapshotReason`. `significant` is the app's content-change reason; the app's own outside
/// write versions are never made by hand.
fn reason(text: &str) -> Result<Reason, CliError> {
    Ok(match text {
        "manual" => Reason::Manual,
        "auto" => Reason::Auto,
        "timer" => Reason::Timer,
        "significant" => Reason::Significant,
        "close" => Reason::Close,
        other => {
            return Err(format!(
                "Unknown snapshot reason: {other}. Use manual, auto, timer, significant or close."
            )
            .into());
        }
    })
}

/// `create`: the note's file as it is now, kept as a version unless the note holds that text
/// already (`--force` keeps it anyway); `null` when none was kept.
fn snapshot(
    vault: &VaultContext,
    note_ref: &str,
    reason: Reason,
    force: bool,
) -> Result<Value, CliError> {
    let note =
        find(&vault.vault, note_ref)?.ok_or_else(|| format!("Note not found: {note_ref}"))?;
    let raw = read_raw(&vault.root, &note.path)?;
    let kept = vault
        .vault
        .versions()
        .keep(&note.id, &raw, reason, force)
        .map_err(storage_error)?;
    Ok(kept.map_or(Value::Null, list_item))
}

/// `restore`: the app's restore, then the note as it reads.
fn restore(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let id = require_first(&parsed.positionals, "snapshot id")?;
    let version = vault
        .vault
        .versions()
        .get(id)
        .map_err(storage_error)?
        .ok_or_else(|| format!("Snapshot not found: {id}"))?;
    let note_id = &version.listed.note_id;
    existing(vault, note_id)?;
    versions::restore(&writer.notes, &writer.open, id).map_err(notes_error)?;
    let note = record(&vault.root, &existing(vault, note_id)?)?;
    print(io, parsed.json, Some(&note));
    Ok(())
}

/// `SnapshotListItem`.
fn list_item(listed: Listed) -> Value {
    json!({
        "id": listed.id,
        "noteId": listed.note_id,
        "title": listed.title,
        "wordCount": listed.word_count,
        "reason": listed.reason,
        "createdAt": listed.created_at,
    })
}

/// `SnapshotDetail`: the list item and the whole file the version holds.
fn detail(kept: Kept) -> Value {
    let mut value = list_item(kept.listed);
    value["fileContent"] = Value::String(kept.content);
    value
}
