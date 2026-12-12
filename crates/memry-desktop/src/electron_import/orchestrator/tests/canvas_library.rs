//! The key the vault phase opens `canvas_library_items` with: the master key in the keychain,
//! read by the first-launch run after its secrets phase and by a deferred import from the app's
//! keychain.

use memry_core::seams::secure_store::SecureStoreKey;

use super::*;

#[path = "../../../../tests/support/electron_canvas_library.rs"]
mod library;

const WORK_UUID: &str = "4a5b6c7d-0000-4000-8000-000000000001";
const AWAY_UUID: &str = "4a5b6c7d-0000-4000-8000-0000000000bb";

fn library_file(w: &World, name: &str) -> Option<String> {
    fs::read_to_string(
        Path::new(&w.vault(name))
            .join("canvases")
            .join("library.excalidrawlib"),
    )
    .ok()
}

fn store_master_key(w: &World) {
    w.rig
        .store
        .set(SecureStoreKey::MasterKey, library::MASTER_KEY.to_vec())
        .unwrap();
}

#[test]
fn first_launch_opens_the_library_rows_with_the_keychains_master_key() {
    let w = World::new(&[("Work", None)]);
    library::seed_rows(&w.electron_vault("Work", Some(WORK_UUID)));
    store_master_key(&w);
    w.run().unwrap();
    assert_eq!(
        library_file(&w, "Work").as_deref(),
        Some(library::FRESH_FILE)
    );
}

/// A keychain that does not answer fails the deferred import, which the next open retries.
#[test]
fn a_deferred_vault_opens_its_library_rows_with_the_app_keychain() {
    let w = World::new(&[("Work", None), ("Away", Some(AWAY_UUID))]);
    w.electron_vault("Work", Some(WORK_UUID));
    w.run().unwrap();
    library::seed_rows(&w.electron_vault("Away", None));
    let broken = library::Keychain::broken();
    let ctx = ImportContext {
        keychain: Some(&broken),
        ..w.ctx(None)
    };
    let error = migrate_vault(&ctx, Path::new(&w.vault("Away"))).unwrap_err();
    assert_eq!(error.check(), "library-key-unavailable");
    assert!(!w.core_data("Away").exists());
    let away = w.vault("Away");
    let marker = w.marker().unwrap();
    let entry = marker.vaults.iter().find(|v| v.path == away).unwrap();
    assert_eq!(
        entry.status,
        VaultStatus::Deferred,
        "the next open imports it"
    );

    store_master_key(&w);
    let ctx = ImportContext {
        keychain: Some(&*w.rig.store),
        ..w.ctx(None)
    };
    migrate_vault(&ctx, Path::new(&w.vault("Away"))).unwrap();
    assert_eq!(
        library_file(&w, "Away").as_deref(),
        Some(library::FRESH_FILE)
    );
}
