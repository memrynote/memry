//! `bookmarks` (`runBookmarks`, `apps/cli/src/cli-commands-library.ts:277-373`; the service is
//! `createBookmarksService` of `packages/app-core/src/bookmarks.ts`). The reads go to the core's
//! bookmark reads on a read open; the [`WRITES`] go through the app's bookmark writes
//! ([`BookmarkWrites`]) on the domain open, under the device of `device-id.pub`.

use memry_core::api::bookmarks::Bookmarks;
use memry_core::domain::bookmarks::{PageQuery, SortBy};
use memry_desktop::bookmarks::{BookmarkItemInput, BookmarkView, BookmarkWrites};
use memry_desktop::session::HeadlessDomain;
use serde_json::{Value, json};

use crate::context::{VaultContext, storage_error};
use crate::output::print;
use crate::parse::ParsedCli;
use crate::values::require_first;
use crate::{CliError, CliIo, CliResult, Opener};

const USAGE: &str = "Usage: memrynote [--vault <path>] bookmarks list|get|get-by-item|list-by-type|add|toggle|remove|delete|has|reorder|bulk-create|bulk-delete";

/// The subcommands that write, which open the vault through the domain open.
const WRITES: [&str; 7] = [
    "add",
    "toggle",
    "remove",
    "delete",
    "reorder",
    "bulk-create",
    "bulk-delete",
];

pub(crate) fn opener(parsed: &ParsedCli) -> Opener {
    if WRITES.contains(&parsed.subcommand.as_deref().unwrap_or_default()) {
        Opener::Domain(write)
    } else {
        Opener::Read(read)
    }
}

fn read(parsed: &ParsedCli, io: &mut dyn CliIo, vault: &VaultContext) -> CliResult {
    let reads = vault.vault.bookmarks();
    let args = &parsed.positionals;
    let value = match parsed.subcommand.as_deref() {
        // `list({ itemType })` filters only on a type that is not empty.
        Some("list") => list(
            &reads,
            parsed.flags.get("type").filter(|kind| !kind.is_empty()),
        )?,
        Some("get") => {
            let id = require_first(args, "bookmark id")?.to_owned();
            reads
                .get(id)
                .map_err(storage_error)?
                .map_or(Value::Null, |row| record(row.into()))
        }
        Some("get-by-item") => {
            let (item_type, item_id) = item(args)?;
            reads
                .get_by_item(item_type, item_id)
                .map_err(storage_error)?
                .map_or(Value::Null, |row| record(row.into()))
        }
        Some("list-by-type") => list(&reads, Some(require_first(args, "bookmark item type")?))?,
        Some("has") => {
            let (item_type, item_id) = item(args)?;
            let bookmarked = reads
                .is_bookmarked(item_type, item_id)
                .map_err(storage_error)?;
            json!({ "bookmarked": bookmarked })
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
    let reads = vault.vault.bookmarks();
    let writes = BookmarkWrites::new(vault.vault.notes_writer_for(&domain.local_device));
    let args = &parsed.positionals;
    let success = json!({ "success": true });
    let value = match parsed.subcommand.as_deref().unwrap_or_default() {
        "add" => {
            let (item_type, item_id) = item(args)?;
            record(add(&reads, &writes, &item_type, &item_id)?)
        }
        // The service's `toggle`: the bookmark of the item as named goes, else the item is
        // added as `add` adds it.
        "toggle" => {
            let (item_type, item_id) = item(args)?;
            match reads
                .get_by_item(item_type.clone(), item_id.clone())
                .map_err(storage_error)?
            {
                Some(existing) => {
                    writes.delete(existing.id).map_err(storage_error)?;
                    json!({ "bookmarked": false, "bookmark": null })
                }
                None => {
                    let added = add(&reads, &writes, &item_type, &item_id)?;
                    json!({ "bookmarked": true, "bookmark": record(added) })
                }
            }
        }
        "remove" => {
            let (item_type, item_id) = item(args)?;
            let ids = all(&reads, Some(&item_type))?
                .into_iter()
                .filter(|row| row.item_id == item_id)
                .map(|row| row.id)
                .collect();
            writes.bulk_delete(ids).map_err(storage_error)?;
            success
        }
        "delete" => {
            if !parsed.flags.has("yes") {
                return Err("Pass --yes to delete a bookmark".into());
            }
            let id = require_first(args, "bookmark id")?.to_owned();
            writes.delete(id).map_err(storage_error)?;
            success
        }
        "reorder" => {
            writes.reorder(args.clone()).map_err(storage_error)?;
            list(&reads, None)?
        }
        "bulk-create" => {
            let items = bulk_items(require_first(args, "bookmark items")?)?;
            writes.bulk_create(items.clone()).map_err(storage_error)?;
            let mut created = Vec::with_capacity(items.len());
            for item in items {
                created.push(record(require_item(&reads, item.item_type, item.item_id)?));
            }
            Value::Array(created)
        }
        "bulk-delete" => {
            writes.bulk_delete(args.clone()).map_err(storage_error)?;
            success
        }
        _ => unreachable!("bookmarks::opener routes only the WRITES here"),
    };
    print(io, parsed.json, Some(&value));
    Ok(())
}

/// The item type (required) and the item id (`''` when absent) of a command line.
fn item(args: &[String]) -> Result<(String, String), CliError> {
    let item_type = require_first(args, "bookmark item type")?.to_owned();
    Ok((item_type, args.get(1).cloned().unwrap_or_default()))
}

/// The service's `add` checks: both halves trimmed, neither empty.
fn trimmed(item_type: &str, item_id: &str) -> Result<BookmarkItemInput, CliError> {
    let (item_type, item_id) = (item_type.trim(), item_id.trim());
    if item_type.is_empty() {
        return Err("Bookmark item type is required".into());
    }
    if item_id.is_empty() {
        return Err("Bookmark item id is required".into());
    }
    Ok(BookmarkItemInput {
        item_type: item_type.to_owned(),
        item_id: item_id.to_owned(),
    })
}

/// The service's `add`: the new bookmark, or the one the item already has.
fn add(
    reads: &Bookmarks,
    writes: &BookmarkWrites,
    item_type: &str,
    item_id: &str,
) -> Result<BookmarkView, CliError> {
    let item = trimmed(item_type, item_id)?;
    match writes.create(item.clone()).map_err(storage_error)? {
        Some(created) => Ok(created),
        None => require_item(reads, item.item_type, item.item_id),
    }
}

fn require_item(
    reads: &Bookmarks,
    item_type: String,
    item_id: String,
) -> Result<BookmarkView, CliError> {
    reads
        .get_by_item(item_type, item_id)
        .map_err(storage_error)?
        .map(BookmarkView::from)
        .ok_or_else(|| "Bookmark not found after create".into())
}

/// `bulk-create`'s argument: `parseCliValue` of it must be an array of objects whose `itemType`
/// and `itemId` are strings. Every item is checked, then every item's `add` checks, before
/// anything is written.
fn bulk_items(text: &str) -> Result<Vec<BookmarkItemInput>, CliError> {
    // A text `parseCliValue` reads as a boolean, null, a number or a string never parses to an
    // array either.
    let Ok(Value::Array(items)) = serde_json::from_str::<Value>(text) else {
        return Err("Bookmark items must be a JSON array".into());
    };
    let mut named = Vec::with_capacity(items.len());
    for item in &items {
        let Value::Object(item) = item else {
            return Err("Bookmark bulk item must be a JSON object".into());
        };
        match (item.get("itemType"), item.get("itemId")) {
            (Some(Value::String(item_type)), Some(Value::String(item_id))) => {
                named.push((item_type, item_id));
            }
            _ => return Err("Bookmark bulk item requires itemType and itemId".into()),
        }
    }
    named
        .into_iter()
        .map(|(item_type, item_id)| trimmed(item_type, item_id))
        .collect()
}

/// Every live bookmark of `item_type` (of every type for `None`), by position.
fn all(reads: &Bookmarks, item_type: Option<&str>) -> Result<Vec<BookmarkView>, CliError> {
    let page = reads
        .page(PageQuery {
            item_type: item_type.map(str::to_owned),
            sort_by: SortBy::Position,
            descending: false,
            limit: u32::MAX,
            offset: 0,
        })
        .map_err(storage_error)?;
    Ok(page
        .bookmarks
        .into_iter()
        .map(|(row, _)| row.into())
        .collect())
}

fn list(reads: &Bookmarks, item_type: Option<&str>) -> Result<Value, CliError> {
    Ok(Value::Array(
        all(reads, item_type)?.into_iter().map(record).collect(),
    ))
}

/// `BookmarkRecord`.
fn record(row: BookmarkView) -> Value {
    json!({
        "id": row.id,
        "itemType": row.item_type,
        "itemId": row.item_id,
        "position": row.position,
        "createdAt": row.created_at,
    })
}

#[cfg(test)]
mod tests {
    /// Bookmark writes open the app's domain owners; reads need no device.
    #[test]
    fn bookmark_writes_open_the_domain_and_reads_open_to_read() {
        for line in ["bookmarks add note n1", "bookmarks bulk-delete a"] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Domain(_))),
                "{line}"
            );
        }
        for line in ["bookmarks list", "bookmarks has note n1"] {
            assert!(
                matches!(crate::opener_of(line), Some(crate::Opener::Read(_))),
                "{line}"
            );
        }
    }
}
