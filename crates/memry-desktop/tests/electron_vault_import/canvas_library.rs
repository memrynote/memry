//! 36f: `canvas_library_items` into `canvases/library.excalidrawlib`, over rows Electron sealed
//! (`support/electron_canvas_library.rs`). The stage only plans the file; install writes it
//! before the commit point, over the file the stage read, merged by item id as Electron's
//! reconcile merges. Every row that does not reach the file is counted by reason.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;

use memry_core::crypto::keys::{base64_encode, derive_vault_key};
use memry_core::crypto::sodium;
use memry_core::storage::import::DATA_FILE;
use memry_desktop::electron_import::ImportError;
use memry_desktop::electron_import::vault_db::{
    VaultImportInput, VaultKey, VaultKeySource, VaultStageReport, crash, stage_vault_import,
};
use zeroize::Zeroizing;

use super::electron_canvas_library::{
    EXISTING_FILE, FRESH_FILE, Keychain, MASTER_KEY, MERGED_FILE, ROWS, VAULT_KEY_HEX, seed_row,
    seed_rows,
};
use super::{Vault, staged};

const TABLE: &str = "data.db/canvas_library_items";

/// The vault key Electron's `deriveKey` made from [`MASTER_KEY`], derived by the core.
fn key() -> VaultKey {
    let key = derive_vault_key(&MASTER_KEY).unwrap();
    assert_eq!(hex::encode(&*key), VAULT_KEY_HEX);
    Zeroizing::new(key.as_slice().try_into().unwrap())
}

fn keyed(vault: &Vault) -> VaultImportInput<'_> {
    let mut input = vault.input();
    input.vault_key = VaultKeySource::Key(key());
    input
}

fn library(vault: &Vault) -> PathBuf {
    vault.root.join("canvases").join("library.excalidrawlib")
}

fn import(input: VaultImportInput<'_>) -> VaultStageReport {
    let staged = staged(stage_vault_import(input).unwrap());
    let report = staged.report().clone();
    staged.install().unwrap();
    report
}

/// `(source, written, dropped)` of the table and the report's drops of the library's reasons.
type Counts<'a> = ((u64, u64, u64), Vec<(&'a str, u64)>);

fn counts(report: &VaultStageReport) -> Counts<'_> {
    let table = &report.tables[TABLE];
    let dropped = report
        .dropped
        .iter()
        .filter(|(reason, _)| reason.starts_with("libraryRows"))
        .map(|(reason, count)| (reason.as_str(), *count))
        .collect();
    (
        (table.source_count, table.target_count, table.dropped),
        dropped,
    )
}

/// An item sealed as `encryptCanvasLibraryItemForVault` seals it.
fn seal(item: &str) -> String {
    let nonce = sodium::random_bytes(24);
    let ad: &[u8] = b"memry/1/canvas_library_item";
    let ciphertext = sodium::aead_encrypt(item.as_bytes(), Some(ad), &nonce, &key()[..]).unwrap();
    serde_json::json!({
        "version": 1,
        "nonce": base64_encode(&nonce),
        "ciphertext": base64_encode(&ciphertext),
    })
    .to_string()
}

#[test]
fn live_rows_become_the_library_file_electron_writes() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed_rows(&conn);
    // A tombstone (removed from the panel, or migrated by Electron) of an item no live row holds.
    seed_row(&conn, "row-deleted", &seal(r#"{"id":"gone"}"#), Some(3));
    // Bytes altered after sealing: the tag no longer authenticates.
    let mut tampered: serde_json::Value = serde_json::from_str(ROWS[1]).unwrap();
    let text = tampered["ciphertext"]
        .as_str()
        .unwrap()
        .replacen('h', "g", 1);
    tampered["ciphertext"] = text.into();
    seed_row(&conn, "row-tampered", &tampered.to_string(), None);
    drop(conn);

    let staged = staged(stage_vault_import(keyed(&vault)).unwrap());
    assert!(!library(&vault).exists(), "the stage writes no vault file");
    let report = staged.report().clone();
    staged.install().unwrap();

    assert_eq!(
        std::fs::read_to_string(library(&vault)).unwrap(),
        FRESH_FILE
    );
    assert_eq!(
        counts(&report),
        (
            (6, 3, 3),
            vec![
                ("libraryRows", 1),
                ("libraryRowsDeleted", 1),
                ("libraryRowsUndecryptable", 1)
            ]
        ),
        "the id-less item, the tampered row and the tombstone are each counted"
    );
}

/// The file's own items stay and an id it holds is not added again, and the library is written
/// before the commit point: a crash after it and a rerun leave the same file.
#[test]
fn an_existing_library_keeps_its_items_and_a_rerun_adds_none_twice() {
    let vault = Vault::new();
    seed_rows(&vault.data_conn());
    std::fs::create_dir_all(library(&vault).parent().unwrap()).unwrap();
    std::fs::write(library(&vault), EXISTING_FILE).unwrap();

    crash::arm("install:index-renamed");
    let crashed = catch_unwind(AssertUnwindSafe(|| import(keyed(&vault))));
    assert!(crashed.is_err());
    assert_eq!(
        std::fs::read_to_string(library(&vault)).unwrap(),
        MERGED_FILE
    );
    assert!(!vault.core().join(DATA_FILE).exists(), "not committed");

    let report = import(keyed(&vault));
    assert_eq!(
        std::fs::read_to_string(library(&vault)).unwrap(),
        MERGED_FILE
    );
    assert_eq!(counts(&report), ((4, 3, 1), vec![("libraryRows", 1)]));
}

/// A keychain that answers with no master key: nothing can open the rows, so they are counted.
#[test]
fn a_keychain_without_a_master_key_counts_the_rows_and_writes_no_file() {
    let vault = Vault::new();
    let conn = vault.data_conn();
    seed_rows(&conn);
    seed_row(&conn, "row-deleted", ROWS[0], Some(3));
    drop(conn);
    let keychain = Keychain::empty();
    let mut input = vault.input();
    input.vault_key = VaultKeySource::Keychain(&keychain);
    let report = import(input);
    assert!(!library(&vault).exists());
    assert_eq!(
        counts(&report),
        (
            (5, 0, 5),
            vec![("libraryRowsDeleted", 1), ("libraryRowsWithoutKey", 4)]
        )
    );
}

/// A keychain that does not answer, or none at all, fails the stage while live rows wait: no
/// core, no library file, and the next run (a working keychain) imports the rows. Electron
/// keeps them and retries at its next start (`reconcile.ts:371-377`).
#[test]
fn a_keychain_that_does_not_answer_fails_the_stage_and_the_rerun_imports_the_rows() {
    let vault = Vault::new();
    seed_rows(&vault.data_conn());
    let broken = Keychain::broken();
    for source in [
        VaultKeySource::Keychain(&broken),
        VaultKeySource::Unavailable,
    ] {
        let mut input = vault.input();
        input.vault_key = source;
        let error = match stage_vault_import(input) {
            Err(error) => error,
            Ok(_) => panic!("staged without the key"),
        };
        assert!(
            matches!(error, ImportError::LibraryKeyUnavailable { .. }),
            "{error}"
        );
        assert!(
            error.to_string().contains("start MemryNote again"),
            "{error}"
        );
        assert!(!vault.core().join(DATA_FILE).exists());
        assert!(!vault.staging().exists());
        assert!(!library(&vault).exists());
    }
    let working = Keychain::master();
    let mut input = vault.input();
    input.vault_key = VaultKeySource::Keychain(&working);
    import(input);
    assert_eq!(
        std::fs::read_to_string(library(&vault)).unwrap(),
        FRESH_FILE
    );
}

/// A vault with no live rows never reads the keychain, so a broken or missing one never stops it.
#[test]
fn a_vault_without_live_rows_never_reads_the_keychain() {
    let vault = Vault::new();
    seed_row(&vault.data_conn(), "row-deleted", ROWS[0], Some(3));
    let broken = Keychain::broken();
    let mut input = vault.input();
    input.vault_key = VaultKeySource::Keychain(&broken);
    let report = import(input);
    assert_eq!(broken.reads(), 0);
    assert_eq!(
        counts(&report),
        ((1, 0, 1), vec![("libraryRowsDeleted", 1)])
    );

    let vault = Vault::new();
    import(vault.input());
    assert!(!library(&vault).exists());
}

/// A file that is not JSON is the user's to fix: Electron would replace it with the rows' items
/// and lose what it held. A link out of the vault is never written, as in Electron.
#[test]
fn a_library_file_that_is_not_json_or_links_outside_is_kept() {
    let vault = Vault::new();
    seed_rows(&vault.data_conn());
    std::fs::create_dir_all(library(&vault).parent().unwrap()).unwrap();
    std::fs::write(library(&vault), "{ half written").unwrap();
    let report = import(keyed(&vault));
    assert_eq!(
        std::fs::read_to_string(library(&vault)).unwrap(),
        "{ half written"
    );
    assert_eq!(
        counts(&report),
        (
            (4, 0, 4),
            vec![("libraryRows", 1), ("libraryRowsFileKept", 3)]
        )
    );

    #[cfg(unix)]
    {
        let vault = Vault::new();
        seed_rows(&vault.data_conn());
        let outside = vault.root.parent().unwrap().join("outside.excalidrawlib");
        std::fs::write(&outside, EXISTING_FILE).unwrap();
        std::fs::create_dir_all(library(&vault).parent().unwrap()).unwrap();
        std::os::unix::fs::symlink(&outside, library(&vault)).unwrap();
        let report = import(keyed(&vault));
        assert_eq!(std::fs::read_to_string(&outside).unwrap(), EXISTING_FILE);
        assert_eq!(
            counts(&report).1,
            [("libraryRows", 1), ("libraryRowsFileKept", 3)]
        );
    }
}

/// The plan merged into the file the stage read: one created or changed before install fails
/// the install and is left as it is, and nothing is committed.
#[test]
fn a_library_file_changed_after_the_stage_fails_the_install() {
    for before in [None, Some(EXISTING_FILE)] {
        let vault = Vault::new();
        seed_rows(&vault.data_conn());
        std::fs::create_dir_all(library(&vault).parent().unwrap()).unwrap();
        if let Some(text) = before {
            std::fs::write(library(&vault), text).unwrap();
        }
        let staged = staged(stage_vault_import(keyed(&vault)).unwrap());
        std::fs::write(library(&vault), "saved by the user meanwhile").unwrap();
        assert!(staged.install().is_err(), "{before:?}");
        assert_eq!(
            std::fs::read_to_string(library(&vault)).unwrap(),
            "saved by the user meanwhile"
        );
        assert!(!vault.core().join(DATA_FILE).exists());
    }
}

/// An item past serde_json's recursion limit (128) is counted like any item that does not
/// parse, never a stack overflow.
#[test]
fn an_item_nested_past_the_parse_limit_is_counted() {
    let vault = Vault::new();
    let deep = format!(
        r#"{{"id":"deep","e":{}{}}}"#,
        "[".repeat(10_000),
        "]".repeat(10_000)
    );
    seed_row(&vault.data_conn(), "row-deep", &seal(&deep), None);
    let report = import(keyed(&vault));
    assert!(!library(&vault).exists());
    assert_eq!(counts(&report), ((1, 0, 1), vec![("libraryRows", 1)]));
}
