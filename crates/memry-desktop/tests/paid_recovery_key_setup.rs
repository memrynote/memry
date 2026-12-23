//! Paid-time E2EE recovery key setup tests:
//! - Free OTP sign-in registers a device without minting a `MasterKey` or calling `POST /auth/setup`
//! - Paid + `Unconfigured` delayed two-step setup (`begin`, `complete`, `cancel`, 409, transient retry, legacy key replacement + vault rebind)
//! - `check_device_keys` and `check_sync_integrity` safety for free, `SetupNeeded`, and legacy free devices
//! - `AgentStore` staying in memory without raising `VAULT_RECOVERY_NEEDED` for free / `SetupNeeded` devices

use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::auth::AuthState;
use memry_core::crypto::{keys, sodium};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::account::{
    AccountError, AccountKeyCheck, AccountService, DeviceKeyCheck, EncryptionState,
    VaultRecoveryReason, device,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, StoreParts};
use memry_desktop::registry::config::AppConfig;
use serde_json::{Value, json};
use tokio::sync::{broadcast, watch};

use crate::account_key_check::{listen, set_sync, verifier};
use crate::account_service::{Keychain, MASTER, Script, access_token, setup_token};
use crate::account_teardown::{Signed, signed_in};

struct Fixture {
    _dir: tempfile::TempDir,
    script: Arc<Script>,
    keychain: Arc<Keychain>,
    config: Arc<AppConfig>,
    service: AccountService,
}

fn fixture(keychain: Keychain) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let script = Arc::new(Script::default());
    let keychain = Arc::new(keychain);
    let service = AccountService::new(
        script.clone(),
        keychain.clone(),
        "https://sync.test".into(),
        device::descriptor("1.0.0"),
        config.clone(),
    )
    .unwrap();
    Fixture {
        _dir: dir,
        script,
        keychain,
        config,
        service,
    }
}

impl Fixture {
    fn sync(&self, key: &str) -> Value {
        self.config
            .read(|c| c.get("sync").and_then(|s| s.get(key)).cloned())
            .unwrap_or(Value::Null)
    }

    async fn otp_verify(
        &self,
        verify_extra: Value,
        registration: Option<&str>,
    ) -> Result<memry_desktop::account::OtpVerified, AccountError> {
        let mut answer = json!({ "success": true, "setupToken": setup_token() });
        answer
            .as_object_mut()
            .unwrap()
            .extend(verify_extra.as_object().unwrap().clone());
        self.script
            .answer(200, json!({ "success": true, "expiresIn": 600 }));
        self.script.answer(200, answer);
        if let Some(device) = registration {
            self.script.answer(
                200,
                json!({
                    "success": true, "deviceId": device,
                    "accessToken": access_token(device), "refreshToken": "refresh-1",
                }),
            );
        }
        self.service
            .request_otp("kaan@example.com".into())
            .await
            .unwrap();
        self.service.verify_otp("123456".into()).await
    }
}

fn held_public_key() -> String {
    let (public, _) = sodium::sign_seed_keypair(&[7; 32]).unwrap();
    keys::base64_encode(&public)
}

async fn open_agent_store_asking(s: &Signed) -> bool {
    let (keys, vault, account) = (
        s.account.at_rest_keys(),
        s.open.vault.clone(),
        s.account.clone(),
    );
    let vault_id = s.open.vault_id.clone();
    let runtime = tokio::runtime::Handle::current();
    tokio::task::spawn_blocking(move || {
        AgentStore::open(
            StoreParts {
                vault,
                vault_id,
                keys,
                device_id: "device-a".to_owned(),
                gate: EntitlementGate::new(watch::Sender::new(false).subscribe()),
                keychain_recovered: broadcast::Sender::new(4).subscribe(),
                vault_recovery: Arc::new(move |error| {
                    account.raise_vault_recovery_needed(error);
                }),
            },
            &runtime,
        )
        .history_persisted()
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn free_otp_sign_in_registers_without_master_key_or_auth_setup() {
    let f = fixture(Keychain::default());
    // Seed stale flags that a previous profile left behind; free sign-in clears them.
    f.config
        .update(|c| {
            c.insert(
                "sync".into(),
                json!({
                    "recoveryPhraseConfirmed": true,
                    "accountKeyVerifier": verifier(MASTER),
                }),
            );
            Ok::<_, memry_desktop::registry::config::ConfigError>(())
        })
        .unwrap();

    let verified = f
        .otp_verify(
            json!({
                "isNewUser": true,
                "needsSetup": true,
                "isPaid": false,
                "encryptionKeyState": "unconfigured",
            }),
            Some("free-device-1"),
        )
        .await
        .unwrap();

    assert_eq!(verified.device_id.as_deref(), Some("free-device-1"));
    assert!(!verified.needs_setup);
    assert!(!verified.needs_recovery_input);
    assert_eq!(verified.is_paid, Some(false));
    assert_eq!(verified.encryption_state, EncryptionState::NotRequired);
    assert!(!f.script.called("/auth/setup"));
    assert!(!f.keychain.has(SecureStoreKey::MasterKey));
    assert_eq!(f.sync("deviceId"), json!("free-device-1"));
    assert_eq!(f.sync("recoveryPhraseConfirmed"), Value::Null);
    assert_eq!(f.sync("accountKeyVerifier"), Value::Null);

    let info = f.service.info();
    assert!(info.signed_in);
    assert_eq!(info.device_id.as_deref(), Some("free-device-1"));
    assert_eq!(info.encryption_state, EncryptionState::NotRequired);
    assert_eq!(info.plan.as_deref(), Some("free"));
    assert!(!info.needs_recovery_confirmation);
}

#[tokio::test]
async fn paid_unconfigured_two_step_setup_publishes_only_on_complete_and_supports_cancel_and_retry()
{
    let f = fixture(Keychain::default());
    // Simulate a legacy free user who still has an old forgotten MasterKey in the keychain.
    f.keychain
        .set(SecureStoreKey::MasterKey, [1u8; 32].to_vec())
        .unwrap();

    let verified = f
        .otp_verify(
            json!({
                "isNewUser": false,
                "needsSetup": true,
                "isPaid": true,
                "encryptionKeyState": "unconfigured",
            }),
            Some("paid-device-1"),
        )
        .await
        .unwrap();

    assert_eq!(verified.device_id.as_deref(), Some("paid-device-1"));
    assert!(verified.needs_setup);
    assert!(!verified.needs_recovery_input);
    assert_eq!(verified.is_paid, Some(true));
    assert_eq!(verified.encryption_state, EncryptionState::SetupNeeded);
    assert!(!f.script.called("/auth/setup"));
    assert_eq!(
        f.service.info().encryption_state,
        EncryptionState::SetupNeeded
    );

    // Cancel clears the phrase and touches neither keychain nor server.
    let cancelled_phrase = f.service.begin_encryption_setup().unwrap();
    assert_eq!(cancelled_phrase.split_whitespace().count(), 24);
    assert!(!f.script.called("/auth/setup"));
    assert_eq!(
        f.keychain.get(SecureStoreKey::MasterKey).unwrap(),
        Some(vec![1u8; 32]),
        "begin must not touch the keychain"
    );
    f.service.cancel_encryption_setup();
    assert!(f.service.recovery_phrase().is_none());
    assert!(matches!(
        f.service.complete_encryption_setup().await,
        Err(AccountError::InvalidPhrase)
    ));

    // Begin again, fail with a transient server error (phrase stays intact for retry), then succeed.
    let phrase = f.service.begin_encryption_setup().unwrap();
    assert_eq!(phrase.split_whitespace().count(), 24);
    for _ in 0..4 {
        f.script.answer(500, json!({ "error": "INTERNAL" }));
    }
    assert!(f.service.complete_encryption_setup().await.is_err());
    assert_eq!(
        f.service.recovery_phrase().map(|p| p.to_string()),
        Some(phrase.clone()),
        "transient failure keeps the pending phrase for retry"
    );
    assert_eq!(
        f.keychain.get(SecureStoreKey::MasterKey).unwrap(),
        Some(vec![1u8; 32]),
        "failed publish must not overwrite the keychain"
    );

    f.script.answer(200, json!({ "success": true }));
    let device_id = f.service.complete_encryption_setup().await.unwrap();
    assert_eq!(device_id, "paid-device-1");
    assert!(f.service.recovery_phrase().is_none());

    // Confirm POST /auth/setup sent `confirmed: true` and the new key overwrote the legacy key.
    let setup_body = f
        .script
        .requests()
        .into_iter()
        .rev()
        .find(|(method, path, _)| method == "POST" && path == "/auth/setup")
        .map(|(_, _, body)| body)
        .expect("POST /auth/setup request");
    assert_eq!(setup_body["confirmed"], json!(true));
    let new_master = f.keychain.get(SecureStoreKey::MasterKey).unwrap().unwrap();
    assert_ne!(new_master, vec![1u8; 32], "replaced the legacy key");
    assert_eq!(
        setup_body["keyVerifier"],
        json!(keys::account_key_verifier(&new_master).unwrap())
    );
    assert_eq!(f.sync("recoveryPhraseConfirmed"), json!(true));
    assert_eq!(
        f.sync("entitlement")["encryptionKeyState"],
        json!("configured")
    );

    let info = f.service.info();
    assert!(info.signed_in);
    assert_eq!(info.encryption_state, EncryptionState::Ready);
}

#[tokio::test]
async fn complete_encryption_setup_on_409_clears_phrase_marks_configured_and_reports_conflict() {
    let f = fixture(Keychain::default());
    // Even if this device held a stale legacy free MasterKey, a 409 must drop it so `info()`
    // reports `UnlockNeeded` rather than `Ready` with a key no other device can read.
    f.keychain
        .set(SecureStoreKey::MasterKey, [1u8; 32].to_vec())
        .unwrap();
    f.otp_verify(
        json!({
            "needsSetup": true,
            "isPaid": true,
            "encryptionKeyState": "unconfigured",
        }),
        Some("paid-device-2"),
    )
    .await
    .unwrap();

    let _phrase = f.service.begin_encryption_setup().unwrap();
    f.script.answer(409, json!({ "error": "ALREADY_SET_UP" }));

    let error = f.service.complete_encryption_setup().await.unwrap_err();
    assert!(matches!(error, AccountError::SetupConflict), "{error:?}");
    assert!(f.service.recovery_phrase().is_none());
    assert!(!f.keychain.has(SecureStoreKey::MasterKey));
    assert_eq!(
        f.sync("entitlement")["encryptionKeyState"],
        json!("configured")
    );

    let info = f.service.info();
    assert!(info.signed_in);
    assert_eq!(info.encryption_state, EncryptionState::UnlockNeeded);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn check_device_keys_keeps_free_and_setup_needed_devices_without_master_key() {
    // Free signed-in device without MasterKey stays signed in.
    let s = signed_in();
    set_sync(
        &s,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "signingPublicKey": held_public_key(),
            "entitlement": {
                "isPaid": false,
                "plan": "free",
                "status": "inactive",
                "encryptionKeyState": "unconfigured",
            },
        }),
    );
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    assert_eq!(
        s.account.check_device_keys(&s.session).await.unwrap(),
        DeviceKeyCheck::Kept
    );
    assert_eq!(s.account.session().state(), AuthState::Registered);

    // Missing DeviceSigningKey on a free device still signs out.
    s.keychain.delete(SecureStoreKey::DeviceSigningKey).unwrap();
    assert_eq!(
        s.account.check_device_keys(&s.session).await.unwrap(),
        DeviceKeyCheck::SignedOut
    );
    assert_eq!(s.account.session().state(), AuthState::SignedOut);

    // Paid + SetupNeeded device without MasterKey stays signed in.
    let s2 = signed_in();
    set_sync(
        &s2,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "signingPublicKey": held_public_key(),
            "entitlement": {
                "isPaid": true,
                "plan": "plus",
                "status": "active",
                "encryptionKeyState": "unconfigured",
            },
        }),
    );
    s2.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    assert_eq!(
        s2.account.check_device_keys(&s2.session).await.unwrap(),
        DeviceKeyCheck::Kept
    );
    assert_eq!(s2.account.session().state(), AuthState::Registered);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn integrity_check_stands_down_for_unconfigured_legacy_free_user_even_with_mismatched_key() {
    // Case 1: cached `encryptionKeyState == "unconfigured"` with old forgotten MasterKey.
    let s = signed_in();
    set_sync(
        &s,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "accountKeyVerifier": verifier([1; 32]),
            "entitlement": {
                "isPaid": true,
                "plan": "plus",
                "status": "active",
                "encryptionKeyState": "unconfigured",
            },
        }),
    );
    let heard = listen(&s);
    assert_eq!(
        s.account.check_sync_integrity(&s.session).await.unwrap(),
        AccountKeyCheck::Unknown
    );
    assert_eq!(s.account.session().state(), AuthState::Registered);
    assert!(heard.lock().unwrap().is_empty());

    // Case 2: uncached `encryptionKeyState`, server returns HTTP 200 with
    // `encryptionKeyState: "unconfigured"` (legacy free user before cold billing completes).
    let s2 = signed_in();
    set_sync(
        &s2,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
        }),
    );
    s2.script.answer(
        200,
        json!({
            "kdfSalt": BASE64.encode([7u8; 16]),
            "keyVerifier": verifier([1; 32]),
            "encryptionKeyState": "unconfigured",
        }),
    );
    let heard2 = listen(&s2);
    assert_eq!(
        s2.account.check_sync_integrity(&s2.session).await.unwrap(),
        AccountKeyCheck::Unknown
    );
    assert_eq!(s2.account.session().state(), AuthState::Registered);
    assert!(heard2.lock().unwrap().is_empty());

    // Case 3: once another device confirms a new paid key (`encryptionKeyState: "configured"`),
    // the second device holding the old forgotten MasterKey gets `Mismatch` + recovery prompt.
    let s3 = signed_in();
    set_sync(
        &s3,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "entitlement": {
                "isPaid": true,
                "plan": "plus",
                "status": "active",
                "encryptionKeyState": "configured",
            },
        }),
    );
    s3.script.answer(
        200,
        json!({
            "kdfSalt": BASE64.encode([7u8; 16]),
            "keyVerifier": verifier([2; 32]),
            "encryptionKeyState": "configured",
        }),
    );
    let heard3 = listen(&s3);
    assert_eq!(
        s3.account.check_sync_integrity(&s3.session).await.unwrap(),
        AccountKeyCheck::Mismatch
    );
    assert_eq!(
        *heard3.lock().unwrap(),
        vec![VaultRecoveryReason::VaultKeyMismatch]
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn agent_store_stays_silent_for_free_and_setup_needed_accounts_without_master_key() {
    // Free signed-in account with no MasterKey -> falls back to memory, NO recovery dialog.
    let s_free = signed_in();
    set_sync(
        &s_free,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "entitlement": {
                "isPaid": false,
                "plan": "free",
                "status": "inactive",
                "encryptionKeyState": "unconfigured",
            },
        }),
    );
    s_free.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let heard_free = listen(&s_free);
    assert!(!open_agent_store_asking(&s_free).await);
    assert!(heard_free.lock().unwrap().is_empty());

    // Paid + SetupNeeded account with no MasterKey -> falls back to memory, NO recovery dialog.
    let s_setup = signed_in();
    set_sync(
        &s_setup,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "entitlement": {
                "isPaid": true,
                "plan": "plus",
                "status": "active",
                "encryptionKeyState": "unconfigured",
            },
        }),
    );
    s_setup.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let heard_setup = listen(&s_setup);
    assert!(!open_agent_store_asking(&s_setup).await);
    assert!(heard_setup.lock().unwrap().is_empty());

    // Paid + Configured account with missing MasterKey -> DOES raise MasterKeyMissing.
    let s_configured = signed_in();
    set_sync(
        &s_configured,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "entitlement": {
                "isPaid": true,
                "plan": "plus",
                "status": "active",
                "encryptionKeyState": "configured",
            },
        }),
    );
    s_configured
        .keychain
        .delete(SecureStoreKey::MasterKey)
        .unwrap();
    let heard_configured = listen(&s_configured);
    assert!(!open_agent_store_asking(&s_configured).await);
    assert_eq!(
        *heard_configured.lock().unwrap(),
        vec![VaultRecoveryReason::MasterKeyMissing]
    );
}
