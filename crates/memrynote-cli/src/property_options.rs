//! The option verbs of `properties` (`ensure`, `option-add|remove|rename|color`;
//! `createPropertyToolsService` of `apps/cli/src/app-core/property-tools.ts:117-250`), each one
//! edit of the app's [`PropertyDefinitions`] in its turn. They print the definition after it.

use memry_desktop::notes::property_definitions::{
    DefinitionInput, DefinitionType, EnsuredType, OptionInput, PropertyDefinitionView,
    StatusCategoryKey,
};
use serde_json::Value;

use crate::CliError;
use crate::parse::ParsedCli;
use crate::properties::{Command, definitions_error, row};

/// `DEFAULT_OPTION_COLOR`.
pub const DEFAULT_COLOR: &str = "stone";

/// `STATUS_CATEGORY_KEYS`, in its order.
const CATEGORIES: [&str; 3] = ["todo", "in_progress", "done"];

pub fn run(
    command: &Command<'_>,
    verb: &str,
    name: &str,
    parsed: &ParsedCli,
) -> Result<Value, CliError> {
    let positional = |index: usize| parsed.positionals.get(index).map_or("", String::as_str);
    let definitions = &command.definitions;
    match verb {
        "ensure" => return ensure(command, name, positional(1)),
        "option-add" => {
            let option = OptionInput {
                value: positional(1).trim().to_owned(),
                color: parsed
                    .flags
                    .get("color")
                    .unwrap_or(DEFAULT_COLOR)
                    .to_owned(),
                default: None,
            };
            return add_option(command, name, option, parsed.flags.get("category"));
        }
        "option-remove" => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to remove a property option".into());
            }
            with_options(command, name)?;
            definitions.remove_option(name, positional(1))
        }
        "option-rename" => {
            if positional(2).trim().is_empty() {
                return Err("New option value is required".into());
            }
            with_options(command, name)?;
            // The notes holding the old value follow it once the app runs the queued rename.
            definitions
                .rename_option(name, positional(1), positional(2))
                .map(drop)
        }
        "option-color" => {
            if positional(2).trim().is_empty() {
                return Err("Color is required".into());
            }
            with_options(command, name)?;
            definitions.set_option_color(name, positional(1), positional(2))
        }
        _ => unreachable!("properties::run routes only its verbs here"),
    }
    .map_err(definitions_error)?;
    command.row_of(name)
}

/// `requireDefinition`: the definition of `name`, which must have options.
fn with_options(command: &Command<'_>, name: &str) -> Result<PropertyDefinitionView, CliError> {
    let view = command
        .view(name)?
        .ok_or_else(|| CliError(format!("No property definition named \"{name}\"")))?;
    match view.type_name {
        DefinitionType::Select | DefinitionType::Multiselect | DefinitionType::Status => Ok(view),
        _ => Err(CliError(format!(
            "Property \"{name}\" is a {} property and has no options",
            type_text(view.type_name)
        ))),
    }
}

fn type_text(type_name: DefinitionType) -> String {
    match serde_json::to_value(type_name) {
        Ok(Value::String(text)) => text,
        _ => unreachable!("a definition type serializes as text"),
    }
}

/// `ensureDefinition`: a name that has the type already is left as it is; otherwise it takes
/// the type and keeps its colour.
fn ensure(command: &Command<'_>, name: &str, type_name: &str) -> Result<Value, CliError> {
    let existing = command.view(name)?;
    if let Some(view) = existing
        .as_ref()
        .filter(|view| type_text(view.type_name) == type_name)
    {
        return Ok(row(view));
    }
    let ensured = match type_name {
        "status" => Some(EnsuredType::Status),
        "select" => Some(EnsuredType::Select),
        "multiselect" => Some(EnsuredType::Multiselect),
        _ => None,
    };
    let definitions = &command.definitions;
    match ensured {
        Some(ensured) => definitions
            .ensure(name, ensured)
            .map_err(definitions_error)?,
        None => {
            let input = DefinitionInput {
                name: name.to_owned(),
                type_name: Some(crate::properties::definition_type(type_name)?),
                options: None,
                default_value: None,
                color: None,
            };
            definitions.create(input).map_err(definitions_error)?;
        }
    }
    command.row_of(name)
}

/// `addOption`: a status option under `category` (to-do by default) when one is named or the
/// property is a status; else an option of the select, which a name with no definition becomes.
fn add_option(
    command: &Command<'_>,
    name: &str,
    option: OptionInput,
    category: Option<&str>,
) -> Result<Value, CliError> {
    if option.value.is_empty() {
        return Err("Option value is required".into());
    }
    let existing = command.view(name)?;
    let definitions = &command.definitions;
    let status = existing
        .as_ref()
        .is_some_and(|view| view.type_name == DefinitionType::Status);
    if category.is_some() || status {
        if existing.is_some() && !status {
            return Err(CliError(format!(
                "Property \"{name}\" is not a status property"
            )));
        }
        let key = category.unwrap_or("todo");
        let key = match CATEGORIES.iter().position(|known| *known == key) {
            Some(0) => StatusCategoryKey::Todo,
            Some(1) => StatusCategoryKey::InProgress,
            Some(_) => StatusCategoryKey::Done,
            None => {
                return Err(CliError(format!(
                    "Unknown status category \"{key}\". Use {}",
                    CATEGORIES.join(", ")
                )));
            }
        };
        definitions
            .add_status_option(name, key, option)
            .map_err(definitions_error)?;
    } else {
        if existing.is_some() {
            with_options(command, name)?;
        }
        definitions
            .add_option(name, option)
            .map_err(definitions_error)?;
    }
    command.row_of(name)
}
