//! The signed-in account on this install: email sign-in, first-device setup, the recovery phrase
//! and the known-device path, over the one `AuthSession` the app builds (Step 19, #3536).
//!
//! The session owns the auth machine, the tokens and the device key; this service owns what
//! Electron kept beside them: the `sync` section of `memry-config.json` (`email`, `deviceId`,
//! `accountKeyVerifier`, `recoveryPhraseConfirmed`, Electron's names and types, which Step 37
//! imports), the master key write, and the phrase shown once after setup. Sync is not started
//! here: the master key lands in the keychain and the sync supervisor picks it up (A4).

mod adopt;
pub mod binding;
pub mod device;
mod devices;
#[cfg(feature = "e2e")]
pub mod e2e_bootstrap;
pub mod feedback;
mod keys;
mod linking;
mod linking_issuer;
mod linking_refusal;
mod oauth;
pub mod otp_clipboard;
mod recovery;
mod repair;
mod restored_identity;
pub mod session_events;
mod storage;
pub mod sync_attach;
mod teardown;
pub mod vault_directory;
pub mod vault_sync;

pub use devices::DeviceList;
pub use keys::{
    AccountKeyCheck, DeviceKeyCheck, OnVaultRecoveryNeeded, VaultKeyErrorKind, VaultRecoveryReason,
    classify_vault_key_error, is_keychain_unreadable_error, record_imported_signing_key,
    vault_recovery_reason,
};
pub use linking::{LinkPoll, LinkScanned, LinkingQr, VaultChoice, dormant_vault_folder_name};
pub use memry_core::protocol::auth::DeviceFormFactor;
pub use oauth::{FirstDevice, OAUTH_ATTEMPT_TTL, OAuthEvent, OAuthStarted};
pub use repair::KeyRepair;
pub use storage::{StorageBreakdown, StorageCategories};
pub use teardown::SignedOut;

use std::sync::{Arc, Mutex};

use memry_core::api::auth::{AuthSession, AuthState, DeviceDescriptor};
use memry_core::api::errors::{ApiError, AuthError, SecureStoreError};
use memry_core::protocol::linking::LinkingError;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::Transport;
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use crate::error::{CoreError, FailureKind};
use crate::registry::config::{AppConfig, ConfigError};
use crate::session::at_rest_key::AtRestKeys;

/// Why an account call failed. Messages never carry a phrase, a key or a token.
#[derive(Debug, thiserror::Error)]
pub enum AccountError {
    #[error(transparent)]
    Auth(#[from] AuthError),
    #[error(transparent)]
    Api(#[from] ApiError),
    #[error(transparent)]
    Config(#[from] ConfigError),
    /// The keychain could not be read. Never a reason to mint or to ask for the phrase.
    #[error("the keychain is unavailable")]
    KeychainUnavailable,
    /// The setup token ran out and could not be renewed (Electron #1202).
    #[error("the sign-in timed out before setup finished")]
    SetupSessionExpired,
    #[error("the recovery phrase is not a valid phrase")]
    InvalidPhrase,
    #[error("the recovery phrase does not match this account")]
    PhraseMismatch,
    /// Another device published the account's key material first: the phrase this device made
    /// is not the account's, so it is dropped before the user writes it down.
    #[error("another device set up this account first")]
    SetupConflict,
    #[error("key derivation failed")]
    Derive,
    #[error(transparent)]
    Linking(#[from] LinkingError),
    #[error("No pending linking session found")]
    NoPendingLink,
    #[error("Session has not been scanned yet")]
    LinkNotScanned,
    #[error("Linking session has expired")]
    LinkSessionExpired,
    /// The approver sent a key that is not this account's (its verifier does not match).
    #[error("the linked key does not belong to this account")]
    LinkedKeyMismatch,
    #[error("{0}")]
    VaultChoice(String),
    #[error("this device cannot remove itself")]
    CannotRemoveCurrentDevice,
    /// The server's answer to the sign-in request named no `https` provider URL with a `state`.
    #[error("the server gave no usable sign-in link")]
    OAuthInvalidResponse,
    /// The browser attempt ended (declined, expired, or already used).
    #[error("the sign-in attempt expired")]
    OAuthExpired,
    #[error("the sign-in loopback could not start")]
    OAuthLoopback,
    /// `deleteAccountVault` refuses the open vault (`vault-directory.ts:250-252`).
    #[error("Cannot delete the active vault. Switch to another vault first.")]
    DeleteOpenVault,
    #[error("Sign in to delete a vault from your account.")]
    DeleteSignedOut,
    #[error("the vault list could not be saved: {0}")]
    VaultList(String),
    /// A vault id that cannot name a folder (`account_admin::segment`).
    #[error("The account vault's id is not valid")]
    InvalidVaultId,
    #[error("Could not create the vault folder: {0}")]
    VaultDownload(String),
}

impl From<SecureStoreError> for AccountError {
    fn from(error: SecureStoreError) -> Self {
        match error {
            SecureStoreError::Locked => Self::KeychainUnavailable,
            other => Self::Auth(other.into()),
        }
    }
}

impl CoreError for AccountError {
    fn kind_and_code(&self) -> (FailureKind, &'static str) {
        match self {
            Self::Auth(AuthError::SecureStore {
                source: SecureStoreError::Locked,
            })
            | Self::KeychainUnavailable => (FailureKind::Locked, "keychain_unavailable"),
            Self::Auth(error) => error.kind_and_code(),
            Self::Api(error) => error.kind_and_code(),
            Self::Config(_) => (FailureKind::Storage, "config_unwritable"),
            Self::SetupSessionExpired => (FailureKind::Auth, "setup_session_expired"),
            Self::InvalidPhrase => (FailureKind::Invalid, "invalid_recovery_phrase"),
            Self::PhraseMismatch => (FailureKind::Auth, "recovery_phrase_mismatch"),
            Self::SetupConflict => (FailureKind::Auth, "account_setup_conflict"),
            Self::Derive => (FailureKind::Crypto, "key_derivation_failed"),
            Self::Linking(LinkingError::Api { source }) => {
                linking_refusal::code(source).unwrap_or_else(|| source.kind_and_code())
            }
            Self::Linking(LinkingError::SecureStore { source }) => source.kind_and_code(),
            Self::Linking(LinkingError::SessionExpired) | Self::LinkSessionExpired => {
                (FailureKind::Auth, "linking_session_expired")
            }
            Self::Linking(LinkingError::InvalidQrPayload { .. }) => {
                (FailureKind::Invalid, "linking_invalid_qr")
            }
            Self::Linking(_) => (FailureKind::Crypto, "linking_failed"),
            Self::NoPendingLink => (FailureKind::NotFound, "linking_no_session"),
            Self::LinkNotScanned => (FailureKind::Invalid, "linking_not_scanned"),
            Self::LinkedKeyMismatch => (FailureKind::Crypto, "linking_key_mismatch"),
            Self::VaultChoice(_) => (FailureKind::Storage, "linking_vault_choice_failed"),
            Self::CannotRemoveCurrentDevice => {
                (FailureKind::Invalid, "cannot_remove_current_device")
            }
            Self::OAuthInvalidResponse => (FailureKind::Api, "oauth_invalid_response"),
            Self::OAuthExpired => (FailureKind::Auth, "oauth_expired"),
            Self::OAuthLoopback => (FailureKind::Internal, "oauth_loopback_unavailable"),
            Self::DeleteOpenVault => (FailureKind::Invalid, "vault_is_open"),
            Self::DeleteSignedOut => (FailureKind::Auth, "signed_out"),
            Self::VaultList(_) => (FailureKind::Storage, "vault_list_unwritable"),
            Self::InvalidVaultId => (FailureKind::Invalid, "invalid_vault_id"),
            Self::VaultDownload(_) => (FailureKind::Storage, "vault_download_failed"),
        }
    }
}

/// What a verified email code leads to (Electron `ipc/auth-device-handlers.ts:333-339`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OtpVerified {
    pub is_new_user: bool,
    pub needs_setup: bool,
    pub needs_recovery_input: bool,
    /// Set when the device signed back in as a known device, without the phrase.
    pub device_id: Option<String>,
}

/// The account as the renderer shows it at launch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AccountInfo {
    pub signed_in: bool,
    pub email: Option<String>,
    pub device_id: Option<String>,
    pub needs_recovery_confirmation: bool,
}

/// A refresh the renderer asked for: `session_ended` only when the server refused the session,
/// never for an offline or waiting refresh (main `9e045ee615`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RefreshOutcome {
    pub success: bool,
    pub session_ended: bool,
}

pub struct AccountService {
    session: Arc<AuthSession>,
    transport: Arc<dyn Transport>,
    base_url: String,
    device: DeviceDescriptor,
    linking: linking::Linking,
    store: Arc<dyn SecureStore>,
    config: Arc<AppConfig>,
    /// Electron's `pendingRecoveryPhrase` (`auth-device-handlers.ts:140`): held in memory only,
    /// until the user confirms it.
    phrase: Mutex<Option<Zeroizing<String>>>,
    /// One key-changing operation at a time: two setups would each mint a master key.
    key_op: tokio::sync::Mutex<()>,
    /// The Google sign-in waiting for its browser (`oauthSessions`, `ipc/auth-oauth-state.ts`).
    oauth: Mutex<Option<oauth::OAuthAttempt>>,
    /// One Google start or Cancel at a time: a start ends the attempt before it.
    oauth_start: tokio::sync::Mutex<()>,
    /// Cancels asked for, counted before each waits for `oauth_start`.
    oauth_cancels: std::sync::atomic::AtomicU64,
    /// One vault directory refresh at a time, and when the last one read the account's list
    /// (`lastRefreshAt`, `sync/vault-directory.ts:54`).
    directory: tokio::sync::Mutex<Option<tokio::time::Instant>>,
    /// The open vault's at-rest key, over the same keychain; sign-out clears it.
    at_rest_keys: Arc<AtRestKeys>,
    /// Which signed-in account a write that waits on the network started under.
    epoch: AccountEpoch,
    /// One vault download at a time, from the registry lookup to the registered folder: two
    /// downloads of one vault would both miss the registry and make two folders bound to it.
    downloads: Mutex<()>,
    /// Who hears that the user must recover the account's key (`sync:vault-recovery-needed`).
    recovery: keys::RecoveryListener,
    /// The last restore probe could not read the keychain (Linux with no Secret Service, a
    /// locked keyring): the session it may hold is unknown, not absent.
    restore_unreadable: std::sync::atomic::AtomicBool,
}

/// The signed-in account's term on this install, ended by each sign-out (#4783). A write that
/// started under one account and waited on the network across a sign-out (the vault list cache,
/// a binding) lands nowhere, so the next account never sees the last one's data. The keychain
/// cannot tell: a refused sign-out leaves the last account's tokens behind.
#[derive(Clone, Default)]
struct AccountEpoch(Arc<Mutex<Term>>);

#[derive(Default)]
struct Term {
    id: u64,
    /// Sign-outs running. The session reads `Registered` until `/auth/logout` returns (offline:
    /// until the transport times out), so no new term starts before the teardown is done.
    sign_outs: u32,
}

impl AccountEpoch {
    fn current(&self) -> u64 {
        crate::session::lock(&self.0).id
    }

    /// The term a new write starts under; `None` while a sign-out runs.
    fn open(&self) -> Option<u64> {
        let term = crate::session::lock(&self.0);
        (term.sign_outs == 0).then_some(term.id)
    }

    /// Sign-out: waits for a write in progress, so it lands before the teardown clears, ends the
    /// term, and refuses new terms until the returned guard drops.
    fn end(&self) -> SignOutTerm {
        let mut term = crate::session::lock(&self.0);
        term.id += 1;
        term.sign_outs += 1;
        SignOutTerm(self.clone())
    }

    /// Runs `write` while `epoch` is still current, `None` after a sign-out ended it.
    fn write_if<T>(&self, epoch: u64, write: impl FnOnce() -> T) -> Option<T> {
        let current = crate::session::lock(&self.0);
        (current.id == epoch).then(write)
    }
}

/// A running sign-out ([`AccountEpoch::end`]).
struct SignOutTerm(AccountEpoch);

impl Drop for SignOutTerm {
    fn drop(&mut self) {
        crate::session::lock(&self.0.0).sign_outs -= 1;
    }
}

/// The core's sign-out marker (#4767), beside `memry-config.json`. Electron writes no such file,
/// so a profile it left restores as before.
pub const SIGN_OUT_MARKER: &str = "memry-signed-out";

/// The registered sync device id (`getCurrentDeviceId`): `sync.deviceId` of `memry-config.json`,
/// the server's id, which registration caches there. `None` before this install registers.
pub fn registered_device_id(config: &AppConfig) -> Option<String> {
    config.read(|config| {
        let sync = config.get("sync")?;
        sync.get("deviceId")?.as_str().map(str::to_owned)
    })
}

impl AccountService {
    /// Builds the app's one session over the keychain and the transport, and restores a session
    /// the keychain still holds.
    pub fn new(
        transport: Arc<dyn Transport>,
        store: Arc<dyn SecureStore>,
        base_url: String,
        device: DeviceDescriptor,
        config: Arc<AppConfig>,
    ) -> Result<Self, ApiError> {
        let session = Arc::new(AuthSession::new(
            transport.clone(),
            store.clone(),
            base_url.clone(),
            "desktop".to_owned(),
            device.clone(),
            Some(
                config
                    .path()
                    .with_file_name(SIGN_OUT_MARKER)
                    .to_string_lossy()
                    .into_owned(),
            ),
        )?);
        let at_rest_keys = AtRestKeys::with_integrity_mark(Arc::clone(&store), {
            let config = Arc::clone(&config);
            Arc::new(move || teardown::signed_out_by_integrity(&config))
        });
        let service = Self {
            linking: linking::Linking::new(session.device_approver()),
            session,
            transport,
            base_url,
            device,
            store,
            config,
            phrase: Mutex::new(None),
            key_op: tokio::sync::Mutex::new(()),
            oauth: Mutex::new(None),
            oauth_start: tokio::sync::Mutex::new(()),
            oauth_cancels: std::sync::atomic::AtomicU64::new(0),
            directory: tokio::sync::Mutex::new(None),
            at_rest_keys,
            epoch: AccountEpoch::default(),
            downloads: Mutex::new(()),
            recovery: keys::RecoveryListener::default(),
            restore_unreadable: std::sync::atomic::AtomicBool::new(false),
        };
        service.restore();
        Ok(service)
    }

    /// The session, for the account calls that need nothing else (devices, vaults, billing).
    pub fn session(&self) -> &AuthSession {
        &self.session
    }

    /// The session's at-rest key owner, shared by sync and the agent (#3545 D3).
    pub fn at_rest_keys(&self) -> Arc<AtRestKeys> {
        Arc::clone(&self.at_rest_keys)
    }

    /// The session shared, for the sync backend of each open vault.
    pub fn shared_session(&self) -> Arc<AuthSession> {
        Arc::clone(&self.session)
    }

    /// The signed-in account's term, for a write that waits on the network (billing's plan
    /// answers); `None` signed out or while a sign-out runs.
    pub fn term(&self) -> Option<u64> {
        self.signed_in_epoch()
    }

    /// Runs `write` while `term` is still the account's, `None` after any sign-out (the IPC one or
    /// a repair's) ended it.
    pub fn write_in_term<T>(&self, term: u64, write: impl FnOnce() -> T) -> Option<T> {
        self.epoch.write_if(term, write)
    }

    /// A launch probe, run again by each [`Self::info`]: a keychain that cannot be read leaves the
    /// session signed out until a probe reads it, and [`Self::info`] meanwhile reads a registered
    /// device as signed in (#7112).
    fn restore(&self) {
        let unreadable = match self.session.restore() {
            Ok(_) => false,
            Err(error) => {
                tracing::warn!(
                    scope = "Account",
                    "the session could not be restored: {error}"
                );
                matches!(error, AuthError::SecureStore { .. })
            }
        };
        self.restore_unreadable
            .store(unreadable, std::sync::atomic::Ordering::Release);
        // A marker that cannot be read refuses the restore; one a sign-in could not remove
        // refuses the next launch's.
        if let Some(fault) = self.session.take_sign_out_marker_fault() {
            tracing::warn!(scope = "Account", "{fault}");
        }
        self.restore_device_id();
    }

    /// The account's term when signed in, read before the state so a sign-out between the two
    /// ends it; `None` signed out or while a sign-out runs.
    fn signed_in_epoch(&self) -> Option<u64> {
        let epoch = self.epoch.open()?;
        matches!(
            self.session.state(),
            AuthState::Registered | AuthState::Refreshing | AuthState::SessionExpired
        )
        .then_some(epoch)
    }

    /// `POST /auth/otp/request`, then the code's lifetime in seconds. A sign-in in flight ends
    /// first ([`Self::end_pending_sign_in`]).
    pub async fn request_otp(&self, email: String) -> Result<Option<u64>, AccountError> {
        self.end_pending_sign_in().await?;
        Ok(self.session.request_email_code_answer(email).await?.1)
    }

    /// Before a new sign-in: a code pending for another address ends, a Google attempt ends with
    /// its loopback, and a setup that never registered a device (a failed or expired setup, a
    /// locked keychain) ends; only its setup token goes. A link in flight and a vault choice of
    /// the previous account end too: a choice picked after signing in to another account would
    /// provision and open a vault before its key is refused (VERIFY-4711 Low 1).
    async fn end_pending_sign_in(&self) -> Result<(), AccountError> {
        self.end_oauth_attempt()?;
        self.linking.forget_pending().await;
        match self.session.state() {
            AuthState::AwaitingOtp { .. } => {
                self.session.abandon_email_sign_in()?;
            }
            AuthState::SetupPending | AuthState::SetupExpired => {
                self.session.abandon_setup()?;
            }
            _ => {}
        }
        Ok(())
    }

    pub async fn resend_otp(&self) -> Result<Option<u64>, AccountError> {
        Ok(self.session.resend_email_code_answer().await?)
    }

    /// `POST /auth/otp/verify`, then the known-device path when the server still lists this
    /// device's key (`auth-device-handlers.ts:311-341`). `sync.email` is the address the code was
    /// sent to, which the session holds (`auth-device-handlers.ts:325`).
    pub async fn verify_otp(&self, code: String) -> Result<OtpVerified, AccountError> {
        // The session refuses the code outside `AwaitingOtp`, so `None` never reaches the write.
        let email = match self.session.state() {
            AuthState::AwaitingOtp { email } => Some(email),
            _ => None,
        };
        let (_, answer) = self.session.verify_email_code_answer(code).await?;
        if let Some(email) = email {
            self.write_sync(|sync| {
                sync.insert("email".into(), Value::from(email));
            })?;
        }
        let needs_setup = answer.needs_setup.unwrap_or(false);
        let device_id = if !needs_setup && answer.known_device == Some(true) {
            self.sign_in_known_device().await?
        } else {
            None
        };
        Ok(OtpVerified {
            is_new_user: answer.is_new_user.unwrap_or(false),
            needs_setup,
            needs_recovery_input: !needs_setup && device_id.is_none(),
            device_id,
        })
    }

    /// `AUTH_REFRESH_TOKEN` (`ipc/auth-oauth-handlers.ts:222-229`).
    pub async fn refresh(&self) -> RefreshOutcome {
        match self.session.refresh().await {
            Ok(_) => RefreshOutcome {
                success: true,
                session_ended: false,
            },
            Err(error) => {
                tracing::warn!(scope = "Account", "token refresh failed: {error}");
                RefreshOutcome {
                    success: false,
                    session_ended: self.session.state() == AuthState::SessionExpired,
                }
            }
        }
    }

    /// Signed in is a session **and** the account's master key: a device registered without one
    /// (a setup another device finished first) is still waiting for its phrase. A locked keychain
    /// is not an absent key, so it stays signed in; nor is it an absent session: a registered
    /// device (`sync.deviceId`, which every sign-out empties) whose restore could not read the
    /// keychain stays signed in, and sync holds on the keychain until it answers (#7112).
    pub fn info(&self) -> AccountInfo {
        self.restore();
        let (email, device_id, confirmed) = self.sync_fields();
        let session = match self.session.state() {
            AuthState::Registered | AuthState::Refreshing | AuthState::SessionExpired => true,
            AuthState::SignedOut => {
                device_id.is_some()
                    && self
                        .restore_unreadable
                        .load(std::sync::atomic::Ordering::Acquire)
            }
            _ => false,
        };
        let signed_in = session && !matches!(self.store.get(SecureStoreKey::MasterKey), Ok(None));
        AccountInfo {
            signed_in,
            email,
            device_id,
            needs_recovery_confirmation: signed_in && confirmed == Some(false),
        }
    }

    /// The registered sync device id (`getCurrentDeviceId`), from the config: no keychain read.
    pub fn device_id(&self) -> Option<String> {
        registered_device_id(&self.config)
    }

    /// This device's name for the Readwise claim (`readCurrentDeviceName`, `readwise/claim.ts:62`):
    /// Electron's current `sync_devices` row, written at registration with `os.hostname()`
    /// (`sync/device-registration.ts:217-228`, and `ensureDeviceRowForVault` at :360), the name
    /// this install registered with. `None` before it registers, as Electron has no row then.
    pub fn device_name(&self) -> Option<String> {
        self.device_id().map(|_| self.device.name.clone())
    }

    /// What the sync gate reads at each start attempt: signed in, and `sync.recoveryPhraseConfirmed`
    /// is not `false`. The master key is the backend's own read.
    pub fn sync_facts(&self) -> (bool, bool) {
        let signed_in = matches!(
            self.session.state(),
            AuthState::Registered | AuthState::Refreshing | AuthState::SessionExpired
        );
        let (_, _, confirmed) = self.sync_fields();
        (signed_in, confirmed != Some(false))
    }

    /// This device was revoked and nobody signed out or in since (`Revoked`); sync status
    /// answers `device_revoked` meanwhile.
    pub fn revoked(&self) -> bool {
        self.session.state() == AuthState::Revoked
    }

    /// The access token when the user is signed in, for feedback and the beta invite; `None`
    /// signed out or when it cannot be read (`ipc/feedback-handlers.ts:23-27`).
    pub async fn access_token_if_signed_in(&self) -> Option<String> {
        match self.session.valid_access_token().await {
            Ok(token) => token,
            Err(error) => {
                tracing::warn!(
                    scope = "Account",
                    "no access token for the request: {error}"
                );
                None
            }
        }
    }

    /// `sync.email`, `sync.deviceId` and `sync.recoveryPhraseConfirmed`.
    fn sync_fields(&self) -> (Option<String>, Option<String>, Option<bool>) {
        self.config.read(|config| {
            let sync = config.get("sync");
            let text = |key: &str| sync.and_then(|s| s.get(key)).and_then(Value::as_str);
            (
                text("email").map(str::to_owned),
                text("deviceId").map(str::to_owned),
                sync.and_then(|s| s.get("recoveryPhraseConfirmed"))
                    .and_then(Value::as_bool),
            )
        })
    }

    /// Writes into `memry-config.json` `sync`, keeping every key another build wrote.
    fn write_sync(&self, f: impl FnOnce(&mut Map<String, Value>)) -> Result<(), ConfigError> {
        self.config.update(|config| {
            let sync = config
                .entry("sync")
                .or_insert_with(|| Value::Object(Map::new()));
            if !sync.is_object() {
                *sync = Value::Object(Map::new());
            }
            if let Value::Object(map) = sync {
                f(map);
            }
            Ok::<_, ConfigError>(())
        })
    }
}
