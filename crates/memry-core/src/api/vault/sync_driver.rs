//! The desktop sync driver and the server vault binding on [`Vault`] (#3534).
//! Desktop and mobile check the same folder before opening a sync handle.

use std::sync::Arc;

use zeroize::Zeroizing;

use crate::api::auth::{AuthSession, AuthState, LocalDevice, ensure_device_identity};
use crate::api::errors::{AuthError, StorageError, SyncError};
use crate::api::sync::VaultSync;
use crate::api::vault::Vault;
use crate::protocol::auth::TokenClaims;
use crate::protocol::types::Declaration;
use crate::seams::reachability::Reachability;
use crate::seams::secure_store::SecureStore;
use crate::sync::driver::{ApplyObserver, DriverConfig, DriverParts, SyncDriver};
use crate::sync::engine::PassSeed;
use crate::sync::{account_binding, server_vault};

#[uniffi::export(async_runtime = "tokio")]
impl Vault {
    /// Only creation can establish local provenance. Opening or upgrading an existing folder never does.
    #[uniffi::constructor]
    pub fn create_local(
        vault_id: String,
        directory: String,
        device_id: String,
    ) -> Result<Self, StorageError> {
        std::fs::create_dir(&directory).map_err(|error| StorageError::Failed {
            what: format!("Cannot create a new local vault: {error}"),
        })?;
        let vault = Self::open(vault_id.clone(), directory)?;
        account_binding::created(&vault.db, vault_id, device_id)?;
        Ok(vault)
    }

    /// Create a fresh offline folder with the same author as the ordinary writers.
    #[uniffi::constructor]
    pub fn create_local_with_store(
        vault_id: String,
        directory: String,
        store: Arc<dyn SecureStore>,
    ) -> Result<Self, SyncError> {
        ensure_device_identity(store.clone())?;
        let author = LocalDevice::from_store(store.as_ref())?;
        Ok(Self::create_local(
            vault_id,
            directory,
            author.device_id().to_owned(),
        )?)
    }

    /// Register this local vault as its own Cloud vault. Retry interruptions with
    /// the same account and ID. Only a definitive vault limit permits a merge.
    pub async fn register_cloud_vault(
        &self,
        session: Arc<AuthSession>,
        name: String,
    ) -> Result<(), SyncError> {
        let _gate = crate::api::sync::pass_gate(&self.directory)
            .lock_owned()
            .await;
        account_binding::cloud::register(&self.db, &session, &self.id, name).await
    }

    /// Commit a final Cloud target before moving for merge or starting desktop sync.
    /// For mobile registration use registerCloudVault instead.
    pub fn confirm_cloud_adoption(
        &self,
        session: Arc<AuthSession>,
        server_vault_id: String,
    ) -> Result<(), SyncError> {
        account_binding::choose_cloud_mode(&self.db, &session, &self.id, Some(&server_vault_id))
    }

    pub fn sync_eligibility(
        &self,
        session: Arc<AuthSession>,
    ) -> Result<account_binding::VaultEligibility, SyncError> {
        let bound = self.server_vault_id()?;
        let id = bound.as_deref().unwrap_or(&self.id);
        let target = account_binding::Target::for_adoption(&self.db, &session, id)?;
        let decision = self.folder_eligibility(&target, id)?;
        // Backfill the protected local proof after an upgrade, interrupted attach or repin.
        if bound.is_some()
            && let account_binding::Target::Private(binding) = target
            && matches!(
                decision,
                account_binding::VaultEligibility::Current
                    | account_binding::VaultEligibility::ReconciliationRequired
                    | account_binding::VaultEligibility::NeedsConsent
            )
        {
            session.remember_local_scope(id, &binding.scope)?;
        }
        Ok(decision)
    }

    /// The existing mobile Cloud adoption and merge flows must not move, forget or register
    /// a private folder, even when its outbox is empty.
    pub fn cloud_adoption_is_empty(&self, session: Arc<AuthSession>) -> Result<bool, SyncError> {
        use account_binding::VaultEligibility;
        match self.sync_eligibility(session.clone())? {
            VaultEligibility::LegacyCloud => {
                Ok(self.db.read_blocking(account_binding::no_pending_work)?)
            }
            VaultEligibility::Uncertain
                if account_binding::cloud::pending(&self.db, &session, &self.id)? =>
            {
                Ok(false)
            }
            _ => Err(account_binding::refused("This folder cannot join the Cloud account.").into()),
        }
    }

    /// After re-enrollment and unlock, restart a restored generation from the beginning.
    pub async fn reconcile_restored_server(
        &self,
        session: Arc<AuthSession>,
    ) -> Result<(), SyncError> {
        #[cfg(feature = "markdown")]
        let sync = self.sync_with_declaration(session, Declaration::desktop());
        #[cfg(not(feature = "markdown"))]
        let sync = self.sync(session);
        sync.reconcile_restored_server().await
    }

    /// Call only on an affirmative choice. Retrying a failed registration cannot change the target.
    pub async fn confirm_private_sync(
        &self,
        session: Arc<AuthSession>,
        name: String,
    ) -> Result<(), SyncError> {
        let _gate = crate::api::sync::pass_gate(&self.directory)
            .lock_owned()
            .await;
        let id = self.server_vault_id()?.unwrap_or_else(|| self.id.clone());
        account_binding::attach(&self.db, &session, &id)?;
        let key = Zeroizing::new(session.master_key()?.ok_or(SyncError::Locked)?);
        crate::protocol::billing::register_vault(&session.http(), &key, &id, &name).await?;
        account_binding::registered(&self.db, &session, &id)?;
        Ok(())
    }
}

impl AuthSession {
    /// The verified QR choice provisions its folder before device registration.
    #[doc(hidden)]
    pub fn linking_account_id(&self) -> Result<String, AuthError> {
        if self.state() == AuthState::SetupPending {
            let setup = self.tokens.setup_token()?.ok_or(AuthError::NoSetupToken)?;
            Ok(TokenClaims::parse(&setup)?.sub)
        } else {
            self.account_user_id().ok_or(AuthError::NoSetupToken)
        }
    }
}

impl Vault {
    pub(crate) fn folder_eligibility(
        &self,
        target: &account_binding::Target,
        id: &str,
    ) -> Result<account_binding::VaultEligibility, StorageError> {
        self.db
            .call_blocking(|conn| account_binding::decide(conn, target, id, &self.db))
    }

    /// Desktop only. Install through the existing verifier, never rebind it.
    pub fn install_private_at_rest_key(
        &self,
        session: &AuthSession,
    ) -> Result<crate::domain::agent_records::Sealed, SyncError> {
        if session.private_server().is_none() {
            return Err(account_binding::refused("Select a private server first.").into());
        }
        account_binding::authorized_vault(&self.db, session)?;
        let master = Zeroizing::new(session.master_key()?.ok_or(SyncError::Locked)?);
        let derived = crate::crypto::keys::derive_vault_key(&master)?;
        let key = derived.as_slice().try_into().map_err(|_| {
            crate::api::errors::CryptoError::InvalidLength {
                what: "vault key".into(),
                expected: 32,
                actual: derived.len() as u64,
            }
        })?;
        Ok(self.set_at_rest_key(Some(Zeroizing::new(key)))?)
    }

    /// Binds this vault to the server's vault `id` (decision K1 of #3534): the
    /// one op the sign-in binding calls, and the id every later request and
    /// socket of a driver carries. Rebinding the same id is a no-op; another
    /// id is refused ([`server_vault::bind`]).
    #[doc(hidden)]
    pub fn bind_server_vault(&self, id: &str) -> Result<(), StorageError> {
        let id = id.to_owned();
        self.db
            .call_blocking(move |conn| account_binding::bind_cloud_id(conn, &id))
    }

    /// Desktop's explicit Local choice survives restart. Cancellation never calls this.
    pub fn confirm_local_only(&self, session: Arc<AuthSession>) -> Result<(), SyncError> {
        account_binding::choose_cloud_mode(&self.db, &session, &self.id, None)
    }

    /// Desktop's Cloud adoption writes the verified account and the server ID together.
    #[doc(hidden)]
    pub fn bind_cloud_vault(&self, id: &str, user: &str) -> Result<(), StorageError> {
        self.db
            .call_blocking(|conn| account_binding::bind_cloud(conn, id, user))
    }

    /// Makes the records this vault stated its local id in state the bound server id, once
    /// ([`server_vault::restamp`], #5535). The shell calls it whenever the vault is bound for
    /// sync, before the first push; `device_id` ticks each record's clock. Returns how many it
    /// restamped.
    #[doc(hidden)]
    pub fn restamp_record_vaults(&self, device_id: &str) -> Result<usize, StorageError> {
        let local = self.id.clone();
        let device_id = device_id.to_owned();
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |elapsed| {
                i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
            });
        self.db
            .call_blocking(move |conn| server_vault::restamp(conn, &local, &device_id, now_ms))
    }

    /// The bound server vault id, if any.
    #[doc(hidden)]
    pub fn server_vault_id(&self) -> Result<Option<String>, StorageError> {
        self.db.call_blocking(|conn| server_vault::bound(conn))
    }

    /// [`Vault::sync_with_declaration`] over the bound server vault id, which every request of it
    /// carries in `X-Memry-Vault-Id` as the driver's do (#7246): the local id differs on a device
    /// that joined an existing vault. Refused while no server vault is bound, as
    /// [`SyncDriver::open`] refuses.
    #[doc(hidden)]
    pub fn bound_sync(
        &self,
        session: Arc<AuthSession>,
        declaration: Declaration,
    ) -> Result<Arc<VaultSync>, SyncError> {
        let server_vault = account_binding::authorized_vault(&self.db, &session)?;
        Ok(Arc::new(VaultSync::over(
            server_vault,
            self.db.clone(),
            session,
            self.directory.clone(),
            declaration,
            self.at_rest_key.clone(),
        )))
    }

    /// The account binding as stored (`sync.account-binding.v1`, Electron's JSON), if any.
    #[doc(hidden)]
    pub fn account_binding(&self) -> Result<Option<String>, StorageError> {
        self.db.read_blocking(account_binding::read)
    }

    /// Stores the account binding JSON the shell decided on.
    #[doc(hidden)]
    pub fn set_account_binding(&self, json: &str) -> Result<(), StorageError> {
        let json = json.to_owned();
        self.db
            .call_blocking(move |conn| account_binding::write(conn, &json))
    }

    /// Local records require a sync decision ([`account_binding::has_local_rows`]).
    #[doc(hidden)]
    pub fn has_local_rows(&self) -> Result<bool, StorageError> {
        self.db.read_blocking(account_binding::has_local_rows)
    }

    /// A synced record carries a tick from a device not in `own`.
    #[doc(hidden)]
    pub fn has_foreign_history(&self, own: Vec<String>) -> Result<bool, StorageError> {
        self.db
            .read_blocking(move |conn| account_binding::has_foreign_history(conn, &own))
    }

    /// Ends the signed-out session's sync state ([`account_binding::clear_session_state`]).
    #[doc(hidden)]
    pub fn clear_sync_session_state(&self) -> Result<(), StorageError> {
        self.db
            .call_blocking(|conn| account_binding::clear_session_state(conn))
    }

    /// A [`SyncDriver`] over this vault and `session`. `seeds` run after the
    /// driver's own tag and lock seeds; `observers` hear every page it applies,
    /// the re-pull its open runs included. Its passes share the vault's one pass
    /// gate with every other driver and [`crate::api::sync::VaultSync`] of it.
    /// Refused while no server vault is bound.
    #[doc(hidden)]
    pub async fn sync_driver(
        &self,
        session: Arc<AuthSession>,
        reachability: Arc<dyn Reachability>,
        config: DriverConfig,
        seeds: Vec<Arc<dyn PassSeed>>,
        observers: Vec<Arc<dyn ApplyObserver>>,
    ) -> Result<SyncDriver, SyncError> {
        SyncDriver::open(DriverParts {
            db: self.db.clone(),
            at_rest: self.at_rest_key.clone(),
            session,
            reachability,
            config,
            seeds,
            pass_gate: crate::api::sync::pass_gate(&self.directory),
            observers,
            // Beside `data.db`, as `VaultSync::first_sync` holds it.
            spill_dir: Some(std::path::Path::new(&self.directory).join("pack-spill")),
        })
        .await
    }
}
