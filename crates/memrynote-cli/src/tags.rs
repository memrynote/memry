//! `tags` (`runTags`, `apps/cli/src/cli-commands-work.ts:669-730`; the service is
//! `createTagsService` of `packages/app-core/src/tags.ts`): `list` and `notes` read the vault,
//! the [`WRITES`] go through the app's own tag operations on the headless writer
//! ([`crate::context::open_writer`]). Of the tag fields of `runTagFields`, `schema` is
//! [`crate::tag_schema`]'s, `categories` [`crate::tag_categories`]'s, and the rest (`impact`,
//! `objects`, ...) [`crate::tag_fields`]'s.

use std::collections::HashMap;

use memry_core::domain::tag_rename::RenameJob;
use memry_core::domain::tags::tag_key;
use memry_core::domain::task_filter::locale_compare;
use memry_desktop::session::HeadlessWriter;
use memry_desktop::tags::Hub;
use serde_json::{Value, json};

use crate::context::{VaultContext, notes_error};
use crate::note_record::record;
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::{CliError, CliIo, CliResult};

/// The usage error of `runTags` (`cli-commands-work.ts:726-728`); it names every subcommand of
/// it and of `runTagFields`.
const USAGE: &str = "Usage: memrynote [--vault <path>] tags list|notes|color|rename|remove-from-note|merge|delete|schema|impact|objects|linked-here|categories|set-icon|pin|unpin|reorder|fill-status|fill-fields";

/// The subcommands that open the vault through the headless writer: the [`WRITES`], every
/// `schema` verb (its reads type the tags through the app's schema owner, which the writer
/// holds), and the `categories` that write.
pub fn writes(parsed: &ParsedCli) -> bool {
    let action = parsed.positionals.first().map_or("", String::as_str);
    match parsed.subcommand.as_deref().unwrap_or_default() {
        "schema" => true,
        "categories" => crate::tag_categories::WRITES.contains(&action),
        subcommand if crate::tag_fields::WRITER.contains(&subcommand) => true,
        subcommand => WRITES.contains(&subcommand),
    }
}

/// The subcommands that write, so the vault opens through the headless writer for them.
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

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let positional = |index: usize| parsed.positionals.get(index).map_or("", String::as_str);
    let value = match parsed.subcommand.as_deref() {
        Some("list") => Value::Array(list(vault)?.into_iter().map(TagRecord::json).collect()),
        Some("notes") => notes(vault, require_first(parsed, "tag name")?)?,
        Some("color" | "set-color") => {
            let name = require_first(parsed, "tag name")?;
            let color = parsed.flags.get("color").unwrap_or(positional(1));
            set_color(vault, writer(vault), name, color)?
        }
        Some("rename") => {
            let from = require_first(parsed, "old tag name")?;
            rename(vault, writer(vault), from, positional(1))?
        }
        Some("remove-from-note") => {
            let id = require_first(parsed, "note id")?;
            remove_from_note(vault, writer(vault), id, positional(1))?
        }
        Some("merge") => {
            let source = require_first(parsed, "source tag")?;
            merge(vault, writer(vault), source, positional(1))?
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a tag".into());
            }
            let name = normalized(require_first(parsed, "tag name")?)?;
            let writer = writer(vault);
            let deleted = writer
                .notes
                .delete_tag(&writer.open, name)
                .map_err(notes_error)?;
            kept(name, deleted.failed.iter().map(|note| note.title.as_str()))?;
            json!({ "success": true })
        }
        Some("schema") => return crate::tag_schema::run(parsed, io, vault),
        Some("categories") => return crate::tag_categories::run(parsed, io, vault),
        Some(subcommand) if crate::tag_fields::WRITER.contains(&subcommand) => {
            return crate::tag_fields::run(parsed, io, vault, writer(vault));
        }
        Some(subcommand) if crate::tag_fields::FILL.contains(&subcommand) => {
            return crate::tag_fields::fill();
        }
        _ => return Err(USAGE.into()),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn writer(vault: &VaultContext) -> &HeadlessWriter {
    vault
        .writer
        .as_ref()
        .expect("a write command opens the vault through the headless writer")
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

/// `allTaggedNotes`: the notes, then the journal days, each as `readNote` reads it.
fn tagged_notes(vault: &VaultContext) -> Result<Vec<Value>, CliError> {
    let fail = |error: memry_core::api::errors::StorageError| CliError(error.to_string());
    let files = vault.vault.note_files();
    let query = |include_journals| memry_core::domain::note_list::NoteListQuery {
        limit: if include_journals { u32::MAX } else { 10_000 },
        include_journals,
        ..Default::default()
    };
    let notes = files.list_notes(query(false)).map_err(fail)?.notes;
    let days = files.list_notes(query(true)).map_err(fail)?.notes;
    notes
        .iter()
        .chain(
            days.iter()
                .filter(|row| row.journal_date.is_some())
                .take(10_000),
        )
        .map(|row| record(&vault.root, row))
        .collect()
}

fn note_tags(note: &Value) -> Vec<&str> {
    note["tags"]
        .as_array()
        .map(|tags| tags.iter().filter_map(Value::as_str).collect())
        .unwrap_or_default()
}

/// `countUniqueTags`: one per key, the last spelling of it, blank ones dropped.
fn unique_tags<'a>(tags: &[&'a str]) -> Vec<&'a str> {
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
    let fail = |error: memry_core::api::errors::StorageError| CliError(error.to_string());
    let mut tally = Tally::default();
    for note in tagged_notes(vault)? {
        for tag in unique_tags(&note_tags(&note)) {
            tally.bump(tag, 1, |record| &mut record.note_count);
        }
    }
    for task in vault.vault.task_tag_counts().map_err(fail)? {
        tally.bump(&task.tag, task.count, |record| &mut record.task_count);
    }
    for (tag, count) in vault.vault.inbox_tag_counts().map_err(fail)? {
        tally.bump(&tag, count, |record| &mut record.inbox_count);
    }
    for definition in vault.vault.tag_schema_definitions().map_err(fail)?.values() {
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
    let color = list(vault)?
        .into_iter()
        .find(|record| tag_key(&record.name) == key)
        .map_or_else(|| DEFAULT_COLOR.to_owned(), |record| record.color);
    let mut tagged: Vec<Value> = tagged_notes(vault)?
        .into_iter()
        .filter(|note| note_tags(note).iter().any(|tag| tag_key(tag) == key))
        .collect();
    let modified = |note: &Value| note["modifiedAt"].as_str().unwrap_or_default().to_owned();
    tagged.sort_by(|a, b| locale_compare(&modified(b), &modified(a)));
    let items: Vec<Value> = tagged
        .into_iter()
        .map(|note| {
            json!({
                "id": note["id"],
                "path": note["path"],
                "title": note["title"],
                "created": note["createdAt"],
                "modified": note["modifiedAt"],
                "tags": note["tags"],
                "wordCount": note["wordCount"],
                "isPinned": false,
                "pinnedAt": null,
                "emoji": note["emoji"],
            })
        })
        .collect();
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
        .map_err(|error| CliError(error.to_string()))?;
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
