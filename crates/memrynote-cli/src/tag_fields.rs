//! The tag fields of `runTagFields` (`apps/cli/src/commands/tag-fields.ts:240-303`) that are
//! neither `schema` ([`crate::tag_schema`]) nor `categories` ([`crate::tag_categories`]):
//! `impact`, `objects`, `linked-here`, `set-icon`, `pin`, `unpin`, `reorder`, and the
//! `fill-status` and `fill-fields` that need the app. The service is `createTagSchemaService` of
//! `apps/cli/src/app-core/tag-schema.ts:345-622`; here the reads are the app's schema owner's
//! (`Schemas::preview_impact`, `search_objects`, `linked_here`) and the writes its tag hub's,
//! both on the headless writer ([`crate::context::open_writer`]).

use memry_core::api::errors::StorageError;
use memry_core::domain::tags::tag_key;
use memry_desktop::notes::property_definitions::DefinitionsError;
use memry_desktop::session::HeadlessWriter;
use memry_desktop::tags::schema::impact::ImpactQuery;
use memry_desktop::tags::schema::objects::{GetLinkedHereInput, SearchObjectsInput};
use memry_desktop::tags::schema::{SchemaError, Schemas};
use memry_desktop::tags::{Hub, TagsError};
use serde_json::{Value, json};

use crate::context::{VaultContext, notes_error, storage_error};
use crate::note_record::record;
use crate::notes::find;
use crate::output::print;
use crate::parse::ParsedCli;
use crate::tag_schema::require_arg;
use crate::values::{parse_number, require_first};
use crate::{CliError, CliIo, CliResult};

/// The subcommands of this module that open the vault through the headless writer: the hub's
/// writes, and the reads, which go through the app's schema owner that the writer holds.
pub const WRITER: [&str; 7] = [
    "impact",
    "objects",
    "linked-here",
    "set-icon",
    "pin",
    "unpin",
    "reorder",
];

/// `fill-status` and `fill-fields` (`tag-fields.ts:248-252`): they ask an AI model, which only
/// the app does.
pub const FILL: [&str; 2] = ["fill-status", "fill-fields"];

const FILL_NEEDS_APP: &str = "Filling fields asks an AI model and needs the AI settings and disclosure from the desktop app. It needs the Memry desktop app.";

const IMPACT_USAGE: &str = "Usage: memrynote tags impact remove-field|rename-field|delete-tag|set-extends|become-objects ...";

/// `setPinned`'s refusal of a note the app has not taken in yet. The TypeScript CLI meant its
/// search index; here the note's record, which the app writes when it first reads the file.
const NOT_TAKEN_IN: &str =
    "This note is not in the search index yet. Open it in the Memry desktop app, then try again";

/// `fill-status` and `fill-fields`.
pub fn fill() -> CliResult {
    Err(FILL_NEEDS_APP.into())
}

pub fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let positionals = &parsed.positionals;
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "impact" => impact(parsed, writer)?,
        "objects" => {
            let query = parsed.flags.get("query").filter(|query| *query != "true");
            let input = SearchObjectsInput {
                query: query.unwrap_or_default().to_owned(),
                tag: positionals.first().filter(|tag| !tag.is_empty()).cloned(),
                limit: Some(limit(parsed, 12.0, 50.0)?),
            };
            let found = schemas(writer)?
                .search_objects(&input)
                .map_err(schema_error)?;
            serde_json::to_value(&found).expect("a view serializes")
        }
        "linked-here" => {
            let note_id = require_first(positionals, "note id")?;
            let limit_per_group = Some(limit(parsed, 2.0, 500.0)?);
            // `notes.getLinks` fails on a note that is not there; an id or a path names it.
            let row = find(&vault.vault, note_id)?
                .ok_or_else(|| CliError(format!("Note not found: {note_id}")))?;
            let input = GetLinkedHereInput {
                note_id: row.id,
                limit_per_group,
            };
            let linked = schemas(writer)?.linked_here(&input).map_err(schema_error)?;
            serde_json::to_value(&linked.groups).expect("a view serializes")
        }
        "set-icon" => {
            let tag = require_first(positionals, "tag name")?;
            let icon = positionals.get(1).filter(|icon| !icon.is_empty());
            if icon.is_none() && !parsed.flags.has("clear") {
                return Err("Pass an icon (an emoji or \"icon:Name\") or --clear".into());
            }
            hub(writer)?
                .set_icon(tag, icon.map(String::as_str))
                .map_err(tags_error)?;
            json!({ "tag": tag_key(tag), "icon": icon })
        }
        subcommand @ ("pin" | "unpin") => {
            let tag = require_first(positionals, "tag name")?;
            let note_id = require_arg(positionals, 1, "note id")?;
            set_pinned(vault, writer, tag, note_id, subcommand == "pin")?;
            json!({ "success": true })
        }
        "reorder" => reorder(parsed, vault, writer)?,
        _ => unreachable!("tags routes only the WRITER subcommands here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `runImpact`.
fn impact(parsed: &ParsedCli, writer: &HeadlessWriter) -> Result<Value, CliError> {
    let (kind, args) = match parsed.positionals.split_first() {
        Some((kind, args)) => (kind.as_str(), args),
        None => ("", &[][..]),
    };
    let tag = || require_arg(args, 0, "tag name").map(str::to_owned);
    let query = match kind {
        "remove-field" => ImpactQuery::RemoveField {
            tag: tag()?,
            name: require_arg(args, 1, "field name")?.to_owned(),
        },
        "rename-field" => ImpactQuery::RenameField {
            name: require_arg(args, 0, "field name")?.to_owned(),
        },
        "delete-tag" => ImpactQuery::DeleteTag { tag: tag()? },
        "become-objects" => ImpactQuery::BecomeObjects { tag: tag()? },
        "set-extends" => {
            let parent = require_arg(args, 1, "parent tag (or \"none\")")?;
            ImpactQuery::SetExtends {
                tag: tag()?,
                parent: (parent != "none").then(|| parent.to_owned()),
            }
        }
        _ => return Err(IMPACT_USAGE.into()),
    };
    let impact = schemas(writer)?
        .preview_impact(query)
        .map_err(schema_error)?;
    Ok(serde_json::to_value(&impact).expect("a view serializes"))
}

/// `Math.min(Math.max(parseNumber(--limit, fallback), 1), max)`, which `slice` then truncates.
fn limit(parsed: &ParsedCli, fallback: f64, max: f64) -> Result<u32, CliError> {
    let limit = parse_number(parsed.flags.get("limit"), fallback)?;
    // Clamped to 1..=max, so the cast neither wraps nor saturates.
    Ok(limit.clamp(1.0, max).trunc() as u32)
}

/// `setPinned`: the note must exist and carry the tag in its file, then the app's hub pins it on
/// the note's record.
fn set_pinned(
    vault: &VaultContext,
    writer: &HeadlessWriter,
    tag: &str,
    note_id: &str,
    pinned: bool,
) -> Result<(), CliError> {
    let row = find(&vault.vault, note_id)?
        .ok_or_else(|| CliError(format!("Note not found: {note_id}")))?;
    let note = record(&vault.root, &row)?;
    let key = tag_key(tag);
    let carries = note["tags"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(Value::as_str)
        .any(|carried| tag_key(carried) == key);
    if !carries {
        return Err(CliError(format!(
            "Note {note_id} does not have the tag: {tag}"
        )));
    }
    match hub(writer)?.set_pinned(&row.id, tag, pinned) {
        Ok(_) => Ok(()),
        // No record yet, or a record that has not taken the file's tag: the app takes both in
        // when it next reads the file.
        Err(TagsError::Storage(StorageError::NotFound { .. } | StorageError::Invalid { .. })) => {
            Err(NOT_TAKEN_IN.into())
        }
        Err(error) => Err(tags_error(error)),
    }
}

/// `reorder`: the tags in the order given, in `--category` (`none` is uncategorised) or each in
/// its own.
fn reorder(
    parsed: &ParsedCli,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> Result<Value, CliError> {
    let tags = &parsed.positionals;
    if tags.is_empty() {
        return Err("At least one tag is required".into());
    }
    let category = parsed
        .flags
        .get("category")
        .map(|category| (category != "none").then_some(category));
    if let Some(Some(id)) = category {
        let live = vault.vault.tag_categories().map_err(storage_error)?;
        if !live.iter().any(|category| category.id == id) {
            return Err(CliError(format!("Tag category not found: {id}")));
        }
    }
    let placed = hub(writer)?.place(tags, category).map_err(tags_error)?;
    let assigned: Vec<Value> = (0..)
        .zip(tags.iter().zip(placed))
        .map(|(sort_order, (tag, category))| {
            json!({ "tag": tag_key(tag), "categoryId": category, "sortOrder": sort_order })
        })
        .collect();
    Ok(json!({ "success": true, "tags": assigned }))
}

fn schemas(writer: &HeadlessWriter) -> Result<Schemas, CliError> {
    Schemas::open(&writer.open, &writer.notes, "en").map_err(schema_error)
}

fn hub(writer: &HeadlessWriter) -> Result<Hub, CliError> {
    Hub::of_notes(&writer.open, &writer.notes).map_err(notes_error)
}

fn schema_error(error: SchemaError) -> CliError {
    match error {
        SchemaError::Storage(error)
        | SchemaError::Definitions(DefinitionsError::Storage(error)) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

fn tags_error(error: TagsError) -> CliError {
    match error {
        TagsError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    /// `tags fill-status` reads; the field, pin and order commands write through the note writer.
    #[test]
    fn tag_fields_read_or_write_through_the_writer() {
        assert!(matches!(
            crate::opener_of("tags fill-status"),
            Some(crate::Opener::Read(_))
        ));
        for line in [
            "tags impact delete-tag a",
            "tags objects",
            "tags pin a b",
            "tags reorder a",
        ] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Writer(_))),
                "{line}"
            );
        }
    }
}
