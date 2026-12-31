//! #3554 against the real Worker (`--features harness`, `tests/sync-harness/scripts/serve.ts`,
//! which needs `pnpm install`): a signed-in Electron vault owing rows of every kind Electron
//! pushes at its next signed-in start, imported and installed as the first launch does, then
//! synced by the driver the desktop supervisor runs.
//!
//! | Test                                                      | Rule                               |
//! | --------------------------------------------------------- | ---------------------------------- |
//! | a version another device pushed first wins over each one  | pull, then `seedUnclocked`, push   |
//! | every owed row reaches another device                     | `seedUnclocked`, the dirty sweeps  |

#![cfg(feature = "harness")]

#[path = "device_key/mod.rs"]
mod device_key;
#[path = "support/electron_db.rs"]
mod electron_db;
#[path = "support/electron_owed.rs"]
mod electron_owed;
#[path = "harness_server/mod.rs"]
mod harness_server;
// Shared with `sync_harness`, which uses all of it.
#[allow(dead_code)]
#[path = "sync_harness/peers.rs"]
mod peers;

use std::path::Path;

use electron_owed::{SEEDED, SWEPT, seed_owed};
use harness_server::{NoPins, Online, Server};
use memry_core::protocol::envelope::SyncOperation;
use memry_desktop::electron_import::vault_db::{
    StageOutcome, VaultImportInput, VaultKeySource, stage_vault_import,
};
use memry_desktop::electron_import::{AppNameCandidates, ElectronProfile, HostOs, ProfileLock};
use peers::{ElectronPeer, Peer, settle};
use rusqlite::Connection;
use serde_json::{Value, json};

const MASTER_KEY: [u8; 32] = [9u8; 32];

/// The Electron vault under `dir`, signed in on `device` and owing every row of
/// [`electron_owed`], imported and installed as the first launch does. Returns its core folder.
fn import_owed_vault(dir: &Path, device: &str, user: &str) -> std::path::PathBuf {
    let root = dir.join("vault");
    let pair = electron_db::create_pair(&root.join(".memry"));
    let data = Connection::open(&pair.data).unwrap();
    seed_owed(&data, &root, device);
    electron_db::seed(
        &data,
        "vault_metadata",
        &[
            ("id", "singleton".to_owned().into()),
            ("vault_uuid", peers::SERVER_VAULT.to_owned().into()),
        ],
    );
    electron_db::seed(
        &data,
        "settings",
        &[
            ("key", "sync.account-binding.v1".to_owned().into()),
            (
                "value",
                json!({"userId":user,"mode":"sync"}).to_string().into(),
            ),
            ("modified_at", "2026-12-02T10:00:00.000Z".to_owned().into()),
        ],
    );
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
        vault_id: peers::SERVER_VAULT.into(),
        electron_data_db: pair.data.clone(),
        electron_index_db: pair.index.clone(),
        docs: Vec::new(),
        extra_owed_docs: Vec::new(),
        unread_docs: Some(Vec::new()),
        pending_notes: Vec::new(),
        vault_key: VaultKeySource::Unavailable,
        electron_device_id: Some(device.into()),
        now_ms: peers::now_ms(),
        progress: None,
    };
    let StageOutcome::Staged(staged) = stage_vault_import(input).unwrap() else {
        panic!("a fresh vault stages");
    };
    staged.install().unwrap();
    root.join(".memry/core")
}

/// The imported vault on the server's first device, before its first pass: its records are the
/// staged ones.
async fn imported_peer(server: &Server) -> Peer {
    let boot = &server.devices[0];
    let dir = tempfile::tempdir().unwrap();
    let core = import_owed_vault(
        dir.path(),
        boot["deviceId"].as_str().unwrap(),
        server.boot["userId"].as_str().unwrap(),
    );
    Peer::over(server, boot, "imported", dir, core).await
}

fn clock_of(peer: &Peer, item_type: &'static str, id: &str) -> Value {
    let records = peer.records(item_type);
    let (payload, deleted_at) = records
        .get(id)
        .unwrap_or_else(|| panic!("{item_type} {id}"));
    assert_eq!(*deleted_at, None, "{item_type} {id} is live");
    payload["clock"].clone()
}

/// Another device pushed each owed row's id before the imported vault's first sync. That pass
/// pulls those versions onto the unclocked rows, which take them wholesale, and its seed then
/// passes them by: every device ends on the version pushed first, and the import pushes none.
#[tokio::test(flavor = "multi_thread")]
async fn a_version_another_device_pushed_first_wins_over_each_owed_row() {
    let mut server = Server::start();
    let a = imported_peer(&server).await;
    let other = server.devices[1].clone();
    let other_id = other["deviceId"].as_str().unwrap().to_owned();
    let electron = ElectronPeer::new(&server, &other);
    let first = json!({ other_id.as_str(): 1 });
    for (item_type, id) in SEEDED {
        let mut payload = a.records(item_type)[id].0.clone();
        payload["clock"] = first.clone();
        electron
            .put(item_type, id, SyncOperation::Create, &payload)
            .await;
    }

    settle(&[&a]).await;
    let boot = server.register();
    let c = Peer::new(&server, &boot, "c").await;
    settle(&[&c]).await;

    for (item_type, id) in SEEDED {
        assert_eq!(clock_of(&a, item_type, id), first, "{item_type} on a");
        assert_eq!(clock_of(&c, item_type, id), first, "{item_type} on c");
    }
}

/// No other device has the ids: the first pass seeds each unclocked owed row under the imported
/// vault's clock id and pushes its create, and pushes the rows the sweeps queued; a device that
/// signs in afterwards holds every one at the imported vault's clock.
#[tokio::test(flavor = "multi_thread")]
async fn every_owed_row_reaches_another_device() {
    let mut server = Server::start();
    let a = imported_peer(&server).await;
    // The seed ticks the vault's clock id; the sweeps ticked the Electron sync device's.
    let (seed_id, electron_id) = (a.clock_id(), server.devices[0]["deviceId"].clone());
    let electron_id = electron_id.as_str().unwrap().to_owned();

    settle(&[&a]).await;
    let boot = server.register();
    let c = Peer::new(&server, &boot, "c").await;
    settle(&[&c]).await;

    let owed = SEEDED
        .iter()
        .map(|(t, id)| (*t, *id, json!({ seed_id.as_str(): 1 })))
        .chain(
            SWEPT
                .iter()
                .map(|(t, id, _)| (*t, *id, json!({ electron_id.as_str(): 2 }))),
        );
    for (item_type, id, clock) in owed {
        assert_eq!(clock_of(&a, item_type, id), clock, "{item_type} {id} on a");
        assert_eq!(clock_of(&c, item_type, id), clock, "{item_type} {id} on c");
    }
}
