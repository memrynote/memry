//! `saved-filters` (`runSavedFilters`, `apps/cli/src/cli-commands-library.ts:387-430`; the
//! service is `packages/app-core/src/saved-filters.ts`). `list` and `get` read the vault through
//! core's saved filters; the [`WRITES`] go through the app's task service
//! (`memry_desktop::tasks::saved_filters`) under the device of `device-id.pub`
//! ([`crate::context::open_domain`]).
//!
//! The output keeps the TypeScript record (`SavedFilterRecord`), which has no `expression`.

use memry_core::domain::saved_filters;
use memry_desktop::session::HeadlessDomain;
use memry_desktop::tasks::saved_filters::{
    SavedFilterCreateInput, SavedFilterReorderInput, SavedFilterUpdateInput, SavedFilterView,
};
use memry_desktop::tasks::service::TasksService;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_cli_value, parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str =
    "Usage: memrynote [--vault <path>] saved-filters list|get|create|update|reorder|delete";

/// The subcommands that write, which open the vault for the domain owners.
const WRITES: [&str; 4] = ["create", "update", "reorder", "delete"];

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if WRITES.contains(&parsed.subcommand.as_deref().unwrap_or_default()) {
        Opener::Domain(write)
    } else {
        Opener::Read(read)
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let db = vault.vault.db_handle();
    let value = match parsed.subcommand.as_deref() {
        Some("list") => {
            let filters = db
                .read_blocking(saved_filters::list)
                .map_err(storage_error)?;
            Value::Array(
                filters
                    .into_iter()
                    .map(|filter| record(filter.into()))
                    .collect(),
            )
        }
        Some("get") => {
            let id = require_first(&parsed.positionals, "saved filter id")?;
            db.read_blocking(|conn| saved_filters::get(conn, id))
                .map_err(storage_error)?
                .map_or(Value::Null, |filter| record(filter.into()))
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let service = TasksService::new(vault.vault.task_store_for(&domain.local_device));
    let (flags, positionals) = (&parsed.flags, &parsed.positionals);
    let value = match parsed.subcommand.as_deref() {
        Some("create") => {
            let name = require_first(positionals, "saved filter name")?.trim();
            if name.is_empty() {
                return Err("Saved filter name is required".into());
            }
            // The app keeps a filter's rules under `filters`; no rules is an empty set of them.
            let config = flags
                .has("config")
                .then(|| parse_cli_value(flags.get("config").unwrap_or_default()))
                .filter(|config| !config.is_null())
                .unwrap_or_else(|| json!({ "filters": {} }));
            let input = SavedFilterCreateInput {
                name: name.to_owned(),
                config,
                expression: None,
            };
            let made = service.create_saved_filter(input).map_err(storage_error)?;
            made.saved_filter.map_or(Value::Null, record)
        }
        Some("update") => {
            let id = require_first(positionals, "saved filter id")?;
            let input = SavedFilterUpdateInput {
                id: id.to_owned(),
                name: flags.get("name").map(str::to_owned),
                config: flags
                    .has("config")
                    .then(|| parse_cli_value(flags.get("config").unwrap_or_default())),
                starred: None,
                expression: None,
                position: None,
            };
            let updated = service.update_saved_filter(input).map_err(storage_error)?;
            updated
                .saved_filter
                .map(record)
                .ok_or_else(|| CliError(format!("Saved filter not found: {id}")))?
        }
        Some("reorder") => {
            let mut positions = Vec::with_capacity(positionals.len());
            for value in flags.list("position") {
                let position = parse_number(Some(value), 0.0)?;
                if position.fract() != 0.0 || position.abs() > 9_007_199_254_740_991.0 {
                    return Err(format!("--position must be a whole number: {value}").into());
                }
                positions.push(position as i64);
            }
            // `positions[index] ?? index`: an id past the last --position keeps its index.
            positions.truncate(positionals.len());
            positions.extend((positions.len()..positionals.len()).map(|index| index as i64));
            let input = SavedFilterReorderInput {
                ids: positionals.clone(),
                positions,
            };
            service
                .reorder_saved_filters(input)
                .map_err(storage_error)?;
            let listed = service.saved_filters().map_err(storage_error)?;
            Value::Array(listed.saved_filters.into_iter().map(record).collect())
        }
        Some("delete") => {
            if !flags.has("yes") {
                return Err("Pass --yes to delete a saved filter".into());
            }
            let id = require_first(positionals, "saved filter id")?;
            // A filter that is already gone is deleted, as the TypeScript answers.
            service.delete_saved_filter(id).map_err(storage_error)?;
            json!({ "success": true })
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `SavedFilterRecord`.
fn record(filter: SavedFilterView) -> Value {
    json!({
        "id": filter.id,
        "name": filter.name,
        "config": filter.config,
        "position": filter.position,
        "createdAt": filter.created_at,
    })
}
