//! `search` and `graph` (`runSearch`, `runGraph`, `apps/cli/src/cli-commands-misc.ts:340-404`)
//! over the app's owners: the counts, tags and graph of core `Search`, and the recently opened
//! results of `memry_desktop::search`, and a text search on the app's searcher
//! ([`search_text`]). The reads open the vault to read; `add-reason` and `clear-reasons` open it
//! under the device, as the app's own writes of the recents do.

use std::sync::Arc;

use memry_core::api::errors::StorageError;
use memry_core::api::search::Search;
use memry_desktop::search::view::{self, AddReasonInput, ContentType, SearchStats};
use memry_desktop::search::{self as owner, AddError};
use memry_desktop::session::HeadlessDomain;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener, search_text};

/// The usage error of `runGraph` (`cli-commands-misc.ts:356`).
const GRAPH_USAGE: &str = "Usage: memrynote [--vault <path>] graph data|local";

/// `add-reason` and `clear-reasons` write the recents under the device; the rest read. A
/// subcommand wins over `--query`, as it wins over the words.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref() {
        Some("add-reason" | "clear-reasons") => Opener::Domain(write),
        Some("stats" | "rebuild-index" | "reasons" | "tags") => Opener::Read(read),
        // `app.search` answers `[]` for a query that is blank once trimmed; `run` reports a
        // `--query` given wrong.
        _ => match search_text::query(parsed) {
            Ok(text) if text.trim().is_empty() => Opener::Read(search_text::empty),
            _ => Opener::Read(search_text::run),
        },
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("stats") => json_of(serde_json::to_value(stats(vault)?)),
        // As the TypeScript, it starts nothing: the app keeps its index (`vault reindex` runs a pass).
        Some("rebuild-index") => json!({ "started": true, "indexed": stats(vault)?.total_indexed }),
        Some("reasons") => json_of(serde_json::to_value(
            owner::reasons(&vault.vault).map_err(storage_error)?,
        )),
        Some("tags") => Value::from(search(vault)?.all_tag_names().map_err(storage_error)?),
        _ => unreachable!("search::opener routes only the reads here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let value = if parsed.subcommand.as_deref() == Some("add-reason") {
        let positional = |index: usize| parsed.positionals.get(index).cloned().unwrap_or_default();
        let input = AddReasonInput {
            item_id: require_first(&parsed.positionals, "item id")?.to_owned(),
            item_type: item_type(parsed.positionals.get(1))?,
            item_title: positional(2),
            item_icon: None,
            search_query: positional(3),
        };
        let added = owner::add_reason(&domain.open, input).map_err(|error| match error {
            AddError::Invalid(owner::Invalid("itemTitle")) => "Missing item title".into(),
            AddError::Invalid(owner::Invalid("searchQuery")) => "Missing search query".into(),
            AddError::Invalid(invalid) => CliError(invalid.to_string()),
            AddError::Storage(error) => storage_error(error),
        })?;
        json_of(serde_json::to_value(added))
    } else {
        owner::clear_reasons(&domain.open).map_err(storage_error)?;
        json!({ "cleared": true })
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `parseSearchItemType` (`apps/cli/src/cli-support.ts:225-231`).
fn item_type(value: Option<&String>) -> Result<ContentType, CliError> {
    match value.map(String::as_str) {
        Some("note") => Ok(ContentType::Note),
        Some("journal") => Ok(ContentType::Journal),
        Some("task") => Ok(ContentType::Task),
        Some("inbox") => Ok(ContentType::Inbox),
        _ => Err("Search reason item type must be note, journal, task, or inbox".into()),
    }
}

/// The app's `search:get-stats` (`memry_desktop::search::stats`), with a failed read as the
/// command's error instead of zeros.
fn stats(vault: &VaultContext) -> Result<SearchStats, CliError> {
    Ok(view::stats(
        search(vault)?.grouped_stats().map_err(storage_error)?,
    ))
}

/// The vault's search over its index as the app keeps it: an index that needs a rebuild is
/// left for the app.
pub(crate) fn search(vault: &VaultContext) -> Result<Arc<Search>, CliError> {
    vault.vault.search_keeping_index().map_err(index_unreadable)
}

/// A read of the search index that failed: the app repairs it, the command line does not.
pub(crate) fn index_unreadable(error: StorageError) -> CliError {
    CliError(format!(
        "The search index cannot be read here ({error}). Open MemryNote, which repairs it, then run this command again."
    ))
}

/// A view of the app's owner as JSON, in its fields' order.
fn json_of(value: Result<Value, serde_json::Error>) -> Value {
    value.expect("a search view serializes")
}

/// `graph data|local`: the app's graph (`memry_desktop::graph`, Electron's `getGraphData` and
/// `getLocalGraph`).
pub(crate) fn graph(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let graph = match parsed.subcommand.as_deref() {
        Some("data") => search(vault)?.graph_data(),
        Some("local") => {
            let id = require_first(&parsed.positionals, "note id")?;
            let depth = parse_number(parsed.flags.get("depth"), 2.0)?;
            // `runGraph` walks on while a ring's level is below `depth`: 1.5 walks two hops, and a
            // depth of 0 or less keeps the note alone.
            search(vault)?.local_graph(id, depth.ceil().max(0.0) as u32)
        }
        _ => return Err(GRAPH_USAGE.into()),
    };
    print(
        io,
        parsed.json,
        Some(&json_of(serde_json::to_value(
            graph.map_err(storage_error)?,
        ))),
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    /// Search reason writes open the domain owners; stats, reasons, tags, a text search, a
    /// search with no words and the graph need no device.
    #[test]
    fn search_writes_open_the_domain_and_reads_open_to_read() {
        for line in ["search add-reason a note", "search clear-reasons"] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Domain(_))),
                "{line}"
            );
        }
        for line in [
            "search alpha",
            "search stat",
            "search stats",
            "search reasons",
            "search tags",
            "search",
            "graph data",
        ] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Read(_))),
                "{line}"
            );
        }
    }
}
