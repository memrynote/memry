//! #3553 W2 and A3: the whole import over [`full_pair`](super::electron_full::full_pair), a row
//! in every table and every `sync_state` key: the five stage checks pass, the Electron files hash
//! as before, the installed pair carries no drizzle ledger, and a second run finds the vault
//! imported and leaves it as it was.

use std::collections::BTreeSet;

use memry_core::storage::import::{DATA_FILE, INDEX_FILE};
use memry_desktop::electron_import::vault_db::tables::{LEDGER_TABLE, TABLE_MAP};
use memry_desktop::electron_import::vault_db::{
    StageOutcome, VaultImportInput, stage_vault_import,
};
use rusqlite::Connection;

use super::docs::folded;
use super::electron_full;
use super::fixture::full_vault;
use super::{Vault, electron_hashes, staged};

fn input(vault: &Vault) -> VaultImportInput<'_> {
    VaultImportInput {
        vault_id: electron_full::VAULT_ID.into(),
        docs: vec![folded(electron_full::NOTE, "The full fixture.\n", None)],
        ..vault.input()
    }
}

#[test]
fn the_full_pair_imports_with_every_check_and_only_once() {
    let vault = full_vault();
    // The dirty capture of a vault with a device is refused (never_synced.rs).
    vault
        .data_conn()
        .execute(
            "UPDATE inbox_items SET synced_at =
               (SELECT synced_at FROM inbox_items WHERE id = 'inbox-clean')",
            [],
        )
        .unwrap();
    vault
        .data_conn()
        .execute_batch(
            "UPDATE note_metadata SET icon_color = 'blue';
         UPDATE folder_configs SET icon_color = 'emerald';
         UPDATE canvas_folders SET icon_color = 'orange';
         UPDATE canvases SET icon_color = 'future-ultraviolet';",
        )
        .unwrap();
    let hashes = || {
        (
            electron_hashes(&vault.pair.data),
            electron_hashes(&vault.pair.index),
        )
    };
    let before = hashes();

    let staged = staged(stage_vault_import(input(&vault)).unwrap());
    let report = staged.report().clone();
    staged.install().unwrap();

    assert_eq!(report.checks_passed, vec![1, 2, 4, 5, 6]);
    let reported: BTreeSet<&str> = report.tables.keys().map(String::as_str).collect();
    let mapped: BTreeSet<String> = TABLE_MAP
        .iter()
        .map(|m| format!("{}/{}", m.db.name(), m.table))
        .collect();
    assert_eq!(reported, mapped.iter().map(String::as_str).collect());
    assert!(
        report.tables.values().all(|t| t.source_count > 0),
        "every table held rows"
    );
    assert_eq!(hashes(), before, "the Electron files are never written");
    for name in [DATA_FILE, INDEX_FILE] {
        let ledger: bool = Connection::open(vault.core().join(name))
            .unwrap()
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE name = ?1)",
                [LEDGER_TABLE],
                |row| row.get(0),
            )
            .unwrap();
        assert!(!ledger, "{name} carries no drizzle ledger");
    }

    {
        let core = Connection::open(vault.core().join(DATA_FILE)).unwrap();
        for (kind, id, expected) in [
            ("note", electron_full::NOTE, "blue"),
            ("folder_config", "Projects", "emerald"),
            ("canvas_folder", "cfolder-1", "orange"),
            ("canvas", "canvas-1", "future-ultraviolet"),
        ] {
            let color: String = core.query_row(
                "SELECT json_extract(payload, '$.iconColor') FROM sync_items WHERE item_type = ?1 AND item_id = ?2",
                [kind, id], |row| row.get(0),
            ).unwrap();
            assert_eq!(color, expected, "{kind}");
        }
    }
    let installed = std::fs::read(vault.core().join(DATA_FILE)).unwrap();
    assert!(matches!(
        stage_vault_import(input(&vault)).unwrap(),
        StageOutcome::AlreadyImported
    ));
    assert_eq!(
        std::fs::read(vault.core().join(DATA_FILE)).unwrap(),
        installed
    );
    assert!(!vault.staging().exists());
    assert_eq!(hashes(), before);
}
