//! The `notes` subcommands that write (`cli-commands-vault.ts:96-110,156-213`), each through
//! the app's own note operation on the headless writer ([`crate::context::open_writer`]): the
//! command line looks the note up as `getMetadata` does ([`find`]) and prints `readNote`'s
//! record of it afterwards ([`record`]). Paths, file text and refusals are the app's.

use memry_core::domain::note_list::ListedNote;
use memry_core::markdown::frontmatter::{YamlMap, YamlValue, js_trim, parse_markdown_note};
use memry_desktop::notes::create::NewNoteFile;
use memry_desktop::notes::frontmatter::{is_reserved_key, user_properties};
use memry_desktop::notes::local_only;
use memry_desktop::notes::update::{HeaderTagEditInput, NoteUpdateInput};
use memry_desktop::session::HeadlessWriter;
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, notes_error};
use crate::note_record::{record, tags};
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_object_value, require_first};
use crate::{CliError, CliIo, CliResult};

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let writer = vault
        .writer
        .as_ref()
        .expect("a write command opens the vault through the headless writer");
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
            let folder = parsed.positionals.get(1).map_or("", String::as_str);
            let row = existing(vault, id)?;
            writer
                .notes
                .move_to_folder(&writer.open, &row.id, folder)
                .map_err(notes_error)?;
            reread(vault, &row.id)?
        }
        Some("set-local-only") => {
            // `parseCliValue` gives a boolean for these two words only, before the note is named.
            let local_only = match parsed.positionals.get(1).map_or("true", String::as_str) {
                "true" => true,
                "false" => false,
                _ => return Err("localOnly must be true or false".into()),
            };
            let id = require_first(&parsed.positionals, "note id or path")?;
            let row = existing(vault, id)?;
            local_only::set(&writer.open, &row.id, local_only, None)
                .map_err(|error| CliError(error.to_string()))?;
            reread(vault, &row.id)?
        }
        Some("delete") => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a note".into());
            }
            let id = require_first(&parsed.positionals, "note id or path")?;
            let success = match find(&vault.vault, id)? {
                Some(row) => {
                    // `--yes` is the user's word that a file the trash refuses goes for good, as
                    // the TypeScript CLI removed every file.
                    writer
                        .notes
                        .delete(&writer.open, &row.id, true)
                        .map_err(notes_error)?;
                    true
                }
                None => false,
            };
            json!({ "success": success })
        }
        _ => unreachable!("notes::run routes only the WRITES here"),
    };
    print(io, parsed.json, Some(&note));
    Ok(())
}

/// `create` (`notes.ts:292-330`): the note in `--folder`, or the default note folder.
fn create(
    parsed: &ParsedCli,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> Result<Value, CliError> {
    let title = require_first(&parsed.positionals, "note title")?;
    let note = NewNoteFile {
        title: title.to_owned(),
        content: parsed.flags.get("content").unwrap_or_default().to_owned(),
        folder: parsed.flags.get("folder").map(str::to_owned),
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

#[derive(Default)]
struct Edit<'a> {
    title: Option<&'a str>,
    content: Option<&'a str>,
    append: Option<&'a str>,
    tags: Option<&'a [String]>,
    properties: Option<Map<String, Value>>,
}

/// `update` (`notes.ts:354-431`): a new title renames the note (a journal day keeps its file),
/// then the body, the `tags` list and the user properties are written as asked: `--content`
/// replaces the body, `--append` adds a line to it, `--tag` replaces the tags and
/// `--properties` the properties.
fn update(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    id: &str,
    edit: Edit<'_>,
) -> Result<Value, CliError> {
    let row = existing(vault, id)?;
    if let Some(title) = edit.title
        && !title.is_empty()
        && title != row.title
        && row.journal_date.is_none()
    {
        writer
            .notes
            .rename(&writer.open, &row.id, title)
            .map_err(notes_error)?;
    }
    let row = existing(vault, &row.id)?;
    let file = vault.root.join(&row.path);
    let raw = std::fs::read_to_string(&file)
        .map_err(|error| crate::folders::node_error(&error, "open", &file))?;
    let parsed = parse_markdown_note(&raw).map_err(|error| CliError(error.to_string()))?;
    let frontmatter = match &parsed.frontmatter {
        YamlValue::Map(map) => (**map).clone(),
        _ => YamlMap::new(),
    };
    let content = edit.content.map(str::to_owned).or_else(|| {
        edit.append
            .filter(|append| !append.is_empty())
            .map(|append| js_trim(&format!("{}\n{append}", parsed.content)).to_owned())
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

/// The note `id_or_path` names, or `updateNote`'s `Note not found` error.
fn existing(vault: &VaultContext, id_or_path: &str) -> Result<ListedNote, CliError> {
    find(&vault.vault, id_or_path)?.ok_or_else(|| CliError(format!("Note not found: {id_or_path}")))
}

fn reread(vault: &VaultContext, id: &str) -> Result<Value, CliError> {
    record(&vault.root, &existing(vault, id)?)
}
