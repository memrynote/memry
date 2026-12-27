//! `settings list|groups|group|set-group|ai|set-ai|get|set|delete` (`runSettings`,
//! `apps/cli/src/cli-commands-library.ts:20-81`; the service is `createSettingsService` of
//! `packages/app-core/src/settings.ts`).
//!
//! Reads come from the app's own settings ([`memry_desktop::settings::peek_group`] over the core's
//! [`SettingsReader`]), which needs no device key and never writes. Every write exits 1 with
//! [`WRITE_REFUSED`] after the TypeScript's argument checks (#3552, Kaan's Q1 (b)).

use std::io::Write;

use memry_core::domain::app_settings::{LocalRow, SettingsReader};
use memry_core::domain::similarity::AI_ENABLED_KEY;
use memry_core::storage::repositories::instants::to_iso8601;
use memry_desktop::ai::settings as ai_settings;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_object_value, require_first};
use crate::{CliError, CliIo, CliResult};

const USAGE: &str = "Usage: memrynote [--vault <path>] settings list|groups|group|set-group|ai|set-ai|get|set|delete";

pub const WRITE_REFUSED: &str = "Changing settings needs the desktop app: it checks each value and syncs it to your other devices. Change it in Memry's Settings.";

/// The groups of `settingsGroupDefaults`, in its order: the names `settings group` takes.
const GROUPS: [&str; 21] = [
    "general",
    "editor",
    "tasks",
    "keyboard",
    "sync",
    "backup",
    "graph",
    "calendar",
    "calendar.google",
    "calendar.ics",
    "calendar.caldav",
    "voiceTranscription",
    "journal",
    "tabs",
    "noteEditor",
    "features",
    "inbox",
    "sticky",
    "graphViews",
    "tagSearches",
    "sidebar",
];

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let reader = vault.vault.settings_reader();
    let positionals = &parsed.positionals;
    let value = match parsed.subcommand.as_deref() {
        Some("list") => Value::Array(
            reader
                .local_rows()
                .map_err(failed)?
                .into_iter()
                .map(record)
                .collect::<Result<_, _>>()?,
        ),
        Some("groups") => Value::Array(
            GROUPS
                .iter()
                .map(|name| Ok(json!({ "name": name, "value": group(&reader, name)? })))
                .collect::<Result<_, CliError>>()?,
        ),
        Some("group") => group(&reader, require_first(positionals, "group name")?)?,
        Some("set-group") => {
            let name = require_first(positionals, "group name")?;
            parse_object_value(
                positionals.get(1).map(String::as_str),
                "settings group update",
            )?;
            known(name)?;
            return Err(WRITE_REFUSED.into());
        }
        Some("ai") => {
            let stored = reader.local_row(AI_ENABLED_KEY).map_err(failed)?;
            json!({ "enabled": stored.is_none_or(|row| row.text != "false") })
        }
        Some("set-ai") => {
            if !is_boolean(require_first(positionals, "AI enabled value")?) {
                return Err("AI enabled value must be true or false".into());
            }
            return Err(WRITE_REFUSED.into());
        }
        Some("get") => {
            let key = require_first(positionals, "setting key")?;
            match reader.local_row(key).map_err(failed)? {
                Some(row) => record(row)?,
                None => Value::Null,
            }
        }
        Some("set") => {
            require_first(positionals, "setting key")?;
            return Err(WRITE_REFUSED.into());
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a setting".into());
            }
            require_first(positionals, "setting key")?;
            return Err(WRITE_REFUSED.into());
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn failed(error: memry_core::api::errors::StorageError) -> CliError {
    storage_error(error)
}

fn known(name: &str) -> Result<(), CliError> {
    if GROUPS.contains(&name) {
        Ok(())
    } else {
        Err(format!("Unknown settings group: {name}").into())
    }
}

/// A group as the app shows it. `graphViews` and `tagSearches` are flat local keys in the app;
/// the TypeScript's defaults lie under what they hold, as its `readJsonGroup` laid them. A stored
/// value that cannot be read shows as the defaults, stays as it is, and is reported on stderr as
/// the app logs `settings_group_corrupted_<group>`.
pub fn group(reader: &SettingsReader, name: &str) -> Result<Value, CliError> {
    known(name)?;
    let defaults = match name {
        "graphViews" => json!({ "views": [], "lastState": null }),
        "tagSearches" => json!({ "searches": [] }),
        _ => {
            let peek = memry_desktop::settings::peek_group(reader, name).map_err(|error| {
                storage_error(memry_core::api::errors::StorageError::Failed {
                    what: error.to_string(),
                })
            })?;
            if peek.unreadable {
                warn_unreadable(name);
            }
            return Ok(peek.value);
        }
    };
    let Value::Object(mut value) = defaults else {
        unreachable!("the defaults are objects")
    };
    if let Some(row) = reader.local_row(name).map_err(failed)? {
        match serde_json::from_str(&row.text) {
            Ok(Value::Object(stored)) => value.extend(stored),
            _ => warn_unreadable(name),
        }
    }
    Ok(Value::Object(value))
}

/// Straight to the process's stderr, as `context::warn_config` warns: stdout and the exit code
/// stay the command's. A closed stderr is not an error.
fn warn_unreadable(name: &str) {
    let _ = writeln!(
        std::io::stderr().lock(),
        "Warning: the settings group `{name}` cannot be read; showing its defaults and leaving it unchanged."
    );
}

/// `toSetting`: the stored text as JSON when it parses, else as written. The inline AI row may
/// still hold a plaintext API key (an Electron row the app has not moved to the keychain yet), so
/// it prints masked as the app shows it.
fn record(row: LocalRow) -> Result<Value, CliError> {
    let mut value = serde_json::from_str(&row.text).unwrap_or(Value::String(row.text));
    if row.key == ai_settings::GROUP {
        value = ai_settings::masked_row(value);
    }
    // `toISOString` throws this for a time it cannot write.
    let modified = to_iso8601(row.updated_at).ok_or("Invalid time value")?;
    Ok(json!({ "key": row.key, "value": value, "modifiedAt": modified }))
}

/// Whether `parseCliValue` gives a boolean: `true` and `false`, or JSON that parses to one.
fn is_boolean(text: &str) -> bool {
    matches!(text, "true" | "false")
        || (!crate::values::js_number(text).is_finite()
            && matches!(serde_json::from_str(text), Ok(Value::Bool(_))))
}
