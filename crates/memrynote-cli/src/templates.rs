//! `templates` (`runTemplates`, `apps/cli/src/cli-commands-library.ts:216-262`; the service is
//! `apps/cli/src/app-core/templates.ts`). The vault's own templates are core `template`
//! records: `list` and `get` read them, and the [`WRITES`] go through the app's owner,
//! `memry_desktop::templates::Templates`, on the domain open under the device `device-id.pub`
//! names. The built-ins live in the app's code and, as in the TypeScript CLI, are none of the
//! command line's: they are not listed, read, copied or changed here.

use std::time::{SystemTime, UNIX_EPOCH};

use memry_core::domain::template_admin::{self, is_built_in};
use memry_core::domain::template_store::{self, Template, TemplateWriteError};
use memry_core::markdown::frontmatter::{js_trim, number_to_string};
use memry_core::markdown::shared::task_block::strip_task_block_suffixes;
use memry_desktop::session::HeadlessDomain;
use memry_desktop::templates::{TemplateCreateInput, TemplateUpdateInput, Templates};
use serde_json::{Map, Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener};

/// The usage error of `runTemplates` (`cli-commands-library.ts:258-260`).
const USAGE: &str =
    "Usage: memrynote [--vault <path>] templates list|get|create|update|duplicate|delete";

/// The subcommands that write, which open the vault for the app's domain owners.
const WRITES: [&str; 4] = ["create", "update", "duplicate", "delete"];

const NAME_REQUIRED: &str = "Template name is required";

/// The [`WRITES`] run on the domain open ([`write`]), the rest on a read open ([`read`]).
pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if WRITES.contains(&parsed.subcommand.as_deref().unwrap_or_default()) {
        Opener::Domain(write)
    } else {
        Opener::Read(read)
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let value = match parsed.subcommand.as_deref() {
        Some("list") => Value::Array(list(vault)?),
        Some("get") => {
            let id = require_first(&parsed.positionals, "template id")?;
            custom(vault, id)?.map_or(Value::Null, record)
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
    domain: &HeadlessDomain,
) -> CliResult {
    let templates = Templates::new(
        domain.open.path.clone(),
        domain.open.vault.templates_for(&domain.local_device),
    );
    let flags = &parsed.flags;
    let now = now_ms();
    let written = match parsed.subcommand.as_deref() {
        Some("create") => {
            let name = named(require_first(&parsed.positionals, "template name")?)?;
            let input = TemplateCreateInput {
                name: name.to_owned(),
                description: flags.get("description").map(str::to_owned),
                icon: flags.get("icon").map(str::to_owned),
                tags: flags.list("tag").to_vec(),
                properties: Vec::new(),
                content: flags.get("content").unwrap_or_default().to_owned(),
            };
            templates.create(&input, now).map_err(write_error)?.id
        }
        Some("update") => {
            let id = require_first(&parsed.positionals, "template id")?;
            require_custom(vault, id)?;
            let input = TemplateUpdateInput {
                id: id.to_owned(),
                name: flags.get("name").map(str::to_owned),
                description: flags.get("description").map(str::to_owned),
                icon: flags
                    .has("icon")
                    .then(|| flags.get("icon").map(str::to_owned)),
                tags: flags.has("tag").then(|| flags.list("tag").to_vec()),
                properties: None,
                content: flags.get("content").map(str::to_owned),
            };
            templates.update(&input, now).map_err(write_error)?.id
        }
        Some("duplicate") => {
            let id = require_first(&parsed.positionals, "template id")?;
            require_custom(vault, id)?;
            let name = named(parsed.positionals.get(1).map_or("", String::as_str))?;
            templates.duplicate(id, name, now).map_err(write_error)?.id
        }
        Some("delete") => {
            if !flags.has("yes") {
                return Err("Pass --yes to delete a template".into());
            }
            let id = require_first(&parsed.positionals, "template id")?;
            let found = custom(vault, id)?.is_some();
            if found {
                templates.delete(id, now).map_err(storage_error)?;
            }
            print(io, parsed.json, Some(&json!({ "success": found })));
            return Ok(());
        }
        _ => unreachable!("templates::opener routes only the WRITES here"),
    };
    let printed = custom(vault, &written)?.map_or(Value::Null, record);
    print(io, parsed.json, Some(&printed));
    Ok(())
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |since| {
            i64::try_from(since.as_millis()).unwrap_or(i64::MAX)
        })
}

/// A name, trimmed, which must leave something (`create`'s check).
fn named(name: &str) -> Result<&str, CliError> {
    match js_trim(name) {
        "" => Err(NAME_REQUIRED.into()),
        name => Ok(name),
    }
}

fn write_error(error: TemplateWriteError) -> CliError {
    match error {
        TemplateWriteError::NameTaken { name } => CliError(format!(
            "A template named \"{name}\" already exists. Choose a different name."
        )),
        TemplateWriteError::Storage(error) => storage_error(error),
    }
}

/// The live template of the vault with that id; a built-in's id names none.
fn custom(vault: &VaultContext, id: &str) -> Result<Option<Template>, CliError> {
    if is_built_in(id) {
        return Ok(None);
    }
    vault
        .vault
        .db_handle()
        .read_blocking(|conn| template_store::get(conn, id))
        .map_err(storage_error)
}

pub(crate) fn require_custom(vault: &VaultContext, id: &str) -> CliResult {
    match custom(vault, id)? {
        Some(_) => Ok(()),
        None => Err(CliError(format!("Template not found: {id}"))),
    }
}

/// The vault's own templates in the app's order.
fn list(vault: &VaultContext) -> Result<Vec<Value>, CliError> {
    let templates = vault
        .vault
        .db_handle()
        .read_blocking(|conn| {
            let mut out = Vec::new();
            for summary in template_admin::list(conn)? {
                if summary.is_built_in {
                    continue;
                }
                out.extend(template_store::get(conn, &summary.id)?);
            }
            Ok(out)
        })
        .map_err(storage_error)?;
    Ok(templates.into_iter().map(record).collect())
}

/// `toRecord`: the template as the TypeScript CLI prints it, the body as the app reads it.
fn record(template: Template) -> Value {
    let mut out = Map::new();
    out.insert("id".into(), template.id.into());
    out.insert("name".into(), template.name.into());
    if let Some(description) = template.description {
        out.insert("description".into(), description.into());
    }
    out.insert("icon".into(), template.icon.into());
    out.insert("isBuiltIn".into(), false.into());
    let tags: Vec<&str> = template
        .tags
        .iter()
        .map(|tag| js_trim(tag))
        .filter(|tag| !tag.is_empty())
        .collect();
    out.insert("tags".into(), tags.into());
    out.insert("properties".into(), properties(&template.properties).into());
    out.insert(
        "content".into(),
        strip_task_block_suffixes(&template.content).into(),
    );
    out.insert("path".into(), "".into());
    out.insert("createdAt".into(), template.created_at.into());
    out.insert("modifiedAt".into(), template.modified_at.into());
    Value::Object(out)
}

/// `toProperties`: each object entry as `{name, type, value, options}`, the text ones through
/// `String()`, one without a name left out.
fn properties(stored: &[Value]) -> Vec<Value> {
    stored
        .iter()
        .filter_map(Value::as_object)
        .filter_map(|property| {
            let name = text_of(property.get("name"), "");
            if js_trim(&name).is_empty() {
                return None;
            }
            let mut out = Map::new();
            out.insert("name".into(), name.into());
            out.insert("type".into(), text_of(property.get("type"), "text").into());
            if let Some(value) = property.get("value") {
                out.insert("value".into(), value.clone());
            }
            if let Some(Value::Array(options)) = property.get("options") {
                let options: Vec<String> = options.iter().map(js_string).collect();
                out.insert("options".into(), options.into());
            }
            Some(Value::Object(out))
        })
        .collect()
}

/// `String(value ?? fallback)`.
fn text_of(value: Option<&Value>, fallback: &str) -> String {
    match value {
        None | Some(Value::Null) => fallback.to_owned(),
        Some(value) => js_string(value),
    }
}

/// JavaScript's `String(value)` of a JSON value.
fn js_string(value: &Value) -> String {
    match value {
        Value::Null => "null".into(),
        Value::Bool(flag) => flag.to_string(),
        Value::Number(number) => number.as_f64().map_or_else(String::new, number_to_string),
        Value::String(text) => text.clone(),
        Value::Array(items) => items
            .iter()
            .map(|item| match item {
                Value::Null => String::new(),
                item => js_string(item),
            })
            .collect::<Vec<_>>()
            .join(","),
        Value::Object(_) => "[object Object]".into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The expected values are the TypeScript `toProperties` run on the same input.
    #[test]
    fn properties_read_as_the_typescript_reads_them() {
        let stored = vec![
            json!({ "name": "Due", "type": "date", "value": null }),
            json!({ "name": 7, "options": [1, null, [2, 3]] }),
            json!({ "name": "  " }),
            json!("not an object"),
        ];
        assert_eq!(
            properties(&stored),
            vec![
                json!({ "name": "Due", "type": "date", "value": null }),
                json!({ "name": "7", "type": "text", "options": ["1", "null", "2,3"] }),
            ]
        );
    }

    /// Template reads need no device; writes open the domain owners.
    #[test]
    fn templates_read_or_open_the_domain() {
        for line in ["templates list", "templates frob"] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Read(_))),
                "{line}"
            );
        }
        for line in ["templates create", "templates delete"] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Domain(_))),
                "{line}"
            );
        }
    }

    #[test]
    fn name_taken_error_formats_the_cli_diagnostic() {
        assert_eq!(
            write_error(TemplateWriteError::NameTaken {
                name: "standup".to_owned(),
            }),
            CliError(
                "A template named \"standup\" already exists. Choose a different name.".to_owned()
            )
        );
    }
}
