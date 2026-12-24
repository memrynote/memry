//! The two provider sign-in routes of chapter 02: `POST /auth/oauth/:provider/native`
//! (§2.13) and the browser callback `POST /auth/oauth/:provider/callback`.
//!
//! The native route skips the authorization-code exchange and picks the flow
//! up at ID token validation, after which it is the same path — user lookup,
//! entitlement, setup token — that the callback takes, so both answer
//! [`OAuthSignInResponse`].
//!
//! They live beside [`super::AuthRoutes`]'s other routes rather than inside
//! `auth.rs` because that file is at its line ceiling; the split is by
//! responsibility — the routes whose requests the shell cannot assemble,
//! because the nonce and the device key are core-private.

use std::fmt;

use serde::{Deserialize, Serialize};

use crate::api::errors::ApiError;
use crate::protocol::account_admin::{EncryptionKeyState, deserialize_encryption_key_state};
use crate::protocol::http::{ApiRequest, HttpClient, RetryPolicy};

use super::AuthRoutes;

/// Chapter 02 §2.13: all three fields are required. `session_nonce` is the one
/// minted for this attempt — the setup token that comes back is signed over
/// it, and registration must present the same value (§2.6).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NativeOAuthRequest {
    pub id_token: String,
    pub session_nonce: String,
    pub device_public_key: String,
}

/// The browser callback's body: `OAuthCallbackSchema`
/// (`packages/contracts/src/auth-api.ts:53`) plus `redirectUri`.
///
/// `redirectUri` is not in the schema and the server takes the redirect from
/// the signed `state` instead (`apps/sync-server/src/routes/auth.ts:346-347`);
/// it is sent because Electron sends it
/// (`apps/desktop/src/main/ipc/auth-oauth-handlers.ts:239-246`), so both
/// clients put the same body on the wire.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthCallbackRequest {
    pub code: String,
    pub state: String,
    pub redirect_uri: String,
    pub session_nonce: String,
    pub device_public_key: String,
}

/// `{ success, isNewUser, needsSetup, knownDevice, setupToken }`, the answer of
/// both provider routes (`OAuthCallbackResponseSchema`,
/// `packages/contracts/src/auth-api.ts:131`).
///
/// The flags are read as options for the same reason
/// [`super::VerifyOtpResponse`] reads them that way: a body that omits one is
/// still a body, and the missing `setupToken` — never a missing flag — is what
/// the caller reports.
#[derive(Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OAuthSignInResponse {
    pub success: bool,
    pub is_new_user: Option<bool>,
    /// True when the account has no `kdf_salt` yet, which is the difference
    /// between "create a recovery phrase" and "unlock with the one you have".
    pub needs_setup: Option<bool>,
    /// The account still lists this device's signing key. Servers before the
    /// field omit it, which reads as false (chapter 02, `POST /auth/otp/verify`).
    pub known_device: Option<bool>,
    /// Whether the account currently holds an active paid entitlement. Absent
    /// from older servers.
    #[serde(default)]
    pub is_paid: Option<bool>,
    /// Whether the account's recovery key has been explicitly confirmed.
    /// Absent or unknown wire values read as `None`.
    #[serde(default, deserialize_with = "deserialize_encryption_key_state")]
    pub encryption_key_state: Option<EncryptionKeyState>,
    pub setup_token: Option<String>,
}

/// The code and the signed `state` are credentials, so neither reaches a log.
impl fmt::Debug for OAuthCallbackRequest {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthCallbackRequest")
            .field("code", &"<redacted>")
            .field("state", &"<redacted>")
            .field("redirect_uri", &self.redirect_uri)
            .field("session_nonce", &self.session_nonce)
            .field("device_public_key", &self.device_public_key)
            .finish()
    }
}

/// The setup token is a credential, so it never reaches a log.
impl fmt::Debug for OAuthSignInResponse {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OAuthSignInResponse")
            .field("success", &self.success)
            .field("is_new_user", &self.is_new_user)
            .field("needs_setup", &self.needs_setup)
            .field("known_device", &self.known_device)
            .field("is_paid", &self.is_paid)
            .field("encryption_key_state", &self.encryption_key_state)
            .field(
                "setup_token",
                &self.setup_token.as_ref().map(|_| "<redacted>"),
            )
            .finish()
    }
}

impl AuthRoutes {
    /// `POST /auth/oauth/:provider/native`. Unauthenticated: the ID token is
    /// the credential, and there is no session yet to bear.
    ///
    /// The default retry ladder is the right one here: chapter 00 §0.5 makes
    /// only 500, 502 and 503 retryable, so the `501` a deployment without
    /// `GOOGLE_IOS_CLIENT_ID` answers is fatal on the first attempt rather than
    /// retried into a ladder that cannot change its mind — and §2.13 is
    /// explicit that the `501` is not a fallback to the web OAuth client.
    pub async fn sign_in_with_provider(
        http: &HttpClient,
        provider: &str,
        request: &NativeOAuthRequest,
    ) -> Result<OAuthSignInResponse, ApiError> {
        http.send_json(ApiRequest::post(&format!("/auth/oauth/{provider}/native")).json(request))
            .await
    }

    /// `POST /auth/oauth/:provider/callback`. Unauthenticated, like the native
    /// route: the authorization code is the credential.
    ///
    /// **Never retried.** The provider redeems a code once, and the server
    /// redeems it before it can fail on its own storage
    /// (`apps/sync-server/src/routes/auth.ts:350-376`), so a retried 5xx posts
    /// a spent code and turns the real failure into a refusal. Electron's
    /// `postToServer` does not retry either.
    pub async fn sign_in_with_web_callback(
        http: &HttpClient,
        provider: &str,
        request: &OAuthCallbackRequest,
    ) -> Result<OAuthSignInResponse, ApiError> {
        http.send_json(
            ApiRequest::post(&format!("/auth/oauth/{provider}/callback"))
                .json(request)
                .retry(RetryPolicy::never()),
        )
        .await
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn oauth_response_reads_paid_and_key_state_leniently() {
        let unconfigured: OAuthSignInResponse = serde_json::from_value(json!({
            "success": true,
            "isPaid": true,
            "encryptionKeyState": "unconfigured"
        }))
        .expect("unconfigured");
        assert_eq!(unconfigured.is_paid, Some(true));
        assert_eq!(
            unconfigured.encryption_key_state,
            Some(EncryptionKeyState::Unconfigured)
        );

        let configured: OAuthSignInResponse = serde_json::from_value(json!({
            "success": true,
            "isPaid": false,
            "encryptionKeyState": "configured"
        }))
        .expect("configured");
        assert_eq!(configured.is_paid, Some(false));
        assert_eq!(
            configured.encryption_key_state,
            Some(EncryptionKeyState::Configured)
        );

        for body in [
            json!({ "success": true }),
            json!({ "success": true, "isPaid": null, "encryptionKeyState": null }),
            json!({ "success": true, "encryptionKeyState": "unknown_future" }),
        ] {
            let response: OAuthSignInResponse =
                serde_json::from_value(body).expect("lenient oauth response");
            assert_eq!(response.is_paid, None);
            assert_eq!(response.encryption_key_state, None);
        }
    }
}
