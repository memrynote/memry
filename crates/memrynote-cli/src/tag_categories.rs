//! `tags categories` (`runCategories`, `apps/cli/src/commands/tag-fields.ts:240-270`; the
//! service is `categories` of `apps/cli/src/app-core/tag-schema.ts`). `list` reads the vault;
//! the [`WRITES`] go through the app's tag hub on the headless writer
//! ([`crate::context::open_writer`]).

use memry_core::domain::tag_categories::TagCategory;
use memry_desktop::tags::Hub;
use memry_desktop::tags::view::{CategoryOrderInput, ReorderInput};
use serde_json::{Value, json};

use crate::context::{VaultContext, notes_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::tag_schema::require_arg;
use crate::{CliError, CliIo, CliResult};

/// The actions that write, so the vault opens through the headless writer for them.
pub const WRITES: [&str; 4] = ["create", "rename", "delete", "reorder"];

const NAME_REQUIRED: &str = "Category name is required";

pub fn run(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let (action, args) = match parsed.positionals.split_first() {
        Some((action, args)) => (action.as_str(), args),
        None => ("list", &[][..]),
    };
    let success = json!({ "success": true });
    let value = match action {
        "list" => Value::Array(live(vault)?.into_iter().map(category).collect()),
        "create" => {
            let name = named(require_arg(args, 0, "category name")?)?;
            let made = hub(vault)?.create_category(name).map_err(tags_error)?;
            json!({
                "id": made.id,
                "name": made.name,
                "sortOrder": made.sort_order,
                "tagCount": made.tag_count,
            })
        }
        "rename" => {
            let id = require_arg(args, 0, "category id")?;
            let name = named(require_arg(args, 1, "new name")?)?;
            require_live(vault, id)?;
            hub(vault)?.rename_category(id, name).map_err(tags_error)?;
            success
        }
        "delete" => {
            if !parsed.flags.has("yes") {
                return Err(
                    "Pass --yes to delete a category (its tags become uncategorized)".into(),
                );
            }
            let id = require_arg(args, 0, "category id")?;
            require_live(vault, id)?;
            hub(vault)?.delete_category(id).map_err(tags_error)?;
            success
        }
        "reorder" => {
            if args.is_empty() {
                return Err("At least one category id is required".into());
            }
            for id in args {
                require_live(vault, id)?;
            }
            let categories = (0_i64..)
                .zip(args)
                .map(|(sort_order, id)| CategoryOrderInput {
                    id: id.clone(),
                    sort_order,
                })
                .collect();
            let order = ReorderInput {
                tags: None,
                categories: Some(categories),
            };
            hub(vault)?.reorder(&order).map_err(tags_error)?;
            success
        }
        _ => {
            return Err(
                "Usage: memrynote tags categories list|create|rename|delete|reorder".into(),
            );
        }
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

fn hub(vault: &VaultContext) -> Result<Hub, CliError> {
    let writer = vault
        .writer
        .as_ref()
        .expect("a category write opens the vault through the headless writer");
    Hub::of_notes(&writer.open, &writer.notes).map_err(notes_error)
}

fn tags_error(error: memry_desktop::tags::TagsError) -> CliError {
    CliError(error.to_string())
}

/// A category name, trimmed, which must leave something.
fn named(name: &str) -> Result<&str, CliError> {
    match name.trim() {
        "" => Err(NAME_REQUIRED.into()),
        name => Ok(name),
    }
}

/// The live categories in the hub's order.
fn live(vault: &VaultContext) -> Result<Vec<TagCategory>, CliError> {
    vault
        .vault
        .tag_categories()
        .map_err(|error| CliError(error.to_string()))
}

/// `requireCategory`.
fn require_live(vault: &VaultContext, id: &str) -> Result<(), CliError> {
    if live(vault)?.iter().any(|category| category.id == id) {
        Ok(())
    } else {
        Err(CliError(format!("Tag category not found: {id}")))
    }
}

/// `TagCategoryRecord`.
fn category(category: TagCategory) -> Value {
    json!({
        "id": category.id,
        "name": category.name,
        "sortOrder": category.sort_order,
        "tagCount": category.tag_count,
    })
}
