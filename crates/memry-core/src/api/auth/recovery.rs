//! Private owner enrollment and recovery. Both modes keep setup grants inside the core.

use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;
use zeroize::Zeroizing;

use crate::api::errors::{ApiError, AuthError, RecoveryError, SecureStoreError};
use crate::crypto::{keys, recovery};
use crate::protocol::account::{self, KeyMaterial};
use crate::protocol::auth::{TokenClaims, now_unix_s};
use crate::protocol::http::{ApiRequest, Auth, HttpClient, RetryPolicy};
use crate::seams::secure_store::SecureStoreKey;

use super::private_store::PrivateScope;
use super::{AuthEvent, AuthSession, AuthState, EncryptionKeyState, ServerIdentity};

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Enrollment {
    pub user_id: String,
    pub encryption_key_state: EncryptionKeyState,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, uniffi::Enum)]
pub enum OwnerKeyState {
    NeedsSetup,
    NeedsUnlock,
    Verified,
}

/// Returned only after the registered device's access was confirmed by the private host.
#[derive(Debug, Clone, PartialEq, Eq, uniffi::Record)]
pub struct OwnerAccess {
    pub user_id: String,
    pub key: OwnerKeyState,
}

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum OwnerError {
    #[error("request a fresh credential at the server console")]
    NewCredentialRequired,
    #[error("enter a valid 24-word recovery phrase")]
    InvalidPhrase,
    #[error("the recovery phrase does not match this server")]
    WrongPhrase,
    #[error("check the server and sign in to the same owner account")]
    WrongOwner,
    #[error("check the server version and try again")]
    UnsupportedServer,
    #[error("{source}")]
    Auth {
        #[from]
        source: AuthError,
    },
}

impl From<SecureStoreError> for OwnerError {
    fn from(error: SecureStoreError) -> Self {
        AuthError::from(error).into()
    }
}

impl From<ApiError> for OwnerError {
    fn from(error: ApiError) -> Self {
        match error {
            ApiError::Unauthorized { ref code, .. }
            | ApiError::Status {
                code: Some(ref code),
                ..
            } if matches!(
                code.as_str(),
                "AUTH_CREDENTIAL_INVALID" | "AUTH_CREDENTIAL_USED" | "AUTH_CREDENTIAL_EXPIRED"
            ) =>
            {
                Self::NewCredentialRequired
            }
            ApiError::Status {
                status: 404 | 405 | 501,
                ..
            }
            | ApiError::MalformedResponse { .. } => Self::UnsupportedServer,
            error => AuthError::from(error).into(),
        }
    }
}

#[derive(uniffi::Object)]
pub struct PrivateOwnerSession {
    session: Arc<AuthSession>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Claim {
    #[serde(flatten)]
    owner: Enrollment,
    setup_token: String,
}

#[derive(Deserialize)]
struct Access {
    access: String,
    #[serde(flatten)]
    owner: Enrollment,
}

#[uniffi::export(async_runtime = "tokio")]
impl PrivateOwnerSession {
    #[uniffi::constructor]
    pub fn new(session: Arc<AuthSession>) -> Result<Self, AuthError> {
        session.private()?;
        Ok(Self { session })
    }

    /// A setup grant is not a signed-in device. Register before first setup,
    /// or verify the existing key before registering a returning device.
    pub async fn sign_in(&self, credential: String) -> Result<EncryptionKeyState, OwnerError> {
        let auth = &self.session;
        let _guard = auth.private_enrollment_guard()?;
        if !matches!(
            auth.state_now(),
            AuthState::SignedOut | AuthState::SessionExpired | AuthState::Revoked
        ) {
            return Err(auth.owner_state_error().into());
        }
        let credential = Zeroizing::new(credential);
        if credential.len() != 64
            || !credential
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        {
            return Err(OwnerError::NewCredentialRequired);
        }
        let nonce = super::random_nonce();
        let secret = Zeroizing::new(auth.signing_secret_key()?);
        let public = AuthSession::signing_public_key(&secret)?;
        let answer: Claim = auth
            .http
            .send_json(
                ApiRequest::post("/auth/operator")
                    .json(&json!({
                        "credential": credential.as_str(),
                        "sessionNonce": nonce,
                        "devicePublicKey": keys::base64_encode(&public),
                    }))
                    .retry(RetryPolicy::never()),
            )
            .await?;
        check_setup(&answer.setup_token, &answer.owner.user_id)?;
        if let Some(previous) = auth.account_user_id()
            && previous != answer.owner.user_id
        {
            return Err(OwnerError::WrongOwner);
        }
        let mut pending = auth.pending.lock().unwrap_or_else(|e| e.into_inner());
        let mut state = auth.locked_state();
        if !matches!(
            *state,
            AuthState::SignedOut | AuthState::SessionExpired | AuthState::Revoked
        ) {
            return Err(OwnerError::WrongOwner);
        }
        auth.tokens.clear()?;
        auth.tokens.store_setup_token(&answer.setup_token)?;
        let key = answer.owner.encryption_key_state;
        *pending = super::PendingSignIn {
            session_nonce: Some(nonce),
            owner: Some(answer.owner),
            ..Default::default()
        };
        *state = AuthState::SetupPending;
        Ok(key)
    }

    pub fn device_link(&self) -> Result<crate::api::linking::DeviceLink, ApiError> {
        let session = &self.session;
        crate::api::linking::DeviceLink::from_session(
            session.clone(),
            session.device.name.clone(),
            session.device.platform,
        )
    }

    pub async fn access(&self) -> Result<OwnerAccess, OwnerError> {
        let auth = &self.session;
        if auth.state_now() != AuthState::Registered {
            return Err(auth.owner_state_error().into());
        }
        let response: Access = auth
            .http
            .send_json(ApiRequest::get("/auth/access").auth(Auth::Session))
            .await?;
        let owner = response.owner;
        if response.access != "self-hosted" {
            return Err(OwnerError::UnsupportedServer);
        }
        if auth.account_user_id().as_ref() != Some(&owner.user_id) {
            return Err(OwnerError::WrongOwner);
        }
        let key = match owner.encryption_key_state {
            EncryptionKeyState::Unconfigured => OwnerKeyState::NeedsSetup,
            EncryptionKeyState::Configured => {
                let material = auth.key_material().await?;
                if auth.verify_stored(&material)? {
                    OwnerKeyState::Verified
                } else {
                    OwnerKeyState::NeedsUnlock
                }
            }
        };
        Ok(OwnerAccess {
            user_id: owner.user_id,
            key,
        })
    }

    /// The shell has already shown and confirmed a newly generated phrase.
    pub async fn setup(&self, confirmed_phrase: String) -> Result<(), OwnerError> {
        let auth = &self.session;
        let _guard = auth.private_enrollment_guard()?;
        if self.access().await?.key != OwnerKeyState::NeedsSetup
            || auth.store.get(SecureStoreKey::MasterKey)?.is_some()
        {
            return Err(auth.owner_state_error().into());
        }
        let salt = keys::generate_kdf_salt();
        let key = derive(confirmed_phrase, &salt)?;
        let verifier = keys::account_key_verifier(&key).map_err(AuthError::from)?;
        let body = json!({
            "kdfSalt": keys::base64_encode(&salt),
            "keyVerifier": verifier,
            "confirmed": true
        });
        let _: serde_json::Value = auth
            .http
            .send_json(
                ApiRequest::post("/auth/setup")
                    .auth(Auth::Session)
                    .retry(RetryPolicy::never())
                    .json(&body),
            )
            .await?;
        let material = auth.key_material().await?;
        auth.adopt_private_key(&key, &material)
    }

    pub async fn unlock(&self, phrase: String) -> Result<(), OwnerError> {
        let auth = &self.session;
        auth.live_setup_token().await?;
        let _guard = auth.private_enrollment_guard()?;
        let material = match auth.state_now() {
            AuthState::SetupPending
                if auth.enrollment()?.encryption_key_state == EncryptionKeyState::Configured =>
            {
                auth.recovery_info().await?
            }
            AuthState::Registered => auth.key_material().await?,
            _ => return Err(auth.owner_state_error().into()),
        };
        let salt =
            keys::base64_decode(&material.kdf_salt).map_err(|_| OwnerError::UnsupportedServer)?;
        if salt.len() != keys::ARGON2_SALT_LENGTH {
            return Err(OwnerError::UnsupportedServer);
        }
        let key = derive(phrase, &salt)?;
        auth.adopt_private_key(&key, &material)
    }
}

fn derive(phrase: String, salt: &[u8]) -> Result<Zeroizing<Vec<u8>>, OwnerError> {
    let seed = recovery::phrase_to_seed(&Zeroizing::new(phrase)).map_err(|error| match error {
        RecoveryError::Crypto { source } => OwnerError::from(AuthError::from(source)),
        _ => OwnerError::InvalidPhrase,
    })?;
    keys::derive_master_key(seed.as_slice(), salt).map_err(|error| AuthError::from(error).into())
}

fn matches(key: &[u8], verifier: &str) -> bool {
    keys::account_key_verifier(key)
        .is_ok_and(|local| keys::account_key_verifier_matches(&local, verifier))
}

fn check_setup(token: &str, owner: &str) -> Result<(), AuthError> {
    let claims = TokenClaims::parse(token)?;
    if owner.is_empty()
        || owner != claims.sub
        || claims.token_type.as_deref() != Some("setup")
        || claims.require_jti()?.is_empty()
    {
        return Err(AuthError::NoSetupToken);
    }
    Ok(())
}

pub(super) fn check_pair(owner: &str, access: &str, refresh: &str) -> Result<(), AuthError> {
    let a = TokenClaims::parse(access)?;
    let r = TokenClaims::parse(refresh)?;
    if a.sub != owner
        || r.sub != owner
        || a.device_id.as_deref().is_none_or(str::is_empty)
        || a.device_id != r.device_id
        || a.token_type.as_deref() != Some("access")
        || r.token_type.as_deref() != Some("refresh")
    {
        return Err(AuthError::MalformedToken {
            what: "expected the owner's device session".into(),
        });
    }
    Ok(())
}

impl AuthSession {
    /// The master key this device unlocked with, or `None` when nothing has
    /// unlocked it.
    ///
    /// **Not part of the FFI surface, and it never will be.** `core-api.md`'s
    /// rule is that no exported object exposes a key; the sync tier needs the
    /// key to derive a vault key, and it gets it here, inside the core, from
    /// the store this session was built over. A `SecureStoreError::Locked` is
    /// returned unchanged rather than folded into `None`, for the same reason
    /// [`AuthSession::signing_secret_key`] does it: "locked" and "absent" have
    /// different remedies and only one of them is the user's.
    pub(crate) fn master_key(&self) -> Result<Option<Vec<u8>>, SecureStoreError> {
        let key = self.store.get(SecureStoreKey::MasterKey)?;
        if let Some(scope) = &self.private_scope {
            let verified = scope.verified.lock().unwrap_or_else(|e| e.into_inner());
            if self.state_now() != AuthState::Registered
                || !key
                    .as_deref()
                    .zip(verified.as_deref())
                    .is_some_and(|(key, verifier)| matches(key, verifier))
            {
                return Ok(None);
            }
        }
        Ok(key)
    }

    pub(crate) fn private_server(&self) -> Option<&ServerIdentity> {
        self.private_scope.as_ref().map(|scope| &scope.pin.identity)
    }

    fn private(&self) -> Result<&PrivateScope, AuthError> {
        self.private_scope
            .as_deref()
            .ok_or_else(|| self.owner_state_error())
    }

    pub(crate) fn cloud_http(&self) -> Result<&HttpClient, ApiError> {
        if self.private_scope.is_some() {
            return Err(ApiError::InvalidClientIdentity {
                what: "this operation requires MemryNote Cloud".into(),
            });
        }
        Ok(&self.http)
    }

    fn owner_state_error(&self) -> AuthError {
        AuthError::InvalidState {
            action: "continue private owner setup".into(),
            state: super::state_name(&self.state_now()),
        }
    }

    pub(super) fn private_enrollment_guard(
        &self,
    ) -> Result<Option<tokio::sync::MutexGuard<'_, ()>>, AuthError> {
        self.private_scope
            .as_ref()
            .map(|scope| {
                scope
                    .enrollment
                    .try_lock()
                    .map_err(|_| self.owner_state_error())
            })
            .transpose()
    }

    pub(crate) fn private_link_grant(
        &self,
    ) -> Result<(String, String), crate::protocol::linking::LinkingError> {
        use crate::protocol::linking::LinkingError;
        let invalid = || LinkingError::InvalidQrPayload {
            what: "sign in on the joining device first".into(),
        };
        let owner = self.enrollment().map_err(|_| invalid())?;
        if self.state_now() != AuthState::SetupPending
            || owner.encryption_key_state != EncryptionKeyState::Configured
        {
            return Err(invalid());
        }
        let token = self
            .tokens
            .setup_token()
            .map_err(|error| match error {
                AuthError::SecureStore { source } => LinkingError::from(source),
                _ => invalid(),
            })?
            .ok_or_else(invalid)?;
        let claims = TokenClaims::parse(&token).map_err(|_| invalid())?;
        if claims.sub != owner.user_id || claims.is_expired(now_unix_s()) {
            return Err(invalid());
        }
        Ok((owner.user_id, token))
    }

    fn enrollment(&self) -> Result<Enrollment, AuthError> {
        self.pending
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .owner
            .clone()
            .ok_or(AuthError::NoSetupToken)
    }

    fn verify_stored(&self, material: &KeyMaterial) -> Result<bool, AuthError> {
        let key = self
            .store
            .get(SecureStoreKey::MasterKey)?
            .map(Zeroizing::new);
        let valid = key.is_some_and(|key| matches(&key, &material.key_verifier));
        *self
            .private()?
            .verified
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = valid.then(|| material.key_verifier.clone());
        Ok(valid)
    }

    fn adopt_private_key(&self, key: &[u8], material: &KeyMaterial) -> Result<(), OwnerError> {
        if !matches(key, &material.key_verifier) {
            return Err(OwnerError::WrongPhrase);
        }
        self.store.set(SecureStoreKey::MasterKey, key.to_vec())?;
        *self
            .private()?
            .verified
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = Some(material.key_verifier.clone());
        Ok(())
    }

    pub(super) async fn check_private_registration(&self, subject: &str) -> Result<(), AuthError> {
        let owner = self.enrollment()?;
        if subject != owner.user_id {
            return Err(AuthError::NoSetupToken);
        }
        if owner.encryption_key_state == EncryptionKeyState::Configured
            && !self.verify_stored(&self.recovery_info().await?)?
        {
            return Err(ApiError::NoMasterKey.into());
        }
        Ok(())
    }

    pub(super) async fn private_register(
        &self,
        token: String,
        body: &crate::protocol::auth::DeviceRegisterRequest,
    ) -> Result<crate::protocol::auth::DeviceRegisterResponse, ApiError> {
        self.http
            .send_json(
                ApiRequest::post("/auth/devices")
                    .auth(Auth::Bearer(token))
                    .json(body)
                    .retry(RetryPolicy::never()),
            )
            .await
    }

    pub(super) async fn private_renew(
        &self,
        body: &crate::protocol::auth::RenewSetupTokenRequest,
    ) -> Result<crate::protocol::auth::RenewSetupTokenResponse, AuthError> {
        let response: crate::protocol::auth::RenewSetupTokenResponse = self
            .http
            .send_json(
                ApiRequest::post("/auth/setup-token/renew")
                    .json(body)
                    .retry(RetryPolicy::never()),
            )
            .await?;
        check_setup(&response.setup_token, &self.enrollment()?.user_id)?;
        Ok(response)
    }
}

impl AuthSession {
    /// The account's `{ kdfSalt, keyVerifier }`, read with the setup token this
    /// session holds. No setup token is [`AuthError::NoSetupToken`] with no
    /// request; a spent or expired one is the server's `401`, unchanged, which
    /// the caller answers with [`Self::renew_setup_token`].
    ///
    /// From `SetupPending` that `401` also takes the `SetupExpired` edge, as
    /// `register_device` does: the token can age out while the user looks for
    /// the phrase, and renewal is only drawn out of `SetupExpired`.
    pub async fn recovery_info(&self) -> Result<KeyMaterial, AuthError> {
        let Some(setup_token) = self.tokens.setup_token()? else {
            return Err(AuthError::NoSetupToken);
        };
        match account::recovery_info(&self.http, &setup_token).await {
            Err(error @ ApiError::Unauthorized { .. })
                if self.state_now() == AuthState::SetupPending =>
            {
                self.apply(AuthEvent::SetupTokenExpired, "expire a setup token")?;
                Err(error.into())
            }
            answer => Ok(answer?),
        }
    }

    /// Electron's `ensureLiveSetupToken` (`sync/setup-token.ts:109-113`): a
    /// setup token whose own `exp` has passed takes the `SetupExpired` edge and
    /// is renewed before anything spends it, so the first call after a long
    /// hunt for the phrase is not a `401`. From `SetupExpired` it renews; from
    /// any other state it reports the state and sends nothing. Rust-only.
    pub async fn live_setup_token(&self) -> Result<AuthState, AuthError> {
        if self.state_now() == AuthState::SetupPending
            && let Some(token) = self.tokens.setup_token()?
            && TokenClaims::parse(&token)?.is_expired(now_unix_s())
        {
            self.apply(AuthEvent::SetupTokenExpired, "expire a setup token")?;
        }
        if self.state_now() == AuthState::SetupExpired {
            return self.renew_setup_token().await;
        }
        Ok(self.state_now())
    }
}
