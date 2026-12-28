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
