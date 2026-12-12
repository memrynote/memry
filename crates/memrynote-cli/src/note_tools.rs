//! The note tools of `runNoteTools` (`apps/cli/src/commands/note-tools.ts:51-130`;
//! `apps/cli/src/app-core/note-tools.ts`) and the link reads of `runNotes`
//! (`cli-commands-vault.ts:132-152`). A name resolves as the app resolves a wiki link
//! (core `Search::resolve_link_titles`, `resolve_link_target`); the writes are the app's own
//! operations on the headless writer: `NotesService::edit_aliases`, `apply_template` and
//! `link_mention`, and `notes::positions::reorder`.

use std::sync::Arc;

use memry_core::api::search::Search;
use memry_core::domain::note_list::ListedNote;
use memry_core::domain::notes::names::{
    MAX_NOTE_ALIAS_LENGTH, MAX_NOTE_ALIASES, normalize_aliases,
};
use memry_core::markdown::frontmatter::{YamlValue, js_trim, parse_markdown_note};
use memry_desktop::notes::aliases::NoteAliasEditInput;
use memry_desktop::notes::apply_template::{ApplyTemplateInput, TemplateMode};
use memry_desktop::notes::error::NotesError;
use memry_desktop::notes::frontmatter::aliases;
use memry_desktop::notes::positions;
use memry_desktop::session::{HeadlessDomain, HeadlessWriter};
use memry_desktop::tasks::note_carried::{CarriedTasksInput, carried_task_ids};
use memry_desktop::tasks::service::TasksService;
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, notes_error};
use crate::folders::normalize_path;
use crate::note_record::{read_raw, record};
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult, Opener, note_lines, note_links};

/// The subcommands this module answers.
pub const TOOLS: [&str; 14] = [
    "aliases",
    "carried-tasks",
    "resolve",
    "preview",
    "links",
    "apply-template",
    "unlinked-mentions",
    "link-mention",
    "similar",
    "suggest-tags",
    "positions",
    "reorder",
    "read-lines",
    "grep",
];

const NEEDS_EMBEDDINGS: &str = " It reads the on-device embeddings index, which only the Memry desktop app builds and queries.";

/// The headless writer for a command that writes (`aliases` only with an edit), else a read
/// open.
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if parsed.subcommand.as_deref() == Some("carried-tasks") {
        return Opener::Domain(carried_tasks);
    }
    match writes(parsed) {
        true => Opener::Writer(|parsed, io, vault, writer| run(parsed, io, vault, Some(writer))),
        false => Opener::Read(|parsed, io, vault| run(parsed, io, vault, None)),
    }
}

fn writes(parsed: &ParsedCli) -> bool {
    match parsed.subcommand.as_deref() {
        Some("apply-template" | "link-mention" | "reorder") => true,
        Some("aliases") => ["add", "remove", "set", "clear"]
            .iter()
            .any(|flag| parsed.flags.has(flag)),
        _ => false,
    }
}

fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: Option<&HeadlessWriter>,
) -> CliResult {
    let positionals = &parsed.positionals;
    let second = || positionals.get(1).map_or("", String::as_str);
    let value = match (parsed.subcommand.as_deref(), writer) {
        (Some("aliases"), writer) => edit_aliases(parsed, vault, writer)?,
        (Some("apply-template"), Some(writer)) => {
            let id = require_first(positionals, "note id or path")?;
            let mode = match parsed.flags.has("body-only") {
                true => TemplateMode::Body,
                false => TemplateMode::Full,
            };
            apply_template(vault, writer, id, second(), mode)?
        }
        (Some("link-mention"), Some(writer)) => {
            let source = require_first(positionals, "source note id")?;
            let ordinal = parse_number(parsed.flags.get("ordinal"), 0.0)?;
            link_mention(vault, writer, source, second(), ordinal)?
        }
        (Some("reorder"), Some(writer)) => reorder(
            vault,
            writer,
            parsed.flags.get("folder").unwrap_or_default(),
            positionals,
        )?,
        (Some("resolve"), _) if positionals.len() >= 2 => resolve_titles(vault, positionals)?,
        (Some("resolve"), _) => resolve(vault, require_first(positionals, "note title")?)?,
        (Some("preview"), _) => preview(vault, require_first(positionals, "note title")?)?,
        (Some("links"), _) => {
            note_links::links(vault, require_first(positionals, "note id or path")?)?
        }
        (Some("unlinked-mentions"), _) => {
            note_links::unlinked_mentions(vault, require_first(positionals, "note id or path")?)?
        }
        (Some("similar"), _) => {
            return Err(
                format!("Similar notes are not available from the CLI.{NEEDS_EMBEDDINGS}").into(),
            );
        }
        (Some("suggest-tags"), _) => {
            return Err(format!(
                "Tag suggestions are not available from the CLI.{NEEDS_EMBEDDINGS}"
            )
            .into());
        }
        (Some("positions"), _) => note_positions(vault, parsed.flags.get("folder"))?,
        (Some("read-lines"), _) => {
            let id = require_first(positionals, "note id or path")?;
            let from = parse_number(parsed.flags.get("from"), 0.0)?;
            let count = parse_number(parsed.flags.get("count"), 200.0)?;
            note_lines::read_lines(vault, id, from, count)?
        }
        (Some("grep"), _) => note_lines::grep(
            vault,
            require_first(positionals, "note id or path")?,
            second(),
        )?,
        _ => unreachable!("`opener` opens the writer for every write of the TOOLS"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `carriedTasks` (`note-tools.ts:338-370`): the app's `carried_task_ids` over the task store
/// of the device `device-id.pub` names, for the notes given by id and those under `--folder`.
fn carried_tasks(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    _vault: &VaultContext,
    domain: &HeadlessDomain,
) -> CliResult {
    let input = CarriedTasksInput {
        note_ids: Some(parsed.positionals.clone()),
        folder_paths: Some(
            parsed
                .flags
                .list("folder")
                .iter()
                .map(|folder| normalize_path(folder))
                .collect(),
        ),
    };
    if input.out_of_bounds() {
        return Err("Too many notes or folders for one carried-tasks call".into());
    }
    let tasks = TasksService::new(domain.open.vault.task_store_for(&domain.local_device));
    let carried = carried_task_ids(&domain.open, &tasks, input).map_err(notes_error)?;
    print(
        io,
        parsed.json,
        Some(&json!({ "taskIds": carried.task_ids })),
    );
    Ok(())
}

/// The note `id_or_path` names, or `requireNote`'s `Note not found` error.
pub fn existing(vault: &VaultContext, id_or_path: &str) -> Result<ListedNote, CliError> {
    find(&vault.vault, id_or_path)?.ok_or_else(|| CliError(format!("Note not found: {id_or_path}")))
}

/// The vault's search; its index file is kept as it is.
pub fn search(vault: &VaultContext) -> Result<Arc<Search>, CliError> {
    vault
        .vault
        .search_keeping_index()
        .map_err(|error| CliError(error.to_string()))
}

/// `aliases` (`note-tools.ts:200-238`): the note's other names as its file holds them, after
/// `--add`, `--remove`, or `--set` (`--clear` sets none) when one is given.
fn edit_aliases(
    parsed: &ParsedCli,
    vault: &VaultContext,
    writer: Option<&HeadlessWriter>,
) -> Result<Value, CliError> {
    let note = existing(
        vault,
        require_first(&parsed.positionals, "note id or path")?,
    )?;
    let raw = read_raw(&vault.root, &note.path)?;
    let parsed_note = parse_markdown_note(&raw).map_err(|error| CliError(error.to_string()))?;
    let before = match &parsed_note.frontmatter {
        YamlValue::Map(map) => normalize_aliases(&note.title, &aliases(map)),
        _ => Vec::new(),
    };
    let flags = &parsed.flags;
    let set = match flags.has("clear") {
        true => Some(&[][..]),
        false => Some(flags.list("set")).filter(|set| !set.is_empty()),
    };
    let (add, remove) = (flags.list("add"), flags.list("remove"));
    if set.is_some() && (!add.is_empty() || !remove.is_empty()) {
        return Err("Use --set on its own, or --add/--remove".into());
    }
    let (add, remove) = match set {
        Some(set) => (set, &before[..]),
        None => (add, remove),
    };
    if add.is_empty() && remove.is_empty() {
        return Ok(json!({ "aliases": before }));
    }
    if add
        .iter()
        .any(|name| js_trim(name).encode_utf16().count() > MAX_NOTE_ALIAS_LENGTH)
    {
        return Err(format!("Alias is longer than {MAX_NOTE_ALIAS_LENGTH} characters").into());
    }
    if add.len() > MAX_NOTE_ALIASES || remove.len() > MAX_NOTE_ALIASES {
        return Err(format!("A note holds at most {MAX_NOTE_ALIASES} aliases").into());
    }
    let writer = writer.expect("`opener` opens the writer for an alias edit");
    let input = NoteAliasEditInput {
        id: note.id,
        add: add.to_vec(),
        remove: remove.to_vec(),
    };
    let after = writer
        .notes
        .edit_aliases(&writer.open, &input)
        .map_err(notes_error)?;
    Ok(json!({ "aliases": after.aliases }))
}

/// `resolveTitles` (`note-tools.ts:240-255`): each title, in the order given, with the note or
/// day it names, or null.
fn resolve_titles(vault: &VaultContext, titles: &[String]) -> Result<Value, CliError> {
    let found = search(vault)?
        .resolve_link_titles(titles.to_vec())
        .map_err(|error| CliError(error.to_string()))?;
    let mut out = Map::new();
    for (title, target) in titles.iter().zip(found) {
        let value = target.map_or(
            Value::Null,
            |target| json!({ "id": target.id, "path": target.path.unwrap_or_default() }),
        );
        out.insert(title.clone(), value);
    }
    Ok(Value::Object(out))
}

/// `resolveWikiTarget` (`notes.ts:553-556`): what `Note`, `Note#Heading` or `Note#^block` names,
/// with the heading to scroll to.
fn resolve(vault: &VaultContext, target: &str) -> Result<Value, CliError> {
    let found = search(vault)?
        .resolve_link_target(target)
        .map_err(|error| CliError(error.to_string()))?;
    Ok(found.map_or(Value::Null, |(target, heading)| {
        json!({
            "id": target.id,
            "path": target.path.unwrap_or_default(),
            "title": target.title,
            "fileType": target.file_type,
            "heading": heading,
        })
    }))
}

/// `previewByTitle` (`notes.ts:520-532`): the hover card of the markdown note a whole title,
/// alias or path names.
fn preview(vault: &VaultContext, title: &str) -> Result<Value, CliError> {
    let target = search(vault)?
        .resolve_link_titles(vec![title.to_owned()])
        .map_err(|error| CliError(error.to_string()))?
        .pop()
        .flatten()
        .filter(|target| target.file_type == "markdown");
    let Some(note) = target
        .map(|target| find(&vault.vault, &target.id))
        .transpose()?
        .flatten()
    else {
        return Ok(Value::Null);
    };
    let full = record(&vault.root, &note)?;
    let tags: Vec<Value> = full["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|name| json!({ "name": name, "color": "#6b7280" }))
        .collect();
    Ok(json!({
        "id": full["id"],
        "title": full["title"],
        "emoji": full["emoji"],
        "snippet": full["snippet"],
        "tags": tags,
        "createdAt": full["createdAt"],
    }))
}

/// `applyTemplate` (`note-tools.ts:257-283`) through the app's apply, built-in templates
/// included: the note after it.
fn apply_template(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    id_or_path: &str,
    template_id: &str,
    mode: TemplateMode,
) -> Result<Value, CliError> {
    let note = existing(vault, id_or_path)?;
    let input = ApplyTemplateInput {
        note_id: note.id.clone(),
        template_id: template_id.to_owned(),
        mode,
        plain_checklists: false,
    };
    writer
        .notes
        .apply_template(&writer.open, input)
        .map_err(|error| match error {
            NotesError::TemplateNotFound(id) => CliError(format!("Template not found: {id}")),
            error => notes_error(error),
        })?;
    record(&vault.root, &existing(vault, &note.id)?)
}

/// `linkMention` (`note-tools.ts:320-336`) through the app's: the source's `ordinal`-th unlinked
/// mention of the target becomes a link to it. An ordinal that names no mention links nothing; a
/// source the app holds (an edit it has not taken yet) is refused with the reason.
fn link_mention(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    source: &str,
    target: &str,
    ordinal: f64,
) -> Result<Value, CliError> {
    let target = existing(vault, target)?;
    let source = existing(vault, source)?;
    if ordinal < 0.0 || ordinal.fract() != 0.0 {
        return Ok(json!({ "linked": false }));
    }
    let linked = writer
        .notes
        .link_mention_checked(&writer.open, &source.id, &target.id, ordinal as usize)
        .map_err(notes_error)?;
    Ok(json!({ "linked": linked }))
}

/// `folderArg`: vault-relative, `''` and `.` the vault root.
fn folder_arg(folder: &str) -> String {
    match normalize_path(folder) {
        root if root == "." => String::new(),
        folder => folder,
    }
}

/// `positions` (`note-tools.ts:392-402`): the sidebar slots by path, of one folder's items with
/// `--folder`.
fn note_positions(vault: &VaultContext, folder: Option<&str>) -> Result<Value, CliError> {
    let fail = |error: memry_core::api::errors::StorageError| CliError(error.to_string());
    let rows = match folder {
        Some(folder) => vault
            .vault
            .note_positions()
            .in_folder(&folder_arg(folder))
            .map_err(fail)?,
        None => vault.vault.note_positions().all().map_err(fail)?,
    };
    let positions: Map<String, Value> = rows
        .into_iter()
        .map(|row| (row.path, json!(row.position)))
        .collect();
    Ok(json!({ "positions": positions }))
}

/// `reorder` (`note-tools.ts:404-434`): the notes, each directly in `folder`, take slots 0, 1, ...
fn reorder(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    folder: &str,
    paths: &[String],
) -> Result<Value, CliError> {
    let folder = folder_arg(folder);
    let paths: Vec<String> = paths.iter().map(|path| normalize_path(path)).collect();
    for path in &paths {
        let known = vault
            .vault
            .note_files()
            .entry_by_path(path)
            .map_err(|error| CliError(error.to_string()))?;
        if known.is_none() {
            return Err(format!("Note not found: {path}").into());
        }
        if path.rsplit_once('/').map_or("", |(parent, _)| parent) != folder {
            return Err(format!("Note is not in folder \"{folder}\": {path}").into());
        }
    }
    positions::reorder(&writer.open, &folder, paths).map_err(notes_error)?;
    Ok(json!({ "success": true }))
}
