//! The approver's half of chapter 03, through `AuthSession::device_approver`, behind the
//! scripted transport. The test plays the new device: it reads the approver's ephemeral key
//! out of the recorded `initiate` request and answers the session poll with its
//! `newDeviceConfirm`.
//!
//! §3.9: the confirm is verified **before** the master key is read from the secure store, so a
//! device that fails it never causes a key read.

#[allow(unused_imports)]
use crate::http_fakes;

use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use http_fakes::{FakeSecureStore, FakeTransport, body_json, response};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::SecureStoreError;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::linking::{
    self, LinkingError, MasterKeyBlock, confirm_mac, linking_proof_message,
};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};

const SESSION: &str = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";
const MASTER_KEY: [u8; 32] = [0x42; 32];

/// The fake store, counting every read of the master key.
#[derive(Default)]
struct CountingStore {
    inner: FakeSecureStore,
    master_key_reads: AtomicUsize,
}

impl SecureStore for CountingStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if key == SecureStoreKey::MasterKey {
            self.master_key_reads.fetch_add(1, Ordering::SeqCst);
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

fn now_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("clock")
        .as_secs()
}

fn signed_in(transport: Arc<FakeTransport>) -> (AuthSession, Arc<CountingStore>) {
    let store = Arc::new(CountingStore::default());
    store
        .inner
        .put_text(SecureStoreKey::AccessToken, "access-1");
    store
        .inner
        .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
        .expect("plant the master key");
    let session = AuthSession::new(
        transport,
        store.clone(),
        "https://sync.example".to_string(),
        "desktop".to_string(),
        DeviceDescriptor {
            name: "desk".to_string(),
            platform: DevicePlatform::Macos,
            form_factor: None,
            os_version: None,
            app_version: "1.0.0".to_string(),
            vault_id: None,
        },
        None,
    )
    .expect("a session");
    (session, store)
}

/// Starts an invite and answers the session poll as a scanned device whose confirm is
/// `confirm(approver_public_b64, device_public_b64)`. Returns the device's subkeys.
async fn scanned(
    transport: &FakeTransport,
    approver: &memry_core::api::linking_approver::DeviceApprover,
    confirm: impl Fn(&linking::LinkingSubkeys, &str) -> String,
) -> linking::LinkingSubkeys {
    transport.push(response(
        200,
        &serde_json::json!({
            "sessionId": SESSION,
            "expiresAt": now_s() + 300,
            "linkingSecret": B64.encode([0x11u8; 32]),
        })
        .to_string(),
    ));
    approver.initiate().await.expect("initiate");
    let initiated = body_json(&transport.calls_to("/auth/linking/initiate")[0]);
    let approver_public = B64
        .decode(
            initiated["ephemeralPublicKey"]
                .as_str()
                .expect("public key"),
        )
        .expect("base64");

    let (device_public, device_secret) = linking::ephemeral_keypair().expect("device pair");
    let device_public_b64 = B64.encode(&device_public);
    let shared = linking::shared_secret(&device_secret, &approver_public).expect("agreement");
    let subkeys = linking::derive_subkeys(&shared).expect("subkeys");
    transport.push(response(
        200,
        &serde_json::json!({
            "status": "scanned",
            "newDevicePublicKey": device_public_b64,
            "newDeviceConfirm": confirm(&subkeys, &device_public_b64),
        })
        .to_string(),
    ));
    subkeys
}

#[tokio::test]
async fn a_rejected_device_confirm_never_reads_the_master_key() {
    let transport = FakeTransport::new(vec![]);
    let (session, store) = signed_in(transport.clone());
    let approver = session.device_approver();
    scanned(&transport, &approver, |_, _| B64.encode([0u8; 32])).await;
    // What the approver may ask next if it went on: the vault list, then `approve`.
    transport.push(response(200, "[]"));
    transport.push(response(200, r#"{"success":true}"#));

    let refused = approver.approve().await;

    assert!(
        matches!(refused, Err(LinkingError::ConfirmMacInvalid)),
        "{refused:?}"
    );
    assert_eq!(store.master_key_reads.load(Ordering::SeqCst), 0);
    assert!(transport.calls_to("/auth/linking/approve").is_empty());
}

#[tokio::test]
async fn an_unavailable_registry_links_the_account_without_a_fallback_vault() {
    let transport = FakeTransport::new(vec![]);
    let (session, _) = signed_in(transport.clone());
    let approver = session.device_approver();
    scanned(&transport, &approver, |keys, public| {
        let proof = linking_proof_message(SESSION, public).unwrap();
        B64.encode(confirm_mac(&proof, &keys.mac).unwrap())
    })
    .await;
    transport.push(response(
        403,
        r#"{"error":{"code":"FORBIDDEN","message":"unavailable"}}"#,
    ));
    transport.push(response(200, r#"{"success":true}"#));

    approver
        .approve_with_fallback(vec!["local".into()], None)
        .await
        .unwrap();
    let body = body_json(&transport.calls_to("/auth/linking/approve")[0]);
    assert!(body["encryptedMasterKey"].is_string());
    assert!(body.get("vaultTransferConfirm").is_none());
}

#[tokio::test]
async fn a_verified_device_gets_the_master_key_read_once_and_sealed() {
    let transport = FakeTransport::new(vec![]);
    let (session, store) = signed_in(transport.clone());
    let approver = session.device_approver();
    let device_keys = scanned(&transport, &approver, |keys, device_public_b64| {
        let proof = linking_proof_message(SESSION, device_public_b64).expect("proof");
        B64.encode(confirm_mac(&proof, &keys.mac).expect("mac"))
    })
    .await;
    transport.push(response(200, "[]"));
    transport.push(response(200, r#"{"success":true}"#));

    approver.approve().await.expect("approve");

    assert_eq!(store.master_key_reads.load(Ordering::SeqCst), 1);
    let posted = transport.calls_to("/auth/linking/approve");
    assert_eq!(posted.len(), 1);
    let body = body_json(&posted[0]);
    let opened = linking::receive_master_key(
        SESSION,
        &MasterKeyBlock {
            encrypted_master_key_b64: body["encryptedMasterKey"].as_str().expect("k").into(),
            encrypted_key_nonce_b64: body["encryptedKeyNonce"].as_str().expect("n").into(),
        },
        body["keyConfirm"].as_str().expect("c"),
        &device_keys,
    )
    .expect("the new device opens the key");
    assert_eq!(opened.to_vec(), MASTER_KEY);
}
