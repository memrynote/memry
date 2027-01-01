//! The device signing key, minted before any account exists.
//!
//! A vault used without an account still writes field clocks, and every clock
//! names this device by the id derived from the signing key (chapter 01
//! §1.5). The key is therefore minted on the first local write, not at
//! sign-in, and sign-in reuses it: [`signing_secret_key_in`] is the one
//! mint-or-reuse rule both paths share, so the clocks written offline carry
//! the id of the key that later registers (chapter 02 §2.5).

use std::sync::Arc;

use zeroize::Zeroizing;

use super::AuthSession;
use super::private_store::PrivateScope;
use crate::api::errors::{AuthError, SyncError};
use crate::api::vault::Vault;
use crate::crypto::{keys, sodium};
use crate::protocol::account;
use crate::seams::secure_store::{SecureStore, SecureStoreKey};
use crate::sync::account_binding::{self, Target, VaultEligibility};

const ACCOUNT_SECRETS: [SecureStoreKey; 5] = [
    SecureStoreKey::AccessToken,
    SecureStoreKey::RefreshToken,
    SecureStoreKey::SetupToken,
    SecureStoreKey::MasterKey,
    SecureStoreKey::DeviceSigningKey,
];

impl AuthSession {
    /// Before a new sign-in leaves `SignedOut` (#4766): a sign-out whose keychain refused a
    /// delete may have left the last account's secrets. Each is deleted again, and a device key
    /// that still will not go is replaced, so the next account never registers with the last
    /// one's key and an unbound vault of the last account reads as foreign, not as its own. A
    /// key that can be neither deleted nor replaced refuses the sign-in. Entries that stay
    /// besides the device key are overwritten by the sign-in, and the marker stays until then.
    pub(super) fn forget_last_account(&self) -> Result<(), AuthError> {
        if !self.sign_out_marker.secrets_may_remain() {
            return Ok(());
        }
        if self.tokens.clear().is_ok() {
            self.sign_out_marker.store_cleared();
            return Ok(());
        }
        let mut kept = false;
        for key in ACCOUNT_SECRETS {
            if self.store.delete(key).is_ok() {
                continue;
            }
            if key != SecureStoreKey::DeviceSigningKey {
                kept = true;
                continue;
            }
            let (_public, secret) = sodium::sign_keypair()?;
            self.store.set(key, secret.to_vec())?;
        }
        if !kept {
            self.sign_out_marker.store_cleared();
        }
        Ok(())
    }

    /// The server's id for the device key this install holds, when the account still lists it
    /// unrevoked (`repairDeviceKeys`, `sync/device-registration.ts:411-428`); `None` when the
    /// keychain holds no device key or no live device has it. Never mints a key: a key minted here
    /// would be one the server never saw. Rust-only.
    pub async fn listed_device_id(&self) -> Result<Option<String>, AuthError> {
        let Some(secret) = self.store.get(SecureStoreKey::DeviceSigningKey)? else {
            return Ok(None);
        };
        let public = Self::signing_public_key(&Zeroizing::new(secret))?;
        Ok(account::active_device_with_key(&self.http(), &public).await?)
    }
}

/// The device's Ed25519 secret key, created on first use.
///
/// Random, never derived (data-model §B), so a device that loses it must
/// register anew. A `SecureStoreError::Locked` on the read is **not**
/// "absent": returning it unchanged is what stops a locked keychain from
/// silently minting a second identity.
pub(crate) fn signing_secret_key_in(store: &dyn SecureStore) -> Result<Vec<u8>, AuthError> {
    if let Some(existing) = store.get(SecureStoreKey::DeviceSigningKey)? {
        return Ok(existing);
    }
    let (_public, secret) = sodium::sign_keypair()?;
    store.set(SecureStoreKey::DeviceSigningKey, secret.to_vec())?;
    Ok(secret.to_vec())
}

/// Mints and persists this device's signing key when it has none, and keeps
/// the one it has otherwise.
///
/// Call before opening a vault's writers on a device that has never signed
/// in: the writers refuse to write without a device identity. Signing in
/// later commits this same key as `devicePublicKey`, so nothing written
/// before the account existed changes owner.
#[uniffi::export]
pub fn ensure_device_identity(store: std::sync::Arc<dyn SecureStore>) -> Result<(), AuthError> {
    signing_secret_key_in(store.as_ref()).map(|_| ())
}

/// The device a local write is authored by: the id derived from the public half of the signing
/// key (chapter 01 §1.5). Every local writer takes one, so a process that holds only the public
/// half (desktop's command line reads it from the app's `device-id.pub`) ticks the same clock
/// entry as the app. Rust-only.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LocalDevice {
    device_id: String,
}

impl LocalDevice {
    /// From the 32-byte Ed25519 public key.
    pub fn from_public_key(public: &[u8]) -> Result<Self, AuthError> {
        if public.len() != 32 {
            return Err(AuthError::MalformedToken {
                what: "device public key is not 32 bytes".to_string(),
            });
        }
        Ok(Self {
            device_id: keys::local_device_id_hex(public)?,
        })
    }

    /// From the store's signing key. Never mints: a device with no key has no identity to write
    /// under, and a locked store stays `Locked`.
    pub fn from_store(store: &dyn SecureStore) -> Result<Self, AuthError> {
        let secret = Zeroizing::new(
            store
                .get(SecureStoreKey::DeviceSigningKey)?
                .ok_or(AuthError::MalformedToken {
                    // Not a write failure and not an empty vault: this device has never
                    // registered, and registering is what mints the key.
                    what: "this device has no signing key, so it has no identity to write under"
                        .to_string(),
                })?,
        );
        Self::from_public_key(&AuthSession::signing_public_key(&secret)?)
    }

    pub fn device_id(&self) -> &str {
        &self.device_id
    }
}

/// A selection-scoped writer factory. The writers it opens keep their original database
/// and clock author. They never follow a switch to a different vault or account.
#[derive(uniffi::Object)]
pub struct PrivateLocalDevice {
    scope: Arc<PrivateScope>,
    device: LocalDevice,
}

impl PrivateLocalDevice {
    pub(super) fn open(scope: Arc<PrivateScope>) -> Result<Self, AuthError> {
        let device = LocalDevice::from_store(scope.as_ref())?;
        Ok(Self { scope, device })
    }

    fn current(&self) -> Result<&LocalDevice, AuthError> {
        if LocalDevice::from_store(self.scope.as_ref())? != self.device {
            return Err(AuthError::InvalidState {
                action: "open a local writer".into(),
                state: "the selected device changed".into(),
            });
        }
        Ok(&self.device)
    }

    /// Desktop uses the same local writer constructors as the command line.
    pub fn for_vault(&self, vault: &Vault) -> Result<&LocalDevice, SyncError> {
        let device = self.current()?;
        let id = vault.server_vault_id()?.unwrap_or_else(|| vault.id());
        let scope = self.scope.local_scope(device.device_id(), &id)?;
        match vault.folder_eligibility(&Target::Local(device.clone(), scope), &id)? {
            VaultEligibility::Current | VaultEligibility::NeedsConsent => Ok(device),
            _ => Err(account_binding::refused(
                "This folder does not belong to the selected device.",
            )
            .into()),
        }
    }

    #[cfg(feature = "markdown")]
    pub fn editor(&self, vault: &Vault) -> Result<Arc<crate::api::editor::Editor>, SyncError> {
        self.for_vault(vault)?;
        Ok(vault.editor(self.scope.clone())?)
    }
}

#[uniffi::export]
impl PrivateLocalDevice {
    /// Pass this clock author to Vault.createLocal. It is not a registered device ID.
    pub fn device_id(&self) -> Result<String, AuthError> {
        Ok(self.current()?.device_id().to_owned())
    }

    pub fn notes_writer(
        &self,
        vault: Arc<Vault>,
    ) -> Result<Arc<crate::api::notes_write::NotesWriter>, SyncError> {
        Ok(vault.notes_writer_for(self.for_vault(&vault)?))
    }

    pub fn tasks(&self, vault: Arc<Vault>) -> Result<Arc<crate::api::tasks::Tasks>, SyncError> {
        Ok(vault.tasks_for(self.for_vault(&vault)?))
    }

    pub fn settings(
        &self,
        vault: Arc<Vault>,
    ) -> Result<Arc<crate::api::settings::Settings>, SyncError> {
        Ok(vault.settings_for(self.for_vault(&vault)?))
    }

    pub fn journal(
        &self,
        vault: Arc<Vault>,
    ) -> Result<Arc<crate::api::journal::Journal>, SyncError> {
        Ok(vault.journal_for(self.for_vault(&vault)?))
    }

    pub fn calendar(
        &self,
        vault: Arc<Vault>,
    ) -> Result<Arc<crate::api::calendar::VaultCalendar>, SyncError> {
        Ok(vault.calendar_for(self.for_vault(&vault)?))
    }

    pub fn canvases(
        &self,
        vault: Arc<Vault>,
    ) -> Result<Arc<crate::api::canvas::Canvases>, SyncError> {
        Ok(vault.canvases_for(self.for_vault(&vault)?))
    }

    pub fn inbox(&self, vault: Arc<Vault>) -> Result<Arc<crate::api::inbox::Inbox>, SyncError> {
        Ok(vault.inbox_for(self.for_vault(&vault)?))
    }
}

impl AuthSession {
    pub(crate) fn remember_local_scope(&self, id: &str, scope: &str) -> Result<(), SyncError> {
        let private = self.private_scope.as_ref().ok_or(SyncError::Locked)?;
        let device = LocalDevice::from_store(private.as_ref())?;
        private.remember_scope(device.device_id(), id, scope)?;
        Ok(())
    }
}
