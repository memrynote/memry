//! `tags schema` (`runSchema`, `apps/cli/src/commands/tag-fields.ts:98-210`; the service is
//! `createTagSchemaService` of `apps/cli/src/app-core/tag-schema.ts`). Every verb opens the vault
//! through the headless writer ([`crate::context::open_writer`]): the edits go through the app's
//! own schema commands ([`Schemas::edit`]), under the device of `device-id.pub`, and the reads
//! type the tags by the app's property definitions ([`Schemas::property_types`]).

use std::collections::{BTreeMap, HashMap};

use memry_core::domain::tag_schema::{self, PropertyInfo, ResolvedTag};
use memry_core::domain::tags::tag_key;
use memry_desktop::notes::property_definitions::DefinitionsError;
use memry_desktop::session::HeadlessWriter;
use memry_desktop::tags::schema::impact::{ImpactQuery, ImpactView};
use memry_desktop::tags::schema::view::{
    FieldOptionInput, FieldType, NewFieldSpec, RelationView, ResolvedTagView, TagSchemaCommand,
    TemplateChoice,
};
use memry_desktop::tags::schema::{SchemaError, Schemas};
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, storage_error};
use crate::note_record::record;
use crate::output::print;
use crate::parse::{Flags, ParsedCli};
use crate::values::js_number;
use crate::{CliError, CliIo, CliResult};

const NEEDS_DESKTOP: &str = " It needs the Memry desktop app.";

/// `NEW_FIELD_TYPES`, in its order.
const FIELD_TYPES: [&str; 9] = [
    "text",
    "number",
    "checkbox",
    "date",
    "url",
    "status",
    "select",
    "multiselect",
    "relation",
];

/// `DEFAULT_OPTION_COLOR`: the colour of each option a new select field is given.
const OPTION_COLOR: &str = "gray";

/// `MAX_NOTES`: how many notes the snapshot reads.
const MAX_NOTES: u32 = 10_000;

/// `SCHEMA_VERBS`; the first word of `tags schema` that is none of them names a tag to show.
const VERBS: [&str; 9] = [
    "show",
    "add-field",
    "remove-field",
    "rename-field",
    "move-field",
    "set-relation",
    "set-template",
    "set-extends",
    "add-preset",
];

pub fn run(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let schemas = Schemas::open(&writer.open, &writer.notes, "en").map_err(schema_error)?;
    let schema = Schema { vault, schemas };
    let (verb, args) = match parsed.positionals.split_first() {
        Some((verb, args)) => (verb.as_str(), args),
        None => ("", &[][..]),
    };
    let value = if VERBS.contains(&verb) {
        schema.run_verb(verb, args, &parsed.flags)?
    } else if verb.is_empty() {
        schema.snapshot()?
    } else {
        schema.schema_of(verb)?
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `requireArg`: the value at `index`, which must not be empty.
pub fn require_arg<'a>(
    values: &'a [String],
    index: usize,
    label: &str,
) -> Result<&'a str, CliError> {
    match values.get(index) {
        Some(value) if !value.is_empty() => Ok(value),
        _ => Err(format!("Missing {label}").into()),
    }
}

/// `parseIndex`: `Number(value)`, a whole number of at least 0.
fn parse_index(value: &str, label: &str) -> Result<u32, CliError> {
    let index = js_number(value);
    if index.fract() != 0.0 || index < 0.0 || !index.is_finite() {
        return Err(format!("{label} must be a whole number").into());
    }
    // Past the last field is the end of the list either way.
    Ok(index as u32)
}

/// A flag's value, unless the flag was given none (`true`).
fn flag_value<'a>(flags: &'a Flags, key: &str) -> Option<&'a str> {
    flags.get(key).filter(|value| *value != "true")
}

/// `relationFlags`, then `requireRelation`'s refusal of a blank target. An inverse label that is
/// blank once trimmed is none.
fn relation_flags(flags: &Flags) -> Result<RelationView, CliError> {
    let target = flag_value(flags, "target").ok_or("Pass --target <tag> for a relation field")?;
    if target.trim().is_empty() {
        return Err("Choose which tag this relation points to".into());
    }
    Ok(RelationView {
        target: Some(target.to_owned()),
        many: flags.has("many"),
        inverse: flag_value(flags, "inverse")
            .map(str::trim)
            .filter(|inverse| !inverse.is_empty())
            .map(str::to_owned),
    })
}

/// `buildFieldInput`.
fn field_spec(flags: &Flags, name: &str) -> Result<NewFieldSpec, CliError> {
    let allowed = || FIELD_TYPES.join("|");
    let type_name = flag_value(flags, "type")
        .ok_or_else(|| CliError(format!("Pass --type <{}>", allowed())))?;
    let parsed: FieldType =
        serde_json::from_value(Value::String(type_name.to_owned())).map_err(|_| {
            CliError(format!(
                "Unknown field type: {type_name}. Allowed: {}",
                FIELD_TYPES.join(", ")
            ))
        })?;
    let options = flag_value(flags, "options").map(|options| {
        options
            .split(',')
            .map(str::trim)
            .filter(|value| !value.is_empty())
            .map(|value| FieldOptionInput {
                value: value.to_owned(),
                color: OPTION_COLOR.to_owned(),
            })
            .collect()
    });
    // `ensureDefinition` gives only a select or multiselect its options.
    let options = options.filter(|_| matches!(parsed, FieldType::Select | FieldType::Multiselect));
    let relation = match parsed {
        FieldType::Relation => Some(relation_flags(flags)?),
        _ => None,
    };
    Ok(NewFieldSpec {
        name: name.to_owned(),
        type_name: parsed,
        options,
        relation,
    })
}

struct Schema<'a> {
    vault: &'a VaultContext,
    schemas: Schemas,
}

impl Schema<'_> {
    fn run_verb(&self, verb: &str, args: &[String], flags: &Flags) -> Result<Value, CliError> {
        let tag = || require_arg(args, 0, "tag name");
        let field = || require_arg(args, 1, "field name");
        let command = match verb {
            "show" => return self.schema_of(tag()?),
            "add-field" => {
                let tag = tag()?;
                let field = field_spec(flags, field()?)?;
                let index = flags
                    .get("index")
                    .map(|index| parse_index(index, "--index"))
                    .transpose()?;
                TagSchemaCommand::AddField {
                    tag: tag.to_owned(),
                    field,
                    index,
                }
            }
            "remove-field" => {
                let (tag, name) = (tag()?, field()?);
                if !flags.has("yes") {
                    let query = ImpactQuery::RemoveField {
                        tag: tag.to_owned(),
                        name: name.to_owned(),
                    };
                    let filled = match self.impact(query)? {
                        ImpactView::RemoveField { filled, .. } => filled,
                        _ => 0,
                    };
                    return Err(CliError(format!(
                        "Removing \"{name}\" from #{tag} leaves {filled} filled value(s) in place but hides them. Pass --yes to remove the field"
                    )));
                }
                TagSchemaCommand::RemoveField {
                    tag: tag.to_owned(),
                    name: name.to_owned(),
                }
            }
            "rename-field" => {
                return Err(CliError(format!(
                    "Renaming a field rewrites the property in every note and task, with progress and resume.{NEEDS_DESKTOP}"
                )));
            }
            "add-preset" => {
                return Err(CliError(format!(
                    "Presets create a localized tag and template.{NEEDS_DESKTOP}"
                )));
            }
            "move-field" => TagSchemaCommand::MoveField {
                tag: tag()?.to_owned(),
                name: field()?.to_owned(),
                to_index: parse_index(require_arg(args, 2, "index")?, "index")?,
            },
            "set-relation" => TagSchemaCommand::SetRelation {
                tag: tag()?.to_owned(),
                name: field()?.to_owned(),
                relation: relation_flags(flags)?,
            },
            "set-template" => {
                let template = require_arg(args, 1, "template id (or \"none\")")?;
                let tag = tag()?;
                let template = match template {
                    "none" => None,
                    id => {
                        if !self.schemas.has_template(id).map_err(schema_error)? {
                            return Err(CliError(format!("Template not found: {id}")));
                        }
                        Some(TemplateChoice {
                            id: id.to_owned(),
                            autofill: flags.has("autofill"),
                        })
                    }
                };
                TagSchemaCommand::SetTemplate {
                    tag: tag.to_owned(),
                    template,
                }
            }
            "set-extends" => {
                let tag = tag()?;
                let parent = match require_arg(args, 1, "parent tag (or \"none\")")? {
                    "none" => None,
                    parent => Some(parent.to_owned()),
                };
                if !flags.has("yes") {
                    let query = ImpactQuery::SetExtends {
                        tag: tag.to_owned(),
                        parent: parent.clone(),
                    };
                    if let ImpactView::SetExtends { lost, .. } = self.impact(query)?
                        && !lost.is_empty()
                    {
                        return Err(CliError(format!(
                            "This stops #{tag} inheriting: {}. Pass --yes to continue",
                            lost.join(", ")
                        )));
                    }
                }
                TagSchemaCommand::SetExtends {
                    tag: tag.to_owned(),
                    parent,
                }
            }
            _ => unreachable!("`run` passes only the schema verbs"),
        };
        let tag = match &command {
            TagSchemaCommand::AddField { tag, .. }
            | TagSchemaCommand::RemoveField { tag, .. }
            | TagSchemaCommand::MoveField { tag, .. }
            | TagSchemaCommand::SetRelation { tag, .. }
            | TagSchemaCommand::SetTemplate { tag, .. }
            | TagSchemaCommand::SetExtends { tag, .. } => tag_key(tag),
            _ => unreachable!("the command line runs only one tag's edits"),
        };
        let changed = self.schemas.edit(command).map_err(schema_error)?;
        let schema = self.resolved()?.remove(&tag).map_or(Value::Null, view);
        Ok(json!({ "tag": tag, "changed": changed, "schema": schema }))
    }

    fn impact(&self, query: ImpactQuery) -> Result<ImpactView, CliError> {
        self.schemas.preview_impact(query).map_err(schema_error)
    }

    /// The resolved tags, typed as the TypeScript CLI typed them: a field whose property has a
    /// definition of any type but status or date gets that definition's options, an empty list
    /// when it has none (`propertyTypes`, `apps/cli/src/app-core/tag-schema.ts:136-160`).
    fn resolved(&self) -> Result<BTreeMap<String, ResolvedTag>, CliError> {
        let types: HashMap<String, PropertyInfo> = self
            .schemas
            .property_types()
            .map_err(schema_error)?
            .into_iter()
            .map(|(name, mut info)| {
                if !matches!(info.type_name.as_str(), "status" | "date" | "project") {
                    info.options.get_or_insert_with(|| json!([]));
                }
                (name, info)
            })
            .collect();
        let definitions = self
            .vault
            .vault
            .tag_schema_definitions()
            .map_err(storage_error)?;
        Ok(tag_schema::resolve(&definitions, &|name| {
            types.get(name).cloned()
        }))
    }

    /// `schemaOf`.
    fn schema_of(&self, tag: &str) -> Result<Value, CliError> {
        self.resolved()?
            .remove(&tag_key(tag))
            .map(view)
            .ok_or_else(|| CliError(format!("Tag has no fields: {tag}")))
    }

    /// `snapshot`: every resolved tag, and each note's primary object tag, the notes newest
    /// first as `notes list` reads them.
    fn snapshot(&self) -> Result<Value, CliError> {
        let resolved = self.resolved()?;
        let query = memry_core::domain::note_list::NoteListQuery {
            limit: MAX_NOTES,
            ..Default::default()
        };
        let notes = self
            .vault
            .vault
            .note_files()
            .list_notes(query)
            .map_err(storage_error)?
            .notes;
        let mut objects = Map::new();
        for row in &notes {
            let note = record(&self.vault.root, row)?;
            let tags: Vec<String> = note["tags"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|tag| tag.as_str().map(str::to_owned))
                .collect();
            if let Some(primary) = tag_schema::primary_object_tag(&tags, &resolved) {
                objects.insert(row.id.clone(), Value::String(primary));
            }
        }
        let tags: Map<String, Value> = resolved
            .into_iter()
            .map(|(key, tag)| (key, view(tag)))
            .collect();
        Ok(json!({ "tags": tags, "objects": objects }))
    }
}

/// `ResolvedTag` as the app's renderer reads it.
fn view(tag: ResolvedTag) -> Value {
    serde_json::to_value(ResolvedTagView::from(&tag)).expect("a resolved tag serializes")
}

/// A schema command's error in the words the app gives it, mapping storage busy/corrupt errors
/// through [`storage_error`].
fn schema_error(error: SchemaError) -> CliError {
    match error {
        SchemaError::Storage(error)
        | SchemaError::Definitions(DefinitionsError::Storage(error)) => storage_error(error),
        error => CliError(error.to_string()),
    }
}
