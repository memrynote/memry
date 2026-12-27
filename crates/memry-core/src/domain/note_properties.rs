//! `index.db`'s `note_properties`: each markdown note's property values as the index last read
//! them from its file, as Electron's `setNoteProperties` (`property-queries.ts`) keeps them: a
//! row per property, its `serializeValue` text and its type. The rows are derived. They are
//! written with the note's `note_stats` row ([`super::note_stats::write`]) and dropped with it,
//! so the two always name the same reading of the file.
//!
//! A row's type depends on the definitions as they were when the file was read. The index
//! records them ([`TYPED_WITH`]), and the desktop indexer reads again the notes holding a name
//! whose definition changed since (`retypeIndexedProperties`).
//!
//! `property_refs` holds the relations the rows name, written and dropped with them, as
//! Electron's `setPropertyRefs` keeps them: the notes relating to an item are a seek
//! (`link_reads::incoming`).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::path::Path;

use rusqlite::types::ValueRef;
use rusqlite::{Connection, OptionalExtension as _, params};
use serde_json::Value;

use crate::api::errors::StorageError;
use crate::domain::notes::failed;
use crate::domain::property_values::{IndexedProperty, parse_relation_uri, value_fits_type};

/// `index_meta` key: each defined property's type, by name, as the rows were typed with.
pub const TYPED_WITH: &str = "note_properties.typed_with";

/// One stored row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredProperty {
    pub name: String,
    pub text: Option<String>,
    pub type_name: String,
}

/// Each note's rows become its properties: one delete for them all, so a note with none costs
/// no statement of its own.
pub(crate) fn replace(
    index: &Connection,
    notes: &[(&str, &[IndexedProperty])],
) -> Result<(), StorageError> {
    let ids: Vec<&str> = notes.iter().map(|(note_id, _)| *note_id).collect();
    let ids = serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    index
        .execute(
            "DELETE FROM note_properties WHERE note_id IN (SELECT value FROM json_each(?1))",
            params![ids],
        )
        .map_err(failed)?;
    index
        .execute(
            "DELETE FROM property_refs WHERE source_id IN (SELECT value FROM json_each(?1))",
            params![ids],
        )
        .map_err(failed)?;
    let mut insert = index
        .prepare_cached(
            "INSERT INTO note_properties (note_id, name, value, type) VALUES (?1, ?2, ?3, ?4)",
        )
        .map_err(failed)?;
    let mut refer = index
        .prepare_cached(
            "INSERT OR IGNORE INTO property_refs (source_id, name, target_type, target_id) \
             VALUES (?1, ?2, ?3, ?4)",
        )
        .map_err(failed)?;
    for (note_id, properties) in notes {
        for property in *properties {
            insert
                .execute(params![
                    note_id,
                    property.name,
                    property.text,
                    property.type_name
                ])
                .map_err(failed)?;
            for (kind, id) in relations(property) {
                refer
                    .execute(params![note_id, property.name, kind, id])
                    .map_err(failed)?;
            }
        }
    }
    Ok(())
}

/// `parseRelationValue`: the kinds and ids of a non-empty list of relation URIs, none for any
/// other value. The list is the file's: a lone value the index reads as a one-item list
/// (`indexed_value`) was a scalar in the file. A text that only looks like a list is text for
/// a name with no definition; under a relation, project or multiselect definition a quoted
/// list-looking string reads as a list and is a ref (a parity gap with Electron, accepted).
fn relations(property: &IndexedProperty) -> Vec<(&str, &str)> {
    let listed = property
        .text
        .as_deref()
        .and_then(|text| serde_json::from_str::<Value>(text).ok())
        .is_some_and(|value| value.is_array());
    let Some(items) = listed
        .then_some(&property.value)
        .and_then(Value::as_array)
        .filter(|items| !items.is_empty())
    else {
        return Vec::new();
    };
    items
        .iter()
        .map(|item| item.as_str().and_then(parse_relation_uri))
        .collect::<Option<Vec<_>>>()
        .unwrap_or_default()
}

pub(crate) fn forget(index: &Connection, note_id: &str) -> Result<(), StorageError> {
    index
        .execute(
            "DELETE FROM note_properties WHERE note_id = ?1",
            params![note_id],
        )
        .map_err(failed)?;
    index
        .execute(
            "DELETE FROM property_refs WHERE source_id = ?1",
            params![note_id],
        )
        .map_err(failed)?;
    Ok(())
}

/// The note's rows, in the order they were written.
pub fn read(index: &Connection, note_id: &str) -> Result<Vec<StoredProperty>, StorageError> {
    let mut statement = index
        .prepare("SELECT name, value, type FROM note_properties WHERE note_id = ?1 ORDER BY rowid")
        .map_err(failed)?;
    statement
        .query_map(params![note_id], |row| {
            Ok(StoredProperty {
                name: row.get(0)?,
                text: row.get(1)?,
                type_name: row.get(2)?,
            })
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)
}

/// The notes with a row of any of `names`.
pub fn holding(index: &Connection, names: &[String]) -> Result<Vec<String>, StorageError> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    // `idx_np_name_note_type (name, note_id, type)` covers `(name, note_id)` in
    // `note_id` order, and `PRIMARY KEY (note_id, name)` guarantees uniqueness
    // per `name`.
    let mut statement = index
        .prepare_cached("SELECT note_id FROM note_properties WHERE name = ?1")
        .map_err(failed)?;
    let mut notes = Vec::new();
    for name in names {
        let held = statement
            .query_map(params![name], |row| row.get::<_, String>(0))
            .map_err(failed)?
            .collect::<Result<Vec<_>, _>>()
            .map_err(failed)?;
        notes.extend(held);
    }
    if names.len() > 1 {
        notes.sort();
        notes.dedup();
    }
    Ok(notes)
}

/// How many notes hold a property, and how many of those hold a value its type cannot show
/// ([`value_fits_type`]; `PropertyUsage` of `properties-api.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PropertyUse {
    pub name: String,
    pub note_count: u32,
    pub mismatch_count: u32,
}

/// Every property name the rows hold, by name, with its use (`listPropertyUsage`).
pub fn usage(index: &Connection) -> Result<Vec<PropertyUse>, StorageError> {
    let mut count_stmt = index
        .prepare_cached("SELECT name, COUNT(*) FROM note_properties GROUP BY name")
        .map_err(failed)?;
    let mut usage: Vec<PropertyUse> = count_stmt
        .query_map([], |row| {
            let count: i64 = row.get(1)?;
            Ok(PropertyUse {
                name: row.get(0)?,
                note_count: u32::try_from(count).unwrap_or(u32::MAX),
                mismatch_count: 0,
            })
        })
        .map_err(failed)?
        .collect::<Result<Vec<_>, _>>()
        .map_err(failed)?;
    if usage.is_empty() {
        return Ok(usage);
    }
    // Matches `idx_np_val_type_check` exactly: only these four types can fail
    // `value_fits_type`, and NULL, empty strings, and canonical checkboxes always fit.
    let mut check_stmt = index
        .prepare_cached(
            "SELECT name, type, value FROM note_properties \
             WHERE type IN ('number', 'checkbox', 'date', 'url') \
               AND value IS NOT NULL \
               AND value <> '' \
               AND NOT (type = 'checkbox' AND value IN ('true', 'false'))",
        )
        .map_err(failed)?;
    let mut rows = check_stmt.query([]).map_err(failed)?;
    let mut cur_idx: Option<usize> = None;
    while let Some(row) = rows.next().map_err(failed)? {
        let type_name = text_ref(row.get_ref(1).map_err(failed)?)?;
        let text = text_ref(row.get_ref(2).map_err(failed)?)?;
        if value_fits_type(type_name, text) {
            continue;
        }
        let name = text_ref(row.get_ref(0).map_err(failed)?)?;
        let idx = match cur_idx {
            Some(i) if usage[i].name == name => Some(i),
            _ => usage.binary_search_by(|u| u.name.as_str().cmp(name)).ok(),
        };
        if let Some(i) = idx {
            cur_idx = Some(i);
            usage[i].mismatch_count += 1;
        }
    }
    Ok(usage)
}

/// Each `(note id, value)` the index holds for `name`, a null value left out, by note id
/// (Readwise's `rebuildLinks`, which reads `readwise_url` this way).
pub fn values_named(index: &Connection, name: &str) -> Result<Vec<(String, String)>, StorageError> {
    let mut statement = index
        .prepare_cached(
            "SELECT note_id, value FROM note_properties \
             WHERE name = ?1 AND value IS NOT NULL ORDER BY note_id",
        )
        .map_err(failed)?;
    let rows = statement
        .query_map(params![name], |row| Ok((row.get(0)?, row.get(1)?)))
        .map_err(failed)?;
    rows.collect::<Result<_, _>>().map_err(failed)
}

/// A note holding a property (`PropertyNoteUsage` of `properties-api.ts`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NoteWithProperty {
    pub id: String,
    pub title: String,
    pub path: String,
    pub emoji: Option<String>,
    pub icon_color: Option<String>,
    /// Its value is one the property's type cannot show.
    pub mismatch: bool,
}

/// Each note holding `name` that has a file (`listNotesWithProperty`), in one statement on each
/// database however many notes hold it. A note with no live row (a journal day) is titled by
/// its file's name, as Electron's index titles a day.
pub fn named(
    data: &Connection,
    index: &Connection,
    name: &str,
) -> Result<Vec<NoteWithProperty>, StorageError> {
    let mut statement = index
        .prepare_cached("SELECT note_id, type, value FROM note_properties WHERE name = ?1")
        .map_err(failed)?;
    let mut raw_rows = statement.query(params![name]).map_err(failed)?;
    let mut rows = Vec::new();
    while let Some(row) = raw_rows.next().map_err(failed)? {
        let id: String = row.get(0).map_err(failed)?;
        let type_name = text_ref(row.get_ref(1).map_err(failed)?)?;
        let text = match row.get_ref(2).map_err(failed)? {
            ValueRef::Null => None,
            other => Some(text_ref(other)?),
        };
        rows.push((id, !fits(type_name, text)));
    }
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let ids: Vec<&str> = rows.iter().map(|(id, _)| id.as_str()).collect();
    let ids = serde_json::to_string(&ids).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    let mut statement = data
        .prepare_cached(
            "SELECT f.note_id, f.path, n.title, n.emoji, ic.icon_color FROM note_files f \
             LEFT JOIN notes n ON n.id = f.note_id AND n.deleted_at IS NULL \
             LEFT JOIN item_icon_colors ic ON ic.item_type = 'note' AND ic.item_id = n.id \
             WHERE f.note_id IN (SELECT value FROM json_each(?1))",
        )
        .map_err(failed)?;
    type FileMeta = (String, Option<String>, Option<String>, Option<String>);
    let mut files: HashMap<String, FileMeta> = statement
        .query_map(params![ids], |row| {
            Ok((
                row.get(0)?,
                (row.get(1)?, row.get(2)?, row.get(3)?, row.get(4)?),
            ))
        })
        .map_err(failed)?
        .collect::<Result<_, _>>()
        .map_err(failed)?;
    Ok(rows
        .into_iter()
        .filter_map(|(id, mismatch)| {
            let (path, title, emoji, icon_color) = files.remove(&id)?;
            let title = title.unwrap_or_else(|| {
                Path::new(&path)
                    .file_stem()
                    .map_or_else(String::new, |stem| stem.to_string_lossy().into_owned())
            });
            Some(NoteWithProperty {
                id,
                title,
                path,
                emoji,
                icon_color,
                mismatch,
            })
        })
        .collect())
}

/// The names of `types` (name to type) a row holds a value of that the type cannot show
/// (Electron's `settleLearnedTypes` check).
pub fn unfit(
    index: &Connection,
    types: &BTreeMap<String, String>,
) -> Result<BTreeSet<String>, StorageError> {
    let mut unfit = BTreeSet::new();
    let mut statement = index
        .prepare_cached(
            "SELECT value FROM note_properties \
             WHERE name = ?1 AND value IS NOT NULL AND value <> ''",
        )
        .map_err(failed)?;
    for (name, type_name) in types {
        if !matches!(type_name.as_str(), "number" | "checkbox" | "date" | "url") {
            continue;
        }
        let mut rows = statement.query(params![name]).map_err(failed)?;
        while let Some(row) = rows.next().map_err(failed)? {
            let text = text_ref(row.get_ref(0).map_err(failed)?)?;
            if !value_fits_type(type_name, text) {
                unfit.insert(name.clone());
                break;
            }
        }
    }
    Ok(unfit)
}

fn text_ref(value: ValueRef<'_>) -> Result<&str, StorageError> {
    value.as_str().map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })
}

/// A missing value fits every type.
fn fits(type_name: &str, text: Option<&str>) -> bool {
    text.is_none_or(|text| value_fits_type(type_name, text))
}

/// The definitions' types the rows were typed with; `None` when the index has not recorded
/// them (an index from before the rows were filled) or the record does not read, so every
/// note is read again.
pub fn typed_with(index: &Connection) -> Result<Option<BTreeMap<String, String>>, StorageError> {
    let text: Option<String> = index
        .query_row(
            "SELECT value FROM index_meta WHERE key = ?1",
            [TYPED_WITH],
            |row| row.get(0),
        )
        .optional()
        .map_err(failed)?;
    Ok(text.and_then(|text| match serde_json::from_str(&text) {
        Ok(types) => Some(types),
        Err(error) => {
            eprintln!(
                "memry-core: the `{TYPED_WITH}` row does not read ({error}); reading every note"
            );
            None
        }
    }))
}

pub fn set_typed_with(
    index: &Connection,
    types: &BTreeMap<String, String>,
) -> Result<(), StorageError> {
    let text = serde_json::to_string(types).map_err(|error| StorageError::Failed {
        what: error.to_string(),
    })?;
    index
        .execute(
            "INSERT INTO index_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![TYPED_WITH, text],
        )
        .map_err(failed)?;
    Ok(())
}

/// The names whose type differs between `before` and `now`, one missing from either included.
pub fn retyped(before: &BTreeMap<String, String>, now: &BTreeMap<String, String>) -> Vec<String> {
    let mut names: Vec<String> = before
        .iter()
        .filter(|(name, type_name)| now.get(*name) != Some(type_name))
        .map(|(name, _)| name.clone())
        .chain(
            now.keys()
                .filter(|name| !before.contains_key(*name))
                .cloned(),
        )
        .collect();
    names.sort();
    names
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::property_values::indexed_value;
    use crate::storage::migrations::{self, INDEX_MIGRATIONS};

    /// `(note, name, text, type)` rows, the cases the backfill and `replace` must agree on.
    const ROWS: &[(&str, &str, Option<&str>, &str)] = &[
        (
            "a",
            "related",
            Some(r#"["memry://note/n1","memry://journal/2026-05-08"]"#),
            "relation",
        ),
        ("b", "related", Some("memry://note/n2"), "relation"),
        ("c", "said", Some(r#"["memry://note/n3"]"#), "text"),
        (
            "d",
            "related",
            Some(r#"["memry://note/n1","plain"]"#),
            "relation",
        ),
        ("e", "project", Some(r#"["memry://note/n4"]"#), "project"),
        ("f", "related", None, "relation"),
        ("f", "junk", Some("[not json"), "relation"),
        (
            "g",
            "related",
            Some(r#"["memry://note/n1\u0000"]"#),
            "relation",
        ),
        (
            "g",
            "project",
            Some(r#"["memry://note/n1\u0000"]"#),
            "project",
        ),
        (
            "g",
            "tags",
            Some(r#"["memry://note/n1\u0000"]"#),
            "multiselect",
        ),
    ];

    fn refs(index: &Connection) -> Vec<(String, String, String, String)> {
        let mut statement = index
            .prepare(
                "SELECT source_id, name, target_type, target_id FROM property_refs \
                 ORDER BY source_id, name, target_type, target_id",
            )
            .expect("read");
        statement
            .query_map([], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .expect("rows")
            .collect::<Result<_, _>>()
            .expect("rows")
    }

    fn property(name: &str, text: Option<&str>, type_name: &str) -> IndexedProperty {
        IndexedProperty {
            name: name.to_owned(),
            type_name: type_name.to_owned(),
            text: text.map(str::to_owned),
            value: text.map_or(Value::Null, |text| {
                indexed_value(text.to_owned(), type_name)
            }),
        }
    }

    #[test]
    fn a_lone_relation_uri_names_no_relation() -> Result<(), StorageError> {
        let mut index = Connection::open_in_memory().expect("index.db");
        migrations::run(&mut index, INDEX_MIGRATIONS)?;
        let lone = [property("related", Some("memry://note/n2"), "relation")];
        replace(&index, &[("b", &lone)])?;
        assert!(refs(&index).is_empty());
        Ok(())
    }

    #[test]
    fn the_backfill_writes_the_refs_replace_writes() -> Result<(), StorageError> {
        let mut migrated = Connection::open_in_memory().expect("index.db");
        let before = INDEX_MIGRATIONS
            .iter()
            .position(|migration| migration.name == "property_refs")
            .expect("the migration");
        migrations::run(&mut migrated, &INDEX_MIGRATIONS[..before])?;
        for (note, name, text, type_name) in ROWS {
            migrated
                .execute(
                    "INSERT INTO note_properties (note_id, name, value, type) VALUES (?1, ?2, ?3, ?4)",
                    params![note, name, text, type_name],
                )
                .expect("row");
        }
        migrations::run(&mut migrated, INDEX_MIGRATIONS)?;

        let mut replaced = Connection::open_in_memory().expect("index.db");
        migrations::run(&mut replaced, INDEX_MIGRATIONS)?;
        for (note, name, text, type_name) in ROWS {
            let one = [property(name, *text, type_name)];
            let kept: Vec<IndexedProperty> = ROWS
                .iter()
                .filter(|(other, other_name, _, _)| other == note && other_name != name)
                .map(|(_, other_name, text, type_name)| property(other_name, *text, type_name))
                .chain(one)
                .collect();
            replace(&replaced, &[(note, &kept)])?;
        }
        let own = |a: &str, b: &str, c: &str, d: &str| (a.into(), b.into(), c.into(), d.into());
        let expected = vec![
            own("a", "related", "journal", "2026-05-08"),
            own("a", "related", "note", "n1"),
            own("e", "project", "note", "n4"),
        ];
        assert_eq!(refs(&migrated), expected, "the backfill");
        assert_eq!(refs(&replaced), expected, "replace");
        Ok(())
    }

    fn types(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs
            .iter()
            .map(|(name, type_name)| ((*name).to_owned(), (*type_name).to_owned()))
            .collect()
    }

    #[test]
    fn a_name_defined_undefined_or_retyped_counts_as_retyped() {
        let before = types(&[("kept", "text"), ("gone", "date"), ("moved", "number")]);
        let now = types(&[("kept", "text"), ("moved", "text"), ("new", "select")]);
        assert_eq!(retyped(&before, &now), ["gone", "moved", "new"]);
        assert!(retyped(&now, &now).is_empty());
    }

    #[test]
    fn an_unreadable_record_of_the_types_reads_as_none() -> Result<(), StorageError> {
        let index = Connection::open_in_memory().map_err(failed)?;
        index
            .execute_batch("CREATE TABLE index_meta (key TEXT PRIMARY KEY, value TEXT)")
            .map_err(failed)?;
        assert_eq!(typed_with(&index)?, None);
        let recorded = types(&[("stage", "select")]);
        set_typed_with(&index, &recorded)?;
        assert_eq!(typed_with(&index)?, Some(recorded));
        index
            .execute(
                "UPDATE index_meta SET value = 'not json' WHERE key = ?1",
                [TYPED_WITH],
            )
            .map_err(failed)?;
        assert_eq!(typed_with(&index)?, None);
        Ok(())
    }
}
