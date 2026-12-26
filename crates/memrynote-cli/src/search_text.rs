//! `search <text>`, the default branch of `runSearch` (`apps/cli/src/cli-commands-misc.ts:390-401`;
//! the TypeScript search is `apps/cli/src/app-core/memry-app.ts:526-715`), on the app's own
//! search (`memry_desktop::search::Searcher::query`, the palette's `search:query`). The output
//! keeps the TypeScript's shape: one flat list of `{ kind, id, title, path?, snippet? }`. The
//! app searches notes, journal days, tasks and captures; the kinds only the TypeScript searched
//! (reminders, templates, calendar events) find nothing (`deliberate-differences/search.json`).

use memry_desktop::search::view::{ContentType, SearchResultItem, SearchResultMetadata};
use memry_desktop::search::{DateRange, Invalid, QueryError, SearchQueryInput, Searcher};
use memry_desktop::session::OpenVault;
use memry_desktop::sync::first_sync_running::FirstSyncRunning;
use serde_json::{Map, Value};

use crate::context::VaultContext;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::parse_number;
use crate::{CliError, CliIo, CliResult, search};

/// `searchKinds` (`apps/cli/src/commands/search.ts:4-12`), in the order the TypeScript listed
/// its results; the app's kinds first.
const KINDS: [&str; 7] = [
    "note", "journal", "task", "inbox", "reminder", "template", "calendar",
];
const APP_KINDS: [ContentType; 4] = [
    ContentType::Note,
    ContentType::Journal,
    ContentType::Task,
    ContentType::Inbox,
];
/// `SearchQuerySchema`'s largest `limit`, which the app applies to each kind.
const MOST_PER_KIND: u32 = 100;

/// The text to search: `--query`'s value as given (#4862), else the words after `search`, joined
/// (`runSearch`'s default). The grammar takes the token after `search` as the subcommand whatever
/// it is (`parse_cli`), so `search --query <text>` arrives with `--query` as the subcommand: that
/// slot is the flag, and its value is the first positional. A later `--query` wins, as a flag's
/// last value does. Another flag in that slot lost its value to the positionals, so `--query`
/// after it is refused rather than searched with a guess.
pub(crate) fn query(parsed: &ParsedCli) -> Result<String, CliError> {
    let in_slot = parsed.subcommand.as_deref() == Some("--query");
    let (slot_value, rest) = match parsed.positionals.split_first() {
        Some((first, rest)) if in_slot => (Some(first.as_str()), rest),
        _ => (None, parsed.positionals.as_slice()),
    };
    let words = parsed
        .subcommand
        .iter()
        .filter(|_| !in_slot)
        .chain(rest)
        .filter(|part| !part.is_empty())
        .cloned()
        .collect::<Vec<_>>()
        .join(" ");
    if !in_slot && !parsed.flags.has("query") {
        return Ok(words);
    }
    if !in_slot
        && parsed
            .subcommand
            .as_deref()
            .is_some_and(|slot| slot.starts_with("--"))
    {
        return Err("Put --query right after search, before the other flags".into());
    }
    let text = parsed
        .flags
        .get("query")
        .or(slot_value)
        .ok_or("--query needs a value")?;
    if !words.trim().is_empty() {
        return Err("Pass the search text as --query or as words, not both".into());
    }
    Ok(text.to_owned())
}

/// `parseSearchOptions` (`apps/cli/src/commands/search.ts:38-66`): the flags as the app's query
/// takes them, and the page of the flat list.
pub(crate) struct Options {
    /// `None` when every kind asked for is one the app does not search.
    types: Option<Vec<ContentType>>,
    tags: Vec<String>,
    date_range: Option<DateRange>,
    project_id: Option<String>,
    folder_path: Option<String>,
    limit: Option<usize>,
    offset: usize,
}

pub(crate) fn options(parsed: &ParsedCli) -> Result<Options, CliError> {
    let asked = list_flag(parsed, "type");
    if let Some(kind) = asked.iter().find(|kind| !KINDS.contains(&kind.as_str())) {
        return Err(CliError(format!(
            "Invalid --type: {kind} (use {})",
            KINDS.join("|")
        )));
    }
    let types: Vec<ContentType> = APP_KINDS
        .into_iter()
        .filter(|kind| asked.iter().any(|asked| *asked == kind_name(*kind)))
        .collect();
    let limit = non_negative_integer(value_flag(parsed, "limit")?, "limit")?;
    if limit == Some(0) {
        return Err("--limit must be at least 1".into());
    }
    let (from, to) = (value_flag(parsed, "from")?, value_flag(parsed, "to")?);
    let project_id = value_flag(parsed, "project")?.map(str::to_owned);
    let folder_path = value_flag(parsed, "folder")?.map(str::to_owned);
    let offset = non_negative_integer(value_flag(parsed, "offset")?, "offset")?;
    let date_range = (from.is_some() || to.is_some()).then(|| DateRange {
        from: from.unwrap_or("0000-01-01").to_owned(),
        // `endOfDay` (`memry-app.ts:132-134`): a bare date takes in its whole day.
        to: match to {
            Some(day) if is_bare_date(day) => format!("{day}T23:59:59.999Z"),
            Some(to) => to.to_owned(),
            None => "9999-12-31T23:59:59.999Z".to_owned(),
        },
    });
    Ok(Options {
        types: (asked.is_empty() || !types.is_empty()).then_some(types),
        tags: list_flag(parsed, "tag")
            .into_iter()
            .map(|tag| tag.strip_prefix('#').map_or(tag.clone(), str::to_owned))
            .collect(),
        date_range,
        project_id,
        folder_path,
        limit: limit.map(|limit| limit as usize),
        offset: offset.unwrap_or(0) as usize,
    })
}

/// `search` with no words: the flags are read, as `runSearch` reads them before it searches,
/// and the answer is empty.
pub(crate) fn empty(parsed: &ParsedCli, io: &mut dyn CliIo, _: &VaultContext) -> CliResult {
    options(parsed)?;
    print(io, parsed.json, Some(&Value::Array(Vec::new())));
    Ok(())
}

/// `search <text>` on the app's search over the vault's index, with no semantic leg: the
/// command line loads no model, so it reads no settings and needs no device. An index that
/// cannot be read fails the command, as `search stats` does, rather than answer no matches.
pub(crate) fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let text = query(parsed)?;
    let options = options(parsed)?;
    let found = match options.types {
        None => Vec::new(),
        Some(types) => {
            let open = OpenVault {
                path: vault.root.clone(),
                vault_id: vault.vault.id(),
                name: vault
                    .root
                    .file_name()
                    .map(|name| name.to_string_lossy().into_owned())
                    .unwrap_or_default(),
                vault: vault.vault.clone(),
                search: search::search(vault)?,
                first_sync: FirstSyncRunning::default(),
            };
            let searcher = Searcher {
                vault: &open,
                semantic: None,
                telemetry: None,
            };
            let input = SearchQueryInput {
                text,
                types,
                tags: options.tags,
                date_range: options.date_range,
                project_id: options.project_id,
                folder_path: options.folder_path,
                limit: MOST_PER_KIND,
                offset: 0,
                note_file_types: None,
            };
            let response = searcher.try_query(input).map_err(|error| match error {
                QueryError::Invalid(field) => invalid(field),
                QueryError::Storage(error) => search::index_unreadable(error),
            })?;
            response
                .groups
                .into_iter()
                .flat_map(|group| group.results)
                .map(record)
                .collect()
        }
    };
    let page = found
        .into_iter()
        .skip(options.offset)
        .take(options.limit.unwrap_or(usize::MAX))
        .collect();
    print(io, parsed.json, Some(&Value::Array(page)));
    Ok(())
}

/// A result as the TypeScript printed it: `path` for a note or journal day, `snippet` when the
/// app has one.
fn record(item: SearchResultItem) -> Value {
    let mut record = Map::new();
    record.insert("kind".into(), kind_name(item.kind).into());
    record.insert("id".into(), item.id.into());
    record.insert("title".into(), item.title.into());
    match item.metadata {
        SearchResultMetadata::Note(note) => record.insert("path".into(), note.path.into()),
        SearchResultMetadata::Journal(day) => record.insert("path".into(), day.path.into()),
        SearchResultMetadata::Task(_) | SearchResultMetadata::Inbox(_) => None,
    };
    if !item.snippet.is_empty() {
        record.insert("snippet".into(), item.snippet.into());
    }
    Value::Object(record)
}

fn invalid(Invalid(field): Invalid) -> CliError {
    match field {
        "text" => "Search text must be 500 characters or fewer".into(),
        "dateRange" => "--from and --to take a date (YYYY-MM-DD) or an ISO time".into(),
        field => CliError(format!("Invalid search {field}")),
    }
}

fn kind_name(kind: ContentType) -> &'static str {
    match kind {
        ContentType::Note => "note",
        ContentType::Journal => "journal",
        ContentType::Task => "task",
        ContentType::Inbox => "inbox",
    }
}

fn is_bare_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(at, byte)| match at {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

/// `listFlag`: every value, split at commas, trimmed, empties dropped.
fn list_flag(parsed: &ParsedCli, key: &str) -> Vec<String> {
    parsed
        .flags
        .list(key)
        .iter()
        .flat_map(|value| value.split(','))
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_owned)
        .collect()
}

/// `valueFlag`: a flag given with no value is refused.
fn value_flag<'a>(parsed: &'a ParsedCli, key: &str) -> Result<Option<&'a str>, CliError> {
    if !parsed.flags.has(key) {
        return Ok(None);
    }
    match parsed.flags.get(key) {
        Some(value) if !value.is_empty() && value != "true" => Ok(Some(value)),
        _ => Err(CliError(format!("--{key} needs a value"))),
    }
}

/// `nonNegativeInteger`.
fn non_negative_integer(value: Option<&str>, key: &str) -> Result<Option<u64>, CliError> {
    let Some(value) = value else {
        return Ok(None);
    };
    let number = parse_number(Some(value), 0.0)?;
    if number.fract() != 0.0 || number < 0.0 {
        return Err(CliError(format!("--{key} must be a non-negative integer")));
    }
    Ok(Some(number as u64))
}
