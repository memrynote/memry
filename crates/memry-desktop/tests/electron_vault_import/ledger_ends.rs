//! The index.db ledger ends this build reads. 0037 is the release v2026-11-23, 0039 the releases
//! v2026-11-26 to v2026-12-02 and 0040 every release since v2026-12-07 (#7484); 0038 comes from
//! main builds between them. `TABLE_MAP` reads all four alike.

use rusqlite::Connection;

use super::{Vault, assert_refused, electron_db, import};
use memry_desktop::electron_import::ImportError;

/// Rebuilds the vault's index.db with the frozen index journal applied up to and including `tag`.
fn index_at(vault: &Vault, tag: &str) {
    let journal = electron_db::journal(electron_db::INDEX_DIR);
    let upto = journal.iter().position(|(t, _)| t == tag).unwrap() + 1;
    std::fs::remove_file(&vault.pair.index).unwrap();
    let conn = Connection::open(&vault.pair.index).unwrap();
    conn.pragma_update(None, "journal_mode", "WAL").unwrap();
    electron_db::replay(&conn, electron_db::INDEX_DIR, Some(upto));
    for ddl in electron_db::INDEX_CODE_DDL {
        conn.execute_batch(ddl).unwrap();
    }
}

#[test]
fn an_index_at_each_known_ledger_end_imports() {
    for tag in [
        "0037_note_pending_write_hash",
        "0038_note_property_yaml_string",
        "0039_note_embedding_input_hash",
        "0040_note_frontmatter_hash",
    ] {
        let vault = Vault::new();
        index_at(&vault, tag);
        import(&vault);
    }
}

/// An index.db a newer Electron build migrated past the frozen journal is refused, not read in
/// part.
#[test]
fn an_index_past_the_last_known_migration_is_refused() {
    let vault = Vault::new();
    let last = electron_db::journal(electron_db::INDEX_DIR)
        .last()
        .unwrap()
        .1;
    Connection::open(&vault.pair.index)
        .unwrap()
        .execute(
            "INSERT INTO __drizzle_migrations (hash, created_at) VALUES ('future', ?1)",
            [last + 100_000],
        )
        .unwrap();
    assert_refused(&vault, |e| {
        matches!(
            e,
            ImportError::SourceSchema { db: "index.db", found: Some(found), .. }
                if *found == last + 100_000
        )
    });
}
