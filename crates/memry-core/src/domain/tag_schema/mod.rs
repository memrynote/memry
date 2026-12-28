//! Tag schemas (§13.7.7.1) as desktop resolves and edits them: the `schema` key of a
//! `tag_definition` payload, read into one [`ResolvedTag`] per tag that has one ([`resolve`])
//! and changed by one [`SchemaEdit`] at a time ([`edit::apply`]).
//!
//! Twin of `resolveTagSchemas` and `applySchemaEdit` in `packages/app-core/src/tag-schema.ts`.
//! A field carries no type: the vault-wide property definition owns it, so the resolver takes
//! the definitions as a lookup ([`PropertyInfo`]). A schema this build cannot read (a newer
//! build wrote it) resolves read-only with no fields, and is never rewritten.
//!
//! [`crate::domain::tag_fields`] is the narrower read iOS draws a note's fields from.

pub mod edit;
pub mod rename;
mod resolve;

use std::collections::{BTreeMap, HashMap, HashSet};

use rusqlite::{Connection, Row, params};
use serde_json::{Map, Value};

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::tag_fields::readable;
use crate::domain::{tag_admin, tags};
use crate::sync::first_sync_store::{read_meta, write_meta};
use crate::sync::versioned;

pub use edit::{NewField, SchemaEdit, SchemaEditError, Stamped};
pub use resolve::{descendants_of, primary_object_tag, resolve};

/// The preset keys this build knows (`PRESET_KEYS`). A stored preset outside them round-trips
/// and resolves as none.
pub const PRESET_KEYS: [&str; 4] = ["person", "company", "meeting", "book"];

/// A stored `schema` value (`parseSchemaColumn`).
#[derive(Debug, Clone, PartialEq)]
pub enum StoredSchema {
    /// It parses as `TagSchemaWire`.
    Readable(Map<String, Value>),
    /// A newer build's shape: shown, never edited.
    Unreadable,
}

impl StoredSchema {
    /// `None` for an absent or `null` schema; a value that is not a readable object is
    /// [`StoredSchema::Unreadable`].
    pub fn parse(value: Option<&Value>) -> Option<Self> {
        match value? {
            Value::Null => None,
            Value::Object(map) if readable(map) => Some(Self::Readable(map.clone())),
            _ => Some(Self::Unreadable),
        }
    }

    pub fn readable(&self) -> Option<&Map<String, Value>> {
        match self {
            Self::Readable(map) => Some(map),
            Self::Unreadable => None,
        }
    }
}

/// One tag definition as the resolver reads it (`TagDefinitionInput`).
#[derive(Debug, Clone, PartialEq)]
pub struct DefinitionInput {
    /// The stored spelling.
    pub name: String,
    pub color: String,
    pub icon: Option<String>,
    pub schema: Option<StoredSchema>,
}

/// What a property definition gives the field of the same name (`PropertyTypeLookup`).
#[derive(Debug, Clone, PartialEq)]
pub struct PropertyInfo {
    pub type_name: String,
    /// A select's or multiselect's option list, as stored.
    pub options: Option<Value>,
    pub show_on_calendar: Option<bool>,
}

/// A relation field's config (`RelationConfig`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Relation {
    /// The tag key the picker is restricted to; `None` = any note.
    pub target: Option<String>,
    pub many: bool,
    /// The inverse list's label on the target; `None` = the source tag's name.
    pub inverse: Option<String>,
}

impl Relation {
    pub fn to_value(&self) -> Value {
        let text = |s: &Option<String>| s.clone().map_or(Value::Null, Value::String);
        serde_json::json!({
            "target": text(&self.target),
            "many": self.many,
            "inverse": text(&self.inverse),
        })
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedField {
    pub name: String,
    /// A property type other than `project`, or `relation`.
    pub type_name: String,
    pub options: Option<Value>,
    pub show_on_calendar: Option<bool>,
    pub relation: Option<Relation>,
    /// The tag key whose schema lists it.
    pub defined_by: String,
}

#[derive(Debug, Clone, PartialEq)]
pub struct InheritedFields {
    pub from: String,
    pub fields: Vec<ResolvedField>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedTemplate {
    pub id: String,
    pub autofill: bool,
    /// The ancestor whose schema names it; `None` for the tag's own.
    pub inherited_from: Option<String>,
}

/// One resolved tag (`ResolvedTag` of `@memry/contracts/tag-schema`).
#[derive(Debug, Clone, PartialEq)]
pub struct ResolvedTag {
    pub name: String,
    pub key: String,
    pub color: String,
    pub icon: Option<String>,
    pub editable: bool,
    pub own_fields: Vec<ResolvedField>,
    /// Nearest ancestor first; a name listed closer is dropped.
    pub inherited: Vec<InheritedFields>,
    /// Farthest ancestor first, own fields last.
    pub effective_fields: Vec<ResolvedField>,
    pub has_fields: bool,
    /// The parent as stored, as a key; may name a missing tag.
    pub extends: Option<String>,
    /// Nearest first, cut at the first repeat or missing definition.
    pub ancestors: Vec<String>,
    pub template: Option<ResolvedTemplate>,
    pub preset: Option<String>,
    pub own_preset: Option<String>,
}

struct RawDefinition {
    id: String,
    color: String,
    icon: Option<String>,
    created_at: Option<i64>,
    schema_rank: i64,
    schema: Option<StoredSchema>,
}

fn survives(a: &RawDefinition, b: &RawDefinition) -> bool {
    let created = |d: &RawDefinition| d.created_at.unwrap_or(i64::MAX);
    b.schema_rank
        .cmp(&a.schema_rank)
        .then_with(|| created(a).cmp(&created(b)))
        .then_with(|| a.id.encode_utf16().cmp(b.id.encode_utf16()))
        .is_lt()
}

fn read_raw_definition(row: &Row<'_>) -> rusqlite::Result<RawDefinition> {
    let id: String = row.get(0)?;
    let color: String = row.get(1)?;
    let icon: Option<String> = row.get(2)?;
    let created_at: Option<i64> = row.get(3)?;
    let payload_deleted: Option<i64> = row.get(4)?;
    let raw_schema: Option<String> = row.get(5)?;
    let (schema_rank, schema) = match raw_schema.as_deref() {
        None => (-1, None),
        Some(raw) => {
            let parsed = serde_json::from_str::<Value>(raw).ok();
            let rank = i64::try_from(versioned::version_of(
                parsed.as_ref().unwrap_or(&Value::Null),
            ))
            .unwrap_or(i64::MAX);
            let schema = if payload_deleted.is_none() {
                StoredSchema::parse(parsed.as_ref())
            } else {
                None
            };
            (rank, schema)
        }
    };
    Ok(RawDefinition {
        id,
        color,
        icon,
        created_at,
        schema_rank,
        schema,
    })
}

fn collect_survivors(rows: Vec<RawDefinition>) -> BTreeMap<String, DefinitionInput> {
    let mut winners: BTreeMap<String, RawDefinition> = BTreeMap::new();
    for row in rows {
        let key = tags::tag_key(&row.id);
        if winners.get(&key).is_none_or(|kept| survives(&row, kept)) {
            winners.insert(key, row);
        }
    }
    winners
        .into_iter()
        .map(|(key, row)| {
            (
                key,
                DefinitionInput {
                    name: row.id,
                    color: row.color,
                    icon: row.icon,
                    schema: row.schema,
                },
            )
        })
        .collect()
}

/// Every live definition by tag key, with its stored schema (`loadTagDefinitions`).
pub fn definitions(conn: &Connection) -> Result<BTreeMap<String, DefinitionInput>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT d.name, d.color, d.icon, d.created_at, s.deleted_at,
                    CASE WHEN json_valid(s.payload) AND json_type(s.payload, '$.schema') <> 'null'
                         THEN s.payload -> '$.schema' END
               FROM tag_definitions d
               LEFT JOIN sync_items s ON s.item_type = ?1 AND s.item_id = d.name
              WHERE d.deleted_at IS NULL",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([tag_admin::DEFINITION_TYPE], read_raw_definition)
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    Ok(collect_survivors(rows))
}

/// Stored definition names whose `tag_key` cannot be found via ASCII
/// `COLLATE NOCASE` equality alone: names with non-ASCII characters (Unicode
/// fold) or leading/trailing whitespace (trim). Grouped by `tag_key`.
fn non_plain_tag_names(conn: &Connection) -> Result<HashMap<String, Vec<String>>, StorageError> {
    let mut statement = conn
        .prepare_cached(
            "SELECT name FROM tag_definitions
              WHERE deleted_at IS NULL AND name GLOB '*[^!-~]*'",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(failed)?;
    let mut by_key: HashMap<String, Vec<String>> = HashMap::new();
    for row in rows {
        let name = row.map_err(failed)?;
        by_key.entry(tags::tag_key(&name)).or_default().push(name);
    }
    Ok(by_key)
}

/// Live definitions for `tag_names` and their transitive `extends` ancestors.
pub fn definitions_for<'a>(
    conn: &Connection,
    tag_names: impl IntoIterator<Item = &'a str>,
) -> Result<BTreeMap<String, DefinitionInput>, StorageError> {
    let mut visited: HashSet<String> = HashSet::new();
    let mut frontier: Vec<String> = Vec::new();
    for name in tag_names {
        let key = tags::tag_key(name);
        if !key.is_empty() && visited.insert(key.clone()) {
            frontier.push(key);
        }
    }
    if frontier.is_empty() {
        return Ok(BTreeMap::new());
    }
    // Plain printable-ASCII names match `tag_definitions.name` (PRIMARY KEY
    // COLLATE NOCASE) directly by B-tree seek; non-ASCII and whitespace-padded
    // names are collected once in pure SQLite C (`GLOB`) and added to each
    // hop's PK lookup list so `tag_fold` parity stays exact without running a
    // Rust UDF across every definition on every ancestor hop.
    let non_plain = non_plain_tag_names(conn)?;
    let mut out = BTreeMap::new();
    while !frontier.is_empty() {
        let requested: HashSet<&str> = frontier.iter().map(String::as_str).collect();
        let mut lookup: Vec<&str> = Vec::with_capacity(frontier.len());
        for key in &frontier {
            lookup.push(key.as_str());
            if let Some(extras) = non_plain.get(key) {
                lookup.extend(extras.iter().map(String::as_str));
            }
        }
        let lookup_json = serde_json::to_string(&lookup).map_err(|error| StorageError::Failed {
            what: format!("tag keys will not serialise: {error}"),
        })?;
        let mut statement = conn
            .prepare_cached(
                "SELECT d.name, d.color, d.icon, d.created_at, s.deleted_at,
                        CASE WHEN json_valid(s.payload) AND json_type(s.payload, '$.schema') <> 'null'
                             THEN s.payload -> '$.schema' END
                   FROM tag_definitions d
                   LEFT JOIN sync_items s ON s.item_type = ?1 AND s.item_id = d.name
                  WHERE d.deleted_at IS NULL
                    AND d.name IN (SELECT value FROM json_each(?2))",
            )
            .map_err(failed)?;
        let rows = statement
            .query_map(
                params![tag_admin::DEFINITION_TYPE, lookup_json],
                read_raw_definition,
            )
            .map_err(failed)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failed)?;
        let mut next_frontier = Vec::new();
        for (key, def) in collect_survivors(rows) {
            if !requested.contains(key.as_str()) {
                continue;
            }
            if let Some(parent) = def
                .schema
                .as_ref()
                .and_then(StoredSchema::readable)
                .and_then(|s| s.get("extends"))
                .and_then(Value::as_str)
                .map(tags::tag_key)
                .filter(|k| !k.is_empty())
                && visited.insert(parent.clone())
            {
                next_frontier.push(parent);
            }
            out.insert(key, def);
        }
        frontier = next_frontier;
    }
    Ok(out)
}

/// The resolved tags of the open vault, typed by `types`.
pub fn resolved(
    conn: &Connection,
    types: &dyn Fn(&str) -> Option<PropertyInfo>,
) -> Result<BTreeMap<String, ResolvedTag>, StorageError> {
    Ok(resolve(&definitions(conn)?, types))
}

/// The resolved tags for `tag_names` and their ancestors only, typed by `types`.
pub fn resolved_for<'a>(
    conn: &Connection,
    tag_names: impl IntoIterator<Item = &'a str>,
    types: &dyn Fn(&str) -> Option<PropertyInfo>,
) -> Result<BTreeMap<String, ResolvedTag>, StorageError> {
    let defs = definitions_for(conn, tag_names)?;
    if defs.is_empty() {
        return Ok(BTreeMap::new());
    }
    Ok(resolve(&defs, types))
}

/// The local `data.db` setting that hides the tag hub's ready-made tags
/// (`PRESET_OFFER_DISMISSED_SETTING`). Device-local: kept in `meta`, never synced.
const OFFER_DISMISSED: &str = "tagFields.presetOfferDismissed";

/// Whether this device dismissed the ready-made tags (`presetStripDismissed`).
pub fn preset_offer_dismissed(conn: &Connection) -> Result<bool, StorageError> {
    Ok(read_meta(conn, OFFER_DISMISSED)?.as_deref() == Some("1"))
}

/// `dismissPresetOffer`.
pub fn dismiss_preset_offer(conn: &Connection) -> Result<(), StorageError> {
    write_meta(conn, OFFER_DISMISSED, "1")
}

/// Why [`save`] wrote nothing.
#[derive(Debug, thiserror::Error)]
pub enum SaveError {
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error("the tag schema edit was refused: {0:?}")]
    Edit(SchemaEditError),
}

/// Applies `edit` to `tag`'s schema and writes it through the definition writer, which ticks
/// its clock and queues it for sync (`saveSchemaEdit`). A tag with no definition gets one under
/// its key, as desktop's `getOrCreateTag(key)` makes it. Nothing is written when the edit
/// changes nothing.
pub fn save(
    conn: &Connection,
    tag: &str,
    edit: &SchemaEdit,
    device_id: &str,
    now_ms: i64,
) -> Result<Stamped, SaveError> {
    let key = crate::domain::tags::tag_key(tag);
    let defs = definitions(conn)?;
    let current = match defs.get(&key).and_then(|def| def.schema.as_ref()) {
        Some(StoredSchema::Unreadable) => {
            return Err(SaveError::Edit(SchemaEditError::UnreadableSchema));
        }
        Some(StoredSchema::Readable(schema)) => Some(schema),
        None => None,
    };
    let stamped =
        edit::apply(current, edit, &key, &resolve(&defs, &|_| None)).map_err(SaveError::Edit)?;
    if stamped.changed {
        tag_admin::upsert_definition(
            conn,
            &key,
            None,
            vec![(
                "schema",
                crate::storage::repositories::Change::Set(Value::Object(stamped.next.clone())),
            )],
            device_id,
            now_ms,
        )?;
    }
    Ok(stamped)
}

#[cfg(test)]
#[path = "tests.rs"]
mod tests;

#[cfg(test)]
#[path = "save_tests.rs"]
mod save_tests;

#[cfg(test)]
#[path = "sync_tests.rs"]
mod sync_tests;
