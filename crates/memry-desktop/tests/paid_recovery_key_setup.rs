//! Paid-time E2EE recovery key setup tests:
//! - Free OTP sign-in registers a device without minting a `MasterKey` or calling `POST /auth/setup`
//! - Paid + `Unconfigured` delayed two-step setup (`begin`, `complete`, `cancel`, 409, transient retry, legacy key replacement + vault rebind)
//! - `check_device_keys` and `check_sync_integrity` safety for free, `SetupNeeded`, and legacy free devices
//! - `AgentStore` staying in memory without raising `VAULT_RECOVERY_NEEDED` for free / `SetupNeeded` devices

use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::auth::AuthState;
use memry_core::crypto::{keys, sodium};
use memry_core::protocol::linking;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::account::{
    AccountError, AccountKeyCheck, AccountService, DeviceKeyCheck, EncryptionState, LinkPoll,
    VaultRecoveryReason, device,
};
use memry_desktop::agent::store::gate::EntitlementGate;
use memry_desktop::agent::store::{AgentStore, StoreParts};
use memry_desktop::billing::dto::{BillingStatusDto, BillingStatusResult, EncryptionKeyStateDto};
use memry_desktop::billing::{BillingService, CheckoutPage, OpenFailed, UrlOpener};
use memry_desktop::registry::config::AppConfig;
use memry_desktop::sync::gate::{
    AuthFacts, Entitlement, GateDecision, KeySetupState, SyncNotStartedReason, SyncStartGate,
    VaultBinding, evaluate,
};
use serde_json::{Value, json};
use tokio::sync::{broadcast, mpsc, watch};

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

    // Paid + Configured + UnlockNeeded (this device never unlocked a key) -> stays silent in
    // memory, NO spurious VAULT_RECOVERY_NEEDED dialog.
    let s_unlock = signed_in();
    set_sync(
        &s_unlock,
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
    s_unlock.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    assert_eq!(
        s_unlock.account.info().encryption_state,
        EncryptionState::UnlockNeeded
    );
    let heard_unlock = listen(&s_unlock);
    assert!(!open_agent_store_asking(&s_unlock).await);
    assert!(
        heard_unlock.lock().unwrap().is_empty(),
        "UnlockNeeded must not trigger a spurious VAULT_RECOVERY_NEEDED prompt"
    );

    // Paid + Configured account that previously held a confirmed MasterKey on this device, now
    // missing from the keychain -> DOES raise MasterKeyMissing.
    let s_configured = signed_in();
    set_sync(
        &s_configured,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "accountKeyConfirmed": true,
            "accountKeyVerifier": verifier(MASTER),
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

struct NoOpBrowser;

impl UrlOpener for NoOpBrowser {
    fn open(&self, _url: &str) -> Result<(), OpenFailed> {
        Ok(())
    }
}

fn billing_for(s: &Signed) -> Arc<BillingService> {
    Arc::new(BillingService::new(
        s.account.clone(),
        s.config.clone(),
        Arc::new(NoOpBrowser),
        s.session.clone(),
        None,
        tokio::runtime::Handle::current(),
        CheckoutPage::default(),
    ))
}

fn billing_payload(plan: &str, status: &str, key_state: Option<&str>) -> Value {
    let mut body = json!({
        "plan": plan,
        "cadence": "monthly",
        "status": status,
        "source": "paddle",
        "email": "a@b.c",
        "limits": {
            "storageLimit": 1_073_741_824,
            "maxFileSize": 5_242_880,
            "maxVaults": 3,
            "versionHistoryDays": 30,
        },
        "usage": { "storageUsed": 0 },
        "expiresAt": null,
        "canManageBilling": true,
    });
    if let Some(state) = key_state {
        body["encryptionKeyState"] = json!(state);
    }
    body
}

fn now_ms() -> i64 {
    i64::try_from(
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_millis(),
    )
    .unwrap()
}

fn watch_billing(billing: &BillingService) -> mpsc::UnboundedReceiver<BillingStatusDto> {
    let (tx, rx) = mpsc::unbounded_channel();
    billing.set_on_status_changed(Arc::new(move |dto| {
        let _ = tx.send(dto);
    }));
    rx
}

/// C1 (negative): legacy free install holding stale `MasterKey` + cached `accountKeyVerifier`
/// (without `accountKeyConfirmed: true`) whose key was replaced by Device B runs a live
/// `GET /auth/key-verifier` check when billing sees `Configured`, purges the stale `MasterKey`,
/// keeps `SyncStartGate` closed (`Pending`), emits `BillingStatusChangedEvent`, and reports
/// `EncryptionState::UnlockNeeded` — never syncing under the replaced key.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn c1_legacy_free_stale_key_replaced_by_device_b_purges_and_never_syncs() {
    let s = signed_in();
    let stale_key = [1u8; 32];
    let device_b_key = [2u8; 32];
    s.keychain
        .set(SecureStoreKey::MasterKey, stale_key.to_vec())
        .unwrap();
    set_sync(
        &s,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "accountKeyVerifier": verifier(stale_key),
            "entitlement": {
                "isPaid": false,
                "plan": "free",
                "status": "inactive",
                "cachedAt": now_ms(),
            },
        }),
    );

    let billing = billing_for(&s);
    let mut events = watch_billing(&billing);
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(VaultBinding::Bound);

    // Cold-launch check sees Device B upgraded and configured a replacement key.
    s.script
        .answer(200, billing_payload("plus", "active", Some("configured")));
    s.script.answer(
        200,
        json!({
            "kdfSalt": BASE64.encode([9u8; 16]),
            "keyVerifier": verifier(device_b_key),
            "encryptionKeyState": "configured",
        }),
    );

    billing.attach_gate(&gate);
    let emitted = events.recv().await.expect("BillingStatusChangedEvent");
    assert_eq!(
        emitted.encryption_key_state,
        Some(EncryptionKeyStateDto::Configured)
    );

    assert!(s.script.called("/auth/key-verifier"));
    assert!(
        !s.keychain.has(SecureStoreKey::MasterKey),
        "stale legacy MasterKey must be purged from keychain"
    );
    assert_eq!(
        s.config.read(|c| c
            .get("sync")
            .and_then(|s| s.get("accountKeyVerifier"))
            .cloned()),
        None
    );
    assert!(!s.account.is_account_key_confirmed());
    assert_eq!(
        s.config.read(|c| {
            c.get("sync")
                .and_then(|s| s.get("entitlement"))
                .and_then(|e| e.get("encryptionKeyState"))
                .cloned()
        }),
        Some(json!("configured"))
    );
    assert_eq!(gate.key_setup_state(), KeySetupState::Pending);
    let legacy_auth = AuthFacts {
        signed_in: true,
        key_verified: true,
        recovery_confirmed: true,
        keychain_unavailable: false,
    };
    assert_eq!(
        evaluate(&gate.inputs(legacy_auth)),
        GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired),
        "gate must stay closed even if a stale key remained"
    );
    assert_eq!(
        s.account.info().encryption_state,
        EncryptionState::UnlockNeeded
    );
    assert!(!s.account.is_encryption_ready());

    // Offline/unreachable verifier on an unconfirmed local key also holds the gate in Pending.
    let s2 = signed_in();
    s2.keychain
        .set(SecureStoreKey::MasterKey, stale_key.to_vec())
        .unwrap();
    set_sync(
        &s2,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "accountKeyVerifier": verifier(stale_key),
        }),
    );
    let billing2 = billing_for(&s2);
    let mut events2 = watch_billing(&billing2);
    let gate2 = Arc::new(SyncStartGate::default());
    gate2.set_binding(VaultBinding::Bound);
    s2.script
        .answer(200, billing_payload("plus", "active", Some("configured")));
    for _ in 0..4 {
        s2.script.answer(500, json!({ "error": "INTERNAL" }));
    }
    billing2.attach_gate(&gate2);
    let _ = events2.recv().await.expect("BillingStatusChangedEvent");
    assert_eq!(gate2.key_setup_state(), KeySetupState::Pending);
    assert!(s2.keychain.has(SecureStoreKey::MasterKey));
    assert_eq!(
        evaluate(&gate2.inputs(legacy_auth)),
        GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
    );
}

/// C1 (positive): pre-upgrade paid user without `accountKeyConfirmed` whose local `MasterKey`
/// matches live `GET /auth/key-verifier` stamps `accountKeyConfirmed = true`, opens the gate
/// (`Ready`), and needs zero further live verifier checks on subsequent billing refreshes.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn c1_pre_upgrade_paid_matching_key_stamps_confirmed_and_opens_gate() {
    let s = signed_in();
    set_sync(
        &s,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "accountKeyVerifier": verifier(MASTER),
            "entitlement": {
                "isPaid": true,
                "plan": "plus",
                "status": "active",
                "cachedAt": now_ms(),
            },
        }),
    );
    assert!(!s.account.is_account_key_confirmed());

    let billing = billing_for(&s);
    let mut events = watch_billing(&billing);
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(VaultBinding::Bound);

    s.script
        .answer(200, billing_payload("plus", "active", Some("configured")));
    s.script.answer(
        200,
        json!({
            "kdfSalt": BASE64.encode([7u8; 16]),
            "keyVerifier": verifier(MASTER),
            "encryptionKeyState": "configured",
        }),
    );
    billing.attach_gate(&gate);
    let _ = events.recv().await.expect("BillingStatusChangedEvent");

    assert_eq!(s.script.count("/auth/key-verifier"), 1);
    assert!(s.account.is_account_key_confirmed());
    assert_eq!(gate.entitlement(), Entitlement::Entitled);
    assert_eq!(gate.key_setup_state(), KeySetupState::Configured);
    assert_eq!(s.account.info().encryption_state, EncryptionState::Ready);
    assert!(s.account.is_encryption_ready());
    let auth = AuthFacts {
        signed_in: true,
        key_verified: true,
        recovery_confirmed: true,
        keychain_unavailable: false,
    };
    assert_eq!(evaluate(&gate.inputs(auth)), GateDecision::Start);

    // Subsequent billing status reuses the confirmed flag with zero extra `/auth/key-verifier` calls.
    s.script
        .answer(200, billing_payload("plus", "active", Some("configured")));
    assert!(matches!(
        billing.status().await.unwrap(),
        BillingStatusResult::Status(_)
    ));
    assert_eq!(s.script.count("/auth/key-verifier"), 1);
}

/// C3: `SyncStartGate::set_billing` updates entitlement and key setup atomically in one
/// notification (never leaking `(Entitled, Unknown)`), and `attach_gate` on a cold unconfirmed
/// cache holds `KeySetupState::Pending` until `resolve_for_sync_start` resolves it.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn c3_atomic_set_billing_and_cold_cache_attach_gate_hold_pending() {
    // 1. Atomic set_billing emits a single watch notification and never leaks `Start`.
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(VaultBinding::Bound);
    let mut rx = gate.subscribe();
    let v0 = *rx.borrow_and_update();
    let auth = AuthFacts {
        signed_in: true,
        key_verified: true,
        recovery_confirmed: true,
        keychain_unavailable: false,
    };
    gate.set_billing(Entitlement::Entitled, KeySetupState::Unconfigured);
    assert_eq!(*rx.borrow_and_update(), v0 + 1);
    assert_eq!(
        evaluate(&gate.inputs(auth)),
        GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
    );

    // 2. Cold cache (`sync.entitlement` absent, `accountKeyConfirmed` absent) holds Pending.
    let s = signed_in();
    set_sync(
        &s,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
        }),
    );
    let billing = billing_for(&s);
    let mut events = watch_billing(&billing);
    let cold_gate = Arc::new(SyncStartGate::default());
    cold_gate.set_binding(VaultBinding::Bound);
    let release = s
        .script
        .held_answer(200, billing_payload("plus", "active", Some("unconfigured")));

    billing.attach_gate(&cold_gate);
    assert_eq!(cold_gate.entitlement(), Entitlement::Unknown);
    assert_eq!(cold_gate.key_setup_state(), KeySetupState::Pending);
    assert_eq!(
        evaluate(&cold_gate.inputs(auth)),
        GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
    );

    while !s.script.called("/auth/billing") {
        tokio::task::yield_now().await;
    }
    assert_eq!(cold_gate.key_setup_state(), KeySetupState::Pending);
    release.notify_one();
    let _ = events.recv().await.expect("BillingStatusChangedEvent");
    assert_eq!(cold_gate.entitlement(), Entitlement::Entitled);
    assert_eq!(cold_gate.key_setup_state(), KeySetupState::Unconfigured);
    assert_eq!(
        evaluate(&cold_gate.inputs(auth)),
        GateDecision::NotStarted(SyncNotStartedReason::EncryptionSetupRequired)
    );
}

async fn approved_qr(s: &Signed, reset: Option<&str>) -> &'static str {
    approved_qr_with_resets(s, reset, reset).await
}

async fn approved_qr_with_resets(
    s: &Signed,
    reset: Option<&str>,
    at_finalize: Option<&str>,
) -> &'static str {
    // Build an approver's ephemeral keypair + QR payload.
    let (approver_pub, approver_sec) = linking::ephemeral_keypair().unwrap();
    let session_id = "2b2ad7c7-c177-4c89-bae7-8d01ec853224";
    let expires_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    let qr = json!({
        "sessionId": session_id,
        "ephemeralPublicKey": BASE64.encode(&approver_pub),
        "linkingSecret": BASE64.encode([5u8; 32]),
        "expiresAt": expires_at,
    })
    .to_string();

    // 1. Scan uses the registered session's bearer access token, not a setup token.
    s.script.answer(200, json!({ "success": true }));
    let scanned = s.account.link_via_qr(qr).await.unwrap();
    assert_eq!(scanned.session_id, session_id);
    assert_eq!(
        s.script.last_bearer("/auth/linking/scan"),
        Some(format!("Bearer {}", access_token("server-device")))
    );

    // 2. Approver seals `MASTER` under the derived linking subkeys.
    let scan_body = s
        .script
        .requests()
        .into_iter()
        .rev()
        .find(|(_, path, _)| path == "/auth/linking/scan")
        .map(|(_, _, body)| body)
        .expect("scan request");
    let new_pub = BASE64
        .decode(scan_body["newDevicePublicKey"].as_str().unwrap())
        .unwrap();
    let shared = linking::shared_secret(&approver_sec, &new_pub).unwrap();
    let subkeys = linking::derive_subkeys(&shared).unwrap();
    let nonce = sodium::random_bytes(24);
    let (block, key_confirm) =
        linking::send_master_key(session_id, &MASTER, &subkeys, &nonce).unwrap();

    // Script `POST /auth/linking/complete`, then two `GET /auth/key-verifier` reads (once in
    // `complete_linking_qr` before vault choice, once inside `finalize_link`).
    let key_material = json!({
        "kdfSalt": BASE64.encode([7u8; 16]),
        "keyVerifier": verifier(MASTER),
        "pendingResetId": reset,
        "encryptionKeyState": "configured",
    });
    s.script.answer(
        200,
        json!({
            "encryptedMasterKey": block.encrypted_master_key_b64,
            "encryptedKeyNonce": block.encrypted_key_nonce_b64,
            "keyConfirm": BASE64.encode(key_confirm),
        }),
    );
    s.script.answer(200, key_material.clone());
    let mut current = key_material;
    current["pendingResetId"] = json!(at_finalize);
    s.script.answer(200, current);

    session_id
}

#[tokio::test]
async fn finalizing_a_qr_does_not_cancel_a_replacement_reset() {
    let s = signed_in();
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let id = approved_qr_with_resets(&s, Some("original"), Some("replacement")).await;
    s.account.complete_linking_qr(&s.session, id).await.unwrap();
    s.script.answer(409, json!({ "error": "Reset changed" }));
    assert!(matches!(
        s.account.finalize_linking_qr(id, None).await,
        Err(AccountError::ResetCancellationUnconfirmed)
    ));
    let requests = s.script.requests();
    let ids: Vec<_> = requests
        .iter()
        .filter(|(_, path, _)| path == "/auth/reset/cancel")
        .map(|(_, _, body)| &body["requestId"])
        .collect();
    assert_eq!(ids, [&json!("original")]);
    assert!(s.keychain.has(SecureStoreKey::MasterKey));
}

#[tokio::test]
async fn a_lost_qr_cancellation_reply_finishes_once_after_live_verification() {
    let s = signed_in();
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let id = approved_qr(&s, Some("pending")).await;
    s.account.complete_linking_qr(&s.session, id).await.unwrap();
    s.script.answer(409, json!({ "error": "RESET_CONFLICT" }));
    assert!(matches!(
        s.account.finalize_linking_qr(id, None).await,
        Err(AccountError::ResetCancellationUnconfirmed)
    ));
    for key in [[17u8; 32], MASTER] {
        s.script.answer(200, json!({ "state": "none" }));
        s.script.answer(
            200,
            json!({
                "kdfSalt": BASE64.encode([7u8; 16]),
                "keyVerifier": verifier(key),
                "encryptionKeyState": "configured",
            }),
        );
        let result = s.account.resolve_cloud_reset(None).await;
        if key != MASTER {
            assert!(matches!(
                result,
                Err(AccountError::ResetCancellationUnconfirmed)
            ));
        } else {
            assert_eq!(result.unwrap().1.as_deref(), Some("server-device"));
        }
    }
    assert_eq!(
        s.config
            .read(|c| c["sync"]["recoveryPhraseConfirmed"].clone()),
        json!(true)
    );
    s.script.answer(200, json!({ "state": "none" }));
    assert!(
        s.account
            .resolve_cloud_reset(None)
            .await
            .unwrap()
            .1
            .is_none()
    );
}

#[tokio::test]
async fn abandoning_a_qr_poll_before_the_screen_accepts_it_keeps_the_reset() {
    let s = signed_in();
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    let session_id = approved_qr(&s, Some("pending")).await;
    s.script.answer(200, json!({ "state": "none" }));
    let poll = s
        .account
        .complete_linking_qr(&s.session, session_id)
        .await
        .unwrap();
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    s.account.cancel_linking_qr(session_id).await;
    assert!(
        s.account
            .finalize_linking_qr(session_id, None)
            .await
            .is_err()
    );
    assert!(!s.script.called("/auth/reset/cancel"));
    assert!(!s.keychain.has(SecureStoreKey::MasterKey));
}

#[tokio::test]
async fn qr_key_storage_failure_leaves_the_reset_scheduled() {
    let s = signed_in();
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    s.keychain.refuse_set(&[SecureStoreKey::MasterKey]);
    let session_id = approved_qr(&s, Some("pending")).await;
    s.script.answer(200, json!({ "state": "none" }));
    let poll = s
        .account
        .complete_linking_qr(&s.session, session_id)
        .await
        .unwrap();
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    assert!(
        s.account
            .finalize_linking_qr(session_id, None)
            .await
            .is_err()
    );
    assert!(!s.script.called("/auth/reset/cancel"));
    assert!(!s.keychain.has(SecureStoreKey::MasterKey));
}

/// H1: an already-registered (`AuthState::Registered`) device in `UnlockNeeded` with NO setup
/// token can scan a linking QR code, verify the transferred master key via `GET /auth/key-verifier`
/// (never `/auth/recovery-info` or `POST /auth/devices`), store `MasterKey`, clear `AtRestKeys`,
/// and flip `SyncStartGate` + `BillingStatusChangedEvent` to `Configured`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn h1_registered_device_qr_linking_succeeds_without_setup_token() {
    let s = signed_in();
    // Simulate a registered paid device awaiting unlock: no MasterKey, no SetupToken.
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    s.keychain.delete(SecureStoreKey::SetupToken).unwrap();
    set_sync(
        &s,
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
    assert_eq!(s.account.session().state(), AuthState::Registered);
    assert_eq!(
        s.account.info().encryption_state,
        EncryptionState::UnlockNeeded
    );

    let billing = billing_for(&s);
    let mut events = watch_billing(&billing);
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(VaultBinding::Bound);
    // Attach gate and populate `last_status` under this term so the observer updates both `gate`
    // and emits `BillingStatusChangedEvent` when QR linking finalizes.
    s.script
        .answer(200, billing_payload("plus", "active", Some("unconfigured")));
    billing.attach_gate(&gate);
    let initial = events.recv().await.expect("initial billing status");
    assert_eq!(
        initial.encryption_key_state,
        Some(EncryptionKeyStateDto::Unconfigured)
    );
    assert_eq!(gate.key_setup_state(), KeySetupState::Unconfigured);

    let session_id = approved_qr(&s, None).await;
    let poll = s
        .account
        .complete_linking_qr(&s.session, session_id)
        .await
        .unwrap();
    assert_eq!(poll, LinkPoll::Linked { vaults: None });
    assert!(!s.keychain.has(SecureStoreKey::MasterKey));
    let device_id = s
        .account
        .finalize_linking_qr(session_id, None)
        .await
        .unwrap();
    assert_eq!(device_id, "server-device");
    assert!(!s.script.called("/auth/recovery-info"));
    assert!(!s.script.called("/auth/devices"));
    assert!(s.script.called("/auth/key-verifier"));
    assert_eq!(
        s.keychain.get(SecureStoreKey::MasterKey).unwrap(),
        Some(MASTER.to_vec())
    );
    assert!(s.account.is_account_key_confirmed());
    assert_eq!(
        s.config.read(|c| c
            .get("sync")
            .and_then(|s| s.get("recoveryPhraseConfirmed"))
            .cloned()),
        Some(json!(true))
    );
    assert_eq!(gate.key_setup_state(), KeySetupState::Configured);
    assert_eq!(s.account.info().encryption_state, EncryptionState::Ready);
    let finalized_event = events.recv().await.expect("finalized billing event");
    assert_eq!(
        finalized_event.encryption_key_state,
        Some(EncryptionKeyStateDto::Configured)
    );
}

/// H2: an older server omitting `encryptionKeyState` (`None`) preserves an existing cached
/// `Unconfigured` state instead of wiping it and flipping a fresh signup into `UnlockNeeded`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn h2_older_server_omitting_encryption_key_state_preserves_cached_unconfigured() {
    let s = signed_in();
    s.keychain.delete(SecureStoreKey::MasterKey).unwrap();
    set_sync(
        &s,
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

    let billing = billing_for(&s);
    let mut events = watch_billing(&billing);
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(VaultBinding::Bound);

    // Older server omits `encryptionKeyState` completely.
    s.script
        .answer(200, billing_payload("plus", "active", None));
    billing.attach_gate(&gate);
    let emitted = events.recv().await.expect("BillingStatusChangedEvent");
    assert_eq!(
        emitted.encryption_key_state,
        Some(EncryptionKeyStateDto::Unconfigured)
    );

    assert_eq!(
        s.config.read(|c| {
            c.get("sync")
                .and_then(|s| s.get("entitlement"))
                .and_then(|e| e.get("encryptionKeyState"))
                .cloned()
        }),
        Some(json!("unconfigured")),
        "cached unconfigured must survive an older server omitting the field"
    );
    assert_eq!(gate.key_setup_state(), KeySetupState::Unconfigured);
    assert_eq!(
        s.account.info().encryption_state,
        EncryptionState::SetupNeeded
    );
}

/// M3: `GET /auth/key-verifier` returning HTTP 400 (account has no keys configured yet) maps to
/// `Verifier::None` -> `AccountKeyCheck::Unknown` and clears stale verifier cache, never
/// `AccountKeyCheck::VerifierUnreachable`.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn m3_key_verifier_http_400_maps_to_unknown_not_unreachable() {
    let s = signed_in();
    set_sync(
        &s,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "recoveryPhraseConfirmed": true,
            "accountKeyVerifier": verifier([1; 32]),
        }),
    );
    s.script.answer(400, json!({ "error": "KEY_NOT_SET_UP" }));
    let heard = listen(&s);

    let check = s.account.check_sync_integrity(&s.session).await.unwrap();

    assert_eq!(check, AccountKeyCheck::Unknown);
    assert!(s.script.called("/auth/key-verifier"));
    assert_eq!(s.account.session().state(), AuthState::Registered);
    assert!(heard.lock().unwrap().is_empty());
    assert_eq!(
        s.config.read(|c| c
            .get("sync")
            .and_then(|s| s.get("accountKeyVerifier"))
            .cloned()),
        None
    );
    assert!(!s.account.is_account_key_confirmed());
}

/// Quality 1.1 & 2.2:
/// - 409 conflict on `complete_encryption_setup` syncs `BillingService` gate, `last_status`, and
///   `BillingStatusChangedEvent` to `Configured` via the shared observer, leaving `UnlockNeeded`
///   without triggering a spurious `VAULT_RECOVERY_NEEDED`.
/// - `cold_checked` and `focus_clock` reset automatically when `account.term()` advances across
///   sign-out / sign-in.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn quality_409_syncs_billing_observer_and_clocks_reset_across_account_term() {
    // 1. 409 conflict syncs BillingService gate + last_status + BillingStatusChangedEvent.
    let s = signed_in();
    s.keychain
        .set(SecureStoreKey::MasterKey, [1u8; 32].to_vec())
        .unwrap();
    set_sync(
        &s,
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
    let billing = billing_for(&s);
    let mut events = watch_billing(&billing);
    let gate = Arc::new(SyncStartGate::default());
    gate.set_binding(VaultBinding::Bound);

    s.script
        .answer(200, billing_payload("plus", "active", Some("unconfigured")));
    billing.attach_gate(&gate);
    let first = events.recv().await.expect("initial billing status");
    assert_eq!(
        first.encryption_key_state,
        Some(EncryptionKeyStateDto::Unconfigured)
    );
    assert_eq!(gate.key_setup_state(), KeySetupState::Unconfigured);

    let _phrase = s.account.begin_encryption_setup().unwrap();
    s.script.answer(409, json!({ "error": "ALREADY_SET_UP" }));
    let err = s.account.complete_encryption_setup().await.unwrap_err();
    assert!(matches!(err, AccountError::SetupConflict), "{err:?}");

    assert_eq!(gate.key_setup_state(), KeySetupState::Configured);
    let conflict_event = events.recv().await.expect("409 observer billing event");
    assert_eq!(
        conflict_event.encryption_key_state,
        Some(EncryptionKeyStateDto::Configured)
    );
    assert_eq!(
        s.account.info().encryption_state,
        EncryptionState::UnlockNeeded
    );
    assert!(!s.account.is_encryption_ready());

    // Opening AgentStore in UnlockNeeded after 409 emits NO spurious VAULT_RECOVERY_NEEDED.
    let heard = listen(&s);
    assert!(!open_agent_store_asking(&s).await);
    assert!(heard.lock().unwrap().is_empty());

    // 2. `cold_checked` and `focus_clock` reset automatically across `account.term()`.
    let s2 = signed_in();
    let billing2 = billing_for(&s2);
    set_sync(
        &s2,
        json!({
            "email": "a@b.c",
            "deviceId": "server-device",
            "entitlement": {
                "isPaid": false,
                "plan": "free",
                "status": "inactive",
                "encryptionKeyState": "unconfigured",
                "cachedAt": now_ms(),
            },
        }),
    );

    // Term 0: cold check runs once, second resolve skips; focus check runs once, second throttles.
    s2.script.answer(
        200,
        billing_payload("free", "inactive", Some("unconfigured")),
    );
    assert_eq!(
        billing2.resolve_for_sync_start().await,
        Entitlement::Unentitled
    );
    assert_eq!(s2.script.count("/auth/billing"), 1);
    assert_eq!(
        billing2.resolve_for_sync_start().await,
        Entitlement::Unentitled
    );
    assert_eq!(s2.script.count("/auth/billing"), 1);

    s2.script.answer(
        200,
        billing_payload("free", "inactive", Some("unconfigured")),
    );
    assert!(billing2.check_on_focus().await.is_some());
    assert_eq!(s2.script.count("/auth/billing"), 2);
    assert!(
        billing2.check_on_focus().await.is_none(),
        "throttled within same term"
    );

    // Sign out (bumps account.term()) and sign into a new free account under the new term.
    s2.script.answer(200, json!({}));
    s2.account.sign_out(&s2.session).await.unwrap();
    s2.script
        .answer(200, json!({ "success": true, "expiresIn": 600 }));
    s2.script.answer(
        200,
        json!({
            "success": true,
            "setupToken": setup_token(),
            "isNewUser": true,
            "needsSetup": true,
            "isPaid": false,
            "encryptionKeyState": "unconfigured",
        }),
    );
    s2.script.answer(
        200,
        json!({
            "success": true,
            "deviceId": "server-device-2",
            "accessToken": access_token("server-device-2"),
            "refreshToken": "refresh-2",
        }),
    );
    s2.account.request_otp("b@c.d".into()).await.unwrap();
    s2.account.verify_otp("123456".into()).await.unwrap();

    // New term: BOTH cold check and focus check run immediately without being blocked by term 0.
    s2.script.answer(
        200,
        billing_payload("free", "inactive", Some("unconfigured")),
    );
    assert_eq!(
        billing2.resolve_for_sync_start().await,
        Entitlement::Unentitled
    );
    assert_eq!(
        s2.script.count("/auth/billing"),
        3,
        "cold check must reset on new account.term()"
    );

    s2.script.answer(
        200,
        billing_payload("free", "inactive", Some("unconfigured")),
    );
    assert!(
        billing2.check_on_focus().await.is_some(),
        "focus clock must reset on new account.term()"
    );
    assert_eq!(s2.script.count("/auth/billing"), 4);
}
