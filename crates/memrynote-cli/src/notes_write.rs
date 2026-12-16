//! The `notes` subcommands that write (`cli-commands-vault.ts:96-110,156-213`), each through
//! the app's own note operation on the headless writer ([`crate::context::open_writer`]): the
//! command line looks the note up as `getMetadata` does ([`find`]) and prints `readNote`'s
//! record of it afterwards ([`record`]). Paths, file text and refusals are the app's.

use memry_core::domain::note_list::ListedNote;
use memry_core::markdown::frontmatter::{
    YamlMap, YamlValue, is_js_whitespace, js_trim, parse_markdown_note,
};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::frontmatter::{is_reserved_key, user_properties};
use memry_desktop::notes::local_only::{self, LocalOnlyError};
use memry_desktop::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use memry_desktop::session::HeadlessWriter;
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, notes_error};
use crate::folders::normalize_path;
use crate::note_record::{read_raw, record, tags};
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{js_number, parse_object_value, require_first};
use crate::{CliError, CliIo, CliResult};

pub fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let note = match parsed.subcommand.as_deref() {
        Some("create") => create(parsed, vault, writer)?,
        Some("update") => {
            let id = require_first(&parsed.positionals, "note id or path")?;
            let properties = properties_flag(parsed)?;
            update(
                vault,
                writer,
                id,
                Edit {
                    title: parsed.flags.get("title"),
                    content: parsed.flags.get("content"),
                    append: parsed.flags.get("append"),
                    tags: parsed.flags.has("tag").then(|| parsed.flags.list("tag")),
                    properties,
                    ..Edit::default()
                },
            )?
        }
        Some("rename") => {
            let id = require_first(&parsed.positionals, "note id or path")?;
            let title = parsed.positionals.get(1).map_or("", String::as_str);
            update(
                vault,
                writer,
                id,
                Edit {
                    title: Some(title),
                    ..Edit::default()
                },
            )?
        }
        Some("move") => {
            let id = require_first(&parsed.positionals, "note id or path")?;
            let folder = normalize_path(parsed.positionals.get(1).map_or("", String::as_str));
            let row = existing(vault, id)?;
            refuse_day(&row, "move", id)?;
            writer
                .notes
                .move_to_folder(&writer.open, &row.id, &folder)
                .map_err(notes_error)?;
            reread(vault, &row.id)?
        }
        Some("set-local-only") => {
            // `parseCliValue` gives a boolean only for `JSON.parse`'s `true` and `false` (white
            // space around them included) that `Number` does not read, before the note is named.
            let value = parsed.positionals.get(1).map_or("true", String::as_str);
            let local_only = (value.is_empty() || !js_number(value).is_finite())
                .then(|| serde_json::from_str::<Value>(value).ok()?.as_bool())
                .flatten()
                .ok_or("localOnly must be true or false")?;
            let id = require_first(&parsed.positionals, "note id or path")?;
            let row = existing(vault, id)?;
            refuse_day(&row, "set-local-only", id)?;
            local_only::set(&writer.open, &row.id, local_only, None).map_err(
                |error| match error {
                    LocalOnlyError::Notes(error) => notes_error(error),
                    error => CliError(error.to_string()),
                },
            )?;
            reread(vault, &row.id)?
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a note".into());
            }
            let id = require_first(&parsed.positionals, "note id or path")?;
            // `--yes` is the user's word that a file the trash refuses goes for good, as the
            // TypeScript CLI removed every file. A journal day goes as the app deletes one: its
            // record is a journal item, not a note.
            let success = match find(&vault.vault, id)? {
                Some(row) => match &row.journal_date {
                    Some(date) => writer
                        .notes
                        .delete_day(&writer.open, date, true)
                        .map_err(notes_error)?,
                    None => {
                        writer
                            .notes
                            .delete(&writer.open, &row.id, true)
                            .map_err(notes_error)?;
                        true
                    }
                },
                None => false,
            };
            json!({ "success": success })
        }
        _ => unreachable!("notes::opener routes only the WRITES here"),
    };
    print(io, parsed.json, Some(&note));
    Ok(())
}

/// `create` (`notes.ts:292-330`): the note in `--folder`, or the default note folder. A
/// given folder is read as `vaultFolder` reads it (`paths.ts:71`), so one that names the vault
/// itself (`/`, `./`) is the vault root `.`, not the default note folder.
fn create(
    parsed: &ParsedCli,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> Result<Value, CliError> {
    let title = require_first(&parsed.positionals, "note title")?;
    let note = NewNoteFile {
        title: title.to_owned(),
        content: parsed.flags.get("content").unwrap_or_default().to_owned(),
        folder: parsed
            .flags
            .get("folder")
            .filter(|folder| !folder.is_empty())
            .map(|folder| match normalize_path(folder) {
                root if root.is_empty() => ".".to_owned(),
                folder => folder,
            }),
        tags: parsed.flags.list("tag").to_vec(),
        properties: properties_flag(parsed)?.unwrap_or_default(),
        ..NewNoteFile::default()
    };
    let created = writer
        .notes
        .create(&writer.open, note)
        .map_err(notes_error)?;
    reread(vault, &created.id)
}

fn properties_flag(parsed: &ParsedCli) -> Result<Option<Map<String, Value>>, CliError> {
    parsed
        .flags
        .has("properties")
        .then(|| parse_object_value(parsed.flags.get("properties"), "note properties"))
        .transpose()
}

/// `notes.update({ id, append })`: `line` added to the note's body as `--append` adds it; the
/// note as it reads after.
pub(crate) fn append(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    id: &str,
    line: &str,
) -> Result<Value, CliError> {
    let edit = Edit {
        append: Some(line),
        ..Edit::default()
    };
    update(vault, writer, id, edit)
}

/// `notes.update({ id, content })`: the note's body replaced by `content`; the note as it reads
/// after.
pub(crate) fn replace_body(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    id: &str,
    content: &str,
) -> Result<Value, CliError> {
    let edit = Edit {
        content: Some(content),
        ..Edit::default()
    };
    update(vault, writer, id, edit)
}

#[derive(Default)]
pub struct Edit<'a> {
    pub title: Option<&'a str>,
    pub content: Option<&'a str>,
    pub append: Option<&'a str>,
    pub tags: Option<&'a [String]>,
    pub properties: Option<Map<String, Value>>,
    /// Only these user properties change: a value sets its key, `null` removes it. Every other
    /// key is left to the note's write turn, which applies the patch to the file it reads.
    pub patch: Option<Map<String, Value>>,
}

/// `update` (`notes.ts:354-431`): a new title renames the note (a journal day keeps its file),
/// then the body, the `tags` list and the user properties are written as asked: `--content`
/// replaces the body, `--append` adds a line to it, `--tag` replaces the tags and
/// `--properties` the properties.
pub fn update(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    id: &str,
    edit: Edit<'_>,
) -> Result<Value, CliError> {
    let row = existing(vault, id)?;
    if edit.content.is_some()
        || edit.append.is_some()
        || edit.tags.is_some()
        || edit.properties.is_some()
        || edit.patch.is_some()
    {
        refuse_day(&row, "update", id)?;
    }
    // Read before the rename, as `update` does (`notes.ts:357`): a file the reader refuses stops
    // the command before anything is written.
    let mut raw = read_raw(&vault.root, &row.path)?;
    if let Some(title) = edit.title
        && !title.is_empty()
        && title != row.title
        && row.journal_date.is_none()
    {
        writer
            .notes
            .rename(&writer.open, &row.id, title)
            .map_err(notes_error)?;
        // The rename can rewrite the note's own links to itself; the edit applies to that text.
        raw = read_raw(&vault.root, &existing(vault, &row.id)?.path)?;
    }
    let parsed = parse_markdown_note(&raw).map_err(|error| CliError(error.to_string()))?;
    let frontmatter = match &parsed.frontmatter {
        YamlValue::Map(map) => (**map).clone(),
        _ => YamlMap::new(),
    };
    // An append changes only the end of the note: its text goes on a line of its own after a
    // body that is not all white space, and only the end is trimmed, so an indented first line
    // keeps its indentation (#7727). The TypeScript trimmed both ends (`notes.ts:367`).
    let content = edit.content.map(str::to_owned).or_else(|| {
        edit.append
            .filter(|append| !append.is_empty())
            .map(|append| match js_trim(&parsed.content) {
                "" => append.to_owned(),
                _ => format!("{}\n{append}", parsed.content),
            })
            .map(|joined| joined.trim_end_matches(is_js_whitespace).to_owned())
    });
    let input = NoteUpdateInput {
        id: row.id.clone(),
        content,
        header_tags: edit
            .tags
            .and_then(|wanted| tag_edit(&tags(&frontmatter), wanted)),
        frontmatter: edit
            .properties
            .map(|wanted| property_edit(&frontmatter, wanted))
            .or_else(|| edit.patch.map(|patch| patch_edit(&frontmatter, patch)))
            .filter(|changes| !changes.is_empty()),
        ..NoteUpdateInput::default()
    };
    if input.content.is_some() || input.header_tags.is_some() || input.frontmatter.is_some() {
        writer
            .notes
            .update(&writer.open, input)
            .map_err(notes_error)?;
    }
    reread(vault, &row.id)
}

/// The header tag edit that leaves the note with the `wanted` tags, compared by case fold.
fn tag_edit(current: &[String], wanted: &[String]) -> Option<HeaderTagEditInput> {
    let fold = |tags: &[String]| {
        tags.iter()
            .map(|tag| tag.to_lowercase())
            .collect::<Vec<_>>()
    };
    let (held, asked) = (fold(current), fold(wanted));
    let add: Vec<String> = wanted
        .iter()
        .filter(|tag| !held.contains(&tag.to_lowercase()))
        .cloned()
        .collect();
    let remove: Vec<String> = current
        .iter()
        .filter(|tag| !asked.contains(&tag.to_lowercase()))
        .cloned()
        .collect();
    (!add.is_empty() || !remove.is_empty()).then(|| HeaderTagEditInput {
        add: Some(add),
        remove: Some(remove),
        ..HeaderTagEditInput::default()
    })
}

/// `frontmatterWithProperties`: the note's user properties become `wanted` (reserved keys
/// left out); every other key of the frontmatter keeps its line.
fn property_edit(frontmatter: &YamlMap, wanted: Map<String, Value>) -> Map<String, Value> {
    let mut changes: Map<String, Value> = user_properties(frontmatter)
        .iter()
        .filter(|(name, _)| !wanted.contains_key(*name))
        .map(|(name, _)| (name.to_owned(), Value::Null))
        .collect();
    changes.extend(
        wanted
            .into_iter()
            .filter(|(name, value)| !is_reserved_key(name, value)),
    );
    changes
}

/// The keys of `patch` that name user properties: a removal of a property the note holds, and a
/// value that is not a key Memry keeps for itself (`frontmatterWithProperties`).
fn patch_edit(frontmatter: &YamlMap, patch: Map<String, Value>) -> Map<String, Value> {
    let held = user_properties(frontmatter);
    patch
        .into_iter()
        .filter(|(name, value)| match value {
            Value::Null => held.contains_key(name),
            value => !is_reserved_key(name, value),
        })
        .collect()
}

/// The app's journal writers go through its editor and key, which the command line never
/// holds, so a journal day's edit, move or local-only change is refused before anything is
/// written; the TypeScript wrote the day's file and row.
fn refuse_day(row: &ListedNote, verb: &str, id: &str) -> Result<(), CliError> {
    match row.journal_date {
        Some(_) => Err(CliError(format!(
            "Refusing to {verb} \"{id}\": it is a journal day, which the command line cannot change. Change it in MemryNote."
        ))),
        None => Ok(()),
    }
}

/// The note `id_or_path` names, or `updateNote`'s `Note not found` error.
fn existing(vault: &VaultContext, id_or_path: &str) -> Result<ListedNote, CliError> {
    find(&vault.vault, id_or_path)?.ok_or_else(|| CliError(format!("Note not found: {id_or_path}")))
}

fn reread(vault: &VaultContext, id: &str) -> Result<Value, CliError> {
    record(&vault.root, &existing(vault, id)?)
}
