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
mod keys_billing;
mod linking;
mod linking_issuer;
mod linking_refusal;
mod oauth;
pub mod otp_clipboard;
mod recovery;
mod repair;
mod restored_identity;
pub mod session_events;
mod sign_in;
mod storage;
pub mod sync_attach;
mod teardown;
mod telemetry_bearer;
pub mod vault_directory;
pub mod vault_sync;

pub use devices::DeviceList;
pub use keys::{
    AccountKeyCheck, DeviceKeyCheck, OnVaultRecoveryNeeded, VaultKeyErrorKind, VaultRecoveryReason,
    classify_vault_key_error, is_keychain_unreadable_error, record_imported_signing_key,
    vault_recovery_reason,
};
pub(crate) use keys_billing::LocalKeyVerification;
pub use linking::{LinkPoll, LinkScanned, LinkingQr, VaultChoice, dormant_vault_folder_name};
pub use memry_core::api::auth::CloudResetStatus;
pub use memry_core::protocol::auth::DeviceFormFactor;
pub use oauth::{FirstDevice, OAUTH_ATTEMPT_TTL, OAuthEvent, OAuthStarted};
pub use repair::KeyRepair;
pub use sign_in::{
    AccountInfo, EncryptionState, OnEncryptionKeyStateChanged, OtpVerified, RefreshOutcome,
};
pub use storage::{StorageBreakdown, StorageCategories};
pub use teardown::SignedOut;

use std::sync::{Arc, Mutex};

use memry_core::api::auth::{AuthSession, AuthState, DeviceDescriptor};
use memry_core::api::errors::{ApiError, AuthError, SecureStoreError};
use memry_core::protocol::linking::LinkingError;
use memry_core::seams::secure_store::SecureStore;
use memry_core::seams::transport::Transport;
use serde_json::{Map, Value};
use zeroize::Zeroizing;

use crate::billing::entitlement::EntitlementCache;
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
    #[error(
        "Your key is saved, but cloud deletion may still be scheduled. Reconnect and retry cancellation before the deadline."
    )]
    ResetCancellationUnconfirmed,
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
            Self::ResetCancellationUnconfirmed => {
                (FailureKind::Api, "reset_cancellation_unconfirmed")
            }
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
    key_op: tokio::sync::Mutex<Option<recovery::DeferredRecovery>>,
    /// The Google sign-in waiting for its browser (`oauthSessions`, `ipc/auth-oauth-state.ts`).
    oauth: Mutex<Option<oauth::OAuthAttempt>>,
    otp_cancelled: tokio::sync::Notify,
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
    /// Shared observer notified whenever `AccountService` updates `EncryptionKeyState`.
    on_key_state_changed: sign_in::KeyStateListener,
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
        at_rest_keys.set_account_key_expected({
            let config = Arc::clone(&config);
            Arc::new(move || {
                let cache = EntitlementCache::new(Arc::clone(&config));
                sign_in::account_expects_master_key_with_cache(&config, &cache)
            })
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
            key_op: tokio::sync::Mutex::new(None),
            oauth: Mutex::new(None),
            otp_cancelled: tokio::sync::Notify::new(),
            oauth_start: tokio::sync::Mutex::new(()),
            oauth_cancels: std::sync::atomic::AtomicU64::new(0),
            directory: tokio::sync::Mutex::new(None),
            at_rest_keys,
            epoch: AccountEpoch::default(),
            downloads: Mutex::new(()),
            recovery: keys::RecoveryListener::default(),
            on_key_state_changed: sign_in::KeyStateListener::default(),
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

    pub fn cancel_otp(&self) -> Result<(), AccountError> {
        self.session.abandon_email_sign_in()?;
        self.otp_cancelled.notify_waiters();
        Ok(())
    }

    pub async fn resend_otp(&self) -> Result<Option<u64>, AccountError> {
        Ok(self.session.resend_email_code_answer().await?)
    }

    /// `POST /auth/otp/verify`, then routes free accounts, paid accounts awaiting encryption setup,
    /// and configured accounts (known-device or recovery input). `sync.email` is the address the
    /// code was sent to, which the session holds (`auth-device-handlers.ts:325`).
    pub async fn verify_otp(&self, code: String) -> Result<OtpVerified, AccountError> {
        let cancelled = self.otp_cancelled.notified();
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
        // Drop a pending recovery lookup before it can register with a retry's setup token.
        let outcome = tokio::select! {
            biased;
            () = cancelled => return Err(AuthError::NoSetupToken.into()),
            result = self.finish_sign_in(sign_in::SignInAnswer {
                needs_setup: answer.needs_setup.unwrap_or(false),
                known_device: answer.known_device == Some(true),
                is_paid: answer.is_paid,
                encryption_key_state: answer.encryption_key_state,
            }) => result?,
        };
        Ok(OtpVerified {
            is_new_user: answer.is_new_user.unwrap_or(false),
            needs_setup: outcome.needs_setup,
            needs_recovery_input: outcome.needs_recovery_input,
            device_id: outcome.device_id,
            is_paid: outcome.is_paid,
            encryption_state: outcome.encryption_state,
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
                    // The state is also SessionExpired during a retryable RefreshBlocked window.
                    session_ended: matches!(error, AuthError::SessionExpired),
                }
            }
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

    /// Whether the session holds a signed-in account, read without a keychain probe.
    pub fn is_signed_in(&self) -> bool {
        matches!(
            self.session.state(),
            AuthState::Registered | AuthState::Refreshing | AuthState::SessionExpired
        )
    }

    pub fn sync_facts(&self) -> (bool, bool) {
        let (_, _, confirmed) = self.sync_fields();
        (self.is_signed_in(), confirmed != Some(false))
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
