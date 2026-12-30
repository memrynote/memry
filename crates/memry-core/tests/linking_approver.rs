//! The approver's half of chapter 03, through `AuthSession::device_approver`, behind the
//! scripted transport. The test plays the new device: it reads the approver's ephemeral key
//! out of the recorded `initiate` request and answers the session poll with its
//! `newDeviceConfirm`.
//!
//! §3.9: the confirm is verified **before** the master key is read from the secure store, so a
//! device that fails it never causes a key read.

#[allow(unused_imports)]
use crate::http_fakes;

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use http_fakes::{FakeSecureStore, FakeTransport, body_json, response};
use memry_core::api::auth::{AuthSession, DeviceDescriptor, PrivateSyncConnection};
use memry_core::api::errors::{SecureStoreError, TransportError};
use memry_core::api::linking_approver::ApproverStatus;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::linking::{
    self, LinkingError, MasterKeyBlock, confirm_mac, linking_proof_message,
};
use memry_core::seams::secure_store::{PrivateSessionStore, SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use tokio::sync::Notify;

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
/// `confirm(approver_public_b64, device_public_b64)`. Returns the device's subkeys and poll reply.
async fn scanned(
    transport: &FakeTransport,
    approver: &memry_core::api::linking_approver::DeviceApprover,
    confirm: impl Fn(&linking::LinkingSubkeys, &str) -> String,
) -> (linking::LinkingSubkeys, String) {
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
    let reply = serde_json::json!({
        "status": "scanned",
        "newDevicePublicKey": device_public_b64,
        "newDeviceConfirm": confirm(&subkeys, &device_public_b64),
    })
    .to_string();
    transport.push(response(200, &reply));
    (subkeys, reply)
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
async fn a_verified_device_gets_the_master_key_read_once_and_sealed() {
    let transport = FakeTransport::new(vec![]);
    let (session, store) = signed_in(transport.clone());
    let approver = session.device_approver();
    let (device_keys, _) = scanned(&transport, &approver, |keys, device_public_b64| {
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

#[derive(Default)]
struct PrivateStore(Mutex<HashMap<String, Vec<u8>>>);

impl PrivateSessionStore for PrivateStore {
    fn read(&self, entry: String) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if entry.ends_with("/master-key") {
            return Ok(Some(MASTER_KEY.to_vec()));
        }
        if entry.ends_with("/access-token") {
            let token = http_fakes::jwt(serde_json::json!({"sub":"owner","exp":now_s()+600}));
            return Ok(Some(token.into_bytes()));
        }
        Ok(self.0.lock().unwrap().get(&entry).cloned())
    }

    fn write(&self, entry: String, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().insert(entry, value);
        Ok(())
    }

    fn remove(&self, entry: String) -> Result<(), SecureStoreError> {
        self.0.lock().unwrap().remove(&entry);
        Ok(())
    }
}

struct PrivateHost {
    wire: Arc<FakeTransport>,
    checking: Notify,
    release: Notify,
}

#[async_trait::async_trait]
impl Transport for PrivateHost {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.url.ends_with("/auth/instance") {
            if !self.wire.calls_to("/sync/vaults").is_empty() {
                self.checking.notify_one();
                self.release.notified().await;
            }
            return response(
                200,
                &serde_json::json!({
                    "origin": "https://sync.example",
                    "instanceId": "a5325a48-aa76-4c82-bf71-4fa0ed85b765",
                    "generation": "06c71655-e862-4bc3-ac4b-052be0f5b177"
                })
                .to_string(),
            );
        }
        if request.url.ends_with("/auth/key-verifier") {
            return response(200, &serde_json::json!({
                "kdfSalt": B64.encode([0;16]),
                "keyVerifier": memry_core::crypto::keys::account_key_verifier(&MASTER_KEY).unwrap()
            }).to_string());
        }
        self.wire.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.wire.open_socket(request, listener)
    }
}

#[tokio::test]
async fn cancelling_during_the_final_identity_probe_prevents_private_approval() {
    let host = Arc::new(PrivateHost {
        wire: FakeTransport::new(vec![]),
        checking: Notify::new(),
        release: Notify::new(),
    });
    let connection = PrivateSyncConnection::new(
        host.clone(),
        Arc::new(PrivateStore::default()),
        "desktop".into(),
        DeviceDescriptor {
            name: "desk".into(),
            platform: DevicePlatform::Macos,
            form_factor: None,
            os_version: None,
            app_version: "1.0.0".into(),
            vault_id: None,
        },
    )
    .unwrap();
    let proposal = connection.propose("https://sync.example".into()).unwrap();
    let server = connection.probe(proposal).await.unwrap();
    let session = connection
        .confirm(server.clone(), server.identity().instance_id)
        .await
        .unwrap();
    let approver = session.device_approver();
    let (_, reply) = scanned(&host.wire, &approver, |keys, public| {
        let proof = linking_proof_message(SESSION, public).unwrap();
        B64.encode(confirm_mac(&proof, &keys.mac).unwrap())
    })
    .await;
    assert!(matches!(
        approver.status().await.unwrap(),
        ApproverStatus::Scanned { .. }
    ));
    host.wire.push(response(200, &reply));
    host.wire.push(response(200, "[]"));
    host.wire.push(response(200, r#"{"success":true}"#));

    let approval = approver.approve();
    tokio::pin!(approval);
    tokio::select! {
        () = host.checking.notified() => approver.cancel(),
        result = &mut approval => panic!("approval finished before identity check: {result:?}"),
    }
    host.release.notify_one();
    let result = approval.await;

    assert_eq!(host.wire.calls_to("/auth/linking/approve").len(), 0);
    assert!(result.is_err());
}
