//! Regression tests for `TokenManager`'s short-lived bearer `AccessToken` cache.
//!
//! Verifies that hot-path `HttpClient` bursts coalesce to a single `SecureStore`
//! read, that only `AccessToken` is cached, and that invalidation, rotation,
//! 401 single-flight refresh, TTL expiry, error propagation, and concurrent
//! clear-vs-cold-read races all stay coherent.

#[allow(unused_imports)]
use crate::http_fakes;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use http_fakes::*;
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::{ApiError, AuthError, SecureStoreError, TransportError};
use memry_core::protocol::auth::{ACCESS_TOKEN_CACHE_TTL, DevicePlatform, TokenManager};
use memry_core::protocol::http::{ApiRequest, Auth, ClientIdentity, HttpClient, TokenProvider};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};

const BASE: &str = "https://sync.example.com";

#[derive(Default)]
struct CountingStore {
    entries: Mutex<HashMap<SecureStoreKey, Vec<u8>>>,
    gets: Mutex<HashMap<SecureStoreKey, usize>>,
    locked: AtomicBool,
    fail_clear: AtomicBool,
    fail_set_access: AtomicBool,
}

impl CountingStore {
    fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn put_text(&self, key: SecureStoreKey, value: &str) {
        self.entries
            .lock()
            .unwrap()
            .insert(key, value.as_bytes().to_vec());
    }

    fn put_bytes(&self, key: SecureStoreKey, value: Vec<u8>) {
        self.entries.lock().unwrap().insert(key, value);
    }

    fn get_count(&self, key: SecureStoreKey) -> usize {
        *self.gets.lock().unwrap().get(&key).unwrap_or(&0)
    }
}

impl SecureStore for CountingStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        *self.gets.lock().unwrap().entry(key).or_insert(0) += 1;
        if self.locked.load(Ordering::SeqCst) {
            return Err(SecureStoreError::Locked);
        }
        Ok(self.entries.lock().unwrap().get(&key).cloned())
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        if self.locked.load(Ordering::SeqCst) {
            return Err(SecureStoreError::Locked);
        }
        if key == SecureStoreKey::AccessToken && self.fail_set_access.load(Ordering::SeqCst) {
            return Err(SecureStoreError::Failed {
                what: "refused access token write".into(),
            });
        }
        self.entries.lock().unwrap().insert(key, value);
        Ok(())
    }

    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.entries.lock().unwrap().remove(&key);
        Ok(())
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        if self.fail_clear.load(Ordering::SeqCst) {
            return Err(SecureStoreError::Failed {
                what: "refused clear".into(),
            });
        }
        self.entries.lock().unwrap().clear();
        Ok(())
    }
}

struct BurstTransport {
    served: AtomicUsize,
    expected_auth: String,
    mismatch: AtomicUsize,
}

impl BurstTransport {
    fn expecting(token: &str) -> Arc<Self> {
        Arc::new(Self {
            served: AtomicUsize::new(0),
            expected_auth: format!("Bearer {token}"),
            mismatch: AtomicUsize::new(0),
        })
    }
}

#[async_trait::async_trait]
impl Transport for BurstTransport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.headers.get("authorization").map(String::as_str)
            == Some(self.expected_auth.as_str())
        {
            self.served.fetch_add(1, Ordering::Relaxed);
        } else {
            self.mismatch.fetch_add(1, Ordering::Relaxed);
        }
        Ok(HttpResponse {
            status: 200,
            headers: HashMap::new(),
            body: Vec::new(),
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

fn client_and_tokens(
    transport: Arc<dyn Transport>,
    store: Arc<dyn SecureStore>,
) -> (Arc<HttpClient>, Arc<TokenManager>) {
    let identity = ClientIdentity::new("android", "1.0.0").unwrap();
    let refresh_http = Arc::new(HttpClient::new(transport.clone(), BASE, identity.clone()));
    let tokens = Arc::new(TokenManager::new(store, refresh_http));
    let client = Arc::new(
        HttpClient::new(transport, BASE, identity)
            .with_sleeper(RecordingSleeper::new())
            .with_tokens(tokens.clone()),
    );
    (client, tokens)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_http_burst_reads_secure_store_once() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-burst");
    let transport = BurstTransport::expecting("access-burst");
    let (client, _tokens) = client_and_tokens(transport.clone(), store.clone());

    let mut handles = Vec::new();
    for _ in 0..8 {
        let client = Arc::clone(&client);
        handles.push(tokio::spawn(async move {
            for _ in 0..100 {
                client
                    .send(ApiRequest::get("/sync/changes").auth(Auth::Session))
                    .await
                    .expect("burst request");
            }
        }));
    }
    for handle in handles {
        handle.await.unwrap();
    }

    assert_eq!(transport.served.load(Ordering::Relaxed), 800);
    assert_eq!(transport.mismatch.load(Ordering::Relaxed), 0);
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);
}

#[tokio::test]
async fn only_access_token_is_cached_never_refresh_or_setup_token() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-1");
    store.put_text(SecureStoreKey::RefreshToken, "refresh-1");
    store.put_text(SecureStoreKey::SetupToken, "setup-1");
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport, store.clone());

    for _ in 0..5 {
        assert_eq!(tokens.access_token().await.as_deref(), Some("access-1"));
        assert_eq!(
            tokens.refresh_token().unwrap().as_deref(),
            Some("refresh-1")
        );
        assert_eq!(tokens.setup_token().unwrap().as_deref(), Some("setup-1"));
    }

    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);
    assert_eq!(store.get_count(SecureStoreKey::RefreshToken), 5);
    assert_eq!(store.get_count(SecureStoreKey::SetupToken), 5);
}

#[tokio::test]
async fn store_session_rotates_cache_and_write_failure_invalidates_stale_entry() {
    let store = CountingStore::new();
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport, store.clone());

    tokens.store_session("access-1", "refresh-1").unwrap();
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-1"));
    assert_eq!(
        store.get_count(SecureStoreKey::AccessToken),
        0,
        "store_session primes cache without re-reading SecureStore"
    );

    tokens.store_session("access-2", "refresh-2").unwrap();
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-2"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 0);

    // If persisting the new access token fails, the prior cache entry must not
    // survive; the next read consults SecureStore directly.
    store.fail_set_access.store(true, Ordering::SeqCst);
    assert!(tokens.store_session("access-3", "refresh-3").is_err());
    store.fail_set_access.store(false, Ordering::SeqCst);
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-2"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);
}

#[tokio::test]
async fn clear_invalidates_cache_even_when_store_clear_fails() {
    let store = CountingStore::new();
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport, store.clone());

    tokens.store_session("access-1", "refresh-1").unwrap();
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-1"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 0);

    tokens.clear().unwrap();
    assert_eq!(tokens.access_token().await, None);
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);

    // Prime again, then fail `store.clear()` and ensure cache was still dropped.
    tokens.store_session("access-2", "refresh-2").unwrap();
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-2"));
    store.fail_clear.store(true, Ordering::SeqCst);
    assert!(tokens.clear().is_err());
    // Cache must be cleared: a subsequent lookup has to consult SecureStore.
    let before = store.get_count(SecureStoreKey::AccessToken);
    let _ = tokens.access_token().await;
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), before + 1);
}

#[tokio::test]
async fn sign_out_keeping_master_key_invalidates_cached_access_token() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-before");
    store.put_text(SecureStoreKey::MasterKey, "master");
    let transport = FakeTransport::new(vec![response(200, "{}"), response(200, "{}")]);
    let session = AuthSession::new(
        transport.clone(),
        store.clone(),
        BASE.to_string(),
        "desktop".to_string(),
        DeviceDescriptor {
            name: "test".to_string(),
            platform: DevicePlatform::Macos,
            form_factor: None,
            os_version: None,
            app_version: "1.0.0".to_string(),
            vault_id: None,
        },
        None,
    )
    .unwrap();

    // Warm the bearer cache through a real session HTTP call.
    session
        .http()
        .send(ApiRequest::get("/sync/changes").auth(Auth::Session))
        .await
        .unwrap();
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);

    let kept = session.sign_out_keeping_master_key();
    assert!(kept.is_empty(), "{kept:?}");

    // Next HTTP call must not send the invalidated cached bearer.
    session
        .http()
        .send(ApiRequest::get("/sync/changes").auth(Auth::Session))
        .await
        .unwrap();
    let calls = transport.calls();
    assert_eq!(
        calls[0].headers.get("authorization").map(String::as_str),
        Some("Bearer access-before")
    );
    assert_eq!(calls[1].headers.get("authorization"), None);
}

struct Rotating401Transport {
    first_wave_401: tokio::sync::Barrier,
    refresh_calls: AtomicUsize,
    ok_calls: AtomicUsize,
}

#[async_trait::async_trait]
impl Transport for Rotating401Transport {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.url.ends_with("/auth/refresh") {
            self.refresh_calls.fetch_add(1, Ordering::SeqCst);
            tokio::time::sleep(Duration::from_millis(20)).await;
            return Ok(HttpResponse {
                status: 200,
                headers: HashMap::new(),
                body: br#"{"accessToken":"access-2","refreshToken":"refresh-2","expiresIn":900}"#
                    .to_vec(),
            });
        }
        if request.headers.get("authorization").map(String::as_str) == Some("Bearer access-2") {
            self.ok_calls.fetch_add(1, Ordering::SeqCst);
            return Ok(HttpResponse {
                status: 200,
                headers: HashMap::new(),
                body: Vec::new(),
            });
        }
        // Hold until all 8 callers have attached `access-1` and reached the
        // server so every caller hits the 401 single-flight together.
        self.first_wave_401.wait().await;
        Ok(HttpResponse {
            status: 401,
            headers: HashMap::new(),
            body: br#"{"error":{"code":"AUTH_TOKEN_EXPIRED","message":"expired"}}"#.to_vec(),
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

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn concurrent_401_single_flight_refreshes_once_and_warms_cache() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-1");
    store.put_text(SecureStoreKey::RefreshToken, "refresh-1");
    let transport = Arc::new(Rotating401Transport {
        first_wave_401: tokio::sync::Barrier::new(8),
        refresh_calls: AtomicUsize::new(0),
        ok_calls: AtomicUsize::new(0),
    });
    let (client, _tokens) = client_and_tokens(transport.clone(), store.clone());

    let mut handles = Vec::new();
    for _ in 0..8 {
        let client = Arc::clone(&client);
        handles.push(tokio::spawn(async move {
            client
                .send(ApiRequest::get("/sync/changes").auth(Auth::Session))
                .await
                .expect("replayed after single-flight refresh");
        }));
    }
    for handle in handles {
        handle.await.unwrap();
    }

    assert_eq!(transport.refresh_calls.load(Ordering::SeqCst), 1);
    assert_eq!(transport.ok_calls.load(Ordering::SeqCst), 8);
    // 1 initial cold read shared by all 8 tasks + 1 direct SecureStore
    // verification by the first caller entering refresh; the 7 queued siblings
    // take the newly cached token without hitting SecureStore again.
    let gets_after_refresh = store.get_count(SecureStoreKey::AccessToken);
    assert_eq!(
        gets_after_refresh, 2,
        "expected exactly 2 AccessToken store reads (1 cold + 1 refresh verify), got {gets_after_refresh}"
    );

    // Follow-up burst hits the newly cached `access-2` with zero store reads.
    for _ in 0..20 {
        client
            .send(ApiRequest::get("/sync/changes").auth(Auth::Session))
            .await
            .unwrap();
    }
    assert_eq!(
        store.get_count(SecureStoreKey::AccessToken),
        gets_after_refresh
    );
}

#[tokio::test]
async fn refresh_bypasses_cache_and_observes_external_store_rotation() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-1");
    store.put_text(SecureStoreKey::RefreshToken, "refresh-1");
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport.clone(), store.clone());

    assert_eq!(tokens.access_token().await.as_deref(), Some("access-1"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);

    // External writer rotates SecureStore directly.
    store.put_text(SecureStoreKey::AccessToken, "access-external");

    // 401 refresh with stale `"access-1"` must bypass the cache, read
    // SecureStore directly, return `"access-external"` without hitting the
    // network, and update the cache to `"access-external"`.
    let refreshed = tokens.refresh(Some("access-1")).await.unwrap();
    assert_eq!(refreshed, "access-external");
    assert_eq!(transport.call_count(), 0);
    assert_eq!(
        tokens.access_token().await.as_deref(),
        Some("access-external")
    );
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 2);
}

#[tokio::test(start_paused = true)]
async fn terminal_refresh_rejection_invalidates_cached_access_token() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-1");
    store.put_text(SecureStoreKey::RefreshToken, "refresh-1");
    let transport = FakeTransport::new(vec![
        error_response(401, "AUTH_TOKEN_EXPIRED", "expired"),
        error_response(401, "AUTH_INVALID_TOKEN", "revoked"),
    ]);
    let (client, tokens) = client_and_tokens(transport, store.clone());

    let err = client
        .send(ApiRequest::get("/sync/changes").auth(Auth::Session))
        .await
        .unwrap_err();
    assert!(matches!(err, ApiError::Unauthorized { .. }), "{err:?}");

    // Cache was invalidated on terminal rejection, so deleting from store is
    // immediately visible to the next `access_token()` call.
    store.delete(SecureStoreKey::AccessToken).unwrap();
    assert_eq!(tokens.access_token().await, None);
}

#[tokio::test]
async fn cold_miss_never_caches_none_locked_or_malformed_utf8() {
    let store = CountingStore::new();
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport, store.clone());

    // Absent entry is not negatively cached.
    assert_eq!(tokens.access_token().await, None);
    store.put_text(SecureStoreKey::AccessToken, "access-after-empty");
    assert_eq!(
        tokens.access_token().await.as_deref(),
        Some("access-after-empty")
    );

    // Clear, then lock store: cold miss returns None on `TokenProvider` and
    // propagates `SecureStoreError::Locked` on `access_token_sync`, without
    // poisoning future reads once unlocked.
    tokens.clear().unwrap();
    store.put_text(SecureStoreKey::AccessToken, "access-locked");
    store.locked.store(true, Ordering::SeqCst);
    assert_eq!(tokens.access_token().await, None);
    assert!(matches!(
        tokens.access_token_sync(),
        Err(AuthError::SecureStore {
            source: SecureStoreError::Locked
        })
    ));
    store.locked.store(false, Ordering::SeqCst);
    assert_eq!(
        tokens.access_token().await.as_deref(),
        Some("access-locked")
    );

    // Clear, then store invalid UTF-8: rejected cleanly and not cached.
    tokens.clear().unwrap();
    store.put_bytes(SecureStoreKey::AccessToken, vec![0xff, 0xfe]);
    assert_eq!(tokens.access_token().await, None);
    assert!(matches!(
        tokens.access_token_sync(),
        Err(AuthError::MalformedToken { .. })
    ));
    store.put_text(SecureStoreKey::AccessToken, "access-utf8-ok");
    assert_eq!(
        tokens.access_token().await.as_deref(),
        Some("access-utf8-ok")
    );
}

#[tokio::test(start_paused = true)]
async fn cache_expires_after_ttl_and_rereads_secure_store() {
    let store = CountingStore::new();
    store.put_text(SecureStoreKey::AccessToken, "access-v1");
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport, store.clone());

    assert_eq!(tokens.access_token().await.as_deref(), Some("access-v1"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);

    // Out-of-band store mutation before TTL stays on cached value until TTL
    // elapses, then converges on the next read.
    store.put_text(SecureStoreKey::AccessToken, "access-v2");
    tokio::time::advance(ACCESS_TOKEN_CACHE_TTL - Duration::from_secs(1)).await;
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-v1"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 1);

    tokio::time::advance(Duration::from_secs(1)).await;
    assert_eq!(tokens.access_token().await.as_deref(), Some("access-v2"));
    assert_eq!(store.get_count(SecureStoreKey::AccessToken), 2);
}

struct GatedColdReadStore {
    entries: Mutex<HashMap<SecureStoreKey, Vec<u8>>>,
    paused_once: AtomicBool,
    entered: std::sync::mpsc::SyncSender<()>,
    release: Mutex<std::sync::mpsc::Receiver<()>>,
}

impl SecureStore for GatedColdReadStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        let value = self.entries.lock().unwrap().get(&key).cloned();
        if key == SecureStoreKey::AccessToken && !self.paused_once.swap(true, Ordering::SeqCst) {
            self.entered.send(()).unwrap();
            self.release.lock().unwrap().recv().unwrap();
        }
        Ok(value)
    }

    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.entries.lock().unwrap().insert(key, value);
        Ok(())
    }

    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.entries.lock().unwrap().remove(&key);
        Ok(())
    }

    fn clear(&self) -> Result<(), SecureStoreError> {
        self.entries.lock().unwrap().clear();
        Ok(())
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stale_cold_read_cannot_resurrect_token_cleared_in_flight() {
    let (entered_tx, entered_rx) = std::sync::mpsc::sync_channel(1);
    let (release_tx, release_rx) = std::sync::mpsc::sync_channel(1);
    let mut initial = HashMap::new();
    initial.insert(SecureStoreKey::AccessToken, b"stale-token".to_vec());
    let store = Arc::new(GatedColdReadStore {
        entries: Mutex::new(initial),
        paused_once: AtomicBool::new(false),
        entered: entered_tx,
        release: Mutex::new(release_rx),
    });
    let transport = FakeTransport::new(vec![]);
    let (_client, tokens) = client_and_tokens(transport, store);

    let reader_tokens = Arc::clone(&tokens);
    let reader = tokio::spawn(async move { reader_tokens.access_token().await });

    // Wait until the cold read has fetched `"stale-token"` and paused before
    // populating the cache.
    tokio::task::spawn_blocking(move || entered_rx.recv().unwrap())
        .await
        .unwrap();

    // Sign-out clears SecureStore and invalidates the cache while the cold
    // read is still in flight.
    tokens.clear().unwrap();
    release_tx.send(()).unwrap();

    // The racing read returns what it fetched before clear, but the bumped
    // generation prevents it from repopulating the cache.
    assert_eq!(reader.await.unwrap().as_deref(), Some("stale-token"));
    assert_eq!(tokens.access_token().await, None);
}
