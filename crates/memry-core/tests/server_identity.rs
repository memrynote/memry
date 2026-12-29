use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU8, AtomicUsize, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use memry_core::api::auth::{AuthSession, AuthState, DeviceDescriptor};
use memry_core::api::errors::{AuthError, SecureStoreError, TransportError};
use memry_core::protocol::auth::DevicePlatform;
use memry_core::protocol::http::{ApiRequest, Auth, RetryPolicy};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::Notify;
use tokio::task::{JoinHandle, JoinSet};
use tokio_rustls::TlsAcceptor;
use tokio_rustls::rustls::{self, pki_types::PrivatePkcs8KeyDer};

#[path = "server_identity/private.rs"]
mod private;

#[derive(Default)]
struct DeviceStore {
    entries: Mutex<HashMap<String, Vec<u8>>>,
    locked: AtomicBool,
    grant_reads: AtomicUsize,
    fail_selection_write: AtomicU8,
    fail_grant_delete: AtomicBool,
}

// Desktop's shipped, unsuffixed account names, in the same map as private entries.
fn legacy_name(key: SecureStoreKey) -> &'static str {
    match key {
        SecureStoreKey::MasterKey => "master-key",
        SecureStoreKey::DeviceSigningKey => "device-signing-key",
        SecureStoreKey::AccessToken => "access-token",
        SecureStoreKey::RefreshToken => "refresh-token",
        SecureStoreKey::SetupToken => "setup-token",
    }
}

impl SecureStore for DeviceStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        if self.locked.load(SeqCst) {
            return Err(SecureStoreError::Locked);
        }
        Ok(self.entries.lock().unwrap().get(legacy_name(key)).cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.entries
            .lock()
            .unwrap()
            .insert(legacy_name(key).into(), value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.entries.lock().unwrap().remove(legacy_name(key));
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        for key in [
            SecureStoreKey::MasterKey,
            SecureStoreKey::DeviceSigningKey,
            SecureStoreKey::AccessToken,
            SecureStoreKey::RefreshToken,
            SecureStoreKey::SetupToken,
        ] {
            self.delete(key)?;
        }
        Ok(())
    }
}

struct LocalHttps(reqwest::Client);

#[async_trait::async_trait]
impl Transport for LocalHttps {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        let mut builder = self
            .0
            .request(request.method.parse().unwrap(), request.url)
            .timeout(Duration::from_millis(request.timeout_ms.min(5_000)));
        for (name, value) in request.headers {
            builder = builder.header(name, value);
        }
        if let Some(body) = request.body {
            builder = builder.body(body);
        }
        let failed = |error: reqwest::Error| {
            if error.is_connect() {
                TransportError::Tls {
                    what: "local TLS handshake failed".into(),
                }
            } else {
                TransportError::Failed {
                    what: "local HTTPS fixture failed".into(),
                }
            }
        };
        let response = builder.send().await.map_err(failed)?;
        let status = response.status().as_u16();
        let headers = response
            .headers()
            .iter()
            .map(|(name, value)| (name.to_string(), value.to_str().unwrap().to_owned()))
            .collect();
        Ok(HttpResponse {
            status,
            headers,
            body: response.bytes().await.map_err(failed)?.to_vec(),
        })
    }

    fn open_socket(
        &self,
        _: SocketRequest,
        _: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        Err(TransportError::Cancelled)
    }
}

fn transport(servers: &[&Server]) -> Arc<dyn Transport> {
    let client = reqwest::Client::builder()
        .tls_certs_only(servers.iter().map(|server| server.cert.clone()))
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .build()
        .unwrap();
    Arc::new(LocalHttps(client))
}

#[derive(Default)]
struct Transcript {
    anonymous_probes: usize,
    bad_probes: usize,
    old_bearers: usize,
    new_bearers: usize,
    refreshes: usize,
    logouts: usize,
    unhandled: usize,
}

struct ServerState {
    identity: Mutex<Value>,
    binding: Value,
    redirect: Mutex<Option<String>>,
    received: Mutex<Transcript>,
    refresh_arrived: Notify,
    release_refresh: Notify,
    refresh_answered: Notify,
}

struct Server {
    origin: String,
    cert: reqwest::Certificate,
    state: Arc<ServerState>,
    task: JoinHandle<()>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

impl Server {
    async fn start() -> Self {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("https://{}", listener.local_addr().unwrap());
        let identity_fixture: Value = serde_json::from_str(include_str!(
            "../../../packages/contracts/test-vectors/self-hosted.json"
        ))
        .unwrap();
        let mut identity = identity_fixture["private"]["extendedIdentity"].clone();
        identity["origin"] = json!(origin);
        let state = Arc::new(ServerState {
            identity: Mutex::new(identity),
            binding: identity_fixture["binding"].clone(),
            redirect: Mutex::new(None),
            received: Mutex::new(Transcript::default()),
            refresh_arrived: Notify::new(),
            release_refresh: Notify::new(),
            refresh_answered: Notify::new(),
        });
        let rcgen::CertifiedKey { cert, signing_key } =
            rcgen::generate_simple_self_signed(vec!["127.0.0.1".into()]).unwrap();
        let root = reqwest::Certificate::from_der(cert.der()).unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(
            rustls::ServerConfig::builder()
                .with_no_client_auth()
                .with_single_cert(
                    vec![cert.der().clone()],
                    PrivatePkcs8KeyDer::from(signing_key.serialize_der()).into(),
                )
                .unwrap(),
        ));
        let server_state = state.clone();
        let task = tokio::spawn(async move {
            let mut requests = JoinSet::new();
            loop {
                tokio::select! {
                    accepted = listener.accept() => {
                        let (stream, _) = accepted.unwrap();
                        requests.spawn(answer(stream, acceptor.clone(), server_state.clone()));
                    }
                    result = requests.join_next(), if !requests.is_empty() => { result.unwrap().unwrap(); }
                }
            }
        });
        Self {
            origin,
            cert: root,
            state,
            task,
        }
    }
}

async fn answer(stream: TcpStream, acceptor: TlsAcceptor, state: Arc<ServerState>) {
    let Ok(tls) = acceptor.accept(stream).await else {
        return;
    };
    let mut stream = BufReader::new(tls);
    let mut first = String::new();
    if stream.read_line(&mut first).await.unwrap_or(0) == 0 {
        return;
    }
    let path = first.split_whitespace().nth(1).unwrap();
    let mut headers = HashMap::new();
    loop {
        let mut line = String::new();
        if stream.read_line(&mut line).await.unwrap_or(0) == 0 {
            return;
        }
        if line == "\r\n" {
            break;
        }
        let (key, value) = line.split_once(':').unwrap();
        headers.insert(key.to_ascii_lowercase(), value.trim().to_owned());
    }
    let mut body = vec![
        0;
        headers
            .get("content-length")
            .and_then(|value| value.parse().ok())
            .unwrap_or(0)
    ];
    if stream.read_exact(&mut body).await.is_err() {
        return;
    }
    let auth = headers.get("authorization").map(String::as_str);
    let (status, extra, payload) = match path {
        "/auth/instance" => {
            let mut received = state.received.lock().unwrap();
            if first.starts_with("GET ")
                && auth.is_none()
                && !headers.contains_key("cookie")
                && !headers.contains_key("x-memry-vault-id")
                && body.is_empty()
                && headers
                    .get("cache-control")
                    .is_some_and(|value| value.contains("no-store"))
            {
                received.anonymous_probes += 1;
            } else {
                received.bad_probes += 1;
            }
            if let Some(target) = state.redirect.lock().unwrap().as_ref() {
                (
                    "307 Temporary Redirect",
                    format!("Location: {target}\r\n"),
                    json!({}),
                )
            } else {
                (
                    "200 OK",
                    String::new(),
                    state.identity.lock().unwrap().clone(),
                )
            }
        }
        "/sync/status" => {
            let mut received = state.received.lock().unwrap();
            match auth {
                Some("Bearer old-access") => {
                    received.old_bearers += 1;
                    (
                        "401 Unauthorized",
                        String::new(),
                        json!({"error":{"code":"AUTH_TOKEN_EXPIRED","message":"expired"}}),
                    )
                }
                Some("Bearer next-access") => {
                    received.new_bearers += 1;
                    (
                        "200 OK",
                        String::new(),
                        json!({"connected":true,"userId":state.binding["userId"],"vaultId":state.binding["vaultId"]}),
                    )
                }
                _ => {
                    received.unhandled += 1;
                    ("401 Unauthorized", String::new(), json!({}))
                }
            }
        }
        "/auth/refresh" => {
            let first = {
                let mut received = state.received.lock().unwrap();
                received.refreshes += 1;
                if !serde_json::from_slice::<Value>(&body)
                    .is_ok_and(|value| value["refreshToken"] == "old-refresh")
                {
                    received.unhandled += 1;
                }
                received.refreshes == 1
            };
            if first {
                state.refresh_arrived.notify_one();
                state.release_refresh.notified().await;
            }
            (
                "200 OK",
                String::new(),
                json!({"accessToken":"next-access","refreshToken":"next-refresh","expiresIn":900}),
            )
        }
        "/auth/logout" => {
            if matches!(auth, Some("Bearer old-access" | "Bearer next-access")) {
                state.received.lock().unwrap().logouts += 1;
            } else {
                state.received.lock().unwrap().unhandled += 1;
            }
            ("200 OK", String::new(), json!({}))
        }
        _ => {
            state.received.lock().unwrap().unhandled += 1;
            ("404 Not Found", String::new(), json!({}))
        }
    };
    let text = payload.to_string();
    let response = format!(
        "HTTP/1.1 {status}\r\n{extra}Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{text}",
        text.len()
    );
    let _ = stream.get_mut().write_all(response.as_bytes()).await;
    let _ = stream.get_mut().shutdown().await;
    if path == "/auth/refresh" {
        state.refresh_answered.notify_one();
    }
}

fn descriptor() -> DeviceDescriptor {
    DeviceDescriptor {
        name: "local-proof".into(),
        platform: DevicePlatform::Macos,
        form_factor: None,
        os_version: None,
        app_version: "1.1.0".into(),
        vault_id: None,
    }
}

fn cloud(server: &Server, store: Arc<DeviceStore>) -> AuthSession {
    AuthSession::new(
        transport(&[server]),
        store,
        server.origin.clone(),
        "desktop".into(),
        descriptor(),
        None,
    )
    .unwrap()
}

fn status() -> ApiRequest {
    ApiRequest::get("/sync/status")
        .auth(Auth::Session)
        .retry(RetryPolicy::never())
}

async fn reached(signal: &Notify) {
    tokio::time::timeout(Duration::from_secs(5), signal.notified())
        .await
        .unwrap();
}

async fn retry_after_unlock(server: &Server, store: &DeviceStore, session: Arc<AuthSession>) {
    assert_eq!(session.restore().unwrap(), AuthState::Registered);
    let device = session.local_device_id().unwrap();
    let probes = server.state.received.lock().unwrap().anonymous_probes;

    store.locked.store(true, SeqCst);
    assert_eq!(
        session.refresh().await.unwrap_err(),
        AuthError::SecureStore {
            source: SecureStoreError::Locked
        }
    );
    {
        let received = server.state.received.lock().unwrap();
        assert_eq!((received.anonymous_probes, received.refreshes), (probes, 0));
    }
    store.locked.store(false, SeqCst);
    assert_eq!(session.restore().unwrap(), AuthState::Registered);

    let retry = session.clone();
    let request = tokio::spawn(async move { retry.refresh().await });
    reached(&server.state.refresh_arrived).await;
    assert_eq!(session.restore().unwrap(), AuthState::Refreshing);
    assert!(matches!(
        session.refresh().await,
        Err(AuthError::InvalidState { .. })
    ));
    server.state.release_refresh.notify_one();
    assert_eq!(request.await.unwrap().unwrap(), AuthState::Registered);
    assert_eq!(session.local_device_id().unwrap(), device);
    let status: Value = session.http().send_json(status()).await.unwrap();
    assert_eq!(status["vaultId"], server.state.binding["vaultId"]);
    let received = server.state.received.lock().unwrap();
    assert_eq!(
        (received.refreshes, received.new_bearers, received.unhandled),
        (1, 1, 0)
    );
}

#[tokio::test]
async fn cloud_refresh_retries_after_unlock() {
    let server = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    store
        .set(SecureStoreKey::RefreshToken, b"old-refresh".to_vec())
        .unwrap();
    let session = Arc::new(cloud(&server, store.clone()));
    retry_after_unlock(&server, &store, session).await;
}

#[tokio::test]
async fn delayed_cloud_refresh_cannot_restore_a_signed_out_session() {
    let server = Server::start().await;
    let store = Arc::new(DeviceStore::default());
    store
        .set(SecureStoreKey::AccessToken, b"old-access".to_vec())
        .unwrap();
    store
        .set(SecureStoreKey::RefreshToken, b"old-refresh".to_vec())
        .unwrap();
    let session = cloud(&server, store.clone());
    assert_eq!(session.restore().unwrap(), AuthState::Registered);
    let http = session.http();
    let request = tokio::spawn(async move { http.send(status()).await });
    reached(&server.state.refresh_arrived).await;
    assert_eq!(session.sign_out().await.unwrap(), AuthState::SignedOut);
    server.state.release_refresh.notify_one();
    reached(&server.state.refresh_answered).await;
    assert!(
        request.await.unwrap().is_err(),
        "a request replayed after sign-out"
    );
    assert_eq!(
        cloud(&server, store).restore().unwrap(),
        AuthState::SignedOut
    );
    let received = server.state.received.lock().unwrap();
    assert_eq!(
        (
            received.old_bearers,
            received.refreshes,
            received.logouts,
            received.new_bearers
        ),
        (1, 1, 1, 0)
    );
}
