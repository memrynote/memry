//! The Microsoft sign-in of the OneNote importer (`onenote-auth.ts`): authorization code with PKCE
//! S256 for a public client, in the system browser, back to the one-shot loopback at
//! `http://localhost:<port>` (the redirect the Azure "Mobile and desktop" registration allows),
//! within ten minutes. A newer sign-in ends the one in flight.
//!
//! Tokens and the profile live in this device's keychain under [`SERVICE`], keyed
//! `<kind>-__memry_onenote__` plus `-<MEMRY_DEVICE>`: Electron's names under this app's service,
//! where the Electron migration copies them (`electron_import::secrets_import`). The access token
//! is served from memory until a minute before it expires, then refreshed from the stored refresh
//! token, one refresh at a time. Codes, verifiers, states and tokens are never logged.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use memry_core::api::errors::SecureStoreError;
use memry_core::crypto::sodium::random_bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::oneshot;
use tokio::time::Instant;
use url::Url;
use zeroize::Zeroizing;

use super::error::OneNoteError;
use crate::calendar_providers::google::oauth::{code_challenge, code_verifier};
use crate::config::RuntimeConfig;
use crate::http::read_capped;
use crate::oauth::loopback::{CallbackOutcome, OneShotCallback, Pages};
use crate::seams::secure_store::GenericSecrets;

pub const SERVICE: &str = "com.memrynote.memry.import.onenote";
/// `DEFAULT_ACCOUNT_ID`: the importer tracks one Microsoft account.
pub const ACCOUNT_ID: &str = "__memry_onenote__";
/// Common tenant: personal, work and school accounts.
pub const AUTHORIZE_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/authorize";
pub const TOKEN_URL: &str = "https://login.microsoftonline.com/common/oauth2/v2.0/token";
const ME_URL: &str = "https://graph.microsoft.com/v1.0/me";
/// `MS_SCOPES`: `offline_access` yields the refresh token.
pub const SCOPES: &str = "offline_access user.read notes.read";
pub const OAUTH_TIMEOUT: Duration = Duration::from_secs(10 * 60);
/// `EXPIRY_MARGIN_MS`.
const EXPIRY_MARGIN: Duration = Duration::from_secs(60);
/// Token and profile calls; Electron's `fetch` had no deadline.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// A token or profile answer is a few kilobytes.
const MAX_SMALL_BODY: usize = 64 * 1024;
const SCOPE: &str = "OneNoteImport";

/// `getCallbackHtml('OneNote connected')` and `getCallbackHtml('Microsoft sign-in failed')`.
pub const PAGES: Pages = Pages {
    success: "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><title>memrynote</title></head>\n<body><h1>OneNote connected</h1><p>You can close this window and return to memrynote.</p></body></html>",
    error: "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><title>memrynote</title></head>\n<body><h1>Microsoft sign-in failed</h1><p>You can close this window and return to memrynote.</p></body></html>",
};

/// `OneNoteAccountInfo`.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
pub struct OneNoteAccountInfo {
    pub name: String,
    pub email: String,
}

/// `OneNoteAuthStatusResult`: `account` is `null` when no account is signed in or its profile
/// could not be read.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
pub struct OneNoteAuthStatus {
    pub configured: bool,
    pub connected: bool,
    pub account: Option<OneNoteAccountInfo>,
}

impl OneNoteAuthStatus {
    pub const NOT_CONFIGURED: Self = Self {
        configured: false,
        connected: false,
        account: None,
    };
}

/// Opens the consent page in the system browser (`shell.openExternal`). An error means no
/// browser opened and the caller offered the URL to open by hand: the sign-in still waits.
pub type OpenBrowser = dyn Fn(&str) -> Result<(), String> + Send + Sync;

#[derive(Clone, Copy)]
enum Kind {
    Access,
    Refresh,
    Profile,
}

impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Access => "access-token",
            Self::Refresh => "refresh-token",
            Self::Profile => "profile",
        }
    }
}

struct Cached {
    token: Zeroizing<String>,
    expires_at: Instant,
}

pub struct OneNoteAuth {
    client_id: String,
    pub(super) http: reqwest::Client,
    secrets: Arc<dyn GenericSecrets>,
    /// `MEMRY_DEVICE`; empty adds no suffix.
    device: Option<String>,
    ttl: Duration,
    cache: Mutex<Option<Cached>>,
    refreshing: tokio::sync::Mutex<()>,
    attempts: AtomicU64,
    /// The sign-in waiting for its browser; dropping the sender ends it.
    active: Mutex<Option<(u64, oneshot::Sender<()>)>>,
}

impl OneNoteAuth {
    /// The app's, over [`crate::http::client`]; `None` when the build has no OneNote client id
    /// (`isOneNoteConfigured`).
    pub fn for_app(
        config: &RuntimeConfig,
        secrets: Arc<dyn GenericSecrets>,
        device: Option<String>,
    ) -> Option<Arc<Self>> {
        let client_id = config.onenote_client_id.as_deref()?.trim();
        (!client_id.is_empty()).then(|| {
            Self::new(
                client_id,
                crate::http::client(),
                secrets,
                device,
                OAUTH_TIMEOUT,
            )
        })
    }

    /// [`Self::for_app`] with another HTTP client and wait for the browser, for tests.
    #[doc(hidden)]
    pub fn new(
        client_id: &str,
        http: reqwest::Client,
        secrets: Arc<dyn GenericSecrets>,
        device: Option<String>,
        ttl: Duration,
    ) -> Arc<Self> {
        Arc::new(Self {
            client_id: client_id.to_owned(),
            http,
            secrets,
            device: device.filter(|d| !d.is_empty()),
            ttl,
            cache: Mutex::new(None),
            refreshing: tokio::sync::Mutex::new(()),
            attempts: AtomicU64::new(0),
            active: Mutex::new(None),
        })
    }

    /// `accountKey`.
    pub fn account_key(device: Option<&str>, kind: &str) -> String {
        match device.filter(|d| !d.is_empty()) {
            Some(device) => format!("{kind}-{ACCOUNT_ID}-{device}"),
            None => format!("{kind}-{ACCOUNT_ID}"),
        }
    }

    /// `readSecret`: an entry this device cannot read (a locked or failing store, bytes that
    /// are not text) reads as absent, so a sign-in can replace it.
    async fn read(&self, kind: Kind) -> Result<Option<Zeroizing<String>>, OneNoteError> {
        let (secrets, account) = (
            Arc::clone(&self.secrets),
            Self::account_key(self.device.as_deref(), kind.as_str()),
        );
        let read = tokio::task::spawn_blocking(move || secrets.get_secret(SERVICE, &account))
            .await
            .map_err(|_| OneNoteError::Keychain(task_failed()))?;
        match read {
            Ok(Some(bytes)) => match String::from_utf8(bytes) {
                Ok(text) => Ok(Some(Zeroizing::new(text))),
                Err(error) => {
                    drop(Zeroizing::new(error.into_bytes()));
                    tracing::warn!(
                        scope = SCOPE,
                        kind = kind.as_str(),
                        "a OneNote secret is not text; treating it as absent"
                    );
                    Ok(None)
                }
            },
            Ok(None) => Ok(None),
            Err(error @ (SecureStoreError::Locked | SecureStoreError::Failed { .. })) => {
                tracing::warn!(
                    scope = SCOPE,
                    kind = kind.as_str(),
                    "a OneNote secret is unreadable ({error}); treating it as absent"
                );
                Ok(None)
            }
            Err(error) => Err(error.into()),
        }
    }

    /// `writeSecret`: stores `value` trimmed, or deletes the entry when it is absent or blank.
    async fn write(&self, kind: Kind, value: Option<&str>) -> Result<(), OneNoteError> {
        let (secrets, account) = (
            Arc::clone(&self.secrets),
            Self::account_key(self.device.as_deref(), kind.as_str()),
        );
        let value = value
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(|v| Zeroizing::new(v.as_bytes().to_vec()));
        tokio::task::spawn_blocking(move || match value {
            Some(value) => secrets.set_secret(SERVICE, &account, &value),
            None => secrets.delete_secret(SERVICE, &account),
        })
        .await
        .map_err(|_| OneNoteError::Keychain(task_failed()))?
        .map_err(OneNoteError::from)
    }

    /// `getOneNoteAuthStatus`.
    pub async fn status(&self) -> Result<OneNoteAuthStatus, OneNoteError> {
        if self.read(Kind::Refresh).await?.is_none() {
            return Ok(OneNoteAuthStatus {
                configured: true,
                connected: false,
                account: None,
            });
        }
        let account = self.read(Kind::Profile).await?.and_then(|raw| {
            let json: Value = serde_json::from_str(&raw).ok()?;
            let text = |key: &str| json[key].as_str().unwrap_or_default().to_owned();
            Some(OneNoteAccountInfo {
                name: text("name"),
                email: text("email"),
            })
        });
        Ok(OneNoteAuthStatus {
            configured: true,
            connected: true,
            account,
        })
    }

    /// `disconnectOneNote`: forgets the tokens and the profile here. Microsoft has no revoke for
    /// public clients; the grant stays at account.microsoft.com until the user removes it.
    pub async fn disconnect(&self) -> Result<(), OneNoteError> {
        // A refresh in flight finishes first, so its tokens are deleted too, never written back.
        let _one_at_a_time = self.refreshing.lock().await;
        self.cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
        for kind in [Kind::Access, Kind::Refresh, Kind::Profile] {
            self.write(kind, None).await?;
        }
        Ok(())
    }

    /// `getOneNoteAccessToken`: the cached token until a minute before it expires, else a
    /// refreshed one. `stale` is a token Graph refused: when the cache still holds it, it is
    /// refreshed anyway (`forceRefresh`); when another caller replaced it meanwhile, that one is
    /// served and Microsoft is not asked again.
    pub async fn access_token(
        &self,
        stale: Option<&str>,
    ) -> Result<Zeroizing<String>, OneNoteError> {
        let _one_at_a_time = self.refreshing.lock().await;
        if let Some(cached) = self
            .cache
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .as_ref()
            && cached
                .expires_at
                .checked_sub(EXPIRY_MARGIN)
                .is_some_and(|at| at > Instant::now())
            && Some(cached.token.as_str()) != stale
        {
            return Ok(cached.token.clone());
        }
        self.refresh().await
    }

    /// `refreshAccessToken`. Microsoft rotates refresh tokens; the old one is kept when none
    /// comes back.
    async fn refresh(&self) -> Result<Zeroizing<String>, OneNoteError> {
        let refresh = self
            .read(Kind::Refresh)
            .await?
            .ok_or(OneNoteError::NotConnected)?;
        let answer = self
            .post_token(&[
                ("client_id", &self.client_id),
                ("grant_type", "refresh_token"),
                ("scope", SCOPES),
                ("refresh_token", &refresh),
            ])
            .await?;
        let rotated = answer.refresh.as_ref().unwrap_or(&refresh);
        self.store(&answer, rotated).await?;
        Ok(answer.access)
    }

    /// `storeTokens`.
    async fn store(&self, answer: &TokenAnswer, refresh: &str) -> Result<(), OneNoteError> {
        *self.cache.lock().unwrap_or_else(PoisonError::into_inner) = Some(Cached {
            token: answer.access.clone(),
            expires_at: Instant::now() + Duration::from_secs(answer.expires_in.unwrap_or(3600)),
        });
        self.write(Kind::Access, Some(&answer.access)).await?;
        self.write(Kind::Refresh, Some(refresh)).await
    }

    /// `postToken`: a refusal carries the endpoint's own sentence.
    async fn post_token(&self, form: &[(&str, &str)]) -> Result<TokenAnswer, OneNoteError> {
        let body = Zeroizing::new(
            url::form_urlencoded::Serializer::new(String::new())
                .extend_pairs(form)
                .finish(),
        );
        let response = self
            .http
            .post(TOKEN_URL)
            .timeout(REQUEST_TIMEOUT)
            .header(
                reqwest::header::CONTENT_TYPE,
                "application/x-www-form-urlencoded",
            )
            .body(body.as_bytes().to_vec())
            .send()
            .await
            .map_err(|e| OneNoteError::Network(e.without_url()))?;
        let status = response.status().as_u16();
        let body = Zeroizing::new(
            read_capped(response, MAX_SMALL_BODY)
                .await
                .unwrap_or_default(),
        );
        if !(200..300).contains(&status) {
            let json: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let field = |key: &str| json[key].as_str().filter(|s| !s.is_empty());
            tracing::error!(
                scope = SCOPE,
                status,
                error = field("error").unwrap_or("unknown_error"),
                "Microsoft token request failed"
            );
            let sentence = field("error_description").or(field("error")).map_or_else(
                || format!("Microsoft sign-in failed (HTTP {status})"),
                str::to_owned,
            );
            return Err(OneNoteError::TokenRefused(sentence));
        }
        TokenAnswer::parse(&body).ok_or_else(|| {
            tracing::error!(
                scope = SCOPE,
                status,
                "Microsoft token response was not in the expected shape"
            );
            OneNoteError::InvalidTokenResponse
        })
    }

    /// `connectOneNote`.
    pub async fn connect(&self, open: &OpenBrowser) -> Result<OneNoteAccountInfo, OneNoteError> {
        let attempt = self.attempts.fetch_add(1, Ordering::SeqCst);
        let (sender, superseded) = oneshot::channel();
        // Replacing the sender drops the older attempt's, which ends its wait.
        *self.active.lock().unwrap_or_else(PoisonError::into_inner) = Some((attempt, sender));
        let result = self.sign_in(open, superseded).await;
        let mut active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        if active.as_ref().is_some_and(|(id, _)| *id == attempt) {
            active.take();
        }
        result
    }

    async fn sign_in(
        &self,
        open: &OpenBrowser,
        superseded: oneshot::Receiver<()>,
    ) -> Result<OneNoteAccountInfo, OneNoteError> {
        let callback = OneShotCallback::bind_localhost_root(self.ttl, PAGES)
            .await
            .map_err(|error| {
                tracing::warn!(scope = SCOPE, "the OAuth loopback did not bind: {error}");
                OneNoteError::Loopback
            })?;
        let redirect_uri = callback.redirect_uri();
        let state = URL_SAFE_NO_PAD.encode(random_bytes(24));
        let verifier = code_verifier();
        callback.expect_state(&state);
        let url = authorize_url(
            &self.client_id,
            &redirect_uri,
            &state,
            &code_challenge(&verifier),
        );
        tracing::info!(scope = SCOPE, "Opening Microsoft consent screen");
        // The caller offered the URL to open by hand, so the loopback keeps waiting.
        if let Err(error) = open(&url) {
            tracing::warn!(scope = SCOPE, "the consent page did not open: {error}");
        }
        let outcome = tokio::select! {
            outcome = callback.outcome() => outcome,
            _ = superseded => return Err(OneNoteError::Superseded),
        };
        let code = match outcome {
            CallbackOutcome::Code { code, .. } => Zeroizing::new(code),
            CallbackOutcome::Denied => return Err(OneNoteError::Denied),
            CallbackOutcome::Expired => return Err(OneNoteError::TimedOut),
        };
        let tokens = self
            .post_token(&[
                ("client_id", &self.client_id),
                ("grant_type", "authorization_code"),
                ("scope", SCOPES),
                ("code", &code),
                ("redirect_uri", &redirect_uri),
                ("code_verifier", &verifier),
            ])
            .await?;
        let refresh = tokens.refresh.clone().ok_or(OneNoteError::NoRefreshToken)?;
        {
            // A refresh of the previous account in flight finishes first, so it never writes
            // its tokens over this account's.
            let _one_at_a_time = self.refreshing.lock().await;
            self.store(&tokens, &refresh).await?;
        }

        // Connected once the tokens are stored: a failed profile read is cosmetic.
        let account = match self.profile(&tokens.access).await {
            Ok(account) => {
                let json = serde_json::to_string(&account).unwrap_or_default();
                if let Err(error) = self.write(Kind::Profile, Some(&json)).await {
                    tracing::warn!(
                        scope = SCOPE,
                        "Connected, but the profile was not stored: {error}"
                    );
                }
                account
            }
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "Connected, but could not read the Microsoft profile: {error}"
                );
                OneNoteAccountInfo::default()
            }
        };
        tracing::info!(
            scope = SCOPE,
            has_email = !account.email.is_empty(),
            "OneNote connected"
        );
        Ok(account)
    }

    /// `fetchProfile`: `mail`, else `userPrincipalName`, as the email.
    async fn profile(&self, access: &str) -> Result<OneNoteAccountInfo, OneNoteError> {
        let response = self
            .http
            .get(ME_URL)
            .timeout(REQUEST_TIMEOUT)
            .bearer_auth(access)
            .send()
            .await
            .map_err(|e| OneNoteError::Network(e.without_url()))?;
        let status = response.status().as_u16();
        let body = read_capped(response, MAX_SMALL_BODY)
            .await
            .map_err(|_| OneNoteError::InvalidResponse)?;
        if !(200..300).contains(&status) {
            return Err(OneNoteError::Http {
                what: "Reading the Microsoft account profile",
                status,
                body: String::new(),
            });
        }
        let json: Value =
            serde_json::from_slice(&body).map_err(|_| OneNoteError::InvalidResponse)?;
        let text = |key: &str| match json.get(key) {
            None | Some(Value::Null) => Ok(None),
            Some(Value::String(s)) => Ok(Some(s.clone())),
            Some(_) => Err(OneNoteError::InvalidResponse),
        };
        let (name, mail, upn) = (
            text("displayName")?,
            text("mail")?,
            text("userPrincipalName")?,
        );
        Ok(OneNoteAccountInfo {
            name: name.unwrap_or_default(),
            email: mail.or(upn).unwrap_or_default(),
        })
    }
}

fn task_failed() -> SecureStoreError {
    SecureStoreError::Failed {
        what: "the keychain task did not finish".to_owned(),
    }
}

/// `buildAuthorizeUrl`.
pub fn authorize_url(client_id: &str, redirect_uri: &str, state: &str, challenge: &str) -> String {
    let mut url = Url::parse(AUTHORIZE_URL).expect("the Microsoft authorize URL parses");
    url.query_pairs_mut()
        .append_pair("client_id", client_id)
        .append_pair("response_type", "code")
        .append_pair("response_mode", "query")
        .append_pair("redirect_uri", redirect_uri)
        .append_pair("scope", SCOPES)
        .append_pair("state", state)
        .append_pair("code_challenge", challenge)
        .append_pair("code_challenge_method", "S256");
    url.into()
}

/// `TokenResponseSchema`: a non-empty access token; a refresh token, when present, non-empty;
/// `expires_in`, when present, a positive integer.
struct TokenAnswer {
    access: Zeroizing<String>,
    refresh: Option<Zeroizing<String>>,
    expires_in: Option<u64>,
}

impl TokenAnswer {
    fn parse(body: &[u8]) -> Option<Self> {
        let json: Value = serde_json::from_slice(body).ok()?;
        let text = |key: &str| json[key].as_str().filter(|s| !s.is_empty());
        let access = Zeroizing::new(text("access_token")?.to_owned());
        let refresh = match json.get("refresh_token") {
            None => None,
            Some(_) => Some(Zeroizing::new(text("refresh_token")?.to_owned())),
        };
        let expires_in = match json.get("expires_in") {
            None => None,
            Some(value) => Some(
                value
                    .as_f64()
                    .filter(|n| *n > 0.0 && n.fract() == 0.0 && *n <= u32::MAX as f64)
                    .map(|n| n as u64)?,
            ),
        };
        Some(Self {
            access,
            refresh,
            expires_in,
        })
    }
}

#[cfg(test)]
mod tests;
