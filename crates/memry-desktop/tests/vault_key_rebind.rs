//! A vault whose key verifier names a key no one can restore is rebound to the keychain's key
//! when sync opens (drift-rca item 3): Electron's `getOrInitializeLocalVaultKey`
//! (`crypto/vault-key-state.ts:136-174`). The verifier is bound by an earlier key, as Electron's
//! local key binds it before sign-in and its import carries it into `meta`; the sign-in then puts
//! the account's key in the keychain. Over a real `AccountService`, vault and sync backend.

use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex};

use memry_core::api::errors::SecureStoreError;
use memry_core::crypto::keys;
use memry_core::seams::reachability::{Reachability, ReachabilityObserver, Reachable};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::sync::store::{self, RECORD_CURSOR_SCOPE};
use memry_desktop::account::vault_sync::{OpenVaultBinding, SyncWiring};
use memry_desktop::account::{
    AccountKeyCheck, AccountService, VaultKeyErrorKind, VaultRecoveryReason,
    classify_vault_key_error, device,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, StoreParts};
use memry_desktop::sync::backend::{SyncBackend, VaultSyncBackend};
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};

use crate::account_key_check::{listen, set_sync, verifier};
use crate::account_service::{Keychain, MASTER};
use crate::account_teardown::{Signed, count, signed_in, signed_in_over};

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

/// The keychain, whose next master key read answers `stale` once it is set: the read of a vault
/// open that a recovery phrase overtakes before the account check reads again.
struct Overtaken {
    inner: Arc<Keychain>,
    stale: Arc<Mutex<Option<Vec<u8>>>>,
}

impl SecureStore for Overtaken {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if key == SecureStoreKey::MasterKey
            && let Some(stale) = self.stale.lock().unwrap().take()
        {
            return Ok(Some(stale));
        }
        self.inner.get(key)
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.inner.set(key, value)
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.inner.delete(key)
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.inner.clear()
    }
}

/// `LOCAL` binds the vault and seals an agent record under it, sync read the feed to a cursor
/// and quarantined an item, then the sign-in put `MASTER` in the keychain.
async fn bound_to_the_local_key(s: &Signed) {
    bound_to(s, LOCAL).await;
}

/// [`bound_to_the_local_key`] with `key` binding the vault.
async fn bound_to(s: &Signed, key: [u8; 32]) {
    s.keychain
        .set(SecureStoreKey::MasterKey, key.to_vec())
        .unwrap();
    let (keys, vault) = (s.account.at_rest_keys(), s.open.vault.clone());
    tokio::task::spawn_blocking(move || {
        drop(keys.acquire(&vault).expect("the key binds the vault"))
    })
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

/// Nothing was deleted: the vault is still bound to `key`, its agent record, push and quarantine
/// stay, and the recovery prompt was asked once.
fn untouched(s: &Signed, key: [u8; 32], heard: &Mutex<Vec<VaultRecoveryReason>>) {
    assert_eq!(stored_verifier(s), vault_verifier(key, s));
    assert_eq!(count(&s.open, "outbox"), 3);
    assert_eq!(count(&s.open, "sync_quarantine"), 1);
    assert_eq!(
        *heard.lock().unwrap(),
        [VaultRecoveryReason::VaultKeyMismatch]
    );
}

/// The account checks the key the install read, never a second keychain read. The vault is bound
/// to the account's key, the install reads a stale key, and a recovery phrase saves the account's
/// key before the check: the check must not confirm the stale key, or the rebind would delete the
/// records the phrase restores. Electron reads twice (`crypto/vault-key-state.ts:85`,
/// `sync/key-verification.ts:112`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_key_saved_between_the_install_read_and_the_check_rebinds_nothing() {
    let stale = Arc::new(Mutex::new(None));
    let s = signed_in_over({
        let stale = stale.clone();
        move |inner| Arc::new(Overtaken { inner, stale })
    });
    bound_to(&s, MASTER).await;
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    let heard = listen(&s);
    wire(&s);
    *stale.lock().unwrap() = Some(LOCAL.to_vec());

    let error = open_sync(&s).await.expect_err("the stale key is refused");

    assert!(error.contains("does not match this vault"), "{error}");
    assert!(
        stale.lock().unwrap().is_none(),
        "the install read the stale key"
    );
    untouched(&s, MASTER, &heard);
}

/// A keychain that does not answer whether an account is on this device rebinds nothing.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unreadable_keychain_rebinds_nothing() {
    let s = signed_in();
    bound_to_the_local_key(&s).await;
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    let heard = listen(&s);
    wire(&s);
    s.keychain.signing_unreadable.store(true, Ordering::SeqCst);

    open_sync(&s).await.expect_err("refused");

    untouched(&s, LOCAL, &heard);
}

/// A server that cannot give the account's verifier leaves the check unreachable: nothing acts on
/// an uncertain read.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unreachable_account_verifier_rebinds_nothing() {
    let s = signed_in();
    bound_to_the_local_key(&s).await;
    for _ in 0..4 {
        s.script.answer(500, json!({ "error": "INTERNAL" }));
    }
    let heard = listen(&s);
    wire(&s);

    open_sync(&s).await.expect_err("refused");

    assert!(
        s.script.called("/auth/key-verifier"),
        "the server was asked"
    );
    untouched(&s, LOCAL, &heard);
}

fn integrity_mark(s: &Signed) -> Option<Value> {
    s.config.read(|c| {
        c.get("sync")
            .and_then(|sync| sync.get("signedOutByIntegrity"))
            .cloned()
    })
}

/// An integrity sign-out over a device key that is not the account's: the vault is bound to the
/// account's key `MASTER` and holds an agent record under it, the keychain holds `LOCAL`, and the
/// check signs out keeping `LOCAL` (the refresh token and the device key go).
async fn signed_out_by_integrity() -> (Signed, Arc<Mutex<Vec<VaultRecoveryReason>>>) {
    let s = signed_in();
    bound_to(&s, MASTER).await;
    s.keychain
        .set(SecureStoreKey::MasterKey, LOCAL.to_vec())
        .unwrap();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyVerifier": verifier(MASTER) }),
    );
    let heard = listen(&s);
    let check = s.account.check_sync_integrity(&s.session).await.unwrap();
    assert_eq!(check, AccountKeyCheck::Mismatch);
    assert!(!s.keychain.has(SecureStoreKey::RefreshToken));
    assert!(!s.keychain.has(SecureStoreKey::DeviceSigningKey));
    assert_eq!(integrity_mark(&s), Some(json!(true)));
    (s, heard)
}

/// No credentials after an integrity sign-out is not "no account": the phrase can still restore
/// the vault's key. At the next launch the agent store opens over the kept key, which the vault
/// refuses, so the agent records the phrase restores stay and the error asks for recovery.
/// Electron rebinds here (`ipc/sync-core-handlers.ts:172-178`, `crypto/vault-key-state.ts:172`).
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn after_an_integrity_sign_out_the_kept_key_rebinds_nothing() {
    let (s, heard) = signed_out_by_integrity().await;
    let relaunched = Arc::new(
        AccountService::new(
            s.script.clone(),
            s.keychain.clone(),
            "https://sync.test".into(),
            device::descriptor("1.0.0"),
            s.config.clone(),
        )
        .unwrap(),
    );
    let (keys, vault) = (relaunched.at_rest_keys(), s.open.vault.clone());
    let runtime = tokio::runtime::Handle::current();
    let refused = tokio::task::spawn_blocking(move || {
        drop(AgentStore::open(
            StoreParts {
                vault: Arc::clone(&vault),
                keys: Arc::clone(&keys),
                device_id: "device-a".to_owned(),
                gate: EntitlementGate::new(watch::Sender::new(false).subscribe()),
                keychain_recovered: broadcast::Sender::new(4).subscribe(),
            },
            &runtime,
        ));
        keys.acquire(&vault).err().map(|error| error.to_string())
    })
    .await
    .unwrap()
    .expect("the kept key is refused");

    assert_eq!(
        classify_vault_key_error(&refused),
        VaultKeyErrorKind::RecoveryNeeded,
        "{refused}"
    );
    untouched(&s, MASTER, &heard);
}

/// A logout empties `sync`, the integrity mark with it: the next keyless device has no account.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_logout_clears_the_integrity_mark() {
    let (s, _heard) = signed_out_by_integrity().await;
    s.script.answer(200, json!({}));

    s.account.sign_out(&s.session).await.unwrap();

    assert_eq!(integrity_mark(&s), None);
}
