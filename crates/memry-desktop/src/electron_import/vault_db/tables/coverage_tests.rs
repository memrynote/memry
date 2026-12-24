//! `TABLE_MAP` against the frozen Electron schema and fixture builder.

use std::collections::{BTreeMap, BTreeSet};

use rusqlite::Connection;

use super::*;

use crate::electron_import::vault_db::electron_db;

fn replayed(dir: &str) -> BTreeSet<String> {
    let conn = Connection::open_in_memory().unwrap();
    electron_db::replay(&conn, dir, None);
    electron_db::tables(&conn)
        .into_iter()
        .map(|(name, _)| name)
        .filter(|name| name != LEDGER_TABLE)
        .collect()
}

fn mapped(db: SourceDb, origin: Origin) -> BTreeMap<&'static str, usize> {
    let mut counts = BTreeMap::new();
    for m in TABLE_MAP
        .iter()
        .filter(|m| m.db == db && m.origin == origin)
    {
        *counts.entry(m.table).or_default() += 1;
    }
    counts
}

#[test]
fn every_drizzle_table_has_a_mapping_or_a_skip_reason() {
    for (db, dir) in [
        (SourceDb::Data, electron_db::DATA_DIR),
        (SourceDb::Index, electron_db::INDEX_DIR),
    ] {
        let tables = replayed(dir);
        let mapped = mapped(db, Origin::Migration);
        for table in &tables {
            assert_eq!(
                mapped.get(table.as_str()),
                Some(&1),
                "{} table {table} needs exactly one TABLE_MAP entry",
                db.name()
            );
        }
        for table in mapped.keys() {
            assert!(
                tables.contains(*table),
                "TABLE_MAP names {} table {table}, which the migrations do not create",
                db.name()
            );
        }
    }
    assert_eq!(replayed(electron_db::DATA_DIR).len(), 66);
    assert_eq!(replayed(electron_db::INDEX_DIR).len(), 16);

    let virtuals: Vec<_> = TABLE_MAP
        .iter()
        .filter(|m| m.table.starts_with("fts_") || m.table.starts_with("vec_"))
        .collect();
    assert_eq!(virtuals.len(), 8, "the eight virtual tables are listed");
    for m in virtuals {
        let expected = if m.table.starts_with("fts_") {
            "rebuild"
        } else {
            "copy"
        };
        assert_eq!((m.table, m.class.as_str()), (m.table, expected));
        assert_eq!(m.origin, Origin::Code, "{}", m.table);
    }

    for m in TABLE_MAP {
        if matches!(m.class, Class::Skip) {
            assert!(m.reason.len() >= 40, "{}: skip reason too short", m.table);
        }
    }
}

#[test]
fn the_ledger_ends_are_frozen_migrations_ending_at_the_last() {
    for (dir, ends) in [
        (electron_db::DATA_DIR, ELECTRON_DATA_LEDGER_ENDS),
        (electron_db::INDEX_DIR, ELECTRON_INDEX_LEDGER_ENDS),
    ] {
        let whens: Vec<i64> = electron_db::journal(dir)
            .into_iter()
            .map(|(_, when)| when)
            .collect();
        assert!(ends.iter().all(|end| whens.contains(end)), "{dir}");
        assert!(ends.is_sorted(), "{dir}");
        assert_eq!(ends.last(), whens.iter().max(), "{dir}");
    }
}

/// Tables the Electron app creates in code are the `Origin::Code` entries, and the fixture
/// builder creates the same ones.
#[test]
fn code_created_tables_match_the_electron_sources() {
    let expected: BTreeSet<&str> = TABLE_MAP
        .iter()
        .filter(|m| m.origin == Origin::Code)
        .map(|m| m.table)
        .collect();

    let dir = tempfile::tempdir().unwrap();
    let pair = electron_db::create_pair(dir.path());
    let mut built = BTreeSet::new();
    for (path, dir) in [
        (&pair.data, electron_db::DATA_DIR),
        (&pair.index, electron_db::INDEX_DIR),
    ] {
        let migrated = replayed(dir);
        let conn = Connection::open(path).unwrap();
        for (name, sql) in electron_db::tables(&conn) {
            let is_code_root = !migrated.contains(&name)
                && name != LEDGER_TABLE
                && (sql.starts_with("CREATE VIRTUAL") || name == "voice_embedding_state");
            if is_code_root {
                built.insert(name);
            }
        }
    }
    let built: BTreeSet<&str> = built.iter().map(String::as_str).collect();
    assert_eq!(
        built, expected,
        "tables the fixture builder creates in code"
    );
}
