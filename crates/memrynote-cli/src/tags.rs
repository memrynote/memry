//! `tags` (`runTags`, `apps/cli/src/cli-commands-work.ts:669-730`; the service is
//! `createTagsService` of `packages/app-core/src/tags.ts`): `list` and `notes` read the vault,
//! the [`WRITES`] go through the app's own tag operations on the headless writer
//! ([`crate::context::open_writer`]). Of the tag fields of `runTagFields`, `schema` is
//! [`crate::tag_schema`]'s, `categories` [`crate::tag_categories`]'s, and the rest (`impact`,
//! `objects`, ...) [`crate::tag_fields`]'s.

use std::collections::HashMap;
use std::path::Path;

use memry_core::domain::note_stats::FiledNoteTagRow;
use memry_core::domain::tag_rename::RenameJob;
use memry_core::domain::tags::tag_key;
use memry_core::domain::task_filter::locale_compare;
use memry_desktop::session::HeadlessWriter;
use memry_desktop::tags::Hub;
use serde_json::{Value, json};

use crate::context::{VaultContext, notes_error, storage_error};
use crate::note_record::{frontmatter_tags, tag_note_item};
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::{CliError, CliIo, CliResult, Opener};

/// The usage error of `runTags` (`cli-commands-work.ts:726-728`); it names every subcommand of
/// it and of `runTagFields`.
const USAGE: &str = "Usage: memrynote [--vault <path>] tags list|notes|color|rename|remove-from-note|merge|delete|schema|impact|objects|linked-here|categories|set-icon|pin|unpin|reorder|fill-status|fill-fields";

/// The subcommands that write, which open the vault through the headless writer.
const WRITES: [&str; 6] = [
    "color",
    "set-color",
    "rename",
    "remove-from-note",
    "merge",
    "delete",
];

/// `DEFAULT_TAG_COLOR`.
const DEFAULT_COLOR: &str = "#6b7280";

const NAMES_REQUIRED: &str = "Both source and target tag names are required";

/// The [`WRITES`], every `schema` verb and the tag fields of [`crate::tag_fields::WRITER`] run on
/// the headless writer (the reads among them go through the app's schema owner, which the writer
/// holds); `categories` picks by its action ([`crate::tag_categories::opener`]); the rest run on
/// a read open.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    match parsed.subcommand.as_deref().unwrap_or_default() {
        "schema" => Opener::Writer(crate::tag_schema::run),
        "categories" => crate::tag_categories::opener(parsed),
        subcommand if WRITES.contains(&subcommand) => Opener::Writer(write),
        subcommand if crate::tag_fields::WRITER.contains(&subcommand) => {
            Opener::Writer(crate::tag_fields::run)
        }
        _ => Opener::Read(run),
    }
}

fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("list") => Value::Array(list(vault)?.into_iter().map(TagRecord::json).collect()),
        Some("notes") => notes(vault, require_first(parsed, "tag name")?)?,
        Some(subcommand) if crate::tag_fields::FILL.contains(&subcommand) => {
            return crate::tag_fields::fill();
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
    writer: &HeadlessWriter,
) -> CliResult {
    let positional = |index: usize| parsed.positionals.get(index).map_or("", String::as_str);
    let value = match parsed.subcommand.as_deref() {
        Some("color" | "set-color") => {
            let name = require_first(parsed, "tag name")?;
            let color = parsed.flags.get("color").unwrap_or(positional(1));
            set_color(vault, writer, name, color)?
        }
        Some("rename") => {
            let from = require_first(parsed, "old tag name")?;
            rename(vault, writer, from, positional(1))?
        }
        Some("remove-from-note") => {
            let id = require_first(parsed, "note id")?;
            remove_from_note(vault, writer, id, positional(1))?
        }
        Some("merge") => {
            let source = require_first(parsed, "source tag")?;
            merge(vault, writer, source, positional(1))?
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a tag".into());
            }
            let name = normalized(require_first(parsed, "tag name")?)?;
            let deleted = writer
                .notes
                .delete_tag(&writer.open, name)
                .map_err(notes_error)?;
            kept(name, deleted.failed.iter().map(|note| note.title.as_str()))?;
            json!({ "success": true })
        }
        _ => unreachable!("tags::opener routes only the WRITES here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn require_first<'a>(parsed: &'a ParsedCli, label: &str) -> Result<&'a str, CliError> {
    crate::values::require_first(&parsed.positionals, label)
}

/// `normalizeTag`, which must leave a name.
fn normalized(name: &str) -> Result<&str, CliError> {
    match name.trim() {
        "" => Err("Tag name is required".into()),
        name => Ok(name),
    }
}

/// One row of `list` (`TagRecord`).
struct TagRecord {
    name: String,
    color: String,
    note_count: i64,
    task_count: i64,
    inbox_count: i64,
}

impl TagRecord {
    fn new(name: &str, color: &str) -> Self {
        Self {
            name: name.to_owned(),
            color: color.to_owned(),
            note_count: 0,
            task_count: 0,
            inbox_count: 0,
        }
    }

    fn total(&self) -> i64 {
        self.note_count + self.task_count + self.inbox_count
    }

    fn json(self) -> Value {
        let total = self.total();
        json!({
            "name": self.name,
            "color": self.color,
            "noteCount": self.note_count,
            "taskCount": self.task_count,
            "inboxCount": self.inbox_count,
            "totalCount": total,
        })
    }
}

/// The tags by key in the order first met, as `list`'s `Map` keeps them.
#[derive(Default)]
struct Tally {
    records: Vec<TagRecord>,
    by_key: HashMap<String, usize>,
}

impl Tally {
    fn entry(&mut self, name: &str, color: &str) -> &mut TagRecord {
        let next = self.records.len();
        let index = *self.by_key.entry(tag_key(name)).or_insert(next);
        if index == next {
            self.records.push(TagRecord::new(name, color));
        }
        &mut self.records[index]
    }

    /// `bump`: a blank name counts nowhere.
    fn bump(&mut self, name: &str, count: i64, field: fn(&mut TagRecord) -> &mut i64) {
        let name = name.trim();
        if !name.is_empty() {
            *field(self.entry(name, DEFAULT_COLOR)) += count;
        }
    }
}

/// Maximum threads for fallback frontmatter reads and matched `tags notes` file reads.
const READERS: usize = 8;

/// Runs `f` over `items` in parallel (up to [`READERS`] threads), preserving order and returning
/// the first error in order.
fn read_parallel<T: Sync, R: Send>(
    items: &[T],
    f: impl Fn(&T) -> Result<R, CliError> + Sync,
) -> Result<Vec<R>, CliError> {
    if items.len() <= 1 {
        return items.iter().map(&f).collect();
    }
    let readers = std::thread::available_parallelism()
        .map_or(1, |n| n.get().min(READERS))
        .min(items.len());
    let chunk = items.len().div_ceil(readers).max(1);
    let f = &f;
    let parts: Vec<Result<Vec<R>, CliError>> = std::thread::scope(|scope| {
        let threads: Vec<_> = items
            .chunks(chunk)
            .map(|part| scope.spawn(move || part.iter().map(f).collect()))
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
    let mut out = Vec::with_capacity(items.len());
    for part in parts {
        out.extend(part?);
    }
    Ok(out)
}

/// Fills any missing/stale `indexed_header_tags` via frontmatter-only reads from disk, opening
/// zero files when every row was satisfied by `index.db` `note_stats`.
fn resolve_tags(root: &Path, rows: &mut [FiledNoteTagRow]) -> Result<(), CliError> {
    let missing: Vec<usize> = rows
        .iter()
        .enumerate()
        .filter_map(|(idx, row)| row.indexed_header_tags.is_none().then_some(idx))
        .collect();
    if missing.is_empty() {
        return Ok(());
    }
    let read = read_parallel(&missing, |&idx| frontmatter_tags(root, &rows[idx].path))?;
    for (idx, tags) in missing.into_iter().zip(read) {
        rows[idx].indexed_header_tags = Some(tags);
    }
    Ok(())
}

/// `countUniqueTags`: one per key, the last spelling of it, blank ones dropped.
fn unique_tags<'a>(tags: &'a [String]) -> Vec<&'a str> {
    let mut unique: Vec<(String, &str)> = Vec::new();
    for tag in tags {
        let key = tag_key(tag);
        match unique.iter_mut().find(|(seen, _)| *seen == key) {
            Some(slot) => slot.1 = tag.trim(),
            None => unique.push((key, tag.trim())),
        }
    }
    unique
        .into_iter()
        .map(|(_, tag)| tag)
        .filter(|tag| !tag.is_empty())
        .collect()
}

/// `list`: every tag the notes, days, tasks and captures carry and every defined one, with its
/// colour and counts, by name as `localeCompare` sorts.
fn list(vault: &VaultContext) -> Result<Vec<TagRecord>, CliError> {
    let mut rows = vault.vault.filed_note_tags().map_err(storage_error)?;
    resolve_tags(&vault.root, &mut rows)?;
    let mut tally = Tally::default();
    for row in &rows {
        let tags = row.indexed_header_tags.as_deref().unwrap_or_default();
        for tag in unique_tags(tags) {
            tally.bump(tag, 1, |record| &mut record.note_count);
        }
    }
    for task in vault.vault.task_tag_counts().map_err(storage_error)? {
        tally.bump(&task.tag, task.count, |record| &mut record.task_count);
    }
    for (tag, count) in vault.vault.inbox_tag_counts().map_err(storage_error)? {
        tally.bump(&tag, count, |record| &mut record.inbox_count);
    }
    for definition in vault
        .vault
        .tag_schema_definitions()
        .map_err(storage_error)?
        .values()
    {
        tally.entry(&definition.name, &definition.color).color = definition.color.clone();
    }
    let mut records = tally.records;
    records.sort_by(|a, b| locale_compare(&a.name, &b.name));
    Ok(records)
}

/// The `list` row of `name`, else a row with no counts.
fn listed(vault: &VaultContext, name: &str, color: &str) -> Result<Value, CliError> {
    let key = tag_key(name);
    let found = list(vault)?
        .into_iter()
        .find(|record| tag_key(&record.name) == key);
    Ok(found.unwrap_or_else(|| TagRecord::new(name, color)).json())
}

/// `notes`: the notes and days carrying the tag, last modified first, none of them pinned.
fn notes(vault: &VaultContext, name: &str) -> Result<Value, CliError> {
    let name = normalized(name)?;
    let key = tag_key(name);
    let color = vault
        .vault
        .tag_schema_definitions()
        .map_err(storage_error)?
        .values()
        .find(|definition| tag_key(&definition.name) == key)
        .map_or_else(|| DEFAULT_COLOR.to_owned(), |d| d.color.clone());
    let mut rows = vault.vault.filed_note_tags().map_err(storage_error)?;
    resolve_tags(&vault.root, &mut rows)?;
    let matched: Vec<&FiledNoteTagRow> = rows
        .iter()
        .filter(|row| {
            row.indexed_header_tags
                .as_deref()
                .unwrap_or_default()
                .iter()
                .any(|tag| tag_key(tag) == key)
        })
        .collect();
    let mut items = read_parallel(&matched, |row| tag_note_item(&vault.root, row))?;
    let modified = |note: &Value| note["modified"].as_str().unwrap_or_default().to_owned();
    items.sort_by(|a, b| locale_compare(&modified(b), &modified(a)));
    Ok(json!({
        "tag": name,
        "color": color,
        "count": items.len(),
        "pinnedNotes": [],
        "unpinnedNotes": items,
    }))
}

/// `setColor`: the colour a person picked, through the app's tag hub.
fn set_color(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    name: &str,
    color: &str,
) -> Result<Value, CliError> {
    let name = normalized(name)?;
    Hub::of_notes(&writer.open, &writer.notes)
        .map_err(notes_error)?
        .set_color(name, color)
        .map_err(|error| match error {
            memry_desktop::tags::TagsError::Storage(error) => storage_error(error),
            error => CliError(error.to_string()),
        })?;
    listed(vault, name, color)
}

/// `rename`: the app's tag rename, then the new name's `list` row.
fn rename(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    from: &str,
    to: &str,
) -> Result<Value, CliError> {
    let (from, to) = match (from.trim(), to.trim()) {
        ("", _) | (_, "") => return Err(NAMES_REQUIRED.into()),
        names => names,
    };
    let color = list(vault)?
        .into_iter()
        .find(|record| record.name == from)
        .map_or_else(|| DEFAULT_COLOR.to_owned(), |record| record.color);
    let job = RenameJob {
        from: from.to_owned(),
        to: to.to_owned(),
        run_id: run_id(),
    };
    let renamed = writer
        .notes
        .rename_tag(&writer.open, &job, &mut |_, _| {})
        .map_err(notes_error)?;
    kept(from, renamed.failed_note_ids.iter().map(String::as_str))?;
    listed(vault, to, &color)
}

/// The run id a rename is recorded under, unique to this process and moment.
fn run_id() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |elapsed| elapsed.as_nanos());
    format!("cli-{}-{nanos}", std::process::id())
}

/// `removeFromNote`: the tag taken off one note or day. A blank tag is on no note.
fn remove_from_note(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    id: &str,
    name: &str,
) -> Result<Value, CliError> {
    let row = find(&vault.vault, id)?.ok_or_else(|| CliError(format!("Note not found: {id}")))?;
    if !tag_key(name).is_empty() {
        writer
            .notes
            .remove_tag_from_note(&writer.open, &row.id, name)
            .map_err(notes_error)?;
    }
    Ok(json!({ "success": true }))
}

/// `merge`: two names of one tag merge nothing; else the app's merge, with the source's total
/// count before it.
fn merge(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    source: &str,
    target: &str,
) -> Result<Value, CliError> {
    let (source, target) = match (source.trim(), target.trim()) {
        ("", _) | (_, "") => return Err(NAMES_REQUIRED.into()),
        names => names,
    };
    if tag_key(source) == tag_key(target) {
        return Ok(json!({ "success": false, "affectedItems": 0 }));
    }
    let key = tag_key(source);
    let affected = list(vault)?
        .into_iter()
        .find(|record| tag_key(&record.name) == key)
        .map_or(0, |record| record.total());
    let merged = writer
        .notes
        .merge_tag(&writer.open, source, target)
        .map_err(notes_error)?;
    kept(source, merged.failed.iter().map(|note| note.title.as_str()))?;
    Ok(json!({ "success": true, "affectedItems": affected }))
}

/// A tag change that left notes whose files could not take it fails, naming them; asking again
/// finishes them, as the app's dialog says.
fn kept<'a>(tag: &str, notes: impl Iterator<Item = &'a str>) -> Result<(), CliError> {
    let notes: Vec<&str> = notes.collect();
    if notes.is_empty() {
        return Ok(());
    }
    Err(CliError(format!(
        "These notes still carry the tag \"{tag}\" because their files could not be changed: {}. Run the command again to finish them.",
        notes.join(", ")
    )))
}
