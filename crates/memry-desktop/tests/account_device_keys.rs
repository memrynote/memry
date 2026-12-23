//! The device-key steps of the launch integrity check (#3536, Electron
//! `ipc/sync-core-handlers.ts:106-160`), over a real `AccountService`, vault and
//! `memry-config.json` through the shell's attach step: a registered device whose master key or
//! signing key is gone, or whose signing key is not the one it registered, signs out the
//! `integrity` way and never attaches sync; a key read that fails acts on nothing.

use std::sync::atomic::Ordering;

use memry_core::api::auth::AuthState;
use memry_core::crypto::{keys, sodium};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::account::VaultRecoveryReason;
use memry_desktop::account::sync_attach::AttachTrigger;
use serde_json::{Value, json};
use tracing::instrument::WithSubscriber as _;

use crate::account_key_check::{Attach, listen, set_sync, verifier};
use crate::account_service::MASTER;
use crate::account_teardown::{ALL, Signed, count, signed_in};
use crate::vault_app_move_open::Log;

/// The public half of `Keychain::holding_keys`' signing key, as recorded at registration.
fn held_public_key() -> String {
    let (public, _) = sodium::sign_seed_keypair(&[7; 32]).unwrap();
    keys::base64_encode(&public)
}

fn registered_under(s: &Signed, signing_public_key: Option<String>) {
    let mut sync = json!({ "email": "a@b.c", "deviceId": "server-device",
                           "recoveryPhraseConfirmed": true, "accountKeyConfirmed": true,
                           "accountKeyVerifier": verifier(MASTER) });
    if let Some(key) = signing_public_key {
        sync["signingPublicKey"] = Value::from(key);
    }
    set_sync(s, sync);
}

/// `cleanupLocalSyncState`: the integrity teardown that keeps the queue and the history, with no
/// server call and no recovery prompt.
fn assert_signed_out_keeping_the_queue(s: &Signed) {
    assert_eq!(s.account.session().state(), AuthState::SignedOut);
    for key in ALL.into_iter().filter(|k| *k != SecureStoreKey::MasterKey) {
        assert!(!s.keychain.has(key), "{key:?} remains");
    }
    assert!(!s.script.called("/auth/logout"));
    assert_eq!(count(&s.open, "outbox"), 2, "queued edits stay");
    assert_eq!(count(&s.open, "sync_history"), 1, "history stays");
    let device = s
        .config
        .read(|c| c.get("sync").and_then(|s| s.get("deviceId")).cloned());
    assert_eq!(device, None);
}

async fn launch(s: &Signed) -> Attach {
    let attach = Attach::new(s);
    attach.run(s, AttachTrigger::Launch).await.unwrap();
    attach
}

/// `sync-core-handlers.ts:108-116`: a registered device whose master key is gone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_registered_device_without_its_master_key_signs_out_at_launch() {
    let s = signed_in();
    registered_under(&s, Some(held_public_key()));
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let heard = listen(&s);

    let attach = launch(&s).await;

    assert_eq!(attach.attaches(), 0);
    assert_signed_out_keeping_the_queue(&s);
    assert!(
        heard.lock().unwrap().is_empty(),
        "Electron raises no prompt"
    );
}

/// `sync-core-handlers.ts:118-131`: a registered device whose signing key is gone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_registered_device_without_its_signing_key_signs_out_at_launch() {
    let s = signed_in();
    registered_under(&s, Some(held_public_key()));
    s.keychain.delete(SecureStoreKey::DeviceSigningKey).unwrap();

    let attach = launch(&s).await;

    assert_eq!(attach.attaches(), 0);
    assert_signed_out_keeping_the_queue(&s);
    assert!(s.keychain.has(SecureStoreKey::MasterKey));
}

/// `sync-core-handlers.ts:133-158` (#2218): the server holds the key this device registered
/// with, so a different key in the keychain can never sign a push it accepts.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_signing_key_other_than_the_registered_one_signs_out_at_launch() {
    let s = signed_in();
    let (other, _) = sodium::sign_seed_keypair(&[8; 32]).unwrap();
    registered_under(&s, Some(keys::base64_encode(&other)));
    let heard = listen(&s);

    let attach = launch(&s).await;

    assert_eq!(attach.attaches(), 0);
    assert_signed_out_keeping_the_queue(&s);
    assert!(s.keychain.has(SecureStoreKey::MasterKey));
    assert!(heard.lock().unwrap().is_empty());
}

/// The registered key, or none recorded (Electron's null `signingPublicKey` column), attaches.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_registered_signing_key_or_none_recorded_attaches() {
    for recorded in [Some(held_public_key()), None] {
        let s = signed_in();
        registered_under(&s, recorded);

        let attach = launch(&s).await;

        assert_eq!(attach.attaches(), 1);
        assert_eq!(s.account.session().state(), AuthState::Registered);
        for key in ALL {
            assert!(s.keychain.has(key), "{key:?} was deleted");
        }
    }
}

/// `readKeyForIntegrity`: a signing key read that fails is never an absent key. The integrity
/// check stands down and sync attaches through the account check alone.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_unreadable_signing_key_deletes_nothing() {
    let s = signed_in();
    let (other, _) = sodium::sign_seed_keypair(&[8; 32]).unwrap();
    registered_under(&s, Some(keys::base64_encode(&other)));
    s.keychain.signing_unreadable.store(true, Ordering::SeqCst);

    let attach = launch(&s).await;

    assert_eq!(attach.attaches(), 1);
    assert_eq!(s.account.session().state(), AuthState::Registered);
    for key in ALL {
        assert!(s.keychain.has(key), "{key:?} was deleted");
    }
}

/// `getDevicePublicKey` throws on a signing key that is not 64 bytes, and `checkSyncIntegrity`'s
/// catch ends it before the account step: the session stays, and the runtime's account check
/// asks for recovery on a wrong master key instead of the launch's integrity sign-out.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_malformed_signing_key_skips_the_integrity_check_and_keeps_the_session() {
    let s = signed_in();
    set_sync(
        &s,
        json!({ "email": "a@b.c", "deviceId": "server-device", "recoveryPhraseConfirmed": true,
                "accountKeyConfirmed": true, "accountKeyVerifier": verifier([1; 32]),
                "signingPublicKey": held_public_key() }),
    );
    s.keychain
        .set(SecureStoreKey::DeviceSigningKey, vec![7; 32])
        .unwrap();
    let heard = listen(&s);
    let log = Log::default();
    let subscriber = tracing_subscriber::fmt()
        .with_writer(log.clone())
        .with_ansi(false)
        .finish();

    let attach = launch(&s).with_subscriber(subscriber).await;

    assert_eq!(attach.attaches(), 0);
    assert_eq!(s.account.session().state(), AuthState::Registered);
    assert_eq!(
        *heard.lock().unwrap(),
        vec![VaultRecoveryReason::VaultKeyMismatch]
    );
    for key in ALL {
        assert!(s.keychain.has(key), "{key:?} was deleted");
    }
    let log = log.text();
    assert!(
        log.contains("skipped: the device signing key is malformed"),
        "{log}"
    );
    assert!(!log.contains("keychain did not answer"), "{log}");
}

/// The device-key steps run at launch only: a later attach (sign-in, phrase, link, repair) with a
/// signing key gone signs nothing out, as Electron's `startSyncRuntime` does not.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_flow_attach_never_runs_the_device_key_steps() {
    let s = signed_in();
    registered_under(&s, Some(held_public_key()));
    s.keychain.delete(SecureStoreKey::DeviceSigningKey).unwrap();
    let attach = Attach::new(&s);

    attach.run(&s, AttachTrigger::Flow).await.unwrap();

    assert_eq!(s.account.session().state(), AuthState::Registered);
    assert!(s.keychain.has(SecureStoreKey::MasterKey));
}
