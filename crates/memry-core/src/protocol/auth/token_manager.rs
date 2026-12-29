//! Session token lifecycle, single-flight refresh, and short-lived bearer cache.
//!
//! Kept beside [`super`] for its line ceiling. Only the short-lived bearer
//! `AccessToken` is cached in memory (wrapped in [`Zeroizing`] and bounded by
//! [`ACCESS_TOKEN_CACHE_TTL`]); `RefreshToken`, `SetupToken`, `MasterKey`, and
//! `DeviceSigningKey` are never cached here.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use zeroize::Zeroizing;

use crate::api::errors::{ApiError, AuthError, TransportError};
use crate::protocol::http::{ApiRequest, HttpClient, RetryPolicy, TokenProvider};
use crate::seams::secure_store::{SecureStore, SecureStoreKey};

use super::{
    REFRESH_BACKOFF_BASE_MS, REFRESH_MAX_RETRIES, REFRESH_REJECT_BACKOFF_MS,
    REFRESH_REJECT_TERMINAL_ATTEMPTS, RefreshTokenRequest, RefreshTokenResponse,
};

/// How long a cached bearer access token is served by [`TokenProvider::access_token`]
/// before re-reading [`SecureStore`].
///
/// Short enough that an out-of-band `SecureStore` mutation converges without
/// waiting for a 401, and long enough that an entire sync burst pays at most
/// one OS Keystore/Keychain IPC.
pub const ACCESS_TOKEN_CACHE_TTL: Duration = Duration::from_secs(60);

struct CachedAccessToken {
    token: Zeroizing<String>,
    cached_at: tokio::time::Instant,
}

#[derive(Default)]
struct AccessTokenCache {
    entry: Option<CachedAccessToken>,
    /// Monotonic counter bumped on every mutation or invalidation so a slow
    /// cold `SecureStore::get` that raced with `clear()` or `store_session()`
    /// cannot repopulate the cache with stale bytes.
    generation: u64,
}

impl AccessTokenCache {
    fn get(&mut self) -> Option<String> {
        let now = tokio::time::Instant::now();
        let fresh = self
            .entry
            .as_ref()
            .is_some_and(|e| now.saturating_duration_since(e.cached_at) < ACCESS_TOKEN_CACHE_TTL);
        if fresh {
            return self.entry.as_ref().map(|e| e.token.as_str().to_owned());
        }
        // Drop expired entry immediately so `Zeroizing<String>` wipes its buffer.
        self.entry = None;
        None
    }

    fn set(&mut self, token: &str) {
        self.generation = self.generation.wrapping_add(1);
        self.entry = Some(CachedAccessToken {
            token: Zeroizing::new(token.to_owned()),
            cached_at: tokio::time::Instant::now(),
        });
    }

    fn populate_if_unchanged(&mut self, token: &str, expected_generation: u64) {
        if self.generation == expected_generation {
            self.entry = Some(CachedAccessToken {
                token: Zeroizing::new(token.to_owned()),
                cached_at: tokio::time::Instant::now(),
            });
        }
    }

    fn invalidate(&mut self) -> u64 {
        self.generation = self.generation.wrapping_add(1);
        self.entry = None;
        self.generation
    }
}

#[derive(Debug, Default)]
struct RejectionLatch {
    /// Consecutive 401s on refresh.
    count: u32,
    /// When the current window ends. `tokio`'s clock rather than the wall
    /// clock, because this is a duration the runtime measures and a device
    /// whose wall clock is wrong (chapter 05 §5.16) must not get a different
    /// backoff for it.
    blocked_until: Option<tokio::time::Instant>,
}

/// Holds the session's tokens and owns chapter 02 §2.10's lifecycle.
///
/// The `HttpClient` it refreshes over carries **no** `TokenProvider`, which is
/// what keeps a 401 on `/auth/refresh` from re-entering refresh.
pub struct TokenManager {
    store: Arc<dyn SecureStore>,
    http: Arc<HttpClient>,
    /// The single-flight gate. Held across the network call on purpose: a
    /// second caller waits and then finds the token already replaced.
    flight: tokio::sync::Mutex<()>,
    /// Coalesces concurrent cold misses in [`TokenProvider::access_token`] so
    /// an 8-way sync burst on a cold cache pays one OS `SecureStore` IPC.
    /// Never acquired by `store_session`, `clear`, `invalidate_access_token_cache`,
    /// or `refresh`, so invalidation never blocks on a slow `SecureStore` read
    /// and no lock cycle with `flight` can form.
    cold_read: tokio::sync::Mutex<()>,
    latch: Mutex<RejectionLatch>,
    access_cache: Mutex<AccessTokenCache>,
    // Orders refresh persistence with local teardown, without holding a lock over HTTP.
    session_epoch: Mutex<u64>,
}

impl TokenManager {
    pub fn new(store: Arc<dyn SecureStore>, http: Arc<HttpClient>) -> Self {
        Self {
            store,
            http,
            flight: tokio::sync::Mutex::new(()),
            cold_read: tokio::sync::Mutex::new(()),
            latch: Mutex::new(RejectionLatch::default()),
            access_cache: Mutex::new(AccessTokenCache::default()),
            session_epoch: Mutex::new(0),
        }
    }

    fn read(&self, key: SecureStoreKey) -> Result<Option<String>, AuthError> {
        let Some(bytes) = self.store.get(key)? else {
            return Ok(None);
        };
        String::from_utf8(bytes)
            .map(Some)
            .map_err(|_| AuthError::MalformedToken {
                what: "secure store entry is not UTF-8".to_string(),
            })
    }

    fn write(&self, key: SecureStoreKey, value: &str) -> Result<(), AuthError> {
        self.store.set(key, value.as_bytes().to_vec())?;
        Ok(())
    }

    fn cached_access_token(&self) -> Option<String> {
        let mut cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.get()
    }

    fn cache_generation(&self) -> u64 {
        let cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.generation
    }

    fn set_cached_access_token(&self, token: &str) {
        let mut cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.set(token);
    }

    fn populate_cached_access_token(&self, token: &str, expected_generation: u64) {
        let mut cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.populate_if_unchanged(token, expected_generation);
    }

    /// Drops any cached bearer access token and advances the cache generation.
    fn invalidate_access_token_cache(&self) -> u64 {
        let mut cache = self.access_cache.lock().unwrap_or_else(|e| e.into_inner());
        cache.invalidate()
    }

    /// Reads the access token directly from [`SecureStore`], preserving
    /// `SecureStoreError::Locked` and out-of-band store mutations for callers
    /// that inspect store state (such as session validity checks).
    pub fn access_token_sync(&self) -> Result<Option<String>, AuthError> {
        self.read(SecureStoreKey::AccessToken)
    }

    pub fn refresh_token(&self) -> Result<Option<String>, AuthError> {
        self.read(SecureStoreKey::RefreshToken)
    }

    pub fn setup_token(&self) -> Result<Option<String>, AuthError> {
        self.read(SecureStoreKey::SetupToken)
    }

    pub fn store_setup_token(&self, token: &str) -> Result<(), AuthError> {
        self.write(SecureStoreKey::SetupToken, token)
    }

    /// Stores a fresh pair and retires the setup token: chapter 02 §2.3.3
    /// makes a setup token single-use, so keeping it is keeping a spent
    /// secret.
    pub fn store_session(&self, access: &str, refresh: &str) -> Result<(), AuthError> {
        let mut epoch = self.session_epoch.lock().unwrap_or_else(|e| e.into_inner());
        *epoch = epoch.wrapping_add(1);
        self.write_pair(access, refresh)
    }

    fn write_pair(&self, access: &str, refresh: &str) -> Result<(), AuthError> {
        if let Err(error) = self.write(SecureStoreKey::AccessToken, access) {
            self.invalidate_access_token_cache();
            return Err(error);
        }
        // `AccessToken` is now persisted in `SecureStore`; mirror it in the
        // cache immediately so even a subsequent failure writing `RefreshToken`
        // or deleting `SetupToken` never leaves a stale prior bearer cached.
        self.set_cached_access_token(access);
        self.write(SecureStoreKey::RefreshToken, refresh)?;
        self.store.delete(SecureStoreKey::SetupToken)?;
        self.reset_latch();
        Ok(())
    }

    /// Sign-out and revocation, data-model §B: every entry goes; the latch and
    /// bearer cache reset even on failure.
    pub fn clear(&self) -> Result<(), AuthError> {
        self.end_session(|| {
            let cleared = self.store.clear();
            self.reset_latch();
            Ok(cleared?)
        })
    }

    pub(crate) fn end_session<T>(&self, clear: impl FnOnce() -> T) -> T {
        let mut epoch = self.session_epoch.lock().unwrap_or_else(|e| e.into_inner());
        *epoch = epoch.wrapping_add(1);
        let cleared = clear();
        self.invalidate_access_token_cache();
        cleared
    }

    fn reset_latch(&self) {
        let mut latch = self.latch.lock().unwrap_or_else(|e| e.into_inner());
        *latch = RejectionLatch::default();
    }

    /// How long refresh is blocked for, or `None` when it may run.
    /// `Some(0)` means the latch is permanent (chapter 02 §2.10).
    pub fn refresh_block_ms(&self) -> Option<u64> {
        let latch = self.latch.lock().unwrap_or_else(|e| e.into_inner());
        if latch.count >= REFRESH_REJECT_TERMINAL_ATTEMPTS {
            return Some(0);
        }
        let until = latch.blocked_until?;
        let now = tokio::time::Instant::now();
        (until > now).then(|| (until - now).as_millis() as u64)
    }

    /// Records a 401 and arms the next window, which gives a transient 401
    /// room to clear. The server's two verdicts on the token latch
    /// permanently at once (chapter 02 §2.10): `AUTH_TOKEN_EXPIRED` is its own
    /// `exp` passing, and `AUTH_INVALID_TOKEN` a token the server no longer
    /// holds live, after which it revoked every token of the device (§2.9).
    fn reject(&self, code: &str) -> AuthError {
        let mut latch = self.latch.lock().unwrap_or_else(|e| e.into_inner());
        latch.count += 1;
        if matches!(code, "AUTH_TOKEN_EXPIRED" | "AUTH_INVALID_TOKEN") {
            latch.count = REFRESH_REJECT_TERMINAL_ATTEMPTS;
        }
        if latch.count >= REFRESH_REJECT_TERMINAL_ATTEMPTS {
            latch.blocked_until = None;
            return AuthError::SessionExpired;
        }
        let backoff = REFRESH_REJECT_BACKOFF_MS[(latch.count as usize - 1).min(1)];
        latch.blocked_until = Some(tokio::time::Instant::now() + Duration::from_millis(backoff));
        AuthError::RefreshBlocked {
            retry_in_ms: backoff,
        }
    }

    /// One refresh, single-flighted and latched.
    ///
    /// `stale` is the access token the caller sent. A caller that arrives after
    /// another has already replaced it gets the current token for free, which
    /// is the whole point of the single flight.
    pub async fn refresh(&self, stale: Option<&str>) -> Result<String, AuthError> {
        let entered = *self.session_epoch.lock().unwrap_or_else(|e| e.into_inner());
        let _flight = self.flight.lock().await;
        if entered != *self.session_epoch.lock().unwrap_or_else(|e| e.into_inner()) {
            return Err(AuthError::SessionExpired);
        }

        if let Some(stale) = stale {
            if let Some(cached) = self.cached_access_token()
                && cached != stale
            {
                return Ok(cached);
            }
            // `stale` matched the cached token (or the cache was empty/expired):
            // drop the cached entry and check `SecureStore` directly so an
            // external rotation, deletion, or lock is observed before refreshing.
            let gen_before = self.invalidate_access_token_cache();
            if let Some(current) = self.read(SecureStoreKey::AccessToken)?
                && current != stale
            {
                self.populate_cached_access_token(&current, gen_before);
                return Ok(current);
            }
        }

        match self.refresh_block_ms() {
            Some(0) => {
                self.invalidate_access_token_cache();
                return Err(AuthError::SessionExpired);
            }
            Some(retry_in_ms) => return Err(AuthError::RefreshBlocked { retry_in_ms }),
            None => {}
        }

        let Some(refresh_token) = self.refresh_token()? else {
            self.invalidate_access_token_cache();
            return Err(AuthError::SessionExpired);
        };

        let mut attempt = 0u32;
        loop {
            if entered != *self.session_epoch.lock().unwrap_or_else(|e| e.into_inner()) {
                return Err(AuthError::SessionExpired);
            }
            let request = ApiRequest::post("/auth/refresh")
                .json(&RefreshTokenRequest {
                    refresh_token: refresh_token.clone(),
                })
                // §2.10 owns this ladder, so the HTTP client's own one stays
                // out of the way: two ladders on the same call would multiply.
                .retry(RetryPolicy::never());

            let response = self.http.send_json::<RefreshTokenResponse>(request).await;
            let retry_failure = {
                let epoch = self.session_epoch.lock().unwrap_or_else(|e| e.into_inner());
                if entered != *epoch {
                    return Err(AuthError::SessionExpired);
                }
                match response {
                    Ok(response) => {
                        self.write_pair(&response.access_token, &response.refresh_token)?;
                        return Ok(response.access_token);
                    }
                    // Chapter 02 §2.9: never retry a refused refresh token inline.
                    Err(ApiError::Unauthorized { code, .. }) => {
                        let error = self.reject(&code);
                        if matches!(error, AuthError::SessionExpired) {
                            self.invalidate_access_token_cache();
                        }
                        return Err(error);
                    }
                    Err(
                        error @ (ApiError::DeviceRevoked { .. }
                        | ApiError::Transport {
                            source: TransportError::Cancelled,
                        }),
                    ) => {
                        self.invalidate_access_token_cache();
                        return Err(AuthError::Api { source: error });
                    }
                    Err(error) => error,
                }
            };
            if attempt >= REFRESH_MAX_RETRIES {
                return Err(AuthError::Api {
                    source: retry_failure,
                });
            }
            let delay = REFRESH_BACKOFF_BASE_MS.saturating_mul(1u64 << attempt);
            attempt += 1;
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
    }
}

#[async_trait::async_trait]
impl TokenProvider for TokenManager {
    async fn access_token(&self) -> Option<String> {
        if let Some(token) = self.cached_access_token() {
            return Some(token);
        }
        let _cold = self.cold_read.lock().await;
        if let Some(token) = self.cached_access_token() {
            return Some(token);
        }
        let gen_before = self.cache_generation();
        let token = self.read(SecureStoreKey::AccessToken).ok().flatten()?;
        self.populate_cached_access_token(&token, gen_before);
        Some(token)
    }

    async fn refresh(&self, stale: &str) -> Result<String, ApiError> {
        match TokenManager::refresh(self, Some(stale)).await {
            Ok(token) => Ok(token),
            Err(AuthError::Api { source }) => Err(source),
            // A latch window is a wait, not a verdict (§2.10): the session
            // ends only when the latch turns permanent (#4156).
            Err(AuthError::RefreshBlocked { retry_in_ms }) => Err(ApiError::RateLimited {
                retry_after_s: Some(retry_in_ms.div_ceil(1_000)),
                message: AuthError::RefreshBlocked { retry_in_ms }.to_string(),
            }),
            Err(other) => Err(ApiError::Unauthorized {
                code: "AUTH_INVALID_TOKEN".to_string(),
                message: other.to_string(),
            }),
        }
    }
}
