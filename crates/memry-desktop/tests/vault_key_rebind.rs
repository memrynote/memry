//! A vault whose key verifier names a key no one can restore is rebound to the keychain's key
//! when sync opens (drift-rca item 3): Electron's `getOrInitializeLocalVaultKey`
//! (`crypto/vault-key-state.ts:136-174`). The verifier is bound by an earlier key, as Electron's
//! local key binds it before sign-in and its import carries it into `meta`; the sign-in then puts
//! the account's key in the keychain. Over a real `AccountService`, vault and sync backend.

use std::sync::Arc;

use memry_core::crypto::keys;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::store::{self, RECORD_CURSOR_SCOPE};
use memry_desktop::account::VaultRecoveryReason;
use memry_desktop::account::vault_sync::{OpenVaultBinding, SyncWiring};
use memry_desktop::sync::backend::{SyncBackend, VaultSyncBackend};
use serde_json::json;
use tokio::sync::broadcast;

use crate::account_key_check::{listen, set_sync, verifier};
use crate::account_service::MASTER;
use crate::account_teardown::{Signed, count, signed_in};

/// The key Electron minted before the account existed.
const LOCAL: [u8; 32] = [1; 32];

struct Online;

impl Reachability for Online {
    fn current(&self) -> Reachable {
        Reachable::Wifi
    }
    fn observe(&self, _observer: Arc<dyn ReachabilityObserver>) {}
}

fn vault_verifier(master: [u8; 32], s: &Signed) -> String {
    let vault_key = keys::derive_vault_key(&master).unwrap();
    keys::local_vault_key_verifier(&vault_key, &s.open.vault.id()).unwrap()
}

fn stored_verifier(s: &Signed) -> String {
    s.open
        .vault
        .db_handle()
        .call_blocking(|conn| {
            Ok(conn
                .query_row(
                    "SELECT value FROM meta WHERE key = 'vault.crypto.verifier.v1'",
                    [],
                    |row| row.get::<_, String>(0),
                )
                .unwrap())
        })
        .unwrap()
}

/// `LOCAL` binds the vault and seals an agent record under it, sync read the feed to a cursor
/// and quarantined an item, then the sign-in put `MASTER` in the keychain.
async fn bound_to_the_local_key(s: &Signed) {
    s.keychain
        .set(SecureStoreKey::MasterKey, LOCAL.to_vec())
        .unwrap();
    let (keys, vault) = (s.account.at_rest_keys(), s.open.vault.clone());
    tokio::task::spawn_blocking(move || drop(keys.acquire(&vault).expect("LOCAL binds the vault")))
        .await
        .unwrap();
    s.open
        .vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(
                "INSERT INTO sync_items (item_type, item_id, payload_state, payload, updated_at)
                   VALUES ('agent_conversation', 'c1', 'full', '{}', 1);
                 INSERT INTO outbox (item_type, item_id, op, enqueued_at)
                   VALUES ('agent_conversation', 'c1', 'upsert', 1);
                 INSERT INTO sync_quarantine
                   (item_type, item_id, signer_device_id, failed_at, attempt_count, last_error)
                   VALUES ('note', 'n1', 'peer', 1, 3, 'will not open');",
            )
            .unwrap();
            store::write_cursor(conn, RECORD_CURSOR_SCOPE, Some("4200"), 1)
        })
        .unwrap();
    s.keychain
        .set(SecureStoreKey::MasterKey, MASTER.to_vec())
        .unwrap();
}

/// The app's sync wiring of `s`, which hands the key owner the account's key check.
fn wire(s: &Signed) {
    let wiring = Arc::new(SyncWiring {
        runtime: tokio::runtime::Handle::current(),
        account: s.account.clone(),
        registry: s.session.registry().clone(),
        store: s.keychain.clone(),
        reachability: Arc::new(Online),
        power: None,
        keychain_recovered: broadcast::Sender::new(4),
        telemetry: None,
        on_status: Arc::new(|_| {}),
        on_event: Arc::new(|_| {}),
        bindings: Arc::new(OpenVaultBinding::default()),
        on_binding: Arc::new(|_| {}),
        on_vault_list_changed: Arc::new(|| {}),
        on_canvas: Arc::new(|_| {}),
        tier: None,
        on_gate: Arc::new(|_| {}),
    });
    drop(wiring.factory());
}

/// Opens sync on the open vault as a supervisor does, asking for recovery through the account.
async fn open_sync(s: &Signed) -> Result<(), String> {
    let account = s.account.clone();
    let backend = VaultSyncBackend::new(
        s.open.vault.clone(),
        s.account.shared_session(),
        s.keychain.clone(),
        Arc::new(Online),
        Vec::new(),
        Arc::new(|| (true, true)),
        s.account.at_rest_keys(),
    )
    .with_vault_recovery(Arc::new(move |error| {
        account.raise_vault_recovery_needed(error);
    }));
    backend
        .open(Vec::new())
        .await
        .map(drop)
        .map_err(|e| e.to_string())
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_stale_verifier_is_rebound_once_the_account_confirms_the_key() {
    let s = signed_in();
    bound_to_the_local_key(&s).await;
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    let heard = listen(&s);
    wire(&s);

    // This vault is bound to no server vault, so the open fails after the key went in.
    let error = open_sync(&s).await.expect_err("no server vault");

    assert!(!error.contains("does not match this vault"), "{error}");
    assert!(heard.lock().unwrap().is_empty(), "no recovery prompt");
    assert_eq!(stored_verifier(&s), vault_verifier(MASTER, &s));
    assert_eq!(count(&s.open, "sync_quarantine"), 0);
    assert_eq!(
        count(&s.open, "outbox"),
        2,
        "the agent push went, the two edits stay"
    );
    let (agent, cursor) = s
        .open
        .vault
        .db_handle()
        .call_blocking(|conn| {
            let agent: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM sync_items WHERE item_type = 'agent_conversation'",
                    [],
                    |row| row.get(0),
                )
                .unwrap();
            Ok((agent, store::read_cursor(conn, RECORD_CURSOR_SCOPE)?))
        })
        .unwrap();
    assert_eq!(agent, 0, "the record sealed under LOCAL went");
    assert_eq!(cursor, None, "the next pull reads the whole feed");
    let (keys, vault) = (s.account.at_rest_keys(), s.open.vault.clone());
    tokio::task::spawn_blocking(move || drop(keys.acquire(&vault).expect("MASTER opens it")))
        .await
        .unwrap();
}

/// `mismatchIsRecoverable`: an account that does not confirm the keychain's key may restore the
/// one that bound the vault, so the open is refused and asks for recovery, and nothing changes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unconfirmed_key_is_still_refused_and_asks_for_recovery() {
    let s = signed_in();
    bound_to_the_local_key(&s).await;
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyVerifier": verifier([2; 32]) }),
    );
    let heard = listen(&s);
    wire(&s);

    let error = open_sync(&s).await.expect_err("refused");

    assert!(error.contains("does not match this vault"), "{error}");
    assert_eq!(
        *heard.lock().unwrap(),
        [VaultRecoveryReason::VaultKeyMismatch]
    );
    assert_eq!(stored_verifier(&s), vault_verifier(LOCAL, &s));
    assert_eq!(count(&s.open, "sync_quarantine"), 1);
    assert_eq!(count(&s.open, "outbox"), 3);
}

/// No account on this device: no recovery phrase can restore the key that bound the vault, so the
/// keychain's key rebinds it without asking anyone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn with_no_account_the_keychains_key_rebinds_the_vault() {
    let s = signed_in();
    bound_to_the_local_key(&s).await;
    for key in [
        SecureStoreKey::RefreshToken,
        SecureStoreKey::DeviceSigningKey,
    ] {
        s.keychain.delete(key).unwrap();
    }

    let (keys, vault) = (s.account.at_rest_keys(), s.open.vault.clone());
    tokio::task::spawn_blocking(move || drop(keys.acquire(&vault).expect("MASTER rebinds it")))
        .await
        .unwrap();

    assert_eq!(stored_verifier(&s), vault_verifier(MASTER, &s));
    assert_eq!(count(&s.open, "sync_quarantine"), 0);
}
