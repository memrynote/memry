//! `sync` (`runSync`, `apps/cli/src/cli-commands-misc.ts:231-286`, and `runSyncExtras`,
//! `apps/cli/src/commands/sync.ts`): what the vault holds of its sync state, through the app's
//! own readers ([`memry_desktop::sync::ops`]) on the domain open, and the persisted pause
//! ([`memry_core::sync::pause`]). The process holds no sync session and no key, so what only
//! the running app knows (Sync now, transfer progress, the account's devices and storage) exits
//! 1 and names the app, as the TypeScript did for most of it.

use std::io::Write as _;

use memry_core::api::errors::StorageError;
use memry_core::storage::nested_tx;
use memry_core::sync::pause;
use memry_desktop::account::binding::{BindingMode, read_binding};
use memry_desktop::session::HeadlessDomain;
use memry_desktop::sync::ops;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener};

/// The usage error of `runSync` (`cli-commands-misc.ts:282-284`).
const USAGE: &str = "Usage: memrynote [--vault <path>] sync status|queue-size|history|devices|storage|quarantine|check-device|pause|resume|settings|update-setting|trigger|note-state|large-notes|unsent-notes|binding|progress|rename-device|remove-device";

/// The subcommands that read or write the vault's sync state, which open it for the app's
/// domain owners. The rest need no more than the vault the TypeScript opened first.
const DOMAIN: [&str; 11] = [
    "status",
    "queue-size",
    "history",
    "quarantine",
    "pause",
    "resume",
    "settings",
    "note-state",
    "large-notes",
    "unsent-notes",
    "binding",
];

/// `needsDesktop` of `apps/cli/src/app-core/sync-extras.ts:115-116`.
fn needs_desktop(what: &str) -> CliError {
    CliError(format!(
        "{what} needs the Memry desktop app: it holds the sync session and keys."
    ))
}

/// The refusal of `sync update-setting`, in the words `settings set` refuses with: the app's
/// settings owner checks each value and mirrors it, and needs the device key to sign it.
const UPDATE_SETTING_REFUSED: &str = "Changing settings needs the desktop app: it checks each value and syncs it to your other devices. Change it in Memry's Settings.";

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if DOMAIN.contains(&parsed.subcommand.as_deref().unwrap_or_default()) {
        Opener::domain(run_domain)
    } else {
        Opener::Read(run)
    }
}

fn run(parsed: &ParsedCli, io: &mut dyn CliIo, _: &VaultContext) -> CliResult {
    match parsed.subcommand.as_deref() {
        // `checkDeviceStatus` (`app-core/sync.ts:336-338`): the server answers it, never here.
        Some("check-device") => {
            print(io, parsed.json, Some(&json!({ "status": "unknown" })));
            Ok(())
        }
        Some("devices") => Err(needs_desktop("Listing devices")),
        Some("storage") => Err(needs_desktop("Storage usage")),
        Some("update-setting") => {
            require_first(&parsed.positionals, "synced setting path")?;
            Err(UPDATE_SETTING_REFUSED.into())
        }
        Some("trigger") => Err(needs_desktop("Sync now")),
        Some("progress") => Err("Attachment transfer progress is held in memory by the running Memry desktop app. Use `sync status` and `sync queue-size` for what is waiting.".into()),
        Some("rename-device") => {
            require_first(&parsed.positionals, "device id")?;
            require_first(parsed.positionals.get(1..).unwrap_or_default(), "new name")?;
            Err(needs_desktop("Renaming a device"))
        }
        Some("remove-device") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to remove a device".into());
            }
            require_first(&parsed.positionals, "device id")?;
            Err(needs_desktop("Removing a device"))
        }
        _ => Err(USAGE.into()),
    }
}

fn run_domain(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let open = Some(&domain.open);
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        // The saved pause: a running app holds its own until its sync next starts.
        "status" => {
            let paused = vault
                .vault
                .db_handle()
                .read_blocking(pause::read)
                .map_err(storage_error)?;
            json!({
                "status": if paused { "paused" } else { "idle" },
                "pendingCount": pending_count(domain)?,
            })
        }
        "queue-size" => {
            let queue = ops::queue_size(open).map_err(storage_error)?;
            let waiting = u64::from(queue.pending) + u64::from(queue.failed);
            json!({
                "pending": queue.pending,
                "failed": queue.failed,
                "deadLetter": 0,
                "total": waiting,
            })
        }
        "history" => history(parsed, domain)?,
        "quarantine" => {
            serde_json::to_value(ops::quarantined(open, now_ms()).map_err(storage_error)?)
                .map_err(unserializable)?
        }
        "pause" => {
            let was_paused = vault
                .vault
                .db_handle()
                .call_blocking(|conn| {
                    // One write transaction, so of two pauses only one reports sync running.
                    let tx = nested_tx::begin(conn).map_err(sqlite_failed)?;
                    let was_paused = pause::read(conn)?;
                    pause::write(conn, true)?;
                    tx.commit().map_err(sqlite_failed)?;
                    Ok(was_paused)
                })
                .map_err(storage_error)?;
            warn_running_app();
            json!({ "success": true, "wasPaused": was_paused })
        }
        "resume" => {
            vault
                .vault
                .db_handle()
                .call_blocking(|conn| pause::write(conn, false))
                .map_err(storage_error)?;
            warn_running_app();
            json!({ "success": true, "pendingCount": pending_count(domain)? })
        }
        // A domain open always has a vault, so the app's answer is its settings, `{}` for none.
        "settings" => Value::Object(
            ops::synced_settings(open)
                .map_err(storage_error)?
                .unwrap_or_default(),
        ),
        "note-state" => {
            let id_or_path = require_first(&parsed.positionals, "note id or path")?;
            let not_found = || CliError(format!("Note not found: {id_or_path}"));
            let id = note_id(vault, id_or_path)?.ok_or_else(not_found)?;
            let state = ops::note_sync_state(open, id, sync_eligible(vault)?)
                .map_err(storage_error)?
                .ok_or_else(not_found)?;
            serde_json::to_value(state).map_err(unserializable)?
        }
        "large-notes" => {
            serde_json::to_value(ops::large_notes_uncached(open).map_err(storage_error)?)
                .map_err(unserializable)?
        }
        "unsent-notes" => {
            let unsent = ops::unsent_notes(open, sync_eligible(vault)?).map_err(storage_error)?;
            serde_json::to_value(unsent).map_err(unserializable)?
        }
        "binding" => {
            let binding =
                read_binding(&vault.vault).map_err(|error| CliError(error.to_string()))?;
            match binding.map(|binding| binding.mode) {
                Some(BindingMode::Sync) => json!({ "status": "sync", "mode": "sync" }),
                Some(BindingMode::Local) => json!({ "status": "local-only", "mode": "local" }),
                None => json!({ "status": "unbound", "mode": null }),
            }
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// What a pause or resume from here does to a running app: nothing until its sync next starts,
/// since its loop reads the saved pause only then. This process cannot tell whether the app is
/// open, so it always says so. Straight to the process's stderr, as `context::warn_config`
/// writes, so the command's output stays the TypeScript's; a closed stderr is not an error.
pub(crate) const RUNNING_APP_NOTICE: &str = "If MemryNote is open, it keeps its current sync state until it restarts. Pause or resume in the app to change it now.";

fn warn_running_app() {
    let _ = writeln!(std::io::stderr().lock(), "{RUNNING_APP_NOTICE}");
}

fn sqlite_failed(error: impl std::fmt::Display) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

/// `pendingCount` of `status` and `resume`: the record rows never tried and those waiting on a
/// retry, as the app counts them.
fn pending_count(domain: &HeadlessDomain) -> Result<u64, CliError> {
    let queue = ops::queue_size(Some(&domain.open)).map_err(storage_error)?;
    Ok(u64::from(queue.pending) + u64::from(queue.failed))
}

/// `history --limit --offset` (`app-core/sync.ts:232-254`) through the app's reader, which takes
/// a page of 1 to 1000 entries. An entry keeps the TypeScript's keys: an absent direction,
/// details or duration prints `null`.
fn history(parsed: &ParsedCli, domain: &HeadlessDomain) -> Result<Value, CliError> {
    let limit = parse_number(parsed.flags.get("limit"), 50.0)?;
    let offset = parse_number(parsed.flags.get("offset"), 0.0)?;
    if limit.fract() != 0.0 || !(1.0..=1000.0).contains(&limit) {
        return Err("--limit must be an integer from 1 to 1000".into());
    }
    if offset.fract() != 0.0 {
        return Err("--offset must be a whole number".into());
    }
    #[expect(
        clippy::cast_possible_truncation,
        clippy::cast_sign_loss,
        reason = "limit is an integer from 1 to 1000; a negative offset is SQLite's 0 and `as` saturates the rest"
    )]
    let input = ops::GetHistoryInput {
        limit: Some(limit as u32),
        offset: Some(offset.max(0.0) as u32),
    };
    let page = ops::history(Some(&domain.open), input)
        .map_err(storage_error)?
        .map_err(|ops::InvalidHistoryPage| "--limit must be an integer from 1 to 1000")?;
    let entries = page
        .entries
        .into_iter()
        .map(|entry| {
            json!({
                "id": entry.id,
                "type": entry.kind,
                "itemCount": entry.item_count,
                "direction": entry.direction,
                "details": entry.details,
                "durationMs": entry.duration_ms,
                "createdAt": entry.created_at,
            })
        })
        .collect();
    Ok(json!({ "entries": Value::Array(entries), "total": page.total }))
}

/// The id of the live note or journal day `id_or_path` names: its id, or its vault path as
/// stored (`noteState`'s `id = ? OR path = ?`, `app-core/sync-extras.ts:213-218`).
fn note_id(vault: &VaultContext, id_or_path: &str) -> Result<Option<String>, CliError> {
    let files = vault.vault.note_files();
    let found = match files.entry_by_id(id_or_path).map_err(storage_error)? {
        Some(note) => Some(note),
        None => files.entry_by_path(id_or_path).map_err(storage_error)?,
    };
    Ok(found.map(|note| note.id))
}

/// Whether the vault syncs, as far as a process without the app's sync runtime can tell: the
/// vault is bound to an account for sync. The TypeScript read the same kind of durable fact, a
/// linked current device (`syncEligible`, `app-core/sync-extras.ts:127-133`).
fn sync_eligible(vault: &VaultContext) -> Result<bool, CliError> {
    let binding = read_binding(&vault.vault).map_err(|error| CliError(error.to_string()))?;
    Ok(binding.is_some_and(|binding| binding.mode == BindingMode::Sync))
}

/// The app's sync records serialize with their IPC keys, which are the TypeScript's, in its
/// order; a failure is serde's.
fn unserializable(error: serde_json::Error) -> CliError {
    CliError(error.to_string())
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn opener_of(line: &str) -> Opener {
        let args: Vec<String> = line.split(' ').map(str::to_owned).collect();
        opener(&crate::parse::parse_cli(&args))
    }

    /// What reads or writes the vault's sync state opens for the domain owners; the refusals
    /// and the usage error only need the vault the TypeScript opened first.
    #[test]
    fn sync_state_opens_for_the_domain_owners() {
        for subcommand in DOMAIN {
            assert!(
                matches!(opener_of(&format!("sync {subcommand}")), Opener::Domain(_)),
                "{subcommand}"
            );
        }
        for line in [
            "sync",
            "sync trigger",
            "sync devices",
            "sync storage",
            "sync bogus",
        ] {
            assert!(matches!(opener_of(line), Opener::Read(_)), "{line}");
        }
    }
}
