//! `AccountService` (Step 19 A1) over a scripted transport, an in-memory keychain and a real
//! `memry-config.json`: email sign-in, first-device setup, the phrase, and the known-device path
//! of Electron's `sync/device-registration.ts:285-327`.

use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64, URL_SAFE_NO_PAD};
use memry_core::api::errors::{SecureStoreError, TransportError};
use memry_core::crypto::{keys, sodium};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_desktop::account::otp_clipboard::{OtpClipboardWatch, POLL, TIMEOUT};
use memry_desktop::account::{AccountError, AccountService, EncryptionState, device};
use memry_desktop::error::map_core;
use memry_desktop::registry::config::{AppConfig, ConfigError};
use memry_desktop::seams::transport::NativeTransport;
use memry_desktop::telemetry::ios_beta::{self, IosBetaJoinInput, IosBetaSource};
use memry_desktop::telemetry::report::{self, FeedbackSubmit};
use memry_desktop::telemetry::service::{Context, Sender, Service};
use serde_json::{Value, json};

#[path = "account_service/feedback.rs"]
mod feedback;

pub(crate) const MASTER: [u8; 32] = [9; 32];

/// A status, a body, and the release a held answer waits for.
type Answer = (u16, String, Option<Arc<tokio::sync::Notify>>);

#[derive(Default)]
pub(crate) struct Script {
    answers: Mutex<VecDeque<Answer>>,
    paths: Mutex<Vec<String>>,
    /// The `authorization` header of each request, by path.
    bearers: Mutex<Vec<(String, Option<String>)>>,
    /// Method, path and JSON body of each request.
    requests: Mutex<Vec<(String, String, Value)>>,
}

#[async_trait::async_trait]
impl Transport for Script {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let path = request
            .url
            .trim_start_matches("https://sync.test")
            .to_owned();
        self.paths.lock().unwrap().push(path.clone());
        self.requests.lock().unwrap().push((
            request.method.clone(),
            path.clone(),
            request
                .body
                .as_deref()
                .and_then(|b| serde_json::from_slice(b).ok())
                .unwrap_or(Value::Null),
        ));
        self.bearers
            .lock()
            .unwrap()
            .push((path.clone(), request.headers.get("authorization").cloned()));
        let (status, body, held) = self
            .answers
            .lock()
            .unwrap()
            .pop_front()
            .unwrap_or_else(|| panic!("no answer scripted for {path}"));
        if let Some(held) = held {
            held.notified().await;
        }
        Ok(HttpResponse {
            status,
            headers: HashMap::new(),
            body: body.into_bytes(),
        })
    }

    fn open_socket(
        &self,
        _request: SocketRequest,
        _listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Failed {
            what: "no sockets".into(),
        })
    }
}

impl Script {
    pub(crate) fn answer(&self, status: u16, body: Value) {
        self.answers
            .lock()
            .unwrap()
            .push_back((status, body.to_string(), None));
    }

    /// An answer that reaches its request only once the returned handle's `notify_one` runs.
    pub(crate) fn held_answer(&self, status: u16, body: Value) -> Arc<tokio::sync::Notify> {
        let held = Arc::new(tokio::sync::Notify::new());
        self.answers
            .lock()
            .unwrap()
            .push_back((status, body.to_string(), Some(held.clone())));
        held
    }

    /// `(method, path, body)` of every request so far.
    pub(crate) fn requests(&self) -> Vec<(String, String, Value)> {
        self.requests.lock().unwrap().clone()
    }

    pub(crate) fn called(&self, path: &str) -> bool {
        self.count(path) > 0
    }

    pub(crate) fn count(&self, path: &str) -> usize {
        self.paths
            .lock()
            .unwrap()
            .iter()
            .filter(|p| p.starts_with(path))
            .count()
    }

    pub(crate) fn last_bearer(&self, path: &str) -> Option<String> {
        self.bearers
            .lock()
            .unwrap()
            .iter()
            .rev()
            .find(|(p, _)| p == path)
            .and_then(|(_, auth)| auth.clone())
    }
}

/// The keychain, with an optional locked master key and entries it refuses to delete.
#[derive(Default)]
pub(crate) struct Keychain {
    items: Mutex<HashMap<SecureStoreKey, Vec<u8>>>,
    master_locked: bool,
    /// The master key read errs (a keychain that does not answer) while set.
    pub(crate) master_unreadable: AtomicBool,
    /// The device signing key read errs while set.
    pub(crate) signing_unreadable: AtomicBool,
    pub(crate) access_locked: AtomicBool,
    /// Every read errs while set (no Secret Service on Linux).
    pub(crate) all_unreadable: AtomicBool,
    pub(crate) undeletable: Mutex<Vec<SecureStoreKey>>,
    unsettable: Mutex<Vec<SecureStoreKey>>,
    /// The next `clear` fails and removes nothing; per-entry deletes still work.
    clear_refused: AtomicBool,
}

impl SecureStore for Keychain {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if self.all_unreadable.load(Ordering::SeqCst)
            || (key == SecureStoreKey::MasterKey
                && (self.master_locked || self.master_unreadable.load(Ordering::SeqCst)))
            || (key == SecureStoreKey::AccessToken && self.access_locked.load(Ordering::SeqCst))
            || (key == SecureStoreKey::DeviceSigningKey
                && self.signing_unreadable.load(Ordering::SeqCst))
        {
            return Err(SecureStoreError::Locked);
        }
        Ok(self.items.lock().unwrap().get(&key).cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        if self.unsettable.lock().unwrap().contains(&key) {
            return Err(SecureStoreError::Failed {
                what: "the keychain refused".into(),
            });
        }
        self.items.lock().unwrap().insert(key, value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        if self.undeletable.lock().unwrap().contains(&key) {
            return Err(SecureStoreError::Failed {
                what: "the keychain refused".into(),
            });
        }
        self.items.lock().unwrap().remove(&key);
        Ok(())
    }
    /// Every entry, one after another; the first refusal is returned (`KeyringStore::clear`).
    fn clear(&self) -> Result<(), SecureStoreError> {
        if self.clear_refused.swap(false, Ordering::SeqCst) {
            return Err(SecureStoreError::Failed {
                what: "the keychain refused".into(),
            });
        }
        let keys: Vec<_> = self.items.lock().unwrap().keys().copied().collect();
        keys.into_iter()
            .map(|key| self.delete(key))
            .fold(Ok(()), Result::and)
    }
}

impl Keychain {
    pub(crate) fn refuse_delete(&self, keys: &[SecureStoreKey]) {
        self.undeletable.lock().unwrap().extend_from_slice(keys);
    }
    pub(crate) fn refuse_set(&self, keys: &[SecureStoreKey]) {
        self.unsettable.lock().unwrap().extend_from_slice(keys);
    }
    pub(crate) fn refuse_next_clear(&self) {
        self.clear_refused.store(true, Ordering::SeqCst);
    }
    pub(crate) fn has(&self, key: SecureStoreKey) -> bool {
        self.items.lock().unwrap().contains_key(&key)
    }
    pub(crate) fn holding_keys(master: Option<[u8; 32]>) -> Self {
        let keychain = Self::default();
        let (_, secret) = sodium::sign_seed_keypair(&[7; 32]).unwrap();
        keychain
            .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
            .unwrap();
        if let Some(master) = master {
            keychain
                .set(SecureStoreKey::MasterKey, master.to_vec())
                .unwrap();
        }
        keychain
    }
}

pub(crate) fn jwt(payload: Value) -> String {
    let header = URL_SAFE_NO_PAD.encode(br#"{"alg":"EdDSA","typ":"JWT"}"#);
    let body = URL_SAFE_NO_PAD.encode(serde_json::to_vec(&payload).unwrap());
    format!("{header}.{body}.c2ln")
}

pub(crate) fn setup_token() -> String {
    jwt(json!({ "sub": "u", "jti": "jti-1", "exp": 4_102_444_800u64, "type": "setup" }))
}

pub(crate) fn access_token(device: &str) -> String {
    jwt(json!({ "sub": "u", "device_id": device, "exp": 4_102_444_800u64 }))
}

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

    /// Requests and verifies a code; the server answers `verify`.
    async fn verify(
        &self,
        verify: Value,
    ) -> Result<memry_desktop::account::OtpVerified, AccountError> {
        let mut answer = json!({ "success": true, "setupToken": setup_token() });
        answer
            .as_object_mut()
            .unwrap()
            .extend(verify.as_object().unwrap().clone());
        {
            let mut answers = self.script.answers.lock().unwrap();
            answers.push_front((200, answer.to_string(), None));
            answers.push_front((
                200,
                json!({ "success": true, "expiresIn": 600 }).to_string(),
                None,
            ));
        }
        self.service
            .request_otp("kaan@example.com".into())
            .await
            .unwrap();
        self.service.verify_otp("123456".into()).await
    }

    fn answer_recovery_info(&self, master: [u8; 32]) {
        self.script.answer(
            200,
            json!({
                "kdfSalt": BASE64.encode([7u8; 16]),
                "keyVerifier": keys::account_key_verifier(&master).unwrap(),
            }),
        );
    }

    fn answer_registration(&self, device: &str) {
        self.script.answer(
            200,
            json!({
                "success": true, "deviceId": device,
                "accessToken": access_token(device), "refreshToken": "refresh-1",
            }),
        );
    }
}

fn known() -> Value {
    json!({ "needsSetup": false, "knownDevice": true })
}

#[tokio::test]
async fn a_verified_code_keeps_the_setup_token_and_the_email() {
    let f = fixture(Keychain::default());
    let verified = f
        .verify(json!({ "needsSetup": false, "isNewUser": false }))
        .await
        .unwrap();

    assert!(!verified.needs_setup && !verified.is_new_user && verified.needs_recovery_input);
    assert_eq!(verified.encryption_state, EncryptionState::UnlockNeeded);
    assert!(f.keychain.has(SecureStoreKey::SetupToken));
    assert_eq!(f.sync("email"), "kaan@example.com");
}

#[tokio::test]
async fn a_known_device_signs_back_in_without_the_phrase_and_records_its_server_id() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");

    let verified = f.verify(known()).await.unwrap();

    assert_eq!(verified.device_id.as_deref(), Some("server-device-1"));
    assert!(!verified.needs_recovery_input);
    assert_eq!(f.sync("deviceId"), "server-device-1");
    assert_eq!(
        f.sync("accountKeyVerifier"),
        keys::account_key_verifier(&MASTER).unwrap().as_str()
    );
    let (public, _) = sodium::sign_seed_keypair(&[7; 32]).unwrap();
    assert_eq!(
        f.sync("signingPublicKey"),
        keys::base64_encode(&public).as_str(),
        "the key the server registered, for the launch check"
    );
}

#[tokio::test(start_paused = true)]
async fn retrying_an_unacknowledged_new_vault_reuses_its_slot() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");
    f.verify(known()).await.unwrap();
    let target = f._dir.path().join("Private");
    for status in [502, 200, 200] {
        f.script
            .answer(200, json!({"state": "none", "newVaultOnly": true}));
        if status == 502 {
            for _ in 0..=memry_core::protocol::http::DEFAULT_MAX_RETRIES {
                f.script.answer(502, json!({}));
            }
        } else {
            f.script.answer(200, json!({"vaultUuid": "new"}));
        }
        let reserved = f.service.reserve_new_vault(&target).await;
        if status == 502 {
            assert!(reserved.is_err());
        } else {
            assert_eq!(reserved.unwrap().as_deref(), Some("new"));
            f.service.finish_vault_creation(&target);
        }
    }
    let ids: Vec<_> = f
        .script
        .requests()
        .into_iter()
        .filter(|(_, path, _)| path == "/auth/reset/new-vault")
        .map(|(_, _, body)| body["creationId"].as_str().unwrap().to_owned())
        .collect();
    let (next, retries) = ids.split_last().unwrap();
    assert!(retries.len() >= 2);
    assert!(retries.iter().all(|id| id == &retries[0]));
    assert_ne!(next, &retries[0]);
}

/// A device registration ends what an integrity sign-out marked: the device has an account again.
#[tokio::test]
async fn a_registration_clears_the_integrity_sign_out_mark() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.config
        .update(|c| {
            c.insert("sync".into(), json!({ "signedOutByIntegrity": true }));
            Ok::<_, memry_desktop::registry::config::ConfigError>(())
        })
        .unwrap();
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");

    f.verify(known()).await.unwrap();

    assert_eq!(f.sync("deviceId"), "server-device-1");
    assert_eq!(f.sync("signedOutByIntegrity"), Value::Null);
}

#[tokio::test]
async fn the_readwise_claim_names_this_device_by_the_name_it_registered_with() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    assert_eq!(
        f.service.device_name(),
        None,
        "no registered device, no name"
    );
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");

    f.verify(known()).await.unwrap();

    let registered = f
        .script
        .requests()
        .into_iter()
        .find(|(method, path, _)| method == "POST" && path.ends_with("/auth/devices"))
        .map(|(_, _, body)| body["name"].as_str().unwrap().to_owned())
        .expect("the registration request");
    assert!(!registered.is_empty());
    assert_eq!(f.service.device_name(), Some(registered));
}

#[tokio::test]
async fn a_device_without_its_master_key_is_asked_for_the_phrase() {
    let f = fixture(Keychain::holding_keys(None));
    let verified = f.verify(known()).await.unwrap();

    assert!(verified.needs_recovery_input && verified.device_id.is_none());
    assert!(!f.script.called("/auth/recovery-info") && !f.script.called("/auth/devices"));
}

#[tokio::test]
async fn a_master_key_that_is_not_the_accounts_is_asked_for_the_phrase() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.answer_recovery_info([1; 32]);

    let verified = f.verify(known()).await.unwrap();

    assert!(verified.needs_recovery_input);
    assert!(!f.script.called("/auth/devices"));
    assert_eq!(f.sync("deviceId"), Value::Null);
}

#[tokio::test]
async fn an_unreadable_recovery_info_is_asked_for_the_phrase() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.script.answer(400, json!({ "error": "no keys" }));

    let verified = f.verify(known()).await.unwrap();

    assert!(verified.needs_recovery_input);
    assert!(!f.script.called("/auth/devices"));
}

#[tokio::test]
async fn a_locked_master_key_is_keychain_unavailable_and_writes_nothing() {
    let mut keychain = Keychain::holding_keys(Some(MASTER));
    keychain.master_locked = true;
    let f = fixture(keychain);

    let error = f.verify(known()).await.unwrap_err();

    assert!(
        matches!(error, AccountError::KeychainUnavailable),
        "{error:?}"
    );
    assert!(!f.script.called("/auth/devices"));
    assert_eq!(f.sync("deviceId"), Value::Null);
}

#[tokio::test]
async fn a_failed_registration_keeps_the_device_key_it_had() {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    let before = f.keychain.get(SecureStoreKey::DeviceSigningKey).unwrap();
    f.answer_recovery_info(MASTER);
    f.script.answer(400, json!({ "error": "VALIDATION_ERROR" }));

    let verified = f.verify(known()).await.unwrap();

    assert!(verified.needs_recovery_input);
    assert_eq!(
        f.keychain.get(SecureStoreKey::DeviceSigningKey).unwrap(),
        before
    );
}

/// A master key the keychain refuses fails the setup before the keys are published: the phrase
/// stays held (as Electron holds it) and no unconfirmed phrase is recorded for a later sign-in.
#[tokio::test]
async fn a_refused_master_key_write_keeps_the_phrase_held() {
    let f = fixture(Keychain::default());
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    f.keychain.refuse_set(&[SecureStoreKey::MasterKey]);

    f.service.setup_new_account().await.unwrap_err();

    assert!(f.service.recovery_phrase().is_some());
    assert!(!f.script.called("/auth/setup"));
    assert_eq!(f.sync("recoveryPhraseConfirmed"), Value::Null);
}

#[tokio::test]
async fn first_device_setup_stores_the_key_and_holds_the_phrase_until_confirmed() {
    let f = fixture(Keychain::default());
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    f.script.answer(200, json!({ "success": true }));

    let device = f.service.setup_new_account().await.unwrap();

    assert_eq!(device, "server-device-1");
    let signing = f
        .keychain
        .get(SecureStoreKey::DeviceSigningKey)
        .unwrap()
        .unwrap();
    assert_eq!(
        f.sync("signingPublicKey"),
        keys::base64_encode(&signing[32..]).as_str()
    );
    let master = f.keychain.get(SecureStoreKey::MasterKey).unwrap().unwrap();
    assert_eq!(
        f.sync("accountKeyVerifier"),
        keys::account_key_verifier(&master).unwrap().as_str()
    );
    assert_eq!(f.sync("recoveryPhraseConfirmed"), false);
    assert!(f.service.info().needs_recovery_confirmation);
    let phrase = f.service.recovery_phrase().expect("the phrase waits");
    assert_eq!(phrase.split_whitespace().count(), 24);

    f.service.confirm_recovery_phrase(true).unwrap();
    assert_eq!(f.sync("recoveryPhraseConfirmed"), true);
    assert!(f.service.recovery_phrase().is_none());
}

/// A crash once the server may have accepted the new account's keys, before anyone saw the
/// phrase, comes back signed in and asking for the phrase to be confirmed, so the launch opens the
/// recovery step (`CHECK_RECOVERY_PENDING`) instead of syncing an account nobody holds a phrase for.
#[tokio::test]
async fn a_crash_while_the_keys_are_published_reopens_the_unconfirmed_phrase() {
    let f = fixture(Keychain::default());
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    let _accepted = f.script.held_answer(200, json!({ "success": true }));
    let service = Arc::new(f.service);
    let setup = tokio::spawn({
        let service = service.clone();
        async move { service.setup_new_account().await }
    });
    while !f.script.called("/auth/setup") {
        tokio::task::yield_now().await;
    }
    setup.abort();
    assert!(setup.await.unwrap_err().is_cancelled());

    let relaunched = AccountService::new(
        Arc::new(Script::default()),
        f.keychain.clone(),
        "https://sync.test".into(),
        device::descriptor("1.0.0"),
        Arc::new(AppConfig::load(f._dir.path().join("memry-config.json"))),
    )
    .unwrap();
    let info = relaunched.info();

    assert!(info.signed_in);
    assert!(info.needs_recovery_confirmation);
    assert!(relaunched.recovery_phrase().is_none());
}

/// The verifier cache is best effort (`device-registration.ts:178-187`): a config that refuses it
/// keeps the master key and still links the device with the phrase.
#[tokio::test]
async fn a_verifier_cache_the_config_refuses_keeps_the_master_key() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let (phrase, material) = account_phrase();
    f.script.answer(200, material.clone());
    f.script.answer(200, material.clone());
    f.answer_registration("server-device-1");
    f.script.answer(200, material);
    std::fs::write(f._dir.path().join("memry-config.json"), "[]").unwrap();

    let device = f.service.link_via_recovery(phrase).await.unwrap();

    assert_eq!(device, "server-device-1");
    assert!(f.keychain.has(SecureStoreKey::MasterKey));
}

/// A signed-out device never scans a linking code: it has neither a setup token nor an active
/// session. (Already-registered devices unlocking a recovery key are supported; see
/// `paid_recovery_key_setup::registered_device_qr_linking_succeeds_without_setup_token`.)
#[tokio::test]
async fn a_signed_out_device_refuses_to_scan_a_linking_code() {
    let f = fixture(Keychain::default());
    let before = f.script.requests().len();

    let error = f.service.link_via_qr("{}".into()).await.unwrap_err();

    assert!(
        matches!(error, AccountError::SetupSessionExpired),
        "{error:?}"
    );
    assert_eq!(f.script.requests().len(), before);
}

/// #6319: each refusal of a scan reaches the renderer as its own code, so the screen names the
/// next step instead of "server returned 403".
#[tokio::test]
async fn each_refused_scan_has_its_own_code() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let expires_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    let qr = json!({
        "sessionId": "2b2ad7c7-c177-4c89-bae7-8d01ec853224",
        "ephemeralPublicKey": BASE64.encode([9u8; 32]),
        "linkingSecret": BASE64.encode([5u8; 32]),
        "expiresAt": expires_at,
    })
    .to_string();
    let cases = [
        (403, "LINKING_ACCOUNT_MISMATCH", "linking_account_mismatch"),
        (410, "LINKING_SESSION_EXPIRED", "linking_session_expired"),
        (403, "LINKING_SECRET_INVALID", "linking_secret_invalid"),
        (409, "LINKING_CONCURRENT_ATTEMPT", "linking_code_taken"),
        (404, "LINKING_SESSION_NOT_FOUND", "linking_code_inactive"),
        (409, "LINKING_INVALID_TRANSITION", "linking_code_inactive"),
        (403, "SOMETHING_NEW", "api_error"),
    ];

    for (status, server_code, code) in cases {
        f.script.answer(
            status,
            json!({ "error": { "code": server_code, "message": "refused" } }),
        );
        let error = f.service.link_via_qr(qr.clone()).await.unwrap_err();
        assert_eq!(map_core(&error).code, code, "{server_code}: {error:?}");
    }
}

/// #6319: a setup-pending desktop sends its setup token on `POST /auth/linking/scan`, leaves
/// nothing pending on refusal, and maps a `401` rejection to `SetupSessionExpired` so the shell
/// shows the sign-in-again copy.
#[tokio::test]
async fn a_linking_scan_carries_the_setup_token_and_maps_refusals() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let expires_at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300;
    let qr = json!({
        "sessionId": "2b2ad7c7-c177-4c89-bae7-8d01ec853224",
        "ephemeralPublicKey": BASE64.encode([9u8; 32]),
        "linkingSecret": BASE64.encode([5u8; 32]),
        "expiresAt": expires_at,
    })
    .to_string();

    // Another account's code is refused with `linking_account_mismatch`, and the setup token rode
    // on the scan request.
    f.script.answer(
        403,
        json!({ "error": { "code": "LINKING_ACCOUNT_MISMATCH", "message": "different account" } }),
    );
    let refused = f.service.link_via_qr(qr.clone()).await.unwrap_err();
    assert_eq!(map_core(&refused).code, "linking_account_mismatch");
    let scan_bearer = f
        .script
        .bearers
        .lock()
        .unwrap()
        .iter()
        .rev()
        .find(|(path, _)| path == "/auth/linking/scan")
        .and_then(|(_, auth)| auth.clone());
    assert_eq!(scan_bearer, Some(format!("Bearer {}", setup_token())));

    // A setup token that lapsed inside the safety margin is refused with 401 and surfaced as
    // `SetupSessionExpired` (`setup_session_expired`) so the shell asks the user to sign in again.
    f.script.answer(
        401,
        json!({ "error": { "code": "AUTH_TOKEN_EXPIRED", "message": "Setup token has expired" } }),
    );
    let expired = f.service.link_via_qr(qr).await.unwrap_err();
    assert!(
        matches!(expired, AccountError::SetupSessionExpired),
        "{expired:?}"
    );
    assert_eq!(map_core(&expired).code, "setup_session_expired");
}

/// The scan's refusal copy tells the user to show a new code on the other device, so the device
/// that showed the code keeps the plain refusal.
#[tokio::test]
async fn a_refused_approval_keeps_the_plain_refusal() {
    let s = crate::account_teardown::signed_in();
    s.script.answer(
        200,
        json!({
            "sessionId": "2b2ad7c7-c177-4c89-bae7-8d01ec853224",
            "expiresAt": 4_102_444_800u64,
            "linkingSecret": BASE64.encode([5u8; 32]),
        }),
    );
    let qr = s.account.generate_linking_qr().await.unwrap();
    s.script.answer(
        410,
        json!({ "error": { "code": "LINKING_SESSION_EXPIRED", "message": "expired" } }),
    );

    let error = s
        .account
        .approve_linking(&qr.session_id, None, None)
        .await
        .unwrap_err();

    assert_eq!(map_core(&error).code, "api_error", "{error:?}");
}

/// A phrase another device set up the account with, and the account's key material for it.
pub(crate) fn account_phrase() -> (String, Value) {
    let phrase = memry_core::crypto::recovery::generate_phrase().to_string();
    let salt = [3u8; 16];
    let seed = memry_core::crypto::recovery::phrase_to_seed(&phrase).unwrap();
    let master = keys::derive_master_key(seed.as_slice(), &salt).unwrap();
    let material = json!({
        "kdfSalt": BASE64.encode(salt),
        "keyVerifier": keys::account_key_verifier(&master).unwrap(),
    });
    (phrase, material)
}

/// The master key an integrity sign-out kept is the last account's: a new account's setup that
/// the server refuses leaves the device without it, requiring recovery unlock rather than
/// reporting `Ready`.
#[tokio::test]
async fn a_refused_setup_never_signs_in_with_the_last_accounts_master_key() {
    let keychain = Keychain::default();
    keychain
        .set(SecureStoreKey::MasterKey, MASTER.to_vec())
        .unwrap();
    let f = fixture(keychain);
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    f.script.answer(409, json!({ "error": "ALREADY_SET_UP" }));

    let error = f.service.setup_new_account().await.unwrap_err();

    assert!(matches!(error, AccountError::SetupConflict), "{error:?}");
    assert!(!f.keychain.has(SecureStoreKey::MasterKey));
    let info = f.service.info();
    assert!(info.signed_in);
    assert_eq!(info.encryption_state, EncryptionState::UnlockNeeded);
}

/// A 409 on `/auth/setup` leaves this device registered with no master key (`UnlockNeeded`): its
/// phrase is dropped, and the account's phrase links it as the device it already is.
#[tokio::test]
async fn a_setup_another_device_finished_first_links_with_the_accounts_phrase() {
    let f = fixture(Keychain::default());
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    f.script.answer(409, json!({ "error": "ALREADY_SET_UP" }));

    let error = f.service.setup_new_account().await.unwrap_err();

    assert!(matches!(error, AccountError::SetupConflict), "{error:?}");
    assert!(f.service.recovery_phrase().is_none());
    assert!(!f.keychain.has(SecureStoreKey::MasterKey));
    let info = f.service.info();
    assert!(info.signed_in);
    assert_eq!(info.encryption_state, EncryptionState::UnlockNeeded);
    assert_eq!(f.sync("recoveryPhraseConfirmed"), Value::Null);

    let (phrase, material) = account_phrase();
    f.script.answer(200, material.clone());
    f.script.answer(200, material.clone());
    let device = f.service.link_via_recovery(phrase).await.unwrap();

    assert_eq!(device, "server-device-1");
    assert_eq!(f.script.count("/auth/devices"), 1);
    assert!(f.script.called("/auth/key-verifier"));
    assert!(f.keychain.has(SecureStoreKey::MasterKey));
    assert_eq!(f.sync("accountKeyVerifier"), material["keyVerifier"]);
    let info = f.service.info();
    assert!(info.signed_in);
    assert_eq!(info.encryption_state, EncryptionState::Ready);
    assert!(!info.needs_recovery_confirmation);
}

/// A setup that failed before a device was registered gives way to a new sign-in without a
/// restart; only its setup token goes.
#[tokio::test]
async fn a_failed_setup_gives_way_to_a_new_code() {
    let f = fixture(Keychain::default());
    f.script
        .answer(400, json!({ "error": { "code": "VALIDATION_ERROR" } }));
    f.verify(json!({ "needsSetup": true })).await.unwrap_err();
    assert!(f.keychain.has(SecureStoreKey::SetupToken));
    f.script
        .answer(200, json!({ "success": true, "expiresIn": 600 }));

    let expires = f.service.request_otp("kaan@example.com".into()).await;

    assert_eq!(expires.unwrap(), Some(600));
    assert_eq!(f.script.count("/auth/otp/request"), 2);
    assert!(!f.keychain.has(SecureStoreKey::SetupToken));
    assert!(f.keychain.has(SecureStoreKey::DeviceSigningKey));
}

/// A setup token whose own `exp` passed while the user looked for the phrase is renewed before
/// the phrase is checked, not spent on a `401` first (`sync/setup-token.ts:109-113`).
#[tokio::test]
async fn a_setup_token_that_aged_out_is_renewed_before_the_phrase_is_checked() {
    let f = fixture(Keychain::default());
    let aged = jwt(json!({ "sub": "u", "jti": "jti-old", "exp": 1u64, "type": "setup" }));
    f.verify(json!({ "needsSetup": false, "setupToken": aged }))
        .await
        .unwrap();
    let (phrase, material) = account_phrase();
    f.script
        .answer(200, json!({ "success": true, "setupToken": setup_token() }));
    f.script.answer(200, material.clone());
    f.script.answer(200, material.clone());
    f.answer_registration("server-device-1");
    f.script.answer(200, material);

    let device = f.service.link_via_recovery(phrase).await.unwrap();

    assert_eq!(device, "server-device-1");
    let paths = f.script.paths.lock().unwrap().clone();
    assert_eq!(
        &paths[2..],
        [
            "/auth/setup-token/renew",
            "/auth/recovery-info",
            "/auth/recovery-info",
            "/auth/devices",
            "/auth/key-verifier"
        ]
    );
}

/// The unconfirmed-phrase flag is what keeps sync closed while the new key is unpublished: a
/// config that refuses it fails the setup before the master key is stored or the keys are
/// published, so sync never opens under a key the server may refuse.
#[tokio::test]
async fn a_phrase_flag_the_config_refuses_stops_setup_before_the_keys_are_published() {
    let f = fixture(Keychain::default());
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    f.script.answer(200, json!({ "success": true }));
    std::fs::write(f._dir.path().join("memry-config.json"), "[]").unwrap();

    let error = f.service.setup_new_account().await.unwrap_err();

    assert!(matches!(error, AccountError::Config(_)), "{error:?}");
    assert!(!f.keychain.has(SecureStoreKey::MasterKey));
    assert!(!f.script.called("/auth/setup"));
    assert!(f.service.recovery_phrase().is_none());
    assert_ne!(f.service.info().encryption_state, EncryptionState::Ready);
}

/// A 409 whose master key cannot be deleted still sends the user to the account's phrase; the
/// unconfirmed flag stays, so sync stays closed under the refused key.
#[tokio::test]
async fn a_refused_setup_whose_key_cannot_be_deleted_still_asks_for_the_accounts_phrase() {
    let f = fixture(Keychain::default());
    f.answer_registration("server-device-1");
    f.verify(json!({ "needsSetup": true })).await.unwrap();
    let refused = f
        .script
        .held_answer(409, json!({ "error": "ALREADY_SET_UP" }));
    let service = Arc::new(f.service);
    let setup = tokio::spawn({
        let service = service.clone();
        async move { service.setup_new_account().await }
    });
    while !f.script.called("/auth/setup") {
        tokio::task::yield_now().await;
    }
    f.keychain.refuse_delete(&[SecureStoreKey::MasterKey]);
    refused.notify_one();

    let error = setup.await.unwrap().unwrap_err();

    assert!(matches!(error, AccountError::SetupConflict), "{error:?}");
    assert!(service.recovery_phrase().is_none());
    let config = f.config.read(|c| c.get("sync").cloned()).unwrap();
    assert_eq!(config["recoveryPhraseConfirmed"], Value::Bool(false));
    assert_eq!(service.sync_facts(), (true, false));
}

/// A setup that crashed before `/auth/setup` reached the server leaves an unconfirmed-phrase flag
/// for a phrase that is not the account's; linking with the account's phrase clears it, so the
/// device is signed in and syncs instead of asking for a phrase nobody can show.
#[tokio::test]
async fn linking_with_the_accounts_phrase_clears_a_stale_unconfirmed_flag() {
    let f = fixture(Keychain::default());
    f.config
        .update(|c| {
            c.insert("sync".into(), json!({ "recoveryPhraseConfirmed": false }));
            Ok::<_, ConfigError>(())
        })
        .unwrap();
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let (phrase, material) = account_phrase();
    f.script.answer(200, material.clone());
    f.script.answer(200, material.clone());
    f.answer_registration("server-device-1");
    f.script.answer(200, material);

    f.service.link_via_recovery(phrase).await.unwrap();

    assert_eq!(f.sync("recoveryPhraseConfirmed"), Value::Null);
    assert!(f.service.info().signed_in);
    assert!(!f.service.info().needs_recovery_confirmation);
    assert_eq!(f.service.sync_facts(), (true, true));
}

#[tokio::test]
async fn failed_phrase_registration_or_key_storage_leaves_the_reset_scheduled() {
    let (phrase, mut material) = account_phrase();
    material["pendingResetId"] = json!("pending");
    for device_limit in [true, false] {
        let f = fixture(Keychain::default());
        f.verify(json!({ "needsSetup": false })).await.unwrap();
        f.script.answer(200, material.clone());
        if device_limit {
            f.script
                .answer(403, json!({ "error": "DEVICE_LIMIT_REACHED" }));
        } else {
            f.answer_registration("new-device");
            f.keychain.refuse_set(&[SecureStoreKey::MasterKey]);
        }
        assert!(f.service.link_via_recovery(phrase.clone()).await.is_err());
        assert!(!f.script.called("/auth/reset/cancel"));
        assert!(f.script.called("/auth/devices"));
        assert!(!f.keychain.has(SecureStoreKey::MasterKey));
    }
}

#[tokio::test]
async fn unconfirmed_phrase_reset_cancellation_preserves_the_key_and_allows_retry() {
    let f = fixture(Keychain::default());
    f.config
        .update(|c| {
            c.insert("sync".into(), json!({ "recoveryPhraseConfirmed": false }));
            Ok::<_, ConfigError>(())
        })
        .unwrap();
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let (phrase, mut material) = account_phrase();
    material["pendingResetId"] = json!("pending");
    f.script.answer(200, material.clone());
    f.answer_registration("new-device");
    f.script.answer(409, json!({ "error": "RESET_CONFLICT" }));
    assert!(matches!(
        f.service.link_via_recovery(phrase).await,
        Err(AccountError::ResetCancellationUnconfirmed)
    ));
    assert!(f.keychain.has(SecureStoreKey::MasterKey));
    assert!(f.script.called("/auth/reset/cancel"));
    f.script.answer(200, json!({ "state": "none" }));
    material["pendingResetId"] = Value::Null;
    f.script.answer(200, material);
    let (_, recovered) = f
        .service
        .resolve_cloud_reset(Some("pending".into()))
        .await
        .unwrap();
    assert_eq!(recovered.as_deref(), Some("new-device"));
    assert!(!f.service.info().needs_recovery_confirmation);
    assert_eq!(f.sync("recoveryPhraseConfirmed"), Value::Null);
}

#[tokio::test]
async fn a_reset_scheduled_during_phrase_derivation_is_canceled_after_registration() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let (phrase, mut material) = account_phrase();
    f.script.answer(200, material.clone());
    material["pendingResetId"] = json!("scheduled-during-recovery");
    f.script.answer(200, material);
    f.answer_registration("new-device");
    f.script.answer(200, json!({ "state": "none" }));
    f.service.link_via_recovery(phrase).await.unwrap();
    let requests = f.script.requests();
    let (_, path, body) = &requests[requests.len() - 1];
    assert_eq!(path, "/auth/reset/cancel");
    assert_eq!(body["requestId"], "scheduled-during-recovery");
}

#[tokio::test]
async fn recovery_cancels_a_reset_scheduled_while_device_registration_was_in_flight() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let (phrase, mut material) = account_phrase();
    f.script.answer(200, material.clone());
    f.script.answer(200, material.clone());
    f.answer_registration("new-device");
    material["pendingResetId"] = json!("during-registration");
    f.script.answer(200, material);
    f.script.answer(200, json!({ "state": "none" }));

    f.service.link_via_recovery(phrase).await.unwrap();

    let requests = f.script.requests();
    let (_, path, body) = requests.last().unwrap();
    assert_eq!(path, "/auth/reset/cancel");
    assert_eq!(body["requestId"], "during-registration");
}

#[tokio::test]
async fn only_the_matching_phrase_cancels_the_observed_reset_after_registration() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    let (phrase, mut material) = account_phrase();
    material["pendingResetId"] = json!("observed");
    f.script.answer(200, material.clone());
    let wrong = memry_core::crypto::recovery::generate_phrase().to_string();
    assert!(matches!(
        f.service.link_via_recovery(wrong).await,
        Err(AccountError::PhraseMismatch)
    ));
    assert!(!f.script.called("/auth/reset/cancel"));

    f.script.answer(200, material);
    f.answer_registration("new-device");
    f.script.answer(200, json!({ "state": "none" }));
    assert_eq!(
        f.service.link_via_recovery(phrase).await.unwrap(),
        "new-device"
    );
    let requests = f.script.requests();
    let (_, path, body) = &requests[requests.len() - 1];
    assert_eq!(path, "/auth/reset/cancel");
    assert_eq!(body, &json!({ "requestId": "observed" }));
}

#[tokio::test]
async fn a_phrase_that_is_not_the_accounts_registers_nothing() {
    let f = fixture(Keychain::default());
    f.verify(json!({ "needsSetup": false })).await.unwrap();
    f.answer_recovery_info(MASTER);
    let phrase = memry_core::crypto::recovery::generate_phrase().to_string();

    let error = f.service.link_via_recovery(phrase).await.unwrap_err();

    assert!(matches!(error, AccountError::PhraseMismatch), "{error:?}");
    assert!(!f.script.called("/auth/devices"));
    assert!(!f.keychain.has(SecureStoreKey::MasterKey));
}

/// Sends feedback and a beta join with the account's bearer, and returns the `authorization`
/// header both carried.
async fn send_both(f: &Fixture, telemetry: &Service) -> Option<String> {
    f.script.answer(200, json!({ "success": true }));
    f.script.answer(200, json!({ "success": true }));
    let bearer = f.service.access_token_if_signed_in().await;
    let feedback = FeedbackSubmit {
        message: "hi".into(),
        email: None,
        app_version: None,
        platform: None,
    };
    let url = "https://sync.test/feedback";
    let sent = report::submit_feedback(&*f.script, url, feedback, bearer.as_deref()).await;
    assert!(sent.success, "{sent:?}");
    let input = IosBetaJoinInput {
        email: "me@example.com".into(),
        source: IosBetaSource::Settings,
    };
    let url = "https://sync.test/ios-beta/join";
    let joined = ios_beta::join(&*f.script, url, input, Some(telemetry), bearer.as_deref()).await;
    assert!(joined.success, "{joined:?}");
    let bearers = f.script.bearers.lock().unwrap();
    let [feedback, join] = &bearers[bearers.len() - 2..] else {
        unreachable!()
    };
    assert_eq!(feedback.0, "/feedback");
    assert_eq!(join.0, "/ios-beta/join");
    assert_eq!(feedback.1, join.1);
    feedback.1.clone()
}

/// Feedback and the iPhone beta invite (`ipc/feedback-handlers.ts:23-27`,
/// `ios-beta/join-ios-beta.ts:32-33`): the bearer when signed in; none signed out or when the
/// token cannot be read, and the request still goes.
#[tokio::test]
async fn feedback_and_the_beta_invite_carry_the_bearer_only_while_it_can_be_read() {
    let dir = tempfile::tempdir().unwrap();
    let telemetry = Service::start(
        dir.path(),
        Context {
            install_id: "i".into(),
            session_id: "s".into(),
            app_version: "1.0.0".into(),
            build_channel: "production".into(),
            platform: "darwin".into(),
            arch: "arm64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        },
        // Nothing listens there: this test never flushes.
        Sender::new(
            "http://127.0.0.1:9/telemetry/batch",
            NativeTransport::loopback(),
        ),
        false,
    );
    let signed_out = fixture(Keychain::default());
    assert_eq!(send_both(&signed_out, &telemetry).await, None);

    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");
    f.verify(known()).await.unwrap();
    assert_eq!(
        send_both(&f, &telemetry).await,
        Some(format!("Bearer {}", access_token("server-device-1")))
    );

    f.keychain.access_locked.store(true, Ordering::SeqCst);
    assert_eq!(send_both(&f, &telemetry).await, None);
}

#[tokio::test]
async fn telemetry_bearer_uses_only_unexpired_cached_token_without_refreshing() {
    let signed_out = fixture(Keychain::default());
    assert_eq!(signed_out.service.telemetry_bearer_token().await, None);

    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");
    f.verify(known()).await.unwrap();
    assert_eq!(
        f.service.telemetry_bearer_token().await,
        Some(access_token("server-device-1"))
    );

    let expired = jwt(json!({ "sub": "u", "device_id": "server-device-1", "exp": 1u64 }));
    f.keychain
        .set(SecureStoreKey::AccessToken, expired.into_bytes())
        .unwrap();
    assert_eq!(f.service.telemetry_bearer_token().await, None);
    assert!(
        !f.script.called("/auth/refresh"),
        "telemetry bearer lookup must never trigger refresh-token rotation"
    );

    f.keychain.access_locked.store(true, Ordering::SeqCst);
    assert_eq!(f.service.telemetry_bearer_token().await, None);
}

#[tokio::test(start_paused = true)]
async fn a_copied_code_is_reported_once_per_new_value_until_ten_minutes_pass() {
    let clipboard = Arc::new(Mutex::new("old text".to_owned()));
    let seen = Arc::new(Mutex::new(Vec::new()));
    let watch = OtpClipboardWatch::default();
    let read = clipboard.clone();
    let sink = seen.clone();
    watch.start(
        move || Some(read.lock().unwrap().clone()),
        move |code| sink.lock().unwrap().push(code),
    );
    let set = |text: &str| *clipboard.lock().unwrap() = text.to_owned();
    let step = || tokio::time::sleep(POLL + Duration::from_millis(10));

    set("123456");
    step().await;
    step().await; // the same value again is not a second report
    set("12345");
    step().await;
    set(" 654321 ");
    step().await;
    set("123456");
    step().await;
    assert_eq!(*seen.lock().unwrap(), ["123456", "654321", "123456"]);

    tokio::time::sleep(TIMEOUT).await;
    set("111111");
    step().await;
    assert_eq!(
        seen.lock().unwrap().len(),
        3,
        "the watch stops at ten minutes"
    );
}

/// Signed in on a known device, with `sync.entitlement` cached as `is_paid` when given.
async fn signed_in(entitlement: Option<bool>) -> Fixture {
    let f = fixture(Keychain::holding_keys(Some(MASTER)));
    f.answer_recovery_info(MASTER);
    f.answer_registration("server-device-1");
    f.verify(known()).await.unwrap();
    if let Some(is_paid) = entitlement {
        f.config
            .update(|config| {
                let sync = config
                    .get_mut("sync")
                    .and_then(Value::as_object_mut)
                    .unwrap();
                sync.insert(
                    "entitlement".into(),
                    json!({ "isPaid": is_paid, "plan": "pro", "status": "active" }),
                );
                Ok::<_, ConfigError>(())
            })
            .unwrap();
    }
    f
}

#[tokio::test]
async fn reset_status_allows_sign_in_only_after_a_permanent_refresh_refusal() {
    for (code, permanent) in [("AUTH_INVALID_TOKEN", true), ("UNAUTHORIZED", false)] {
        let f = signed_in(Some(true)).await;
        f.script.answer(
            401,
            json!({ "error": { "code": "AUTH_TOKEN_EXPIRED", "message": "expired" } }),
        );
        f.script.answer(
            401,
            json!({ "error": { "code": code, "message": "refresh refused" } }),
        );
        assert!(f.service.session().cloud_reset_status().await.is_err());
        assert_eq!(f.script.count("/auth/refresh"), 1);
        assert_eq!(f.service.info().signed_in, !permanent);
        assert!(f.keychain.has(SecureStoreKey::MasterKey));

        f.script
            .answer(200, json!({ "success": true, "expiresIn": 600 }));
        let retry = f.service.request_otp("kaan@example.com".into()).await;
        assert_eq!(retry.is_ok(), permanent);
        assert_eq!(
            f.script.count("/auth/otp/request"),
            if permanent { 2 } else { 1 }
        );
    }
}

fn storage_answer() -> Value {
    json!({
        "used": 1536, "limit": 4096,
        "breakdown": { "notes": 1024, "attachments": 256, "crdt": 128, "other": 128 },
    })
}

/// `sync:get-storage-breakdown` (`ipc/sync-core-handlers.ts:318-328`): the server's
/// `GET /sync/storage` under the account's bearer, in Electron's `StorageBreakdownResult` shape.
#[tokio::test]
async fn the_storage_breakdown_is_the_servers_answer_in_electrons_shape() {
    for entitlement in [None, Some(true)] {
        let f = signed_in(entitlement).await;
        f.script.answer(200, storage_answer());
        let breakdown = f.service.storage_breakdown().await.unwrap();
        assert_eq!(serde_json::to_value(breakdown).unwrap(), storage_answer());
        let bearers = f.script.bearers.lock().unwrap();
        let last = bearers.last().unwrap();
        assert_eq!(last.0, "/sync/storage");
        assert_eq!(
            last.1,
            Some(format!("Bearer {}", access_token("server-device-1")))
        );
    }
}

/// A known-unpaid cached plan and a signed-out install answer `null` without asking the server,
/// as Electron does (the server would answer 402 for a free plan).
#[tokio::test]
async fn an_unpaid_or_signed_out_install_has_no_storage_breakdown_and_asks_nothing() {
    let unpaid = signed_in(Some(false)).await;
    assert_eq!(unpaid.service.storage_breakdown().await.unwrap(), None);
    assert!(!unpaid.script.called("/sync/storage"));

    let signed_out = fixture(Keychain::default());
    assert_eq!(signed_out.service.storage_breakdown().await.unwrap(), None);
    assert!(!signed_out.script.called("/sync/storage"));
}

/// A refusal rejects, as Electron's `getFromServer` throws: the storage bar shows its error. Here
/// a free plan the install has not cached yet gets the server's 402.
#[tokio::test]
async fn a_refused_storage_request_is_an_error() {
    let f = signed_in(None).await;
    f.script.answer(
        402,
        json!({ "code": "SYNC_PAYMENT_REQUIRED", "message": "Sync needs a paid plan" }),
    );
    assert!(f.service.storage_breakdown().await.is_err());
    assert!(f.script.called("/sync/storage"));
}
