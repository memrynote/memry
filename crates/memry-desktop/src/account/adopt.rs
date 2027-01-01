//! `adoptAccountVaultIfAbsent` (`sync/vault-adoption.ts:99-129`, #2226): right after a sign-in
//! registers this device, an open vault with nothing in it joins the account's vault instead of
//! becoming a new one. Registration does not spend a vault slot, so this is the last moment the
//! open vault's identity can still change before its first push.

use memry_core::api::vault::Vault;

use super::binding::{BindingMode, StoredBinding, folder_has_files, local_vault_uuid};
use super::{AccountError, AccountService};
use crate::session::OpenVault;

// An imported Sync binding can lack its server id (#7489). Only its owner can adopt it.
fn can_adopt(vault: &Vault, user_id: &str) -> bool {
    if !matches!(vault.server_vault_id(), Ok(None)) {
        return false;
    }
    match vault.account_binding() {
        Ok(None) => true,
        Ok(Some(json)) => serde_json::from_str::<StoredBinding>(&json)
            .is_ok_and(|binding| binding.user_id == user_id && binding.mode == BindingMode::Sync),
        Err(_) => false,
    }
}

impl AccountService {
    /// Binds the open vault to the account's first vault (the server lists them by item count)
    /// when the vault is empty, not bound to a server vault yet, and unknown to the account.
    /// Returns the adopted id; `None` changes nothing. A list that cannot be read adopts nothing,
    /// as Electron does, and neither does a sign-out that overtakes the list.
    pub async fn adopt_account_vault_if_absent(
        &self,
        open: &OpenVault,
    ) -> Result<Option<String>, AccountError> {
        let (Some(epoch), Some(user_id)) = (self.signed_in_epoch(), self.session.account_user_id())
        else {
            return Ok(None);
        };
        let vault = open.vault.clone();
        let path = open.path.clone();
        let owner = user_id.clone();
        let eligible = tokio::task::spawn_blocking(move || {
            can_adopt(&vault, &owner)
                && !vault.has_local_rows().unwrap_or(true)
                && !folder_has_files(&path)
        })
        .await
        .map_err(|e| AccountError::VaultChoice(e.to_string()))?;
        if !eligible {
            return Ok(None);
        }
        let vaults = match self.session.vaults().await {
            Ok(vaults) => vaults,
            Err(error) => {
                tracing::warn!(
                    scope = "Binding",
                    "could not list account vaults after registration: {error}"
                );
                return Ok(None);
            }
        };
        let local = local_vault_uuid(&open.vault)?;
        let Some(target) = vaults.first().map(|v| v.id.clone()) else {
            return Ok(None);
        };
        if vaults.iter().any(|v| v.id == local) {
            return Ok(None);
        }
        let vault = open.vault.clone();
        let id = target.clone();
        let account = self.epoch.clone();
        let bound = tokio::task::spawn_blocking(move || {
            if !can_adopt(&vault, &user_id) {
                return None;
            }
            account.write_if(epoch, || vault.bind_server_vault(&id))
        })
        .await
        .map_err(|e| AccountError::VaultChoice(e.to_string()))?;
        let Some(bound) = bound else {
            return Ok(None);
        };
        bound.map_err(|e| AccountError::VaultChoice(e.to_string()))?;
        tracing::info!(
            scope = "Binding",
            count = vaults.len(),
            "adopted the account's vault instead of registering a new one"
        );
        Ok(Some(target))
    }
}
