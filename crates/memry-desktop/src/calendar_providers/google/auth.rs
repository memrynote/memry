//! What the OAuth connect and the API client share: the build's client id and secret, the HTTP
//! client, this device's tokens (`google/keychain.ts`) and the token refresh
//! (`client.ts` `refreshAccessToken`), one at a time per account.
//!
//! Tokens live under `com.memrynote.memry.calendar.google`, keyed `access-token-<email>` and
//! `refresh-token-<email>` ([`ProviderCredentials`]); they never sync and are never logged.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use serde_json::Value;
use url::Url;
use zeroize::Zeroizing;

use super::errors::{GoogleError, GoogleMessage};
use crate::calendar_providers::credentials::{ProviderCredentials, SecretKind};
use crate::config::RuntimeConfig;
use crate::http::read_capped;

pub const PROVIDER: &str = "google";
/// One request, its body included. Electron's `fetch` had no deadline; CalDAV's is 30 s.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// A token answer is a few hundred bytes.
pub(super) const MAX_TOKEN_BODY: usize = 64 * 1024;

const SCOPE: &str = "calendar_google";

/// The OAuth client this build ships (`GOOGLE_CALENDAR_CLIENT_ID`, `..._SECRET`), as
/// [`RuntimeConfig`] resolved it.
#[derive(Clone, Default)]
pub struct GoogleClientConfig {
    pub client_id: Option<String>,
    pub client_secret: Option<String>,
}

impl GoogleClientConfig {
    pub fn from_runtime(config: &RuntimeConfig) -> Self {
        Self {
            client_id: config.google_calendar_client_id.clone(),
            client_secret: config.google_calendar_client_secret.clone(),
        }
    }

    pub(super) fn client_id(&self) -> Result<&str, GoogleError> {
        self.client_id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .ok_or(GoogleError::MissingClientId)
    }

    pub(super) fn client_secret(&self) -> Option<&str> {
        self.client_secret
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
    }
}

/// Where Google answers: its own hosts, or one e2e fake server.
pub(super) struct GoogleEndpoints {
    pub(super) consent: Url,
    /// The OAuth token endpoint.
    pub(super) grant_url: String,
    pub(super) userinfo: String,
    /// The Calendar API v3 base; a call appends its path.
    pub(super) api: String,
}

impl GoogleEndpoints {
    pub(super) fn google() -> Self {
        Self {
            consent: Url::parse("https://accounts.google.com/o/oauth2/v2/auth")
                .expect("the Google consent URL parses"),
            grant_url: "https://oauth2.googleapis.com/token".to_owned(),
            userinfo: "https://www.googleapis.com/oauth2/v2/userinfo".to_owned(),
            api: "https://www.googleapis.com/calendar/v3".to_owned(),
        }
    }

    /// Every endpoint at `origin` (its path is dropped), on Google's paths, which never collide.
    fn at_origin(origin: &Url) -> Self {
        let mut consent = origin.clone();
        consent.set_path("/o/oauth2/v2/auth");
        consent.set_query(None);
        consent.set_fragment(None);
        let origin = origin.origin().ascii_serialization();
        Self {
            consent,
            grant_url: format!("{origin}/token"),
            userinfo: format!("{origin}/oauth2/v2/userinfo"),
            api: format!("{origin}/calendar/v3"),
        }
    }
}

/// The OAuth client of a fake Google: the build's client id and secret never leave for it.
pub const TEST_CLIENT_ID: &str = "memry-e2e.apps.googleusercontent.com";

/// An access and refresh token pair as stored.
pub struct StoredTokens {
    pub access: Option<Zeroizing<String>>,
    pub refresh: Option<Zeroizing<String>>,
}

pub struct GoogleAuth {
    pub(super) config: GoogleClientConfig,
    pub(super) http: reqwest::Client,
    /// [`REQUEST_TIMEOUT`] outside tests.
    pub(super) timeout: Duration,
    pub(super) endpoints: GoogleEndpoints,
    credentials: Arc<ProviderCredentials>,
    /// Each account's locks ([`AccountLocks`]).
    accounts: Mutex<HashMap<String, Arc<AccountLocks>>>,
}

/// One account's locks: one refresh at a time (`pendingRefreshes`), and the count of
/// [`GoogleAuth::clear`]s, held while a refresh saves or a clear deletes. A refresh saves only
/// when no clear ran since it read the tokens, so a Disconnect during its `/token` round trip
/// stays disconnected (#7458) and never waits for Google.
#[derive(Default)]
struct AccountLocks {
    refresh: tokio::sync::Mutex<()>,
    clears: tokio::sync::Mutex<u64>,
}

impl GoogleAuth {
    pub fn new(
        config: GoogleClientConfig,
        http: reqwest::Client,
        credentials: Arc<ProviderCredentials>,
    ) -> Arc<Self> {
        Self::with_timeout(config, http, credentials, REQUEST_TIMEOUT)
    }

    /// The app's: the build's client over [`crate::http::client`].
    pub fn for_app(config: &RuntimeConfig, credentials: Arc<ProviderCredentials>) -> Arc<Self> {
        Self::new(
            GoogleClientConfig::from_runtime(config),
            crate::http::client(),
            credentials,
        )
    }

    /// The app's in an e2e run: [`Self::at_origin`] over [`crate::http::client`].
    pub fn for_test_origin(origin: &Url, credentials: Arc<ProviderCredentials>) -> Arc<Self> {
        Self::at_origin(origin, crate::http::client(), credentials)
    }

    /// A fake Google at `origin` (the e2e suite's `MEMRY_TEST_GOOGLE_ORIGIN`) with the
    /// [`TEST_CLIENT_ID`] client and no secret.
    pub fn at_origin(
        origin: &Url,
        http: reqwest::Client,
        credentials: Arc<ProviderCredentials>,
    ) -> Arc<Self> {
        let config = GoogleClientConfig {
            client_id: Some(TEST_CLIENT_ID.to_owned()),
            client_secret: None,
        };
        Self::build(
            config,
            http,
            credentials,
            REQUEST_TIMEOUT,
            GoogleEndpoints::at_origin(origin),
        )
    }

    /// [`Self::new`] with another request deadline, for tests.
    #[doc(hidden)]
    pub fn with_timeout(
        config: GoogleClientConfig,
        http: reqwest::Client,
        credentials: Arc<ProviderCredentials>,
        timeout: Duration,
    ) -> Arc<Self> {
        Self::build(
            config,
            http,
            credentials,
            timeout,
            GoogleEndpoints::google(),
        )
    }

    fn build(
        config: GoogleClientConfig,
        http: reqwest::Client,
        credentials: Arc<ProviderCredentials>,
        timeout: Duration,
        endpoints: GoogleEndpoints,
    ) -> Arc<Self> {
        Arc::new(Self {
            config,
            http,
            timeout,
            endpoints,
            credentials,
            accounts: Mutex::new(HashMap::new()),
        })
    }

    /// Runs a keychain call off the async runtime: a keychain can block on the OS.
    async fn keychain<T: Send + 'static>(
        &self,
        work: impl FnOnce(&ProviderCredentials) -> Result<T, GoogleError> + Send + 'static,
    ) -> Result<T, GoogleError> {
        let credentials = Arc::clone(&self.credentials);
        tokio::task::spawn_blocking(move || work(&credentials))
            .await
            .map_err(|error| GoogleError::Task(error.to_string()))?
    }

    /// `getGoogleCalendarTokens`; an unreadable entry reads as absent.
    pub async fn tokens(&self, account_id: &str) -> Result<StoredTokens, GoogleError> {
        let account = account_id.to_owned();
        self.keychain(move |creds| {
            Ok(StoredTokens {
                access: creds.get(PROVIDER, &account, SecretKind::AccessToken)?,
                refresh: creds.get(PROVIDER, &account, SecretKind::RefreshToken)?,
            })
        })
        .await
    }

    /// `storeGoogleCalendarTokens`.
    pub async fn store(
        &self,
        account_id: &str,
        access: &str,
        refresh: &str,
    ) -> Result<(), GoogleError> {
        let account = account_id.to_owned();
        let access = Zeroizing::new(access.to_owned());
        let refresh = Zeroizing::new(refresh.to_owned());
        self.keychain(move |creds| {
            creds.set(PROVIDER, &account, SecretKind::AccessToken, Some(&access))?;
            creds.set(PROVIDER, &account, SecretKind::RefreshToken, Some(&refresh))?;
            Ok(())
        })
        .await
    }

    /// `storeGoogleCalendarRefreshToken` (`keychain.ts:81-87`): a refresh token another device
    /// sent on linking; the access token is forgotten first, so the next call refreshes.
    pub async fn store_refresh(&self, account_id: &str, refresh: &str) -> Result<(), GoogleError> {
        let account = account_id.to_owned();
        let refresh = Zeroizing::new(refresh.to_owned());
        self.keychain(move |creds| {
            creds.set(PROVIDER, &account, SecretKind::AccessToken, None)?;
            creds.set(PROVIDER, &account, SecretKind::RefreshToken, Some(&refresh))?;
            Ok(())
        })
        .await
    }

    fn locks(&self, account_id: &str) -> Arc<AccountLocks> {
        Arc::clone(
            self.accounts
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .entry(account_id.to_owned())
                .or_default(),
        )
    }

    /// `clearGoogleCalendarTokens`. A refresh in flight does not save its answer afterwards.
    pub async fn clear(&self, account_id: &str) -> Result<(), GoogleError> {
        let locks = self.locks(account_id);
        let mut clears = locks.clears.lock().await;
        *clears += 1;
        let account = account_id.to_owned();
        self.keychain(move |creds| {
            creds.delete(PROVIDER, &account, SecretKind::AccessToken)?;
            creds.delete(PROVIDER, &account, SecretKind::RefreshToken)?;
            Ok(())
        })
        .await
    }

    /// `hasGoogleCalendarLocalAuth`: a refresh token that is not blank.
    pub async fn has_local_auth(&self, account_id: &str) -> Result<bool, GoogleError> {
        Ok(self
            .tokens(account_id)
            .await?
            .refresh
            .is_some_and(|t| !t.trim().is_empty()))
    }

    /// A fresh access token for `account_id`. `stale` is the token the caller last used: when
    /// another caller replaced it meanwhile, that one is returned and Google is not asked again.
    pub async fn refresh(
        &self,
        account_id: &str,
        stale: Option<&str>,
    ) -> Result<Zeroizing<String>, GoogleError> {
        let locks = self.locks(account_id);
        let _one_at_a_time = locks.refresh.lock().await;
        // Read before the tokens: a clear after this point keeps the answer from being saved.
        let cleared = *locks.clears.lock().await;
        let tokens = self.tokens(account_id).await?;
        if let Some(access) = tokens.access
            && Some(access.as_str()) != stale
        {
            return Ok(access);
        }
        let Some(refresh) = tokens.refresh else {
            tracing::warn!(
                scope = SCOPE,
                "no refresh token on this device; Google Calendar needs a reconnect"
            );
            return Err(GoogleError::NotConnected);
        };
        let client_id = self.config.client_id()?;
        let client_secret = self.config.client_secret();
        let mut form = vec![
            ("client_id", client_id),
            ("grant_type", "refresh_token"),
            ("refresh_token", refresh.as_str()),
        ];
        if let Some(secret) = client_secret {
            form.push(("client_secret", secret));
        }
        let (status, body) = post_form(self, &self.endpoints.grant_url, &form).await?;
        if !(200..300).contains(&status) {
            let (code, description) = oauth_error(&body);
            tracing::error!(
                scope = SCOPE,
                status,
                error = code.as_deref().unwrap_or("unknown_error"),
                has_client_secret = client_secret.is_some(),
                "Failed to refresh Google Calendar access token"
            );
            if code.as_deref() == Some("invalid_grant") {
                self.clear(account_id).await?;
            }
            return Err(GoogleError::User(GoogleMessage::for_token_endpoint(
                status,
                code.as_deref(),
                description.as_deref(),
            )));
        }
        let answer = TokenAnswer::parse(&body, false)?;
        let rotated = answer
            .refresh
            .as_ref()
            .map_or(refresh.as_str(), |r| r.as_str());
        let clears = locks.clears.lock().await;
        if *clears != cleared {
            tracing::warn!(
                scope = SCOPE,
                "Google Calendar was disconnected during a token refresh; the answer is dropped"
            );
            return Err(GoogleError::NotConnected);
        }
        self.store(account_id, &answer.access, rotated).await?;
        drop(clears);
        Ok(answer.access)
    }
}

/// `GoogleTokenResponseSchema` (with `scope`) and `GoogleTokenRefreshSchema` (without).
pub(super) struct TokenAnswer {
    pub access: Zeroizing<String>,
    pub refresh: Option<Zeroizing<String>>,
    pub expires_in: i64,
    pub scope: String,
}

impl TokenAnswer {
    pub(super) fn parse(body: &[u8], needs_scope: bool) -> Result<Self, GoogleError> {
        let value: Zeroizing<Vec<u8>> = Zeroizing::new(body.to_vec());
        let json: Value =
            serde_json::from_slice(&value).map_err(|_| GoogleError::InvalidResponse)?;
        let text = |key: &str| json[key].as_str().filter(|s| !s.is_empty());
        let access = text("access_token").ok_or(GoogleError::InvalidResponse)?;
        let refresh = match json.get("refresh_token") {
            None => None,
            Some(_) => Some(text("refresh_token").ok_or(GoogleError::InvalidResponse)?),
        };
        let expires_in = json["expires_in"]
            .as_f64()
            .filter(|n| *n > 0.0 && n.fract() == 0.0 && *n <= i64::MAX as f64)
            .map(|n| n as i64)
            .ok_or(GoogleError::InvalidResponse)?;
        text("token_type").ok_or(GoogleError::InvalidResponse)?;
        let scope = match text("scope") {
            Some(scope) => scope.to_owned(),
            None if needs_scope => return Err(GoogleError::InvalidResponse),
            None => String::new(),
        };
        Ok(Self {
            access: Zeroizing::new(access.to_owned()),
            refresh: refresh.map(|r| Zeroizing::new(r.to_owned())),
            expires_in,
            scope,
        })
    }
}

/// POSTs a form and reads the answer (capped).
pub(super) async fn post_form(
    auth: &GoogleAuth,
    url: &str,
    form: &[(&str, &str)],
) -> Result<(u16, Zeroizing<Vec<u8>>), GoogleError> {
    let body = Zeroizing::new(
        url::form_urlencoded::Serializer::new(String::new())
            .extend_pairs(form)
            .finish(),
    );
    let response = auth
        .http
        .post(url)
        .timeout(auth.timeout)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(body.as_bytes().to_vec())
        .send()
        .await
        .map_err(|e| GoogleError::Network(e.without_url()))?;
    let status = response.status().as_u16();
    let body = read_capped(response, MAX_TOKEN_BODY)
        .await
        .map_err(|_| GoogleError::InvalidResponse)?;
    Ok((status, Zeroizing::new(body)))
}

/// `error` and `error_description` of an OAuth error answer, when it is JSON.
pub(super) fn oauth_error(body: &[u8]) -> (Option<String>, Option<String>) {
    let json: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
    let field = |key: &str| json[key].as_str().map(str::to_owned);
    (field("error"), field("error_description"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_token_answer_follows_the_schemas() {
        let full = br#"{"access_token":"a","refresh_token":"r","expires_in":3599,"scope":"s t","token_type":"Bearer"}"#;
        let answer = TokenAnswer::parse(full, true).unwrap();
        assert_eq!(answer.access.as_str(), "a");
        assert_eq!(answer.refresh.as_deref().map(String::as_str), Some("r"));
        assert_eq!((answer.expires_in, answer.scope.as_str()), (3599, "s t"));

        let float = br#"{"access_token":"a","expires_in":3599.0,"token_type":"Bearer"}"#;
        assert_eq!(TokenAnswer::parse(float, false).unwrap().expires_in, 3599);

        let refresh = br#"{"access_token":"a","expires_in":10,"token_type":"Bearer"}"#;
        assert!(
            TokenAnswer::parse(refresh, false)
                .unwrap()
                .refresh
                .is_none()
        );
        assert!(
            TokenAnswer::parse(refresh, true).is_err(),
            "scope is required on connect"
        );
        for bad in [
            &br#"{"access_token":"","expires_in":1,"token_type":"B"}"#[..],
            br#"{"access_token":"a","expires_in":0,"token_type":"B"}"#,
            br#"{"access_token":"a","expires_in":1.5,"token_type":"B"}"#,
            br#"{"access_token":"a","expires_in":1}"#,
            br#"{"access_token":"a","refresh_token":"","expires_in":1,"token_type":"B"}"#,
            b"not json",
        ] {
            assert!(
                TokenAnswer::parse(bad, false).is_err(),
                "{}",
                String::from_utf8_lossy(bad)
            );
        }
    }

    #[test]
    fn the_client_id_must_be_set() {
        let none = GoogleClientConfig::default();
        assert!(matches!(
            none.client_id(),
            Err(GoogleError::MissingClientId)
        ));
        let whitespace = Some("  ".to_owned());
        let blank = GoogleClientConfig {
            client_id: whitespace.clone(),
            client_secret: whitespace,
        };
        assert!(blank.client_id().is_err());
        assert_eq!(blank.client_secret(), None);
    }
}
