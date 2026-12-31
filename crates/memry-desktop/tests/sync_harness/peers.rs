//! Bare core vaults on one server vault, each synced by the `SyncDriver` the desktop supervisor
//! builds (`DriverConfig::desktop()`), against the real Worker, plus an Electron peer that pushes
//! rows a Tauri build never writes. Shared by `convergence` and `note_body` (Step 17, #3534).

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::StorageError;
use memry_core::api::journal::Journal;
use memry_core::api::notes_write::NotesWriter;
use memry_core::api::tasks::Tasks;
use memry_core::api::vault::Vault;
use memry_core::crypto::keys;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::envelope::{self, RecordMaterial, RecordRequest, SyncOperation};
use memry_core::protocol::http::{
    ApiRequest, Auth, HttpClient, SYNC_TYPES_HEADER, VAULT_ID_HEADER,
};
use memry_core::protocol::types::Declaration;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::Db;
use memry_core::sync::driver::{DriverConfig, SyncDriver};
use memry_core::sync::engine::PassReport;
use memry_core::sync::outbox;
use memry_core::sync::state::PassTrigger;
use memry_desktop::seams::transport::app_transport;
use serde_json::{Value, json};
use zeroize::Zeroizing;

use super::{MASTER_KEY, NoPins, Online, Server, device_key};

/// The account's vault every peer binds to.
pub(super) const SERVER_VAULT: &str = "9f216ca9-3f75-4779-98ca-937a47c83682";

/// `(payload, deleted_at)` of one stored record.
pub(super) type Stored = (Value, Option<i64>);

pub(super) fn failed(error: impl std::fmt::Display) -> StorageError {
    StorageError::Failed {
        what: error.to_string(),
    }
}

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as i64
}

/// An auth session over the real transport for the server's device `boot`.
fn session_of(server: &Server, boot: &Value) -> (Arc<dyn SecureStore>, Arc<AuthSession>) {
    let secret = BASE64
        .decode(boot["signingSecretKey"].as_str().unwrap())
        .unwrap();
    let store = device_key::with_device_key();
    store.set(SecureStoreKey::DeviceSigningKey, secret).unwrap();
    let token = boot["accessToken"].as_str().unwrap().as_bytes().to_vec();
    store.set(SecureStoreKey::AccessToken, token).unwrap();
    store
        .set(SecureStoreKey::MasterKey, MASTER_KEY.to_vec())
        .unwrap();
    let session = AuthSession::new(
        app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
        store.clone(),
        server.url.clone(),
        "desktop".into(),
        DeviceDescriptor {
            name: format!("harness-{}", boot["deviceId"].as_str().unwrap()),
            platform: DevicePlatform::Macos,
            form_factor: None,
            os_version: None,
            app_version: "1.0.0".into(),
            vault_id: None,
        },
        None,
    )
    .unwrap();
    (store, Arc::new(session))
}

/// One desktop vault: its core, keychain, session and sync driver.
pub(super) struct Peer {
    _dir: tempfile::TempDir,
    data: PathBuf,
    label: String,
    pub vault: Vault,
    pub store: Arc<dyn SecureStore>,
    session: Arc<AuthSession>,
    driver: SyncDriver,
}

fn open_vault(label: &str, data: &Path) -> Vault {
    let vault = Vault::open(label.into(), data.to_string_lossy().into_owned()).unwrap();
    vault
        .set_at_rest_key(Some(Zeroizing::new([5u8; 32])))
        .unwrap();
    vault
}

async fn driver_of(vault: &Vault, session: &Arc<AuthSession>) -> SyncDriver {
    vault
        .sync_driver(
            Arc::clone(session),
            Arc::new(Online),
            DriverConfig::desktop(),
            Vec::new(),
            Vec::new(),
        )
        .await
        .expect("the driver")
}

impl Peer {
    /// A fresh vault for the server's device `boot`, bound to [`SERVER_VAULT`].
    pub(super) async fn new(server: &Server, boot: &Value, label: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let data = dir.path().join("vault/.memry/core");
        std::fs::create_dir_all(&data).unwrap();
        Self::over(server, boot, label, dir, data).await
    }

    /// The core vault already at `data` under `dir`, such as one the first launch imported, for
    /// the server's device `boot`, bound to [`SERVER_VAULT`]. Nothing syncs until [`Self::sync`].
    pub(super) async fn over(
        server: &Server,
        boot: &Value,
        label: &str,
        dir: tempfile::TempDir,
        data: PathBuf,
    ) -> Self {
        let (store, session) = session_of(server, boot);
        session
            .register_vault(SERVER_VAULT.into(), "Harness".into())
            .await
            .expect("the vault is on the account");
        let fresh = !data.join("data.db").try_exists().unwrap();
        let vault = open_vault(label, &data);
        if fresh {
            super::harness_server::bind_cloud_owner(&vault, &session);
            vault.bind_server_vault(SERVER_VAULT).unwrap();
        } else {
            assert_eq!(
                vault.server_vault_id().unwrap().as_deref(),
                Some(SERVER_VAULT)
            );
            let binding = memry_desktop::account::binding::read_binding(&vault)
                .unwrap()
                .unwrap();
            assert_eq!(binding.user_id, session.account_user_id().unwrap());
        }
        let driver = driver_of(&vault, &session).await;
        Self {
            _dir: dir,
            data,
            label: label.to_owned(),
            vault,
            store,
            session,
            driver,
        }
    }

    /// The app quit and started again: the driver and the vault are dropped, then reopened from
    /// the same folder.
    pub(super) async fn restart(self) -> Self {
        let Self {
            _dir,
            data,
            label,
            vault,
            store,
            session,
            driver,
        } = self;
        drop(driver);
        drop(vault);
        let vault = open_vault(&label, &data);
        let driver = driver_of(&vault, &session).await;
        Self {
            _dir,
            data,
            label,
            vault,
            store,
            session,
            driver,
        }
    }

    pub(super) async fn sync(&self) -> PassReport {
        let report = self
            .driver
            .run_pass(PassTrigger::Explicit)
            .await
            .expect("not paused");
        assert!(report.error().is_none(), "{}: {report:?}", self.label);
        report
    }

    pub(super) fn db(&self) -> Db {
        self.vault.db_handle()
    }

    pub(super) fn notes(&self) -> Arc<NotesWriter> {
        self.vault.notes_writer(self.store.clone()).unwrap()
    }

    pub(super) fn tasks(&self) -> Arc<Tasks> {
        self.vault.tasks(self.store.clone()).unwrap()
    }

    pub(super) fn journal(&self) -> Arc<Journal> {
        self.vault.journal(self.store.clone()).unwrap()
    }

    /// The clock id this device's writes tick.
    pub(super) fn clock_id(&self) -> String {
        self.notes().device_id()
    }

    pub(super) fn queued(&self) -> usize {
        self.db().call_blocking(|c| outbox::depth(c)).unwrap()
    }

    /// Every stored record of `item_type`, by id.
    pub(super) fn records(&self, item_type: &'static str) -> BTreeMap<String, Stored> {
        let rows: Vec<(String, Option<String>, Option<i64>)> = self
            .db()
            .call_blocking(move |conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT item_id, payload, deleted_at FROM sync_items WHERE item_type = ?1",
                    )
                    .map_err(failed)?;
                let rows = statement
                    .query_map([item_type], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                    })
                    .map_err(failed)?;
                rows.collect::<Result<_, _>>().map_err(failed)
            })
            .expect("the records");
        rows.into_iter()
            .map(|(id, payload, deleted_at)| {
                let payload = payload.map_or(Value::Null, |text| {
                    serde_json::from_str(&text).expect("a json payload")
                });
                (id, (payload, deleted_at))
            })
            .collect()
    }

    /// The text of each block of document `doc_id`, empty blocks left out.
    pub(super) fn texts(&self, doc_id: &str) -> Vec<String> {
        let blocks = self.vault.notes().blocks(doc_id.to_owned()).unwrap();
        blocks
            .unwrap_or_default()
            .iter()
            .map(|block| block.inline.iter().map(|run| run.text.as_str()).collect())
            .filter(|text: &String| !text.is_empty())
            .collect()
    }
}

/// Passes on every peer in turn until a whole round pushes nothing, then every outbox is empty.
pub(super) async fn settle(peers: &[&Peer]) {
    for _ in 0..6 {
        let mut pushed = false;
        for peer in peers {
            pushed |= peer.sync().await.pushed;
        }
        if !pushed {
            for peer in peers {
                assert_eq!(peer.queued(), 0, "{} still queues rows", peer.label);
            }
            return;
        }
    }
    panic!("the peers never went quiet");
}

/// An Electron install on the same account: it pushes a record as Electron seals one, with the
/// clock it states, `_offline` included (chapter 06 §6.6), which no Tauri build sends.
pub(super) struct ElectronPeer {
    http: Arc<HttpClient>,
    device_id: String,
    secret: Vec<u8>,
    vault_key: Vec<u8>,
}

impl ElectronPeer {
    pub(super) fn new(server: &Server, boot: &Value) -> Self {
        let (_, session) = session_of(server, boot);
        Self {
            http: session.http(),
            device_id: boot["deviceId"].as_str().unwrap().to_owned(),
            secret: BASE64
                .decode(boot["signingSecretKey"].as_str().unwrap())
                .unwrap(),
            vault_key: keys::derive_vault_key(&MASTER_KEY).unwrap().to_vec(),
        }
    }

    /// Pushes `payload` as `item_type`/`id` under the payload's own `clock`; the server accepts it.
    pub(super) async fn put(
        &self,
        item_type: &str,
        id: &str,
        operation: SyncOperation,
        payload: &Value,
    ) {
        let clock = serde_json::from_value(payload["clock"].clone()).expect("a clock");
        let content = payload.to_string();
        let sealed = envelope::encrypt(
            &RecordRequest {
                id,
                item_type,
                operation,
                content: content.as_bytes(),
                vault_key: &self.vault_key,
                signing_secret_key: &self.secret,
                signer_device_id: &self.device_id,
                clock: Some(clock),
                state_vector: None,
                deleted_at: None,
            },
            &RecordMaterial::random(),
        )
        .expect("sealed");
        let request = ApiRequest::new("POST", "/sync/push")
            .auth(Auth::Session)
            .header(SYNC_TYPES_HEADER, &Declaration::desktop().header_value())
            .header(VAULT_ID_HEADER, SERVER_VAULT)
            .json(&json!({ "items": [envelope::to_record_push_json(&sealed.envelope)] }));
        let answer: Value = self.http.send_json(request).await.expect("the push");
        assert_eq!(answer["accepted"], json!([id]), "{answer}");
    }
}
