//! #7489: a signed-in Electron vault after the first-launch import. Electron syncs it under its
//! `vault_metadata` uuid; the import binds the core's server vault to it, so the first open
//! starts sync and the deletes Electron queued reach the server. A vault a build before the fix
//! imported, bound to no server vault, binds at its open when the account knows the uuid.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use memry_core::seams::secure_store::SecureStore;
use memry_core::sync::outbox;
use memry_desktop::account::AccountService;
use memry_desktop::account::binding::BindingState;
use memry_desktop::electron_import::vault_db::{
    StageOutcome, VaultImportInput, VaultKeySource, stage_vault_import,
};
use memry_desktop::electron_import::{AppNameCandidates, ElectronProfile, HostOs, ProfileLock};
use memry_desktop::registry::config::AppConfig;
use memry_desktop::registry::vaults::VaultRegistry;
use memry_desktop::session::{OpenSource, Session};
use rusqlite::Connection;
use rusqlite::types::Value;

use super::binding::{attach, detach, new_account, wait_for_binding, wiring};
use super::{Server, device_key, electron_db};

const VAULT_UUID: &str = "3f1c9a7e-2b4d-4e8f-9a6c-5d7e1b2c3a40";

fn text(value: &str) -> Value {
    Value::Text(value.into())
}

/// An Electron vault under `dir` that `user_id` bound for sync, with two queued deletes, imported
/// and installed as the first launch does.
fn import_signed_in_vault(dir: &Path, user_id: &str, device: &str, prefix: &str) -> PathBuf {
    let root = dir.join("vault");
    let pair = electron_db::create_pair(&root.join(".memry"));
    let data = Connection::open(&pair.data).unwrap();
    electron_db::seed(
        &data,
        "vault_metadata",
        &[("id", text("singleton")), ("vault_uuid", text(VAULT_UUID))],
    );
    electron_db::seed(
        &data,
        "settings",
        &[
            ("key", text("sync.account-binding.v1")),
            (
                "value",
                text(&format!(r#"{{"userId":"{user_id}","mode":"sync"}}"#)),
            ),
            ("modified_at", text("2026-12-02T10:00:00.000Z")),
        ],
    );
    for path in [format!("{prefix}Gone"), format!("{prefix}Old/Drafts")] {
        electron_db::seed(
            &data,
            "sync_pending_deletes",
            &[
                ("type", text("folder_config")),
                ("item_id", text(&path)),
                (
                    "payload",
                    text(&format!(r#"{{"path":"{path}","clock":{{"{device}":2}}}}"#)),
                ),
                ("created_at", Value::Integer(1_767_000_000)),
            ],
        );
    }
    drop(data);

    let profile = ElectronProfile {
        dir: dir.join("electron-profile"),
        host: HostOs::current(),
        pin: None,
        app_names: AppNameCandidates(Vec::new()),
        has_config: false,
        has_secure_store: false,
        has_local_state: false,
        has_local_storage: true,
        has_legacy_crdt_store: false,
        has_custom_dictionary: false,
        crdt_store_dirs: Vec::new(),
        other_candidates: Vec::new(),
    };
    std::fs::create_dir_all(profile.local_storage_dir()).unwrap();
    std::fs::write(profile.local_storage_dir().join("LOCK"), b"").unwrap();
    let lock = ProfileLock::probe(&profile).unwrap();
    let input = VaultImportInput {
        electron_closed: &lock,
        vault_dir: root.clone(),
        vault_id: VAULT_UUID.into(),
        electron_data_db: pair.data.clone(),
        electron_index_db: pair.index.clone(),
        docs: Vec::new(),
        extra_owed_docs: Vec::new(),
        unread_docs: Some(Vec::new()),
        pending_notes: Vec::new(),
        vault_key: VaultKeySource::Unavailable,
        electron_device_id: Some(device.into()),
        now_ms: 1_800_000_000_000,
        progress: None,
    };
    let StageOutcome::Staged(staged) = stage_vault_import(input).unwrap() else {
        panic!("a fresh vault stages");
    };
    staged.install().unwrap();
    root
}

/// Opens the imported vault signed in as `account`, then waits for its binding and one pass.
async fn first_launch(root: &Path, account: &Arc<AccountService>, store: &Arc<dyn SecureStore>) {
    let config = root.parent().unwrap().join("vaults.json");
    let registry = VaultRegistry::new(Arc::new(AppConfig::load(config)));
    let session = Session::new(registry);
    session
        .open(root, OpenSource::Startup)
        .expect("the imported vault opens");
    let open = session.current().unwrap();
    assert_eq!(open.vault.id(), VAULT_UUID);
    let queued = open.vault.db_handle().read(outbox::depth).await.unwrap();
    assert_eq!(queued, 2, "the imported deletes wait in the outbox");

    let (wiring, changes) = wiring(account, store, &session);
    attach(&session, &wiring).await;
    wait_for_binding(&changes, &BindingState::Bound).await;
    assert_eq!(
        open.vault.server_vault_id().unwrap().as_deref(),
        Some(VAULT_UUID)
    );
    let supervisor = session.sync_supervisor().expect("a supervisor");
    let answer = supervisor.sync_now().await;
    assert!(answer.success, "{answer:?}");
    let left = open.vault.db_handle().read(outbox::depth).await.unwrap();
    assert_eq!(left, 0, "the imported deletes went out");
    detach(&session).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn an_imported_signed_in_vault_syncs_its_queued_deletes_on_the_first_launch() {
    let mut server = Server::start();
    let store = device_key::with_device_key();
    let (_dir, account, _) = new_account(&mut server, store.clone(), super::account::EMAIL).await;
    // Electron registered the vault when it first synced it.
    account
        .session()
        .register_vault(VAULT_UUID.into(), "Electron".into())
        .await
        .expect("the vault is on the account");
    let user_id = account.session().account_user_id().unwrap();
    let device = account.session().local_device_id().unwrap();

    let imported = tempfile::tempdir().unwrap();
    let root = import_signed_in_vault(imported.path(), &user_id, &device, "");
    first_launch(&root, &account, &store).await;

    // A vault a build before #7489 imported: the same, with no server vault bound.
    let earlier = tempfile::tempdir().unwrap();
    let root = import_signed_in_vault(earlier.path(), &user_id, &device, "earlier-");
    Connection::open(root.join(".memry/core/data.db"))
        .unwrap()
        .execute("DELETE FROM meta WHERE key = 'sync.server_vault_id'", [])
        .unwrap();
    first_launch(&root, &account, &store).await;
}
