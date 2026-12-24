//! The template's reminders, bookmarks, templates, saved filters, tag categories and
//! definitions, property definitions, folder icons and Home page, each as the record Electron's
//! handler pushes for the row, and its note versions as `note_snapshots` rows. Electron's
//! generator makes them in `apps/cli/src/sandbox/steps/{tags,organize,notes}.ts` and
//! `post/organize.ts`.
//!
//! The template's `settings` rows are not replayed: opening the sandbox never changes the
//! settings the user chose (Step 32 audit, Kaan's call).

use std::collections::HashMap;

use memry_core::domain::content_hash::content_hash;
use memry_core::domain::inbox::write::mint_id;
use memry_core::storage::import::{ImportNoteSnapshot, ImportRecord};
use serde_json::Value;

use super::{SeedCounts, rewrite, rewrite_ids, text, wire};
use crate::sandbox::{Manifest, Row, SandboxError};

/// A table replayed as records.
struct Kind {
    table: &'static str,
    item_type: &'static str,
    /// The column the record is keyed by: its id, or the name or path a tag, a property or a
    /// folder is known by (§13.6).
    key: &'static str,
    /// Columns the handler's payload leaves out.
    dropped: &'static [&'static str],
}

const KINDS: &[Kind] = &[
    // `toOutboundReminderPayload` (`packages/sync-client/src/reminder-outbound.ts:56-66`).
    Kind {
        table: "reminders",
        item_type: "reminder",
        key: "id",
        dropped: &["triggered_at"],
    },
    // The drizzle row: `bookmark-handler.ts`, `filter-handler.ts:96-105`,
    // `template-handler.ts:150-159`, `home-page-handler.ts:144-153`.
    Kind {
        table: "bookmarks",
        item_type: "bookmark",
        key: "id",
        dropped: &[],
    },
    Kind {
        table: "templates",
        item_type: "template",
        key: "id",
        dropped: &[],
    },
    Kind {
        table: "saved_filters",
        item_type: "filter",
        key: "id",
        dropped: &[],
    },
    Kind {
        table: "home_pages",
        item_type: "home_page",
        key: "id",
        dropped: &[],
    },
    // `tag-category-handler.ts:117-134`.
    Kind {
        table: "tag_categories",
        item_type: "tag_category",
        key: "id",
        dropped: &["id"],
    },
    // `tag-definition-handler.ts:201-228`.
    Kind {
        table: "tag_definitions",
        item_type: "tag_definition",
        key: "name",
        dropped: &[],
    },
    // `property-definition-handler.ts:134-156`.
    Kind {
        table: "property_definitions",
        item_type: "property_definition",
        key: "name",
        dropped: &[],
    },
    // `folder-config-handler.ts:176-192`.
    Kind {
        table: "folder_configs",
        item_type: "folder_config",
        key: "path",
        dropped: &["path"],
    },
];

/// Tables whose ids the generator minted at random, so the replay mints new ones. A note
/// reminder's id is its note's (`rem_note_<id>`, `noteReminderSyncId`) and a bookmark's its
/// item's (`bmk_<type>_<id>`, `bookmarkSyncId`): each follows the id it is made of. Tag
/// categories keep the generator's fixed ids (`tagcat_work`), as every Electron sandbox has them.
const MINTED: &[&str] = &[
    "reminders",
    "templates",
    "saved_filters",
    "home_pages",
    "note_snapshots",
];

/// Adds a new id for each row of [`MINTED`] to `ids`.
pub(super) fn mint_ids(manifest: &Manifest, ids: &mut HashMap<String, String>) {
    let tables = manifest.data.iter().chain(&manifest.index);
    for (_, rows) in tables.filter(|(table, _)| MINTED.contains(&table.as_str())) {
        for id in rows.iter().map(|row| text(row, "id")) {
            if !id.starts_with("rem_") {
                ids.insert(id.to_owned(), mint_id());
            }
        }
    }
}

/// The records and versions of `manifest` (already rebased), every template id replaced
/// through `ids`. Adds what it builds to `counts`.
pub(super) fn plan(
    manifest: &Manifest,
    ids: &HashMap<String, String>,
    counts: &mut SeedCounts,
) -> Result<(Vec<ImportRecord>, Vec<ImportNoteSnapshot>), SandboxError> {
    let table = |name: &str| manifest.data.get(name).map_or(&[][..], Vec::as_slice);
    let new_id = |old: &str| rewrite_ids(old, |id| ids.get(id).cloned()).into_owned();
    let mut records = Vec::new();
    for kind in KINDS {
        for row in table(kind.table) {
            let mut payload = wire(kind.table, row)?;
            for column in kind.dropped {
                payload.remove(&super::camel(column));
            }
            match kind.item_type {
                "reminder" if payload.get("status") == Some(&Value::from("triggered")) => {
                    payload.insert("status".into(), Value::from("pending"));
                }
                // `readTagViews` and `readSchemaColumn`: a missing value leaves the key out.
                "tag_definition" => {
                    payload.retain(|key, value| {
                        !(matches!(key.as_str(), "views" | "schema") && value.is_null())
                    });
                }
                _ => {}
            }
            let mut payload = Value::Object(payload);
            rewrite(&mut payload, ids);
            records.push(ImportRecord {
                item_type: kind.item_type,
                item_id: new_id(text(row, kind.key)),
                payload: payload.to_string(),
                synced_at: None,
            });
        }
    }

    let mut snapshots = Vec::new();
    for row in manifest.index.get("note_snapshots").into_iter().flatten() {
        let content = new_id(text(row, "content"));
        snapshots.push(ImportNoteSnapshot {
            id: new_id(text(row, "id")),
            note_id: new_id(text(row, "note_id")),
            // The core compares a version's hash with the next one's text.
            content_hash: content_hash(&content),
            content,
            title: text(row, "title").to_owned(),
            word_count: row
                .get("word_count")
                .and_then(Value::as_i64)
                .unwrap_or_default(),
            reason: text(row, "reason").to_owned(),
            created_at: text(row, "created_at").to_owned(),
        });
    }

    let set = |row: &Row, column: &str| row.get(column).is_some_and(|value| !value.is_null());
    counts.reminders = table("reminders").len();
    counts.bookmarks = table("bookmarks").len();
    counts.templates = table("templates").len();
    counts.saved_filters = table("saved_filters").len();
    counts.tags = table("tag_definitions").len();
    counts.tags_with_fields = table("tag_definitions")
        .iter()
        .filter(|row| set(row, "schema"))
        .count();
    counts.tasks_with_fields = table("tasks")
        .iter()
        .filter(|row| set(row, "fields"))
        .count();
    counts.versions = snapshots.len();
    Ok((records, snapshots))
}
