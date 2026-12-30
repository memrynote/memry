//! #8581 and #8586: use the selected private connection, not a protocol client with a test token.
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use memry_core::api::auth::{
    AuthSession, DeviceDescriptor, EncryptionKeyState, OwnerKeyState, PrivateOwnerSession,
    PrivateSyncConnection,
};
use memry_core::api::crypto::generate_recovery_phrase;
use memry_core::api::errors::{SecureStoreError, TransportError};
use memry_core::api::vault::Vault;
use memry_core::domain::{attachments, notes};
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::http::{ApiRequest, Auth, VAULT_ID_HEADER};
use memry_core::protocol::types::Declaration;
use memry_core::seams::reachability::Reachable;
use memry_core::seams::secure_store::PrivateSessionStore;
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use serde_json::Value;

use super::{CONTENT, NAME, SCRIPT, check_markers};
use crate::{Server, VAULT_ID, Wire};

const ORIGIN: &str = "https://attachments.example.test";

#[derive(Default)]
struct Store(Mutex<HashMap<String, Vec<u8>>>);

impl PrivateSessionStore for Store {
    fn read(&self, entry: String) -> Result<Option<Vec<u8>>, SecureStoreError> {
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

// Stand in for TLS termination only after the private transport has checked the origin.
struct Loopback(Arc<Wire>);

#[async_trait]
impl Transport for Loopback {
    async fn send(&self, mut request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let path = request
            .url
            .strip_prefix(ORIGIN)
            .unwrap()
            .strip_prefix('/')
            .unwrap();
        if path.starts_with("sync/attachments/") {
            assert_eq!(request.headers.get("x-memry-vault-id").unwrap(), VAULT_ID);
            assert!(request.headers.contains_key("authorization"));
            check_markers(request.body.as_deref().unwrap_or_default());
        }
        request.url = format!("{}{path}", self.0.origin);
        self.0.send(request).await
    }

    fn open_socket(
        &self,
        _: SocketRequest,
        _: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        unreachable!()
    }
}

async fn enroll(
    server: &mut Server,
    wire: Arc<Wire>,
    root: &Path,
    phrase: &str,
    first: bool,
) -> (PrivateSyncConnection, Arc<AuthSession>) {
    let store = Arc::new(Store::default());
    let connect = || {
        PrivateSyncConnection::new(
            Arc::new(Loopback(wire.clone())),
            store.clone(),
            "desktop".into(),
            DeviceDescriptor {
                name: "Synthetic".into(),
                platform: DevicePlatform::Macos,
                form_factor: None,
                os_version: None,
                app_version: "1.1.0".into(),
                vault_id: None,
            },
        )
        .unwrap()
    };
    let connection = connect();
    let probe = connection
        .probe(connection.propose(ORIGIN.into()).unwrap())
        .await
        .unwrap();
    let info = server.command("enroll");
    let auth = connection
        .confirm(probe, info["harnessInstance"].as_str().unwrap().into())
        .await
        .unwrap();
    let owner = PrivateOwnerSession::new(auth.clone()).unwrap();
    let credential = root.join("credential");
    let key = owner
        .sign_in(fs::read_to_string(&credential).unwrap())
        .await
        .unwrap();
    fs::remove_file(credential).unwrap();
    if first {
        assert_eq!(key, EncryptionKeyState::Unconfigured);
        auth.register_device().await.unwrap();
        owner.setup(phrase.into()).await.unwrap();
    } else {
        assert_eq!(key, EncryptionKeyState::Configured);
        owner.unlock(phrase.into()).await.unwrap();
        auth.register_device().await.unwrap();
    }
    assert_eq!(owner.access().await.unwrap().key, OwnerKeyState::Verified);
    let device = auth.registered_device_id().unwrap();
    drop((owner, auth, connection));
    let reopened = connect();
    let restored = reopened.restore().await.unwrap();
    assert_eq!(restored.registered_device_id().unwrap(), device);
    let owner = PrivateOwnerSession::new(restored.clone()).unwrap();
    assert_eq!(owner.access().await.unwrap().key, OwnerKeyState::Verified);
    (reopened, restored)
}

#[tokio::test(flavor = "multi_thread")]
async fn enrolled_private_peers_transfer_without_cloud_access() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth) = enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let (_peer, peer) = enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
    wire.clear();
    assert!(auth.checkout_token().await.is_err());
    assert!(
        auth.submit_app_store_transaction("cloud-only".into())
            .await
            .is_err()
    );
    assert!(auth.request_email_code("cloud-only".into()).await.is_err());
    let init = "/sync/attachments/upload/initiate";
    for request in [
        ApiRequest::post(init).auth(Auth::Session),
        ApiRequest::post(init).header(VAULT_ID_HEADER, VAULT_ID),
        ApiRequest::post(init)
            .auth(Auth::Session)
            .header(VAULT_ID_HEADER, ""),
        ApiRequest::get(init)
            .auth(Auth::Session)
            .header(VAULT_ID_HEADER, VAULT_ID),
        ApiRequest::post("/sync/attachments/unknown")
            .auth(Auth::Session)
            .header(VAULT_ID_HEADER, VAULT_ID),
    ] {
        assert!(auth.http().send(request).await.is_err());
    }
    assert!(wire.sent().is_empty());

    let vault = |name: &str| {
        let path = root.path().join(name);
        fs::create_dir(&path).unwrap();
        let vault = Vault::open(name.into(), path.to_string_lossy().into_owned()).unwrap();
        vault.bind_server_vault(VAULT_ID).unwrap();
        vault
    };
    let a = vault("sender");
    let b = vault("peer");
    let clock = auth.local_device_id().unwrap();
    a.db_handle()
        .call_blocking(move |conn| {
            notes::create(
                conn,
                &notes::NewNote {
                    id: "note",
                    title: "Pictures",
                    folder_path: None,
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                &clock,
                1,
            )?;
            Ok(())
        })
        .unwrap();
    let sync = a.bound_sync(auth.clone(), Declaration::desktop()).unwrap();
    let id = sync
        .upload_attachment(
            "note".into(),
            NAME.into(),
            "text/plain".into(),
            CONTENT.as_bytes().to_vec(),
        )
        .await
        .unwrap();
    let sent = wire.sent();
    let init = sent
        .iter()
        .find(|r| r.path.ends_with("/upload/initiate"))
        .expect("private initiation reached the listener");
    assert_eq!(
        serde_json::from_slice::<Value>(&init.body).unwrap()["filename"],
        "attachment"
    );
    let refs = a
        .db_handle()
        .call_blocking(|conn| notes::read_attachment_references(conn, "note"))
        .unwrap();
    assert_eq!(refs, std::slice::from_ref(&id));
    let reader = b.bound_sync(peer, Declaration::desktop()).unwrap();
    let landed = reader
        .fetch_attachment(id.clone(), Reachable::Wifi)
        .await
        .unwrap();
    assert!(landed.downloaded);
    assert_eq!(
        fs::read(
            root.path()
                .join("peer/images")
                .join(landed.local_path.unwrap())
        )
        .unwrap(),
        CONTENT.as_bytes()
    );
    let cached = b
        .db_handle()
        .call_blocking(move |conn| attachments::get(conn, &id))
        .unwrap()
        .unwrap();
    assert_eq!(cached.filename.as_deref(), Some(NAME));
    connection.disconnect().await.unwrap();
    wire.clear();
    assert!(auth.registered_device_id().is_err());
    assert!(connection.restore().await.is_err());
    assert!(wire.sent().is_empty());
}
