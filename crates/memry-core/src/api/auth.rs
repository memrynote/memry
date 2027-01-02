//! The authentication surface the shells call, and the machine behind it.
//!
//! The machine is data-model §C.1, edge for edge. It is here rather than in the
//! shell because FR-037 says the shell renders state and computes none of it:
//! two shells that each decide when a session is expired will disagree, and the
//! one that decides wrong signs a user out who was fine.
//!
//! **Only the drawn edges exist.** A call that is not an edge from the current
//! state is `AuthError::InvalidState`, not a silent no-op and not a second
//! sign-in racing the first. That includes the failure edges: "cancelled,
//! expired, or rejected" returns to the prior signed-out or expired session.
//! `Revoked` is terminal until the user acts.
//!
//! **What the machine does not decide is when.** The proactive refresh
//! schedule is chapter 02 §2.10 arithmetic
//! (`protocol::auth::refresh_delay_ms`); whoever drives the timer calls
//! `refresh` and the machine records the transition.

use std::sync::{Arc, Mutex, MutexGuard};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64_STANDARD;

use crate::api::errors::{ApiError, AuthError};
use crate::api::sync::NotFoundMemory;
use crate::protocol::auth::{
    AuthRoutes, DeviceFormFactor, DevicePlatform, DeviceRegisterRequest, RenewSetupTokenRequest,
    TokenClaims, TokenManager, random_nonce, sign_device_challenge,
};
use crate::protocol::http::{ClientIdentity, HttpClient};
use crate::seams::secure_store::SecureStore;
use crate::seams::transport::Transport;

#[cfg(feature = "e2e")]
mod e2e;
mod identity;
mod machine;
mod oauth;
mod otp;
mod private_connection;
mod private_store;
mod private_transport;
mod recovery;
mod restore;
mod server_identity;
mod session;
mod sign_out_marker;
mod token;

use machine::state_name;
use sign_out_marker::SignOutMarker;

pub use crate::protocol::account_admin::EncryptionKeyState;
pub use identity::{LocalDevice, PrivateLocalDevice, ensure_device_identity};
pub use machine::{AuthEvent, AuthState, transition};
pub use oauth::{AuthProvider, ProviderSignInOutcome, WebSignInOutcome};
pub use private_connection::{
    ConnectionError, ConnectionProposal, DisconnectOutcome, PrivateSyncConnection, ProbedServer,
};
pub use recovery::{OwnerAccess, OwnerError, OwnerKeyState, PrivateOwnerSession};
pub use server_identity::ServerIdentity;

/// What `POST /auth/devices` needs that only the shell knows.
#[derive(Debug, Clone, uniffi::Record)]
pub struct DeviceDescriptor {
    /// 1 to 255 characters; the server sanitises and rejects an empty result.
    pub name: String,
    /// Chapter 02 §2.12: the registration enum, not `CLIENT_PLATFORMS`.
    pub platform: DevicePlatform,
    /// Chapter 02 §2.3.4; `None` sends nothing, as an older build did.
    #[uniffi(default = None)]
    pub form_factor: Option<DeviceFormFactor>,
    pub os_version: Option<String>,
    pub app_version: String,
    /// Defaults to `default` server-side when absent.
    pub vault_id: Option<String>,
}

/// What one sign-in attempt carries between its two calls.
#[derive(Debug, Default)]
struct PendingSignIn {
    email: Option<String>,
    /// Chapter 02 §2.6: minted locally, sent on the sign-in call **and** on
    /// registration, and it MUST be the same value on both — a token that
    /// carries a nonce rejects a registration that omits it.
    session_nonce: Option<String>,
    /// The browser callback a web provider attempt waits for; spent on use.
    web_callback: Option<oauth::ExpectedCallback>,
    owner: Option<recovery::Enrollment>,
}

/// The session. One per account on the device.
#[derive(uniffi::Object)]
pub struct AuthSession {
    http: Arc<HttpClient>,
    pub(crate) tokens: Arc<TokenManager>,
    pub(crate) store: Arc<dyn SecureStore>,
    device: DeviceDescriptor,
    state: Mutex<AuthState>,
    pending: Mutex<PendingSignIn>,
    /// Set when the user signs out, cleared when a device registers, kept across a restart: a
    /// refresh token a refused keychain delete left behind never restores the session the user
    /// ended ([`Self::restore`]).
    sign_out_marker: SignOutMarker,
    private_scope: Option<Arc<private_store::PrivateScope>>,
    /// The manifests a note open was answered 404 for (#5247).
    pub(crate) manifest_not_found: NotFoundMemory,
}

impl AuthSession {
    /// The session-authenticated HTTP client.
    ///
    /// Exposed so that a caller which already built a session reuses its token
    /// manager instead of building a second one: two managers over the same
    /// keychain entries would each refresh, and chapter 02 §2.9 revokes a
    /// device whose refresh token is presented twice outside the grace window.
    /// Not part of the FFI surface — `HttpClient` is internal to the core.
    pub fn http(&self) -> Arc<HttpClient> {
        self.http.clone()
    }

    /// The server refused the refresh token for good (chapter 02 §2.10): nothing authenticates
    /// until the user signs in again. Not part of the FFI surface.
    pub fn refresh_refused(&self) -> bool {
        self.tokens.refresh_block_ms() == Some(0)
    }

    /// The signed-in account's id (`sub` of the access token, else of the refresh token), as
    /// Electron's `getSignedInUserId` reads it; `None` signed out. Not part of the FFI surface.
    pub fn account_user_id(&self) -> Option<String> {
        let access = self.tokens.access_token_sync().ok().flatten();
        let refresh = self.tokens.refresh_token().ok().flatten();
        [access, refresh]
            .into_iter()
            .flatten()
            .filter_map(|token| TokenClaims::parse(&token).ok())
            .map(|claims| claims.sub)
            .find(|sub| !sub.is_empty())
    }

    /// The id this device stamps its clock ticks with ([`Self::device_id`]). Not part of the FFI
    /// surface.
    pub fn local_device_id(&self) -> Result<String, AuthError> {
        self.device_id()
    }

    /// `Registered -> Revoked`, keeping every secret. Desktop follows Electron, which deletes
    /// nothing on revocation (`engine/error-recovery-handler.ts:49-77`): the master key and the
    /// queue stay for the export the revoked dialog offers, and sign-out clears them.
    /// [`Self::mark_revoked`] (iOS) clears first. Not part of the FFI surface.
    pub fn note_device_revoked(&self) -> Result<AuthState, AuthError> {
        self.apply(AuthEvent::DeviceRevoked, "revoke this device")
    }

    fn state_now(&self) -> AuthState {
        if self
            .private_scope
            .as_ref()
            .is_some_and(|scope| scope.stopped())
        {
            return AuthState::SignedOut;
        }
        self.locked_state().clone()
    }

    /// The state, with a refusal the token manager latched applied first.
    ///
    /// Most refreshes are demand-driven: an ordinary call's 401 refreshes
    /// inside the HTTP client (chapter 02 §2.10.1), which never passes through
    /// [`Self::refresh`]. When that refresh ends the session, this applies the
    /// same `RefreshRefused` edge, so the shell reads `SessionExpired` and asks
    /// for a sign-in instead of showing a registered session no call can use.
    fn locked_state(&self) -> MutexGuard<'_, AuthState> {
        let mut state = self.state.lock().unwrap_or_else(|e| e.into_inner());
        if self.tokens.refresh_block_ms() == Some(0)
            && let Some(next) = transition(&state, &AuthEvent::RefreshRefused)
        {
            *state = next;
        }
        state
    }

    /// The last sign-out marker file operation that failed (#4767), once, for the shell to log
    /// or report. A failed write matters when the store also kept a secret: the next launch
    /// then restores the session the user ended. Not part of the FFI surface.
    pub fn take_sign_out_marker_fault(&self) -> Option<String> {
        self.sign_out_marker.take_fault()
    }

    /// The shell deleted every entry on its own after a failed clear: the store holds nothing of
    /// the signed-out account, so the next sign-in has nothing to delete. Not part of the FFI
    /// surface.
    pub fn note_store_cleared(&self) {
        self.sign_out_marker.store_cleared();
    }

    // A terminal refusal stays latched until registration or explicit sign-out. A temporary
    // backoff also reads as SessionExpired, but the old session can still refresh in that case.
    fn next_state(&self, state: &AuthState, event: &AuthEvent) -> Option<AuthState> {
        let next = transition(state, event)?;
        match event {
            AuthEvent::OtpRequested { .. } | AuthEvent::ProviderSheetOpened { .. }
                if *state == AuthState::SessionExpired && !self.refresh_refused() =>
            {
                None
            }
            AuthEvent::SignInFailed | AuthEvent::SetupNotRenewable if self.refresh_refused() => {
                Some(AuthState::SessionExpired)
            }
            _ => Some(next),
        }
    }

    /// Applies an edge, or reports that the call was not one. A new sign-in first deletes what
    /// a refused sign-out left ([`Self::forget_last_account`]).
    fn apply(&self, event: AuthEvent, action: &str) -> Result<AuthState, AuthError> {
        let mut state = self.locked_state();
        if let Some(scope) = &self.private_scope
            && (scope.stopped()
                || matches!(
                    event,
                    AuthEvent::OtpRequested { .. } | AuthEvent::ProviderSheetOpened { .. }
                ))
        {
            return Err(AuthError::InvalidState {
                action: action.to_owned(),
                state: "private sync session".into(),
            });
        }
        match self.next_state(&state, &event) {
            Some(next) => {
                if *state == AuthState::SignedOut
                    && matches!(
                        event,
                        AuthEvent::OtpRequested { .. } | AuthEvent::ProviderSheetOpened { .. }
                    )
                {
                    self.forget_last_account()?;
                }
                if event == AuthEvent::DeviceRegistered {
                    self.sign_out_marker.clear();
                }
                *state = next.clone();
                Ok(next)
            }
            None => Err(AuthError::InvalidState {
                action: action.to_string(),
                state: state_name(&state),
            }),
        }
    }

    // A new account must not inherit the old account's master key, signing key or outbox.
    // Check the server-issued subject before the shell can see a successful verification.
    fn accept_setup_token(&self, token: Option<&str>) -> Result<AuthState, AuthError> {
        let Some(token) = token else {
            self.apply(AuthEvent::SignInFailed, "fail a sign-in")?;
            return Err(AuthError::NoSetupToken);
        };
        if self.refresh_refused() {
            let subject = TokenClaims::parse(token)?.sub;
            if subject.is_empty() || self.account_user_id().as_ref() != Some(&subject) {
                self.apply(AuthEvent::SignInFailed, "fail a sign-in")?;
                return Err(AuthError::InvalidState {
                    action: "switch accounts".into(),
                    state: "an expired session. Sign in with the original account".into(),
                });
            }
        }
        self.tokens.store_setup_token(token)?;
        self.apply(AuthEvent::SetupTokenIssued, "accept a setup token")
    }

    /// The device's Ed25519 signing key: the one [`ensure_device_identity`]
    /// minted before sign-in when there is one, created here otherwise.
    pub(crate) fn signing_secret_key(&self) -> Result<Vec<u8>, AuthError> {
        identity::signing_secret_key_in(self.store.as_ref())
    }

    /// The id the server registered this device under: the access token's
    /// `device_id` claim (chapter 02 §2.2).
    ///
    /// **Not** [`Self::device_id`]. That one is derived locally from the
    /// signing key and names this device in field clocks; the server never
    /// sees it as a device. A pushed record is signed as its sender, and the
    /// server looks the signer up among the account's registered devices, so
    /// signing with the local id is refused as `AUTH_DEVICE_NOT_FOUND`.
    pub fn registered_device_id(&self) -> Result<String, AuthError> {
        let token = self
            .tokens
            .access_token_sync()?
            .ok_or_else(|| AuthError::InvalidState {
                action: "sign a push".to_string(),
                state: "signed out".to_string(),
            })?;
        TokenClaims::parse(&token)?
            .device_id
            .filter(|id| !id.is_empty())
            .ok_or_else(|| AuthError::MalformedToken {
                what: "access token has no device_id claim".to_string(),
            })
    }

    /// This device's id, chapter 01 §1.5.
    ///
    /// Derived from the signing key rather than stored beside it, for the
    /// reason the key's own doc gives: a second entry is a second thing that
    /// can fall out of step, and a device id that disagreed with the key it
    /// was minted from would sign manifests nobody can attribute.
    pub(crate) fn device_id(&self) -> Result<String, AuthError> {
        let secret = self.signing_secret_key()?;
        let public = Self::signing_public_key(&secret)?;
        Ok(crate::crypto::keys::local_device_id_hex(&public)?)
    }

    /// libsodium keeps the 32-byte public key in the tail of the 64-byte
    /// secret key, so there is no second entry to keep in step.
    fn signing_public_key(secret: &[u8]) -> Result<Vec<u8>, AuthError> {
        secret
            .get(32..64)
            .map(<[u8]>::to_vec)
            .ok_or(AuthError::MalformedToken {
                what: "device signing key is not 64 bytes".to_string(),
            })
    }

    fn signed_challenge(&self, jti: &str) -> Result<(String, String, String), AuthError> {
        let secret = self.signing_secret_key()?;
        let public = Self::signing_public_key(&secret)?;
        let nonce = random_nonce();
        let signature = sign_device_challenge(&nonce, jti, &secret)?;
        Ok((BASE64_STANDARD.encode(public), nonce, signature))
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl AuthSession {
    /// Builds a Cloud session over the shell's seams. `base_url` is trusted
    /// app configuration, not a user-entered server address.
    ///
    /// `client_platform` is `ios | android | desktop` (chapter 11 §11.2) and is
    /// validated here: chapter 11 §11.3 says a malformed header opts the client
    /// out of the write gate silently, so it never leaves this constructor.
    ///
    /// `sign_out_marker` is the file that keeps a sign-out across a restart (#4767), in the app's
    /// own directory and outside any vault; `None` keeps it in memory only (tests, tools).
    #[uniffi::constructor]
    pub fn new(
        transport: Arc<dyn Transport>,
        secure_store: Arc<dyn SecureStore>,
        base_url: String,
        client_platform: String,
        device: DeviceDescriptor,
        sign_out_marker: Option<String>,
    ) -> Result<Self, ApiError> {
        let identity = ClientIdentity::new(&client_platform, &device.app_version)?;
        Ok(Self::over_transport(
            transport,
            secure_store,
            &base_url,
            identity,
            device,
            sign_out_marker,
            None,
        ))
    }

    pub fn state(&self) -> AuthState {
        self.state_now()
    }

    /// `SignedOut | SessionExpired -> AwaitingOtp`. Mints the `sessionNonce` this attempt will
    /// carry on both calls (chapter 02 §2.6). The body is
    /// [`Self::request_email_code_answer`].
    pub async fn request_email_code(&self, email: String) -> Result<AuthState, AuthError> {
        Ok(self.request_email_code_answer(email).await?.0)
    }

    /// Asks for a fresh code. Not a state transition: chapter 02 §2.11
    /// caps it at three per ten minutes and the state is unchanged either way.
    /// Outside `AwaitingOtp` it is `InvalidState` and sends nothing.
    pub async fn resend_email_code(&self) -> Result<(), AuthError> {
        self.resend_email_code_answer().await.map(|_| ())
    }

    /// `AwaitingOtp -> SetupPending`. A wrong, expired or rate-limited code
    /// (a 4xx) stays in `AwaitingOtp`, so a resend and the right code still
    /// finish the attempt; other failures end the attempt. The body is
    /// [`Self::verify_email_code_answer`].
    pub async fn verify_email_code(&self, code: String) -> Result<AuthState, AuthError> {
        Ok(self.verify_email_code_answer(code).await?.0)
    }

    /// `SetupPending -> Registered`, or `-> SetupExpired` when the grant aged
    /// out.
    ///
    /// The challenge is chapter 02 §2.3.1: Ed25519 over `nonce:jti`, standard
    /// base64, with the `jti` read out of the setup token the client holds. The
    /// nonce is minted here from the CSPRNG and never taken from a server
    /// (§2.3.2).
    pub async fn register_device(&self) -> Result<AuthState, AuthError> {
        let _operation = self.private_enrollment_guard()?;
        if self.state_now() != AuthState::SetupPending {
            return Err(AuthError::InvalidState {
                action: "register a device".to_string(),
                state: state_name(&self.state_now()),
            });
        }
        let Some(setup_token) = self.tokens.setup_token()? else {
            return Err(AuthError::NoSetupToken);
        };
        let claims = TokenClaims::parse(&setup_token)?;
        if self.private_scope.is_some() {
            self.check_private_registration(&claims.sub).await?;
        }
        let jti = claims.require_jti()?.to_string();
        let (auth_public_key, challenge_nonce, challenge_signature) =
            self.signed_challenge(&jti)?;
        let session_nonce = {
            let pending = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            pending.session_nonce.clone()
        };

        let request = DeviceRegisterRequest {
            name: self.device.name.clone(),
            platform: self.device.platform,
            form_factor: self.device.form_factor,
            os_version: self.device.os_version.clone(),
            app_version: self.device.app_version.clone(),
            auth_public_key,
            challenge_signature,
            challenge_nonce,
            session_nonce,
            vault_id: if self.private_scope.is_some() {
                None
            } else {
                self.device.vault_id.clone()
            },
        };

        let response = if self.private_scope.is_some() {
            self.private_register(setup_token, &request).await
        } else {
            AuthRoutes::register_device(&self.http, &setup_token, &request).await
        };
        match response {
            Ok(response) => {
                let (Some(access), Some(refresh)) = (response.access_token, response.refresh_token)
                else {
                    return Err(AuthError::Api {
                        source: ApiError::MalformedResponse {
                            path: "/auth/devices".to_string(),
                            what: "registration returned no token pair".to_string(),
                        },
                    });
                };
                if self.private_scope.is_some() {
                    recovery::check_pair(&claims.sub, &access, &refresh)?;
                }
                self.tokens.store_session(&access, &refresh)?;
                self.apply(AuthEvent::DeviceRegistered, "register a device")
            }
            // A spent or aged-out setup token is `401 AUTH_INVALID_TOKEN`
            // (chapter 02 §2.3.3), which is the `SetupExpired` edge: renewal,
            // not a new sign-in, is what recovers it.
            Err(ApiError::Unauthorized { code, message }) => {
                self.apply(AuthEvent::SetupTokenExpired, "expire a setup token")?;
                Err(AuthError::Api {
                    source: ApiError::Unauthorized { code, message },
                })
            }
            Err(error) => Err(error.into()),
        }
    }

    /// `SetupExpired -> SetupPending`, or `-> SignedOut` when the chain is
    /// spent.
    ///
    /// Renewal signs the same `nonce:jti` challenge with the committed device
    /// key; the renewed token carries a **new** `jti`, so registration re-reads
    /// it rather than reusing the one it signed here.
    pub async fn renew_setup_token(&self) -> Result<AuthState, AuthError> {
        let _operation = self.private_enrollment_guard()?;
        if self.state_now() != AuthState::SetupExpired {
            return Err(AuthError::InvalidState {
                action: "renew a setup token".to_string(),
                state: state_name(&self.state_now()),
            });
        }
        let Some(setup_token) = self.tokens.setup_token()? else {
            self.apply(AuthEvent::SetupNotRenewable, "abandon a setup token")?;
            return Err(AuthError::NoSetupToken);
        };
        let claims = TokenClaims::parse(&setup_token)?;
        let jti = claims.require_jti()?.to_string();
        let (_public, challenge_nonce, challenge_signature) = self.signed_challenge(&jti)?;

        let request = RenewSetupTokenRequest {
            setup_token,
            challenge_nonce,
            challenge_signature,
        };
        let answer = if self.private_scope.is_some() {
            self.private_renew(&request).await
        } else {
            AuthRoutes::renew_setup_token(&self.http, &request)
                .await
                .map_err(AuthError::from)
        };
        match answer {
            Ok(response) => {
                self.tokens.store_setup_token(&response.setup_token)?;
                self.apply(AuthEvent::SetupTokenRenewed, "renew a setup token")
            }
            Err(error) => {
                self.apply(AuthEvent::SetupNotRenewable, "abandon a setup token")?;
                Err(error)
            }
        }
    }

    /// `Registered -> Refreshing -> Registered`, or to `SessionExpired`.
    ///
    /// Also the `SessionExpired -> Registered` edge: a later refresh that
    /// succeeds brings the session back without a new sign-in.
    pub async fn refresh(&self) -> Result<AuthState, AuthError> {
        let entering = self.state_now();
        if entering == AuthState::Registered {
            self.apply(AuthEvent::RefreshStarted, "refresh")?;
        } else if entering != AuthState::SessionExpired {
            return Err(AuthError::InvalidState {
                action: "refresh".to_string(),
                state: state_name(&entering),
            });
        }

        match self.tokens.refresh(None).await {
            Ok(_) => self.apply(AuthEvent::RefreshSucceeded, "finish a refresh"),
            Err(error @ (AuthError::SessionExpired | AuthError::RefreshBlocked { .. })) => {
                // A session already in `SessionExpired` stays there: §C.1 draws
                // no self-edge, and reporting the absent edge would mask the
                // refusal the caller actually needs to see.
                if self.state_now() != AuthState::SessionExpired {
                    self.apply(AuthEvent::RefreshRefused, "refuse a refresh")?;
                }
                Err(error)
            }
            Err(error) => {
                // Undo only this attempt's RefreshStarted, never a concurrent revocation.
                let mut state = self.locked_state();
                if entering == AuthState::Registered && *state == AuthState::Refreshing {
                    *state = entering;
                }
                Err(error)
            }
        }
    }

    /// The server says this device is revoked. Terminal until the user acts,
    /// and the caller removes local vault content **before** rendering it.
    pub fn mark_revoked(&self) -> Result<AuthState, AuthError> {
        self.tokens.clear()?;
        self.apply(AuthEvent::DeviceRevoked, "revoke this device")
    }

    /// FR-025. Every secure store entry goes; the databases and `images/` are
    /// the caller's to remove, because this type does not own them.
    pub async fn sign_out(&self) -> Result<AuthState, AuthError> {
        if self.private_scope.is_some() {
            return Err(AuthError::InvalidState {
                action: "sign out".into(),
                state: "private sync; disconnect its selected server".into(),
            });
        }
        if self.state_now() == AuthState::Registered {
            // Best effort: a server that cannot be reached does not get to
            // keep the user signed in on this device.
            let _ = AuthRoutes::logout(&self.http).await;
        }
        self.clear_and_sign_out()
    }
}
