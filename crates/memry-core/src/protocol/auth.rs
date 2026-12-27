//! Authentication and session over the wire, chapter 02.
//!
//! Three things live here: the wire shapes of the `/auth` routes this feature
//! uses, the device challenge, and the token lifecycle — the part of chapter 02
//! that is policy rather than JSON.
//!
//! **The rejection latch is the load-bearing piece.** Chapter 02 §2.9: apart
//! from a retry after a lost answer, a reused refresh token revokes every token
//! for the device, so a client that retries a refused refresh locks itself out.
//! §2.10 therefore forbids retrying a 401 inline, backs off 60 s then 300 s,
//! and blocks refresh permanently after the third. The reason is on record:
//! fifteen demand-driven callers on one install produced 58 requests in 47
//! minutes once the access token was permanently dead.
//!
//! **Refresh is single-flighted.** One in-flight attempt is shared by every
//! concurrent caller; a second caller that arrives while the first is on the
//! wire takes the first's result rather than starting its own.

use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as BASE64_STANDARD, URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};

use crate::api::errors::{AuthError, CryptoError};
use crate::crypto::sodium;
use crate::protocol::account_admin::deserialize_encryption_key_state;

mod oauth;
mod routes;
mod token_manager;

pub use crate::protocol::account_admin::EncryptionKeyState;
pub use oauth::{NativeOAuthRequest, OAuthCallbackRequest, OAuthSignInResponse};
pub use routes::AuthRoutes;
pub use token_manager::{ACCESS_TOKEN_CACHE_TTL, TokenManager};

/// Chapter 02 §2.10 and §2.11, verbatim.
pub const ACCESS_TOKEN_EXPIRY_SECONDS: u64 = 900;
pub const EXPIRY_SAFETY_MARGIN_SECONDS: u64 = 60;
pub const REFRESH_MAX_RETRIES: u32 = 3;
pub const REFRESH_BACKOFF_BASE_MS: u64 = 1_000;
pub const FALLBACK_RETRY_THRESHOLD_S: u64 = 60;
pub const REFRESH_REJECT_TERMINAL_ATTEMPTS: u32 = 3;
pub const REFRESH_REJECT_BACKOFF_MS: [u64; 2] = [60_000, 300_000];
/// Chapter 02 §2.11: the OTP is six digits and lives ten minutes.
pub const OTP_LENGTH: usize = 6;

// ---------------------------------------------------------------------------
// Wire shapes
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
pub struct RequestOtpRequest {
    pub email: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RequestOtpResponse {
    pub success: bool,
    pub expires_in: Option<u64>,
    pub message: Option<String>,
}

/// `sessionNonce` and `devicePublicKey` are omitted rather than sent as null:
/// both are `z.string().optional()` server-side, which rejects an explicit
/// null (chapter 02 §2.5, §2.6).
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOtpRequest {
    pub email: String,
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub device_public_key: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VerifyOtpResponse {
    pub success: bool,
    pub setup_token: Option<String>,
    pub user_id: Option<String>,
    pub is_new_user: Option<bool>,
    pub needs_setup: Option<bool>,
    /// The account still lists this device's committed key (`auth.ts:288`).
    #[serde(default)]
    pub known_device: Option<bool>,
    /// Whether the account currently holds an active paid entitlement. Absent
    /// from older servers.
    #[serde(default)]
    pub is_paid: Option<bool>,
    /// Whether the account's recovery key has been explicitly confirmed.
    /// Absent or unknown wire values read as `None`.
    #[serde(default, deserialize_with = "deserialize_encryption_key_state")]
    pub encryption_key_state: Option<EncryptionKeyState>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenewSetupTokenRequest {
    pub setup_token: String,
    pub challenge_nonce: String,
    pub challenge_signature: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenewSetupTokenResponse {
    pub success: bool,
    pub setup_token: String,
}

/// Chapter 02 §2.12: **not** `CLIENT_PLATFORMS`. A desktop registers as
/// `macos`, `windows` or `linux` here and identifies itself as `desktop` in
/// `x-memry-client`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, uniffi::Enum)]
#[serde(rename_all = "lowercase")]
pub enum DevicePlatform {
    Macos,
    Windows,
    Linux,
    Ios,
    Android,
    Web,
}

/// Chapter 02 §2.3.4: tells an iPad from an iPhone, which `platform` cannot.
/// Absent means unknown, and a reader falls back to `platform`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, uniffi::Enum)]
#[serde(rename_all = "lowercase")]
pub enum DeviceFormFactor {
    Phone,
    Tablet,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRegisterRequest {
    pub name: String,
    pub platform: DevicePlatform,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub form_factor: Option<DeviceFormFactor>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub os_version: Option<String>,
    pub app_version: String,
    pub auth_public_key: String,
    pub challenge_signature: String,
    pub challenge_nonce: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub session_nonce: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vault_id: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceRegisterResponse {
    pub success: bool,
    pub device_id: Option<String>,
    pub access_token: Option<String>,
    pub refresh_token: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshTokenRequest {
    pub refresh_token: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RefreshTokenResponse {
    pub access_token: String,
    pub refresh_token: String,
    pub expires_in: u64,
}

// ---------------------------------------------------------------------------
// Tokens
// ---------------------------------------------------------------------------

/// The claims chapter 02 §2.2 requires, read out of a token this client holds.
///
/// **Never verified here.** The signing key is the server's Ed25519 key and a
/// client does not hold it; the client reads its own token only to learn the
/// `jti` it must sign and the `exp` it must schedule against
/// (chapter 02 §2.2).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TokenClaims {
    #[serde(default)]
    pub sub: String,
    #[serde(default)]
    pub jti: Option<String>,
    #[serde(default)]
    pub device_id: Option<String>,
    #[serde(default)]
    pub exp: Option<u64>,
    #[serde(rename = "type", default)]
    pub token_type: Option<String>,
}

impl TokenClaims {
    /// Decodes the payload segment. base64url without padding, as JWT requires.
    pub fn parse(token: &str) -> Result<Self, AuthError> {
        let mut segments = token.split('.');
        let (Some(_header), Some(payload), Some(_signature), None) = (
            segments.next(),
            segments.next(),
            segments.next(),
            segments.next(),
        ) else {
            return Err(AuthError::MalformedToken {
                what: "a JWT has exactly three dot-separated segments".to_string(),
            });
        };
        let bytes = URL_SAFE_NO_PAD
            .decode(payload)
            .map_err(|e| AuthError::MalformedToken {
                what: e.to_string(),
            })?;
        serde_json::from_slice(&bytes).map_err(|e| AuthError::MalformedToken {
            what: e.to_string(),
        })
    }

    /// The `jti` a device challenge signs over (chapter 02 §2.3.1).
    pub fn require_jti(&self) -> Result<&str, AuthError> {
        self.jti.as_deref().ok_or(AuthError::MalformedToken {
            what: "setup token carries no jti".to_string(),
        })
    }

    /// Chapter 02 §2.10: a token within `EXPIRY_SAFETY_MARGIN_SECONDS` of its
    /// `exp` counts as expired. A token with no `exp` is treated as expired
    /// too — §2.2 requires the claim, so its absence is not a reason to trust
    /// the token for longer.
    pub fn is_expired(&self, now_s: u64) -> bool {
        match self.exp {
            Some(exp) => exp <= now_s.saturating_add(EXPIRY_SAFETY_MARGIN_SECONDS),
            None => true,
        }
    }

    pub fn remaining_life_s(&self, now_s: u64) -> u64 {
        self.exp.unwrap_or(0).saturating_sub(now_s)
    }
}

pub fn now_unix_s() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

/// Chapter 02 §2.10: proactive refresh at 50 % to 70 % of the token's life,
/// `floor(expiresIn * (0.5 + rand * 0.2))` seconds.
///
/// The draw is a parameter so the schedule is testable; `refresh_delay_ms`
/// supplies it from the CSPRNG.
pub fn refresh_delay_ms_with(expires_in_s: u64, draw: f64) -> u64 {
    let fraction = 0.5 + draw.clamp(0.0, 1.0) * 0.2;
    ((expires_in_s as f64 * fraction).floor() as u64).saturating_mul(1_000)
}

pub fn refresh_delay_ms(expires_in_s: u64) -> u64 {
    refresh_delay_ms_with(expires_in_s, unit_draw())
}

/// A uniform draw in `[0, 1)` from libsodium's CSPRNG, so no second random
/// source enters the crate.
fn unit_draw() -> f64 {
    let bytes = sodium::random_bytes(4);
    let raw = u32::from_be_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    f64::from(raw) / f64::from(u32::MAX)
}

/// Chapter 02 §2.10's `FALLBACK_RETRY_THRESHOLD_S`: after the ladder is spent,
/// one late retry is worth scheduling only while the token still has enough
/// life to be worth saving.
pub fn fallback_retry_worthwhile(remaining_life_s: u64) -> bool {
    remaining_life_s >= FALLBACK_RETRY_THRESHOLD_S
}

// ---------------------------------------------------------------------------
// The device challenge
// ---------------------------------------------------------------------------

/// The bytes `POST /auth/devices` and `POST /auth/setup-token/renew` sign.
///
/// Chapter 02 §2.3.1: the UTF-8 of `` `${challengeNonce}:${jti}` ``. **No
/// domain separation prefix and no CBOR** — and §2.3.2 closes Q02.2 on the
/// condition that any *third* signing context for this key carries one.
pub fn device_challenge_message(challenge_nonce: &str, jti: &str) -> Vec<u8> {
    format!("{challenge_nonce}:{jti}").into_bytes()
}

/// Ed25519 detached over the challenge, standard base64 (chapter 02 §2.3.1).
pub fn sign_device_challenge(
    challenge_nonce: &str,
    jti: &str,
    signing_secret_key: &[u8],
) -> Result<String, CryptoError> {
    let message = device_challenge_message(challenge_nonce, jti);
    let signature = sodium::sign_detached(&message, signing_secret_key)?;
    Ok(BASE64_STANDARD.encode(signature))
}

/// A client-minted nonce, chapter 02 §2.3.2: from a CSPRNG, and **never** one a
/// server supplied. Shaped as a v4 UUID because that is what the reference
/// client sends; the contract only requires a non-empty string.
pub fn random_nonce() -> String {
    let b = sodium::random_bytes(16);
    let (v, r) = ((b[6] & 0x0f) | 0x40, (b[8] & 0x3f) | 0x80);
    format!(
        "{:02x}{:02x}{:02x}{:02x}-{:02x}{:02x}-{v:02x}{:02x}-{r:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",
        b[0], b[1], b[2], b[3], b[4], b[5], b[7], b[9], b[10], b[11], b[12], b[13], b[14], b[15]
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn verify_otp_response_reads_paid_and_key_state_leniently() {
        let parsed: VerifyOtpResponse = serde_json::from_value(json!({
            "success": true,
            "isPaid": true,
            "encryptionKeyState": "unconfigured"
        }))
        .expect("unconfigured");
        assert_eq!(parsed.is_paid, Some(true));
        assert_eq!(
            parsed.encryption_key_state,
            Some(EncryptionKeyState::Unconfigured)
        );

        let configured: VerifyOtpResponse = serde_json::from_value(json!({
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
            let response: VerifyOtpResponse =
                serde_json::from_value(body).expect("lenient verify otp");
            assert_eq!(response.is_paid, None);
            assert_eq!(response.encryption_key_state, None);
        }
    }
}
