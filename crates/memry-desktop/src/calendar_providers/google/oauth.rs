//! Connecting a Google Calendar account (`calendar/google/oauth.ts`): an installed-app OAuth
//! flow (RFC 8252) with PKCE S256 over the one-shot loopback
//! ([`OneShotCallback`], `http://127.0.0.1:<port>/callback`), in the system browser.
//!
//! 1. Bind the loopback, make the `state` and the PKCE verifier, open the consent page.
//! 2. The loopback hands back the code for that `state` (a callback for another state is refused
//!    and the wait goes on), or the declined consent, or nothing for ten minutes.
//! 3. Exchange the code, check Google granted the Calendar scope, read the account's email (the
//!    account id), store the tokens in this device's keychain and read the primary calendar.
//!
//! A newer connect ends the attempt in flight. The code, the `state`, the verifier and the
//! tokens are never logged.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use memry_core::crypto::sodium::random_bytes;
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;
use url::Url;
use zeroize::Zeroizing;

use super::auth::{GoogleAuth, TokenAnswer, oauth_error, post_form};
use super::client::read_api;
use super::errors::{GoogleError, GoogleMessage};
use crate::oauth::loopback::{CallbackOutcome, OneShotCallback, Pages};

/// `OAUTH_TIMEOUT_MS`.
pub const OAUTH_TIMEOUT: Duration = Duration::from_secs(10 * 60);

pub const CALENDAR_SCOPE: &str = "https://www.googleapis.com/auth/calendar";
/// `GOOGLE_ALL_SCOPES`: the identity scopes, then Calendar.
pub const ALL_SCOPES: [&str; 4] = ["openid", "email", "profile", CALENDAR_SCOPE];

const SCOPE: &str = "calendar_google";

/// `getSuccessHtml` and `getErrorHtml`, verbatim.
pub const PAGES: Pages = Pages {
    success: "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><title>memrynote</title></head>\n<body><h1>Google Calendar connected</h1><p>You can close this window and return to memrynote.</p></body></html>",
    error: "<!DOCTYPE html>\n<html><head><meta charset=\"utf-8\"><title>memrynote</title></head>\n<body><h1>Google Calendar connection failed</h1><p>You can close this window and return to memrynote.</p></body></html>",
};

/// `GoogleCalendarConnection`: what a connect learned.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GoogleConnection {
    /// The account's email.
    pub account_id: String,
    /// This device held the account's refresh token before the consent
    /// (`hasGoogleCalendarLocalAuth`), so a connect that does not finish leaves it.
    pub had_token: bool,
    pub account: ConnectedAccount,
    pub primary_calendar: PrimaryCalendar,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ConnectedAccount {
    pub remote_id: String,
    pub email: String,
    pub title: String,
    pub timezone: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PrimaryCalendar {
    pub remote_id: String,
    pub title: String,
    pub timezone: Option<String>,
    pub color: Option<String>,
    pub is_primary: bool,
}

/// The pieces of one consent request.
pub struct AuthRequest<'a> {
    pub client_id: &'a str,
    pub redirect_uri: &'a str,
    pub state: &'a str,
    pub code_challenge: &'a str,
}

/// `buildGoogleCalendarAuthUrl`, on the `consent` endpoint.
pub fn auth_url(consent: &Url, request: &AuthRequest<'_>) -> String {
    let mut url = consent.clone();
    url.query_pairs_mut()
        .append_pair("client_id", request.client_id)
        .append_pair("redirect_uri", request.redirect_uri)
        .append_pair("response_type", "code")
        .append_pair("scope", &ALL_SCOPES.join(" "))
        .append_pair("state", request.state)
        .append_pair("access_type", "offline")
        // select_account lets a second account be added; consent makes Google return a
        // refresh token.
        .append_pair("prompt", "select_account consent")
        .append_pair("include_granted_scopes", "true")
        .append_pair("code_challenge", request.code_challenge)
        .append_pair("code_challenge_method", "S256");
    url.into()
}

/// `createCodeVerifier`: 64 random bytes, base64url.
pub fn code_verifier() -> Zeroizing<String> {
    Zeroizing::new(URL_SAFE_NO_PAD.encode(Zeroizing::new(random_bytes(64))))
}

/// `createCodeChallenge`: S256.
pub fn code_challenge(verifier: &str) -> String {
    URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()))
}

/// `createState`: 24 random bytes, base64url.
fn new_state() -> String {
    URL_SAFE_NO_PAD.encode(random_bytes(24))
}

/// Opens the consent page in the system browser (`shell.openExternal`). An error means no
/// browser opened and the caller offered the URL to open by hand: the attempt still waits.
pub type OpenBrowser = dyn Fn(&str) -> Result<(), String> + Send + Sync;

pub struct GoogleOAuth {
    auth: Arc<GoogleAuth>,
    ttl: Duration,
    attempts: AtomicU64,
    /// The attempt waiting for its browser; dropping the sender ends it.
    active: Mutex<Option<(u64, oneshot::Sender<()>)>>,
}

impl GoogleOAuth {
    pub fn new(auth: Arc<GoogleAuth>) -> Self {
        Self::with_timeout(auth, OAUTH_TIMEOUT)
    }

    /// [`Self::new`] with another wait for the browser, for tests.
    #[doc(hidden)]
    pub fn with_timeout(auth: Arc<GoogleAuth>, ttl: Duration) -> Self {
        Self {
            auth,
            ttl,
            attempts: AtomicU64::new(0),
            active: Mutex::new(None),
        }
    }

    /// `resetGoogleCalendarOAuthState`: ends the attempt in flight.
    pub fn reset(&self) {
        self.active
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .take();
    }

    /// `connectGoogleCalendar`.
    pub async fn connect(&self, open: &OpenBrowser) -> Result<GoogleConnection, GoogleError> {
        let (attempt, superseded) = self.begin();
        let result = self.run(open, superseded).await;
        let mut active = self.active.lock().unwrap_or_else(PoisonError::into_inner);
        if active.as_ref().is_some_and(|(id, _)| *id == attempt) {
            active.take();
        }
        result
    }

    fn begin(&self) -> (u64, oneshot::Receiver<()>) {
        let attempt = self.attempts.fetch_add(1, Ordering::SeqCst);
        let (sender, superseded) = oneshot::channel();
        // Replacing the sender drops the older attempt's, which ends its wait.
        *self.active.lock().unwrap_or_else(PoisonError::into_inner) = Some((attempt, sender));
        (attempt, superseded)
    }

    async fn run(
        &self,
        open: &OpenBrowser,
        superseded: oneshot::Receiver<()>,
    ) -> Result<GoogleConnection, GoogleError> {
        let config = &self.auth.config;
        let client_id = config.client_id()?;
        let client_secret = config.client_secret();
        tracing::info!(
            scope = SCOPE,
            has_client_secret = client_secret.is_some(),
            "Starting Google Calendar OAuth"
        );
        if client_secret.is_some() {
            tracing::warn!(
                scope = SCOPE,
                "GOOGLE_CALENDAR_CLIENT_SECRET is set — Desktop OAuth clients do not require a secret. If you switched to a Desktop client, unset this env var to avoid mismatched credentials."
            );
        }
        let callback = OneShotCallback::bind_with_pages(self.ttl, PAGES)
            .await
            .map_err(|error| {
                tracing::warn!(scope = SCOPE, "the OAuth loopback did not bind: {error}");
                GoogleError::Loopback
            })?;
        let redirect_uri = callback.redirect_uri();
        let state = new_state();
        let verifier = code_verifier();
        callback.expect_state(&state);
        let url = auth_url(
            &self.auth.endpoints.consent,
            &AuthRequest {
                client_id,
                redirect_uri: &redirect_uri,
                state: &state,
                code_challenge: &code_challenge(&verifier),
            },
        );
        tracing::info!(scope = SCOPE, "Opening Google OAuth consent screen");
        // The caller offered the URL to open by hand, so the loopback keeps waiting.
        if let Err(error) = open(&url) {
            tracing::warn!(scope = SCOPE, "the consent screen did not open: {error}");
        }
        let outcome = tokio::select! {
            outcome = callback.outcome() => outcome,
            _ = superseded => return Err(GoogleError::Superseded),
        };
        let code = match outcome {
            CallbackOutcome::Code { code, .. } => Zeroizing::new(code),
            CallbackOutcome::Denied => return Err(GoogleError::Denied),
            CallbackOutcome::Expired => return Err(GoogleError::TimedOut),
        };

        let mut form = vec![
            ("client_id", client_id),
            ("code", code.as_str()),
            ("code_verifier", verifier.as_str()),
            ("grant_type", "authorization_code"),
            ("redirect_uri", redirect_uri.as_str()),
        ];
        if let Some(secret) = client_secret {
            form.push(("client_secret", secret));
        }
        let (status, body) = post_form(&self.auth, &self.auth.endpoints.grant_url, &form).await?;
        if !(200..300).contains(&status) {
            let (code, description) = oauth_error(&body);
            tracing::error!(
                scope = SCOPE,
                status,
                error = code.as_deref().unwrap_or("unknown_error"),
                has_client_secret = client_secret.is_some(),
                "Google Calendar token exchange failed"
            );
            return Err(GoogleError::User(GoogleMessage::for_token_endpoint(
                status,
                code.as_deref(),
                description.as_deref(),
            )));
        }
        let tokens = TokenAnswer::parse(&body, true)?;
        let granted: Vec<&str> = tokens.scope.split(' ').filter(|s| !s.is_empty()).collect();
        let has_calendar_scope = granted.contains(&CALENDAR_SCOPE);
        tracing::info!(
            scope = SCOPE,
            scopes = ?granted,
            has_calendar_scope,
            expires_in = tokens.expires_in,
            has_refresh_token = tokens.refresh.is_some(),
            "Google token granted"
        );
        if !has_calendar_scope {
            return Err(GoogleError::User(GoogleMessage::ScopeMissing));
        }

        let user = self
            .get_json(
                &self.auth.endpoints.userinfo,
                &tokens.access,
                "fetch Google userinfo",
            )
            .await?;
        let email = user["email"]
            .as_str()
            .filter(|e| !e.is_empty())
            .ok_or(GoogleError::InvalidResponse)?
            .to_owned();
        let name = optional_text(&user, "name")?;
        optional_bool(&user, "verified_email")?;

        let existing = self.auth.tokens(&email).await?.refresh;
        let had_token = existing.as_deref().is_some_and(|t| !t.trim().is_empty());
        let refresh = tokens
            .refresh
            .or(existing)
            .ok_or(GoogleError::NoRefreshToken)?;
        self.auth.store(&email, &tokens.access, &refresh).await?;

        let primary_url = format!("{}/users/me/calendarList/primary", self.auth.endpoints.api);
        let primary = self
            .get_json(
                &primary_url,
                &tokens.access,
                "fetch Google Calendar metadata",
            )
            .await?;
        let remote_id = primary["id"]
            .as_str()
            .filter(|id| !id.is_empty())
            .ok_or(GoogleError::InvalidResponse)?
            .to_owned();
        let title = optional_text(&primary, "summary")?.unwrap_or_else(|| remote_id.clone());
        let timezone = optional_text(&primary, "timeZone")?;
        Ok(GoogleConnection {
            account_id: email.clone(),
            had_token,
            account: ConnectedAccount {
                remote_id: remote_id.clone(),
                email,
                title: name.unwrap_or_else(|| title.clone()),
                timezone: timezone.clone(),
            },
            primary_calendar: PrimaryCalendar {
                remote_id,
                title,
                timezone,
                color: optional_text(&primary, "backgroundColor")?,
                is_primary: optional_bool(&primary, "primary")?.unwrap_or(true),
            },
        })
    }

    async fn get_json(
        &self,
        url: &str,
        access: &str,
        operation: &str,
    ) -> Result<Value, GoogleError> {
        let response = self
            .auth
            .http
            .get(url)
            .timeout(self.auth.timeout)
            .bearer_auth(access)
            .send()
            .await
            .map_err(|e| GoogleError::Network(e.without_url()))?;
        read_api(response, operation).await
    }

    /// `disconnectGoogleCalendar`: revokes the refresh token at Google (a failure is logged and
    /// ignored), then forgets both tokens on this device.
    pub async fn disconnect(&self, account_id: &str) -> Result<(), GoogleError> {
        if let Some(refresh) = self.auth.tokens(account_id).await?.refresh {
            let revoked = post_form(
                &self.auth,
                &self.auth.endpoints.revoke,
                &[("token", refresh.as_str())],
            )
            .await;
            if let Err(error) = revoked {
                tracing::warn!(
                    scope = SCOPE,
                    "Failed to revoke Google Calendar token (non-blocking): {error}"
                );
            }
        }
        self.auth.clear(account_id).await
    }

    /// `hasGoogleCalendarLocalAuth`.
    pub async fn has_local_auth(&self, account_id: &str) -> Result<bool, GoogleError> {
        self.auth.has_local_auth(account_id).await
    }
}

/// A string field the schema marks optional: absent is `None`, another type refuses the body.
pub(super) fn optional_text(json: &Value, key: &str) -> Result<Option<String>, GoogleError> {
    match json.get(key) {
        None => Ok(None),
        Some(Value::String(text)) => Ok(Some(text.clone())),
        Some(_) => Err(GoogleError::InvalidResponse),
    }
}

pub(super) fn optional_bool(json: &Value, key: &str) -> Result<Option<bool>, GoogleError> {
    match json.get(key) {
        None => Ok(None),
        Some(Value::Bool(flag)) => Ok(Some(*flag)),
        Some(_) => Err(GoogleError::InvalidResponse),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_consent_url_carries_every_electron_parameter() {
        let url = auth_url(
            &crate::calendar_providers::google::auth::GoogleEndpoints::google().consent,
            &AuthRequest {
                client_id: "id.apps",
                redirect_uri: "http://127.0.0.1:5000/callback",
                state: "st",
                code_challenge: "ch",
            },
        );
        let parsed = Url::parse(&url).unwrap();
        assert_eq!(
            parsed.as_str().split('?').next(),
            Some("https://accounts.google.com/o/oauth2/v2/auth")
        );
        let pairs: Vec<(String, String)> = parsed.query_pairs().into_owned().collect();
        let want = [
            ("client_id", "id.apps"),
            ("redirect_uri", "http://127.0.0.1:5000/callback"),
            ("response_type", "code"),
            (
                "scope",
                "openid email profile https://www.googleapis.com/auth/calendar",
            ),
            ("state", "st"),
            ("access_type", "offline"),
            ("prompt", "select_account consent"),
            ("include_granted_scopes", "true"),
            ("code_challenge", "ch"),
            ("code_challenge_method", "S256"),
        ];
        let want: Vec<(String, String)> = want
            .iter()
            .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
            .collect();
        assert_eq!(pairs, want);
    }

    #[test]
    fn pkce_is_s256_over_a_fresh_verifier() {
        // RFC 7636 appendix B.
        assert_eq!(
            code_challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
            "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
        );
        let (a, b) = (code_verifier(), code_verifier());
        assert_ne!(*a, *b);
        assert_eq!(a.len(), 86, "64 bytes base64url without padding");
        assert!(
            a.bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-' || c == b'_')
        );
        assert_eq!(new_state().len(), 32);
    }
}
