//! #8581 and #8586: use the selected private connection, not a protocol client with a test token.
use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use async_trait::async_trait;
use memry_core::api::auth::{
    AuthSession, DeviceDescriptor, EncryptionKeyState, OwnerKeyState, PrivateOwnerSession,
    PrivateSyncConnection,
};
use memry_core::api::crypto::generate_recovery_phrase;
use memry_core::api::errors::{SecureStoreError, SyncError, TransportError};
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
use memry_core::sync::account_binding::VaultEligibility;
use memry_core::sync::driver::DriverConfig;
use memry_desktop::account::binding::{self, AccountVault, BindingInputs, BindingState, Decision};
use serde_json::Value;

use super::{CONTENT, NAME, SCRIPT, check_markers};
use crate::{Server, VAULT_ID, Wire};

const ORIGIN: &str = "https://attachments.example.test";

#[derive(Default)]
struct Store(Mutex<HashMap<String, Vec<u8>>>, AtomicBool);

impl PrivateSessionStore for Store {
    fn read(&self, entry: String) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if self.1.load(Ordering::SeqCst) {
            return Err(SecureStoreError::Locked);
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

// Stand in for TLS termination only after the private transport has checked the origin.
struct Loopback(Arc<Wire>, String);

#[async_trait]
impl Transport for Loopback {
    async fn send(&self, mut request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let path = request
            .url
            .strip_prefix(&self.1)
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
) -> (PrivateSyncConnection, Arc<AuthSession>, Arc<Store>) {
    let origin = server.boot["origin"].as_str().unwrap().to_owned();
    let store = Arc::new(Store::default());
    let connect = || {
        PrivateSyncConnection::new(
            Arc::new(Loopback(wire.clone(), origin.clone())),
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
        .probe(connection.propose(origin.clone()).unwrap())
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
    (reopened, restored, store)
}

fn create(dir: &Path, auth: &AuthSession) -> Vault {
    Vault::create_local(
        VAULT_ID.into(),
        dir.to_string_lossy().into_owned(),
        auth.local_device_id().unwrap(),
    )
    .unwrap()
}

fn seed(vault: &Vault, sql: &str) {
    vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute_batch(sql).unwrap();
            Ok(())
        })
        .unwrap();
}

fn note(vault: &Vault, auth: &AuthSession, id: &str) {
    let device = auth.local_device_id().unwrap();
    vault
        .db_handle()
        .call_blocking(|conn| {
            notes::create(
                conn,
                &notes::NewNote {
                    id,
                    title: id,
                    folder_path: None,
                    content: "",
                    tags: &[],
                    properties: None,
                    emoji: None,
                },
                &device,
                1,
            )?;
            Ok(())
        })
        .unwrap();
}

async fn attach(vault: &Vault, auth: &Arc<AuthSession>) -> Result<(), SyncError> {
    vault
        .confirm_private_sync(auth.clone(), "Pictures".into())
        .await
}

async fn driver(
    vault: &Vault,
    auth: &Arc<AuthSession>,
) -> Result<memry_core::sync::driver::SyncDriver, SyncError> {
    vault
        .sync_driver(
            auth.clone(),
            Arc::new(crate::harness_server::Online),
            DriverConfig::desktop(),
            vec![],
            vec![],
        )
        .await
}

async fn retry_on_original_only(vault: &Vault, auth: &Arc<AuthSession>, wire: &Wire, file: &Path) {
    let root = tempfile::tempdir().unwrap();
    let user = auth.account_user_id().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0", &user]);
    let second = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, other, _) =
        enroll(&mut server, second.clone(), root.path(), &phrase, true).await;
    assert_ne!(connection.selected_server().unwrap().origin, ORIGIN);
    assert_eq!(other.account_user_id().as_ref(), Some(&user));
    create(&root.path().join("other"), &other)
        .confirm_private_sync(other.clone(), "Second".into())
        .await
        .unwrap();
    second.clear();

    let first = driver(vault, auth).await.unwrap();
    let transfer =
        |session: &AuthSession| first.attachment_transfer(session, crate::sanitize_filename);
    wire.cut(|r| r.url.ends_with("/complete"));
    let error = transfer(auth)
        .unwrap()
        .upload_file(fs::File::open(file).unwrap(), NAME, &[], None)
        .await
        .unwrap_err();
    assert!(error.is_resumable());
    let complete = wire
        .sent()
        .into_iter()
        .find(|r| r.path.ends_with("/complete"))
        .unwrap()
        .path;
    assert!(transfer(&other).is_err());
    assert!(driver(vault, &other).await.is_err());
    assert!(vault.sync(other.clone()).sync_now().await.is_err());
    assert!(attach(vault, &other).await.is_err());
    assert!(second.sent().is_empty());
    wire.cut(|_| false);
    wire.clear();
    transfer(auth)
        .unwrap()
        .upload_file(fs::File::open(file).unwrap(), NAME, &[], None)
        .await
        .unwrap();
    let retried = wire.sent();
    assert!(retried.iter().any(|r| r.path == complete));
    assert!(!retried.iter().any(|r| r.path.ends_with("/initiate")));
    assert!(second.sent().is_empty());
}

fn check_old_desktop(vault: &Vault, user: &str) {
    // The pre-feature desktop reads only the folder's v1 JSON, then calls this unchanged
    // decision without consulting the registry. The account even lists the same UUID.
    let json = vault.account_binding().unwrap().unwrap();
    assert!(!json.contains(ORIGIN));
    let inputs = BindingInputs {
        binding: Some(serde_json::from_str(&json).unwrap()),
        user_id: user.to_owned(),
        local_vault_uuid: VAULT_ID.into(),
        server_vault_bound: true,
        has_local_content: true,
        has_foreign_history: false,
        account_vaults: Some(vec![AccountVault {
            vault_uuid: VAULT_ID.into(),
            name: None,
        }]),
    };
    assert_eq!(
        binding::decide(&inputs),
        Decision::Hold(BindingState::Foreign)
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn enrolled_private_peers_transfer_without_cloud_access() {
    let root = tempfile::tempdir().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[root.path().to_str().unwrap(), "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth, store) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let (_peer, peer, _) = enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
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

    let bare = root.path().join("bare");
    fs::create_dir(&bare).unwrap();
    let bare = Vault::open(VAULT_ID.into(), bare.to_string_lossy().into_owned()).unwrap();
    bare.bind_server_vault(VAULT_ID).unwrap();
    assert!(
        bare.bound_sync(auth.clone(), Declaration::desktop())
            .is_err(),
        "a bare vault UUID does not authorize a private upload"
    );
    assert!(driver(&bare, &auth).await.is_err());
    assert!(attach(&bare, &auth).await.is_err());
    assert!(wire.sent().is_empty());

    for (case, sql) in [
        (
            "cloud",
            "INSERT INTO meta VALUES('sync.account-binding.v1','{\"userId\":\"cloud\",\"mode\":\"sync\"}')",
        ),
        (
            "damaged",
            "INSERT INTO meta VALUES('sync.account-binding.v1','not json')",
        ),
        (
            "cursor",
            "INSERT INTO sync_cursors(scope,cursor,updated_at) VALUES('record','90',1)",
        ),
        (
            "first",
            "INSERT INTO meta VALUES('first_sync.completed','1')",
        ),
        (
            "body",
            "INSERT INTO yjs_updates(doc_id,seq,update_blob,created_at) VALUES('old',1,X'00',1)",
        ),
        (
            "retry",
            "INSERT INTO outbox(item_type,item_id,op,enqueued_at,attempt_count) VALUES('note','n','crdt-update',1,1)",
        ),
    ] {
        let vault = create(&root.path().join(case), &auth);
        seed(&vault, sql);
        assert!(attach(&vault, &auth).await.is_err(), "{case}");
        assert!(vault.sync(auth.clone()).sync_now().await.is_err(), "{case}");
        assert!(wire.sent().is_empty(), "{case}");
    }
    let a = create(&root.path().join("sender"), &auth);
    let b = create(&root.path().join("peer"), &peer);
    note(&a, &auth, "note");
    let offline = a.sync(auth.clone());
    let pending = offline.pending_changes().unwrap();
    assert!(pending > 0);
    assert_eq!(
        a.sync_eligibility(auth.clone()).unwrap(),
        VaultEligibility::NeedsConsent
    );
    assert!(offline.sync_now().await.is_err());
    assert!(offline.upload_queued_attachments().await.is_err());
    assert!(wire.sent().is_empty());
    assert!(a.server_vault_id().unwrap().is_none());
    assert!(a.account_binding().unwrap().is_none());
    let path = root.path().join("sender");
    let offline_file = path.join("note.md");
    fs::write(&offline_file, b"Offline").unwrap();
    seed(
        &a,
        "CREATE TEMP TRIGGER stop_bind BEFORE INSERT ON meta
        WHEN NEW.key = 'sync.account-binding.v1' BEGIN SELECT RAISE(ABORT,'disk full'); END;",
    );
    assert!(attach(&a, &auth).await.is_err());
    assert!(wire.sent().is_empty());
    assert_eq!(offline.pending_changes().unwrap(), pending);
    assert_eq!(a.server_vault_id().unwrap(), None);
    drop((offline, a));
    let copied = root.path().join("copied");
    fs::create_dir(&copied).unwrap();
    fs::copy(path.join("data.db"), copied.join("data.db")).unwrap();
    let copied = Vault::open(VAULT_ID.into(), copied.to_string_lossy().into_owned()).unwrap();
    assert!(attach(&copied, &auth).await.is_err());
    assert!(wire.sent().is_empty());
    let a = Vault::open(VAULT_ID.into(), path.to_string_lossy().into_owned()).unwrap();
    wire.cut(|request| request.url.ends_with("/sync/vaults"));
    assert!(attach(&a, &auth).await.is_err());
    assert!(wire.sent().iter().any(|r| r.path == "/sync/vaults"));
    let user = auth.account_user_id().unwrap();
    drop(a);
    wire.clear();
    wire.cut(|_| false);
    let a = Vault::open(VAULT_ID.into(), path.to_string_lossy().into_owned()).unwrap();
    store.1.store(true, Ordering::SeqCst);
    assert!(driver(&a, &auth).await.is_err());
    assert!(wire.sent().is_empty());
    store.1.store(false, Ordering::SeqCst);
    assert_eq!(a.server_vault_id().unwrap().as_deref(), Some(VAULT_ID));
    check_old_desktop(&a, &user);
    attach(&a, &auth).await.unwrap();
    attach(&b, &peer).await.unwrap();
    let sync = a.bound_sync(auth.clone(), Declaration::desktop()).unwrap();
    let pass = sync.sync_now().await.unwrap();
    assert!(pass.pushed > 0);
    assert!(
        wire.sent()
            .iter()
            .any(|request| request.path == "/sync/push")
    );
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
    wire.clear();
    retry_on_original_only(&a, &auth, &wire, &offline_file).await;
    note(&a, &auth, "offline-after-sync");
    let pending = sync.pending_changes().unwrap();
    assert!(pending > 0);
    connection.disconnect().await.unwrap();
    a.clear_sync_session_state().unwrap();
    wire.clear();
    assert!(sync.sync_now().await.is_err());
    drop((sync, a));
    let reopened = Vault::open(VAULT_ID.into(), path.to_string_lossy().into_owned()).unwrap();
    assert_eq!(
        reopened.server_vault_id().unwrap().as_deref(),
        Some(VAULT_ID)
    );
    assert_eq!(
        reopened.sync(auth.clone()).pending_changes().unwrap(),
        pending
    );
    check_old_desktop(&reopened, &user);
    assert_eq!(fs::read(offline_file).unwrap(), b"Offline");
    assert!(auth.registered_device_id().is_err());
    assert!(connection.restore().await.is_err());
    assert!(wire.sent().is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn restored_private_server_pulls_below_an_old_cursor_before_it_writes() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().to_str().unwrap();
    let mut server = Server::launch_with(SCRIPT, &[path, "0"]);
    let wire = Wire::new(&server);
    let phrase = generate_recovery_phrase();
    let (connection, auth, _) = enroll(&mut server, wire.clone(), root.path(), &phrase, true).await;
    let local = root.path().join("local");
    let vault = create(&local, &auth);
    attach(&vault, &auth).await.unwrap();
    let other = create(&root.path().join("author"), &auth);
    attach(&other, &auth).await.unwrap();
    note(&other, &auth, "remote");
    assert!(other.sync(auth.clone()).sync_now().await.unwrap().pushed > 0);
    // This folder saw a later version of the same record than the restored server has.
    seed(
        &other,
        "UPDATE sync_items SET server_cursor=900 WHERE item_id='remote'",
    );
    note(&vault, &auth, "offline");
    let pending = vault.sync(auth.clone()).pending_changes().unwrap();
    assert!(pending > 0);
    seed(
        &vault,
        "INSERT OR REPLACE INTO sync_cursors(scope,cursor,updated_at) VALUES('record','90',1);
        INSERT OR REPLACE INTO meta(key,value) VALUES('first_sync.completed','1');",
    );
    connection.disconnect().await.unwrap();
    drop((vault, other));
    server.crash();
    // A new activation of this synthetic volume, not a test of the backup command (#8594).
    let file = root.path().join("data/instance.json");
    let mut state: Value = serde_json::from_slice(&fs::read(&file).unwrap()).unwrap();
    state["identity"]["generation"] = Value::String(uuid::Uuid::new_v4().to_string());
    fs::write(&file, serde_json::to_vec(&state).unwrap()).unwrap();
    let mut server = Server::launch_with(SCRIPT, &[path, "0"]);
    let wire = Wire::new(&server);
    let (_connection, fresh, _) =
        enroll(&mut server, wire.clone(), root.path(), &phrase, false).await;
    let reopen = || Vault::open(VAULT_ID.into(), local.to_string_lossy().into_owned()).unwrap();
    let divergent = Vault::open(
        VAULT_ID.into(),
        root.path().join("author").to_string_lossy().into_owned(),
    )
    .unwrap();
    let error = divergent
        .reconcile_restored_server(fresh.clone())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("history is incomplete"));
    assert!(divergent.sync(fresh.clone()).sync_now().await.is_err());
    let vault = reopen();
    assert_eq!(
        vault.sync_eligibility(fresh.clone()).unwrap(),
        VaultEligibility::ReconciliationRequired
    );
    let sync = vault.sync(fresh.clone());
    wire.clear();
    assert!(sync.sync_now().await.is_err());
    assert!(attach(&vault, &fresh).await.is_err());
    assert!(wire.sent().is_empty());
    wire.cut(|request| request.url.contains("/sync/manifest?"));
    assert!(
        vault
            .reconcile_restored_server(fresh.clone())
            .await
            .is_err()
    );
    assert_eq!(sync.pending_changes().unwrap(), pending);
    drop((vault, sync));
    wire.cut(|_| false);
    let vault = reopen();
    let sync = vault.sync(fresh.clone());
    assert!(sync.sync_now().await.is_err());
    vault
        .reconcile_restored_server(fresh.clone())
        .await
        .unwrap();
    assert_eq!(
        vault.sync_eligibility(fresh).unwrap(),
        VaultEligibility::Current
    );
    assert!(
        !wire
            .sent()
            .iter()
            .any(|request| request.path == "/sync/push")
    );
    let notes: i64 = vault
        .db_handle()
        .call_blocking(|conn| {
            Ok(conn
                .query_row(
                    "SELECT count(*) FROM notes WHERE id IN ('remote','offline')",
                    [],
                    |row| row.get(0),
                )
                .unwrap())
        })
        .unwrap();
    assert_eq!(notes, 2);
    assert!(sync.sync_now().await.unwrap().pushed > 0);
}
