//! `readwise status|list-deleted|set-options` (`runReadwise`, `apps/cli/src/commands/readwise.ts`;
//! the service is `apps/cli/src/app-core/readwise.ts`). The reads open the vault to read; the
//! options write goes through the app's own writer ([`OptionLeaves`]) on the domain open, under
//! this device's clock, so it syncs. The token sits in the keychain and every pull runs in the
//! app's scheduler, so the other commands stay with the desktop app, as in the TypeScript.

use std::io::Write;

use memry_core::domain::readwise::LinkState;
use memry_desktop::account::registered_device_id;
use memry_desktop::readwise::claim::Claim;
use memry_desktop::readwise::connection::{
    ReadwiseCadence, ReadwiseCategoriesInput, ReadwiseFolderLayout, ReadwiseOptionsInput,
    options_view,
};
use memry_desktop::readwise::cursor::iso;
use memry_desktop::readwise::options_write::{OptionLeaves, root_folder};
use memry_desktop::readwise::run_state::{Attention, RunState};
use memry_desktop::registry::{AppConfig, CONFIG_FILE};
use memry_desktop::session::HeadlessDomain;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::{print, stringify};
use crate::parse::ParsedCli;
use crate::{CliError, CliIo, CliResult, Opener};

/// `READWISE_DESKTOP_ONLY_COMMANDS`: they need the app's keychain token, network client or
/// running scheduler.
const DESKTOP_ONLY: [&str; 5] = [
    "sync-now",
    "restore-book",
    "reimport-book",
    "refresh-book",
    "take-over",
];

const USAGE: &str = "Usage: memrynote readwise <status|list-deleted|set-options|sync-now|restore-book|reimport-book|refresh-book|take-over>";

/// `READWISE_CATEGORIES`, in its order.
const CATEGORIES: [&str; 5] = ["books", "articles", "tweets", "podcasts", "supplementals"];

const NOTHING_TO_CHANGE: &str = "Nothing to change. Pass --root-folder, --folder-layout, --cadence, --category <name>=on|off, --reader-documents, --reader-full-text, or --journal";

/// The process cannot tell whether the app is open, so a write always says this.
const APP_NOTICE: &str = "If MemryNote is open, its Readwise settings show these options once you open them again, and its next Readwise check uses them.";

/// `set-options` writes on the domain open; everything else reads.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref() {
        Some("set-options") => Opener::Domain(set_options),
        _ => Opener::Read(read),
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "status" => status(vault)?,
        "list-deleted" => list_deleted(vault)?,
        command if DESKTOP_ONLY.contains(&command) => {
            return Err(CliError(format!(
                "readwise {command} runs in the desktop app (Settings > Import > Readwise). It needs the stored token and the app's sync scheduler, which the CLI cannot reach."
            )));
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn set_options(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let input = parse_options(parsed)?;
    let leaves = OptionLeaves::of(&input).map_err(|error| CliError(error.to_string()))?;
    let settings = domain.open.vault.settings_for(&domain.local_device);
    leaves
        .write_flagging(&domain.open.vault, &settings)
        .map_err(storage_error)?;
    // Straight to the process's stderr, as `warn_config` warns: stdout keeps the TypeScript's.
    let _ = writeln!(std::io::stderr().lock(), "{APP_NOTICE}");
    print(io, parsed.json, Some(&status(vault)?));
    Ok(())
}

/// `parseSwitch`.
fn switch(value: Option<&str>, flag: &str) -> Result<Option<bool>, CliError> {
    match value {
        None => Ok(None),
        Some("on" | "true" | "yes") => Ok(Some(true)),
        Some("off" | "false" | "no") => Ok(Some(false)),
        Some(_) => Err(CliError(format!("--{flag} takes on or off"))),
    }
}

/// `parseOptions`, then `ReadwiseSetOptionsSchema.parse`, whose failure prints zod's issue list.
fn parse_options(parsed: &ParsedCli) -> Result<ReadwiseOptionsInput, CliError> {
    let flags = &parsed.flags;
    let mut categories = ReadwiseCategoriesInput::default();
    let mut any_category = false;
    for entry in flags.list("category") {
        let mut parts = entry.split('=');
        let name = parts.next().unwrap_or_default();
        let slot = match name {
            "books" => &mut categories.books,
            "articles" => &mut categories.articles,
            "tweets" => &mut categories.tweets,
            "podcasts" => &mut categories.podcasts,
            "supplementals" => &mut categories.supplementals,
            _ => {
                return Err(CliError(format!(
                    "Unknown category {name}. Use {}",
                    CATEGORIES.join(", ")
                )));
            }
        };
        *slot = Some(switch(parts.next(), "category")?.ok_or("--category takes <name>=on|off")?);
        any_category = true;
    }
    let root = flags.get("root-folder");
    let layout = flags.get("folder-layout");
    let cadence = flags.get("cadence");
    let reader_documents = switch(flags.get("reader-documents"), "reader-documents")?;
    let reader_full_text = switch(flags.get("reader-full-text"), "reader-full-text")?;
    let journal_highlights = switch(flags.get("journal"), "journal")?;
    let given = [root, layout, cadence].iter().any(Option::is_some)
        || [reader_documents, reader_full_text, journal_highlights]
            .iter()
            .any(Option::is_some);
    if !given && !any_category {
        return Err(NOTHING_TO_CHANGE.into());
    }

    let mut issues = Vec::new();
    if let Some(raw) = root
        && root_folder(raw).is_err()
    {
        issues.push(json!({
            "code": "custom",
            "path": ["rootFolder"],
            "message": "Invalid folder path",
        }));
    }
    let folder_layout = match layout {
        None => None,
        Some("by-category") => Some(ReadwiseFolderLayout::ByCategory),
        Some("flat") => Some(ReadwiseFolderLayout::Flat),
        Some(_) => {
            issues.push(invalid_value("folderLayout", &["by-category", "flat"]));
            None
        }
    };
    let cadence = match cadence {
        None => None,
        Some("manual") => Some(ReadwiseCadence::Manual),
        Some("hourly") => Some(ReadwiseCadence::Hourly),
        Some("daily") => Some(ReadwiseCadence::Daily),
        Some(_) => {
            issues.push(invalid_value("cadence", &["manual", "hourly", "daily"]));
            None
        }
    };
    if !issues.is_empty() {
        return Err(CliError(stringify(&Value::Array(issues), Some(2))));
    }
    Ok(ReadwiseOptionsInput {
        root_folder: root.map(str::to_owned),
        folder_layout,
        categories: any_category.then_some(categories),
        cadence,
        reader_documents,
        reader_full_text,
        journal_highlights,
    })
}

/// zod 4's issue for a `z.enum` value outside `values`.
fn invalid_value(path: &str, values: &[&str]) -> Value {
    let quoted: Vec<String> = values.iter().map(|value| format!("\"{value}\"")).collect();
    json!({
        "code": "invalid_value",
        "values": values,
        "path": [path],
        "message": format!("Invalid option: expected one of {}", quoted.join("|")),
    })
}

/// `ReadwiseCliStatus`: what the vault's databases say. `connected` is null because the token
/// sits in the keychain, which the command line never reads.
fn status(vault: &VaultContext) -> Result<Value, CliError> {
    let group = vault
        .vault
        .readwise()
        .settings_group()
        .map_err(storage_error)?;
    let state = RunState::new(vault.vault.readwise());
    let last_run = state.last_run().map_err(storage_error)?;
    let parked = last_run.as_ref().filter(|run| run.needs_attention);
    // A value an older build wrote has no kind: it parked on a revoked token.
    let attention = parked.map(|run| run.attention.unwrap_or(Attention::InvalidToken));
    Ok(json!({
        "connected": null,
        "options": options_view(&group),
        "lastSyncAt": last_run.as_ref().map(|run| run.at.clone()),
        "needsAttention": parked.is_some(),
        "attention": attention,
        "hasImported": state.cursor().map_err(storage_error)?.is_some(),
        "lastRun": last_run.as_ref().and_then(|run| run.counts),
        "pullingDevice": pulling_device(vault, &Claim::from_group(&group))?,
    }))
}

/// The claim holder, and whether it is this install's registered sync device.
fn pulling_device(vault: &VaultContext, claim: &Claim) -> Result<Value, CliError> {
    let Some(id) = &claim.device_id else {
        return Ok(Value::Null);
    };
    let this_device = match &vault.data_dir {
        Some(dir) => {
            let config = AppConfig::load_strict(dir.join(CONFIG_FILE))
                .map_err(|error| CliError(error.to_string()))?;
            registered_device_id(&config)
        }
        None => None,
    };
    Ok(json!({
        "id": id,
        "name": claim.device_name,
        "isThisDevice": this_device.as_ref() == Some(id),
    }))
}

/// The links whose note the user deleted, newest deletion first; a Reader document with no
/// book is left out, as in the TypeScript.
fn list_deleted(vault: &VaultContext) -> Result<Value, CliError> {
    let links = vault
        .vault
        .readwise()
        .links(Some(LinkState::NoteDeleted))
        .map_err(storage_error)?;
    let mut rows: Vec<_> = links
        .into_iter()
        .filter_map(|link| Some((link.readwise_book_id?, link.note_id, link.updated_at)))
        .collect();
    rows.sort_by_key(|row| std::cmp::Reverse(row.2));
    let rows = rows
        .into_iter()
        .map(|(book, note, at)| {
            let deleted_at = iso(at).map_err(|error| CliError(error.to_string()))?;
            Ok(json!({ "readwiseBookId": book, "noteId": note, "deletedAt": deleted_at }))
        })
        .collect::<Result<Vec<_>, CliError>>()?;
    Ok(Value::Array(rows))
}
