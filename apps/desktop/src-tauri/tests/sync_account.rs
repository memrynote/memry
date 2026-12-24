//! Sign-out through the IPC a renderer calls (`sync_logout`), on a mock app over a real
//! `AccountService`, `BillingService` and `memry-config.json`, with the server scripted, and the
//! Google Calendar tokens it forgets.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, mpsc};

use crate::support::{MemoryStore, Mocked, WAIT};
use memry_core::api::calendar_provider_sync::CalendarGoogleCalendar;
use memry_core::api::errors::{SecureStoreError, TransportError};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_desktop::account::{AccountService, device};
use memry_desktop::billing::{BillingService, CheckoutPage, OpenFailed, UrlOpener};
use memry_desktop::calendar_providers::credentials::ProviderCredentials;
use memry_desktop::calendar_providers::google::auth::{GoogleAuth, GoogleClientConfig};
use memry_desktop::calendar_providers::google_accounts::GoogleAccounts;
use memry_desktop::calendar_providers::google_sync::{self, GoogleRunner, GoogleSync};
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::GenericSecrets;
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::collect_commands;

/// `{"sub":"u","device_id":"server-device","exp":4102444800}`, unsigned: the session reads the
/// claims and the scripted server checks nothing.
const ACCESS_TOKEN: &str = "eyJhbGciOiJFZERTQSIsInR5cCI6IkpXVCJ9.\
    eyJzdWIiOiJ1IiwiZGV2aWNlX2lkIjoic2VydmVyLWRldmljZSIsImV4cCI6NDEwMjQ0NDgwMH0.c2ln";
const STATUS: &str = "https://sync.test/auth/billing";

/// Answers the billing status with a paid plan once `release` fires, telling `asked` it
/// arrived; every other request (the session's logout) is `200 {}`.
struct Server {
    asked: Mutex<mpsc::Sender<()>>,
    release: Arc<tokio::sync::Notify>,
}

#[async_trait::async_trait]
impl Transport for Server {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let body = if request.url == STATUS {
            self.asked.lock().unwrap().send(()).unwrap();
            self.release.notified().await;
            json!({
                "plan": "plus", "cadence": "monthly", "status": "active", "source": "paddle",
                "email": "a@b.c",
                "limits": {
                    "storageLimit": 1_073_741_824, "maxFileSize": 5_242_880, "maxVaults": 1,
                    "versionHistoryDays": 30,
                },
                "usage": { "storageUsed": 0 },
                "expiresAt": null,
                "canManageBilling": true,
            })
        } else {
            json!({})
        };
        Ok(HttpResponse {
            status: 200,
            headers: HashMap::new(),
            body: body.to_string().into_bytes(),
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

struct NoBrowser;

impl UrlOpener for NoBrowser {
    fn open(&self, _url: &str) -> Result<(), OpenFailed> {
        Err(OpenFailed::Failed)
    }
}

/// A keychain holding a signed-in account.
fn signed_in() -> Arc<MemoryStore> {
    let keychain = Arc::new(MemoryStore::default());
    for (key, value) in [
        (SecureStoreKey::MasterKey, vec![9; 32]),
        (
            SecureStoreKey::DeviceSigningKey,
            memry_core::crypto::sodium::sign_seed_keypair(&[7; 32])
                .unwrap()
                .1
                .to_vec(),
        ),
        (
            SecureStoreKey::AccessToken,
            ACCESS_TOKEN.as_bytes().to_vec(),
        ),
        (SecureStoreKey::RefreshToken, b"refresh".to_vec()),
    ] {
        keychain.set(key, value).unwrap();
    }
    keychain
}

/// Account A's plan answers after A signed out through `sync_logout`: the next account starts
/// with no cached verdict and no file limit of A's.
#[test]
fn a_plan_answer_landing_after_sync_logout_is_not_kept() {
    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::sync_account::sync_logout::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let keychain = signed_in();
    let (asked, arrived) = mpsc::channel();
    let release = Arc::new(tokio::sync::Notify::new());
    let server = Arc::new(Server {
        asked: Mutex::new(asked),
        release: release.clone(),
    });
    let account = Arc::new(
        AccountService::new(
            server,
            keychain,
            "https://sync.test".into(),
            device::descriptor("1.0.0"),
            config.clone(),
        )
        .unwrap(),
    );
    let billing = Arc::new(BillingService::new(
        account.clone(),
        config.clone(),
        Arc::new(NoBrowser),
        mocked.session().inner().clone(),
        None,
        tauri::async_runtime::handle().inner().clone(),
        CheckoutPage::default(),
    ));
    mocked.webview.manage(account);
    mocked.webview.manage(billing.clone());

    let asking = billing.clone();
    let status = tauri::async_runtime::spawn(async move { asking.status().await });
    arrived.recv_timeout(WAIT).expect("the status is in flight");

    let signed_out = mocked.invoke("sync_logout", json!({})).unwrap();
    assert_eq!(signed_out["success"], json!(true));
    release.notify_one();
    tauri::async_runtime::block_on(status).unwrap().unwrap();

    let entitlement = config.read(|c| c.get("sync").and_then(|s| s.get("entitlement")).cloned());
    assert_eq!(entitlement.unwrap_or(Value::Null), Value::Null);
    assert_eq!(billing.max_file_size(), None);
}

/// Google Calendar's tokens go at sign-out before and whatever the account teardown returns
/// (`session-teardown.ts:61-75`): here `memry-config.json` is not an object, so the teardown fails.
#[test]
fn sync_logout_forgets_google_calendar_tokens_when_the_account_teardown_fails() {
    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::sync_account::sync_logout::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memry-config.json");
    let config = Arc::new(AppConfig::load(path.clone()));
    let (asked, _arrived) = mpsc::channel();
    let server = Arc::new(Server {
        asked: Mutex::new(asked),
        release: Arc::new(tokio::sync::Notify::new()),
    });
    let account = Arc::new(
        AccountService::new(
            server,
            signed_in(),
            "https://sync.test".into(),
            device::descriptor("1.0.0"),
            config,
        )
        .unwrap(),
    );
    mocked.webview.manage(account);
    // Changed under the app and not an object: the teardown's config write refuses.
    std::fs::write(&path, "[]").unwrap();

    let secrets = Arc::new(Secrets::default());
    let access = format!("access-token-{EMAIL}");
    secrets.set_secret(GOOGLE_SERVICE, &access, b"acc").unwrap();
    let auth = GoogleAuth::new(
        GoogleClientConfig {
            client_id: Some("cid.apps.googleusercontent.com".into()),
            client_secret: None,
        },
        memry_desktop::http::client(),
        Arc::new(ProviderCredentials::new(secrets.clone(), None)),
    );
    let session = mocked.session().inner().clone();
    let open = session.current().unwrap();
    open.vault
        .calendar(mocked.store.clone())
        .unwrap()
        .google_connect(
            EMAIL.into(),
            None,
            CalendarGoogleCalendar {
                id: EMAIL.into(),
                title: "Mine".into(),
                timezone: None,
                color: None,
                is_primary: true,
                access_role: None,
            },
            Vec::new(),
            "UTC".into(),
        )
        .unwrap();
    drop(open);
    let accounts = Arc::new(GoogleAccounts::new(auth, mocked.store.clone()));
    let runner = GoogleRunner::new(
        GoogleSync::new(accounts, Arc::new(|_| {})),
        session,
        tauri::async_runtime::handle().inner().clone(),
        google_sync::TICK,
    );
    mocked.webview.manage(runner);

    assert!(mocked.invoke("sync_logout", json!({})).is_err());
    assert_eq!(secrets.get_secret(GOOGLE_SERVICE, &access).unwrap(), None);
}

pub(crate) const EMAIL: &str = "me@example.com";
pub(crate) const GOOGLE_SERVICE: &str = "com.memrynote.memry.calendar.google";

#[derive(Default)]
pub(crate) struct Secrets(Mutex<HashMap<(String, String), Vec<u8>>>);

impl GenericSecrets for Secrets {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Vec<u8>>, SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        Ok(self.0.lock().unwrap().get(&key).cloned())
    }

    fn set_secret(
        &self,
        service: &str,
        account: &str,
        value: &[u8],
    ) -> Result<(), SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        self.0.lock().unwrap().insert(key, value.to_vec());
        Ok(())
    }

    fn delete_secret(&self, service: &str, account: &str) -> Result<(), SecureStoreError> {
        let key = (service.to_owned(), account.to_owned());
        self.0.lock().unwrap().remove(&key);
        Ok(())
    }
}

/// Answers `GET /sync/storage` with a breakdown, recording the paths it was asked.
#[derive(Default)]
struct StorageServer {
    paths: Mutex<Vec<String>>,
}

#[async_trait::async_trait]
impl Transport for StorageServer {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        self.paths.lock().unwrap().push(request.url.clone());
        let body = json!({
            "used": 1536, "limit": 4096,
            "breakdown": { "notes": 1024, "attachments": 256, "crdt": 128, "other": 128 },
        });
        Ok(HttpResponse {
            status: 200,
            headers: HashMap::new(),
            body: body.to_string().into_bytes(),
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

/// `sync_get_storage_breakdown` (`ipc/sync-core-handlers.ts:318-328`) through the IPC the storage
/// bar calls: Electron's `StorageBreakdownResult`, and `null` with no request once
/// `memry-config.json` caches an unpaid plan.
#[test]
fn the_storage_breakdown_reaches_the_renderer_in_electrons_shape() {
    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::sync::sync_get_storage_breakdown::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let server = Arc::new(StorageServer::default());
    let account = AccountService::new(
        server.clone(),
        signed_in(),
        "https://sync.test".into(),
        device::descriptor("1.0.0"),
        config.clone(),
    )
    .unwrap();
    mocked.webview.manage(Arc::new(account));

    let breakdown = mocked
        .invoke("sync_get_storage_breakdown", json!({}))
        .unwrap();
    assert_eq!(
        breakdown,
        json!({
            "used": 1536, "limit": 4096,
            "breakdown": { "notes": 1024, "attachments": 256, "crdt": 128, "other": 128 },
        })
    );
    assert_eq!(
        *server.paths.lock().unwrap(),
        ["https://sync.test/sync/storage"]
    );

    config
        .update(|c| {
            c.insert(
                "sync".into(),
                json!({ "entitlement": { "isPaid": false, "plan": "free", "status": "active" } }),
            );
            Ok::<_, memry_desktop::registry::ConfigError>(())
        })
        .unwrap();
    let unpaid = mocked
        .invoke("sync_get_storage_breakdown", json!({}))
        .unwrap();
    assert_eq!(unpaid, Value::Null);
    assert_eq!(server.paths.lock().unwrap().len(), 1);
}

struct UndeletableStore {
    inner: Arc<MemoryStore>,
    stuck: Vec<SecureStoreKey>,
}

impl SecureStore for UndeletableStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        self.inner.get(key)
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.inner.set(key, value)
    }

    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        if self.stuck.contains(&key) {
            return Err(SecureStoreError::Failed {
                what: "credential remained present in the keychain after 5 delete attempts".into(),
            });
        }
        self.inner.delete(key)
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        let mut first = Ok(());
        for key in [
            SecureStoreKey::MasterKey,
            SecureStoreKey::DeviceSigningKey,
            SecureStoreKey::AccessToken,
            SecureStoreKey::RefreshToken,
            SecureStoreKey::SetupToken,
        ] {
            if let Err(error) = self.delete(key) {
                first = first.and(Err(error));
            }
        }
        first
    }
}

#[test]
fn sync_logout_reports_telemetry_error_when_keychain_leaves_entries_behind() {
    use memry_desktop::seams::transport::NativeTransport;
    use memry_desktop::telemetry::Service;
    use memry_desktop::telemetry::service::{Context, Sender};

    let commands = tauri_specta::Builder::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::sync_account::sync_logout::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let dir = tempfile::tempdir().unwrap();
    let config = Arc::new(AppConfig::load(dir.path().join("memry-config.json")));
    let keychain = Arc::new(UndeletableStore {
        inner: signed_in(),
        stuck: vec![SecureStoreKey::RefreshToken, SecureStoreKey::MasterKey],
    });
    let (asked, _arrived) = mpsc::channel();
    let server = Arc::new(Server {
        asked: Mutex::new(asked),
        release: Arc::new(tokio::sync::Notify::new()),
    });
    let account = Arc::new(
        AccountService::new(
            server,
            keychain,
            "https://sync.test".into(),
            device::descriptor("1.0.0"),
            config,
        )
        .unwrap(),
    );
    let telemetry = Arc::new(Service::start(
        dir.path(),
        Context {
            install_id: "i".into(),
            session_id: "s".into(),
            app_version: "1.0.0".into(),
            build_channel: "production".into(),
            platform: "windows".into(),
            arch: "x64".into(),
            locale: "en".into(),
            timezone_offset_minutes: 0,
        },
        Sender::new("http://127.0.0.1:1/x", NativeTransport::loopback()),
        true,
    ));
    mocked.webview.manage(account);
    mocked.webview.manage(telemetry.clone());

    let signed_out = mocked.invoke("sync_logout", json!({})).unwrap();
    assert_eq!(signed_out["success"], json!(true));
    assert_eq!(
        signed_out["keychainWarning"],
        json!("Failed to remove: refresh-token, master-key")
    );

    let queued = telemetry.queued();
    let event = queued
        .iter()
        .find(|event| {
            event.name == "app_error_seen"
                && event.error_code.as_deref() == Some("secure_store_delete_failed")
        })
        .expect("telemetry must record secure_store_delete_failed on sign-out leftover");
    assert_eq!(event.source.as_deref(), Some("keychain"));
    assert_eq!(event.action, "sync_logout");
    let message = event
        .error
        .as_ref()
        .and_then(|detail| detail.message.as_deref())
        .expect("error detail message");
    assert!(message.contains("refresh-token, master-key"), "{message}");
    assert!(!message.contains("eyJ"), "secret leaked: {message}");
}
