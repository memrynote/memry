//! `properties` (`runProperties`, `apps/cli/src/cli-commands-vault.ts:381-451`, and
//! `runPropertyTools`, `apps/cli/src/commands/note-tools.ts:211-290`; the services are
//! `apps/cli/src/app-core/properties.ts` and `property-tools.ts`).
//!
//! `get` reads the note's record ([`record`]). Every other verb opens the vault through the
//! headless writer: a note's values are written through [`notes_write::update`] (the TypeScript
//! `notes.update`), `set` as the whole map and `merge` and `rename` as a patch of the keys they
//! name, applied in the note's write turn; the definitions through the
//! app's own [`PropertyDefinitions`] under the device of `device-id.pub`, which keeps
//! `.memry/properties.md` and the synced records equal. The definition options are in
//! [`crate::property_options`].

use memry_desktop::notes::frontmatter::is_reserved_key;
use memry_desktop::notes::property_definitions::{
    DefinitionInput, DefinitionType, DefinitionsError, OptionInput, PropertyDefinitionView,
    PropertyDefinitions,
};
use memry_desktop::session::HeadlessWriter;
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, storage_error};
use crate::note_record::record;
use crate::notes::find;
use crate::notes_write::{self, Edit};
use crate::output::print;
use crate::parse::{Flags, ParsedCli};
use crate::property_options;
use crate::values::{js_number, parse_object_value, require_first};
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote [--vault <path>] properties get|set|rename|definitions|define|update-definition|delete-definition|ensure|option-add|option-remove|option-rename|option-color|merge|resolve-refs|calendar-names|calendar-visibility";

/// The verbs that open the vault through the headless writer: every one but `get`.
const WRITES: [&str; 15] = [
    "set",
    "rename",
    "definitions",
    "define",
    "update-definition",
    "delete-definition",
    "ensure",
    "option-add",
    "option-remove",
    "option-rename",
    "option-color",
    "merge",
    "resolve-refs",
    "calendar-names",
    "calendar-visibility",
];

/// `Object.values(PropertyTypes)`, in its order (`assertKnownPropertyType`).
const KNOWN_TYPES: [&str; 10] = [
    "text",
    "number",
    "checkbox",
    "date",
    "url",
    "status",
    "select",
    "multiselect",
    "relation",
    "project",
];

/// The [`WRITES`] run on the headless writer ([`write`]); `get`, and a verb `runProperties` does
/// not know, on a read open ([`read`]).
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if WRITES.contains(&parsed.subcommand.as_deref().unwrap_or_default()) {
        Opener::Writer(write)
    } else {
        Opener::Read(read)
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    if parsed.subcommand.as_deref() != Some("get") {
        return Err(USAGE.into());
    }
    let properties = properties_of(vault, entity(parsed)?)?;
    print(io, parsed.json, Some(&Value::Object(properties)));
    Ok(())
}

fn write(
    parsed: &ParsedCli,
    io: &mut dyn CliIo,
    vault: &VaultContext,
    writer: &HeadlessWriter,
) -> CliResult {
    let positional = |index: usize| parsed.positionals.get(index).map_or("", String::as_str);
    let definitions = writer
        .notes
        .property_definitions(&writer.open)
        .map_err(|error| CliError(error.to_string()))?;
    let command = Command {
        vault,
        writer,
        definitions,
    };
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "set" => {
            let id = entity(parsed)?;
            let wanted =
                parse_object_value(parsed.positionals.get(1).map(String::as_str), "properties")?;
            command.write_values(id, wanted)?
        }
        "rename" => command.rename(entity(parsed)?, positional(1), positional(2))?,
        "merge" => {
            let id = entity(parsed)?;
            command.merge(id, parse_json_object(positional(1), "values")?)?
        }
        "resolve-refs" => {
            if parsed.positionals.is_empty() {
                return Err("Missing relation URIs (memry://<kind>/<id>)".into());
            }
            let refs = writer.notes.resolve_refs(&writer.open, &parsed.positionals);
            serde_json::to_value(refs).expect("relation refs serialize")
        }
        verb => command.definition_verb(verb, parsed)?,
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// `requireFirst(positionals, 'entity id')`.
fn entity(parsed: &ParsedCli) -> Result<&str, CliError> {
    require_first(&parsed.positionals, "entity id")
}

/// The note's properties as `notes.get` reads them, or `Entity not found`.
fn properties_of(vault: &VaultContext, id: &str) -> Result<Map<String, Value>, CliError> {
    let row = find(&vault.vault, id)?.ok_or_else(|| CliError(format!("Entity not found: {id}")))?;
    Ok(note_properties(record(&vault.root, &row)?))
}

fn note_properties(mut note: Value) -> Map<String, Value> {
    match note["properties"].take() {
        Value::Object(properties) => properties,
        _ => Map::new(),
    }
}

/// `parseJsonObject` of `commands/note-tools.ts`: `JSON.parse`, which must give an object.
fn parse_json_object(value: &str, label: &str) -> Result<Map<String, Value>, CliError> {
    match serde_json::from_str(value) {
        Ok(Value::Object(map)) => Ok(map),
        _ => Err(format!("{label} must be a JSON object").into()),
    }
}

/// `parseJsonStringFlag`: `JSON.stringify(parseCliValue(value))`, as a value.
fn json_flag(flags: &Flags, key: &str) -> Option<Value> {
    if !flags.has(key) {
        return None;
    }
    let value = flags.get(key).unwrap_or_default();
    Some(match value {
        "true" => Value::Bool(true),
        "false" => Value::Bool(false),
        "null" => Value::Null,
        _ if !value.is_empty() && js_number(value).is_finite() => {
            serde_json::Number::from_f64(js_number(value)).map_or(Value::Null, Value::Number)
        }
        _ => serde_json::from_str(value).unwrap_or_else(|_| Value::String(value.to_owned())),
    })
}

/// A definition as the TypeScript printed its `property_definitions` row.
pub fn row(view: &PropertyDefinitionView) -> Value {
    json!({
        "name": view.name,
        "type": view.type_name,
        "options": view.options,
        "defaultValue": view.default_value,
        "color": view.color,
        "createdAt": view.created_at,
        "clock": null,
        "syncedAt": null,
    })
}

/// `assertKnownPropertyType`, then the types the app's definitions hold: `relation` is typed by
/// its values and `project` by the app, so neither takes a definition here.
pub fn definition_type(type_name: &str) -> Result<DefinitionType, CliError> {
    if !KNOWN_TYPES.contains(&type_name) {
        return Err(CliError(format!(
            "Unknown property type: {type_name}. Allowed types: {}",
            KNOWN_TYPES.join(", ")
        )));
    }
    serde_json::from_value(Value::String(type_name.to_owned())).map_err(|_| {
        CliError(format!(
            "A {type_name} property takes its type from its values; it has no definition to set."
        ))
    })
}

/// `--options`: a JSON list of options, each `{value, color}` or a bare value, which takes the
/// colour `stone` as the TypeScript read one (`parseSelectOptions`). A status or a date holds no
/// option list, so `--options` on one is refused rather than dropped.
fn options_flag(
    flags: &Flags,
    type_name: DefinitionType,
) -> Result<Option<Vec<OptionInput>>, CliError> {
    let Some(value) = json_flag(flags, "options") else {
        return Ok(None);
    };
    if matches!(type_name, DefinitionType::Status | DefinitionType::Date) {
        return Err("A status or date property takes no --options. Add a status option with `properties option-add <name> <value> --category <todo|in_progress|done>`.".into());
    }
    let invalid = || {
        CliError("--options must be a JSON list of options, each a value or {\"value\": ..., \"color\": ...}".into())
    };
    let Value::Array(items) = value else {
        return Err(invalid());
    };
    items
        .into_iter()
        .map(|item| match item {
            Value::String(value) => Ok(OptionInput {
                value,
                color: property_options::DEFAULT_COLOR.to_owned(),
                default: None,
            }),
            Value::Object(entry) => {
                let text = |key: &str| entry.get(key).and_then(Value::as_str).map(str::to_owned);
                Ok(OptionInput {
                    value: text("value").ok_or_else(invalid)?,
                    color: text("color")
                        .unwrap_or_else(|| property_options::DEFAULT_COLOR.to_owned()),
                    default: entry.get("default").and_then(Value::as_bool),
                })
            }
            _ => Err(invalid()),
        })
        .collect::<Result<_, _>>()
        .map(Some)
}

/// `--default`: the text the TypeScript stored (`JSON.stringify` of the value).
fn default_flag(flags: &Flags) -> Option<String> {
    json_flag(flags, "default").map(|value| crate::output::stringify(&value, None))
}

pub struct Command<'a> {
    vault: &'a VaultContext,
    writer: &'a HeadlessWriter,
    pub definitions: PropertyDefinitions,
}

impl Command<'_> {
    /// `notes.update({ id, properties })`: the note's user properties become `wanted`; the
    /// values the note holds after it.
    fn write_values(&self, id: &str, wanted: Map<String, Value>) -> Result<Value, CliError> {
        self.write(
            id,
            Edit {
                properties: Some(wanted),
                ..Edit::default()
            },
        )
    }

    /// Only the keys of `patch` change, in the note's write turn: a key the command was not
    /// asked to change keeps whatever the file holds then, so an app or sync edit of it that
    /// landed after this command read the note stays. The TypeScript wrote back every key it
    /// had read (`property-tools.ts:228-243`, `properties.ts:268-283`).
    fn write_patch(&self, id: &str, patch: Map<String, Value>) -> Result<Value, CliError> {
        self.write(
            id,
            Edit {
                patch: Some(patch),
                ..Edit::default()
            },
        )
    }

    fn write(&self, id: &str, edit: Edit<'_>) -> Result<Value, CliError> {
        let note = notes_write::update(self.vault, self.writer, id, edit)?;
        Ok(Value::Object(note_properties(note)))
    }

    /// `rename`: the note's property `from` takes the name `to`; it goes last, as the app's
    /// writes put a new key.
    fn rename(&self, id: &str, from: &str, to: &str) -> Result<Value, CliError> {
        let held = properties_of(self.vault, id)?;
        let Some(value) = held.get(from) else {
            return Err(format!("Property not found: {from}").into());
        };
        if held.contains_key(to) {
            return Err(format!("Property already exists: {to}").into());
        }
        if is_reserved_key(to, value) {
            return Err(format!("Cannot rename a property to reserved key: {to}").into());
        }
        let mut patch = Map::new();
        patch.insert(from.to_owned(), Value::Null);
        patch.insert(to.to_owned(), value.clone());
        self.write_patch(id, patch)
    }

    /// `merge`: the given keys set, a `null` one removed; the names it removed.
    fn merge(&self, id: &str, values: Map<String, Value>) -> Result<Value, CliError> {
        if find(&self.vault.vault, id)?.is_none() {
            return Err(format!("Entity not found: {id}").into());
        }
        let Value::Object(properties) = self.write_patch(id, values.clone())? else {
            unreachable!("write gives an object");
        };
        let removed: Vec<&String> = values
            .iter()
            .filter(|(name, value)| value.is_null() && !properties.contains_key(*name))
            .map(|(name, _)| name)
            .collect();
        Ok(json!({ "properties": properties, "removed": removed }))
    }

    fn definition_verb(&self, verb: &str, parsed: &ParsedCli) -> Result<Value, CliError> {
        let name = || require_first(&parsed.positionals, "property name");
        let positional = |index: usize| parsed.positionals.get(index).map_or("", String::as_str);
        let flags = &parsed.flags;
        Ok(match verb {
            "definitions" => self.list()?.iter().map(row).collect(),
            "define" => {
                let name = name()?;
                let type_name = definition_type(positional(1))?;
                let input = DefinitionInput {
                    name: name.to_owned(),
                    type_name: Some(type_name),
                    options: options_flag(flags, type_name)?,
                    default_value: default_flag(flags),
                    color: flags.get("color").map(str::to_owned),
                };
                let created = self.definitions.create(input).map_err(definitions_error)?;
                created.as_ref().map_or(Value::Null, row)
            }
            "update-definition" => {
                let name = name()?;
                let type_name = flags.get("type").map(definition_type);
                // A name with no definition prints `null` whatever the type.
                if type_name.as_ref().is_some_and(Result::is_err) && self.view(name)?.is_none() {
                    return Ok(Value::Null);
                }
                let type_name = type_name.transpose()?;
                let held = match type_name {
                    Some(type_name) => Some(type_name),
                    None => self.view(name)?.map(|view| view.type_name),
                };
                let options = match held {
                    Some(held) => options_flag(flags, held)?,
                    None => None,
                };
                let input = DefinitionInput {
                    name: name.to_owned(),
                    type_name,
                    options,
                    default_value: default_flag(flags),
                    color: flags.get("color").map(str::to_owned),
                };
                let updated = self.definitions.update(input).map_err(definitions_error)?;
                updated.as_ref().map_or(Value::Null, row)
            }
            "delete-definition" => {
                if !flags.has("yes") {
                    return Err("Pass --yes to delete a property definition".into());
                }
                self.definitions
                    .delete(name()?)
                    .map_err(definitions_error)?;
                json!({ "success": true })
            }
            "calendar-names" => {
                let mut names = self.definitions.calendar_names();
                names.sort();
                json!(names)
            }
            "calendar-visibility" => {
                let name = name()?;
                let show = match positional(1) {
                    "true" => true,
                    "false" => false,
                    _ => return Err("visibility must be true or false".into()),
                };
                self.definitions
                    .set_show_on_calendar(name, show)
                    .map_err(definitions_error)?;
                json!({ "success": true })
            }
            verb => property_options::run(self, verb, name()?, parsed)?,
        })
    }

    pub fn list(&self) -> Result<Vec<PropertyDefinitionView>, CliError> {
        self.definitions.list().map_err(definitions_error)
    }

    pub fn view(&self, name: &str) -> Result<Option<PropertyDefinitionView>, CliError> {
        Ok(self.list()?.into_iter().find(|view| view.name == name))
    }

    /// The definition of `name` after an edit, as its row.
    pub fn row_of(&self, name: &str) -> Result<Value, CliError> {
        Ok(self.view(name)?.as_ref().map_or(Value::Null, row))
    }
}

pub fn definitions_error(error: DefinitionsError) -> CliError {
    match error {
        DefinitionsError::Storage(error) => storage_error(error),
        error => CliError(error.to_string()),
    }
}
