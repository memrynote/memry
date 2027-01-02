//! A reset can be canceled even if its response never reaches the phone.
//! Keep the verified key recoverable across that gap, but outside MasterKey.
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use super::{AuthSession, AuthState, CloudResetStatus};
use crate::api::errors::{AuthError, SecureStoreError};
use crate::crypto::keys;
use crate::seams::secure_store::SecureStoreKey;

#[derive(Serialize, Deserialize)]
struct PendingRecovery {
    owner: String,
    request_id: String,
    key: Vec<u8>,
}

impl Drop for PendingRecovery {
    fn drop(&mut self) {
        self.key.zeroize();
    }
}

fn unconfirmed() -> AuthError {
    AuthError::InvalidState {
        action: "finish recovery".into(),
        state: "cloud deletion has not been ruled out".into(),
    }
}

impl AuthSession {
    fn recovery_owner(&self) -> Result<String, AuthError> {
        if !matches!(self.state(), AuthState::Registered | AuthState::Refreshing) {
            return Err(unconfirmed());
        }
        self.account_user_id().ok_or_else(unconfirmed)
    }

    pub(crate) async fn save_verified_recovery(
        &self,
        owner: String,
        request_id: String,
        key: Vec<u8>,
    ) -> Result<(), AuthError> {
        let recovery = PendingRecovery {
            owner,
            request_id,
            key,
        };
        {
            let _guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            if self.recovery_owner()? != recovery.owner {
                return Err(unconfirmed());
            }
            let bytes = serde_json::to_vec(&recovery).map_err(|_| unconfirmed())?;
            self.store.set(SecureStoreKey::PendingRecovery, bytes)?;
        }
        self.finish_recovery(&recovery, true).await
    }

    async fn finish_recovery(
        &self,
        recovery: &PendingRecovery,
        cancel: bool,
    ) -> Result<(), AuthError> {
        if cancel
            && (self.recovery_owner()? != recovery.owner
                || !matches!(
                    self.cancel_cloud_reset(recovery.request_id.clone()).await?,
                    CloudResetStatus::None
                ))
        {
            return Err(unconfirmed());
        }
        let _guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
        if self.recovery_owner()? != recovery.owner {
            return Err(unconfirmed());
        }
        self.store
            .set(SecureStoreKey::MasterKey, recovery.key.clone())?;
        self.store.delete(SecureStoreKey::PendingRecovery)?;
        Ok(())
    }
}

#[uniffi::export(async_runtime = "tokio")]
impl AuthSession {
    /// Phrase recovery. Only the reset observed by the matching account may be canceled.
    pub async fn recover_pending_reset(
        &self,
        master_key: Vec<u8>,
        request_id: String,
    ) -> Result<(), AuthError> {
        let key = Zeroizing::new(master_key);
        let owner = self.recovery_owner()?;
        let material = self.key_material().await?;
        if material.pending_reset_id.as_ref() != Some(&request_id)
            || !keys::account_key_verifier_matches(
                &keys::account_key_verifier(&key)?,
                &material.key_verifier,
            )
        {
            return Err(unconfirmed());
        }
        self.save_verified_recovery(owner, request_id, key.to_vec())
            .await
    }

    /// Explicit retry after a lost response. Never cancel a replacement request.
    pub async fn retry_pending_recovery(&self) -> Result<(), AuthError> {
        let Some(bytes) = self
            .store
            .get(SecureStoreKey::PendingRecovery)?
            .map(Zeroizing::new)
        else {
            return Ok(());
        };
        let recovery: PendingRecovery =
            serde_json::from_slice(&bytes).map_err(|_| SecureStoreError::Failed {
                what: "unreadable pending recovery".into(),
            })?;
        if self.recovery_owner()? != recovery.owner {
            return Err(unconfirmed());
        }
        let retire = || {
            let _guard = self.pending.lock().unwrap_or_else(|e| e.into_inner());
            if self.recovery_owner()? != recovery.owner
                || self
                    .store
                    .get(SecureStoreKey::PendingRecovery)?
                    .map(Zeroizing::new)
                    .as_ref()
                    != Some(&bytes)
            {
                return Err(unconfirmed());
            }
            self.store.delete(SecureStoreKey::PendingRecovery)?;
            Ok(())
        };
        let response = self.reset_status_response().await?;
        if self.recovery_owner()? != recovery.owner {
            return Err(unconfirmed());
        }
        match response.status {
            CloudResetStatus::Completed => return retire(),
            CloudResetStatus::None
            | CloudResetStatus::NeedsVault
            | CloudResetStatus::Scheduled { .. } => {}
            CloudResetStatus::Deleting => return Err(unconfirmed()),
        }
        let current = self.key_material().await?;
        if !keys::account_key_verifier_matches(
            &keys::account_key_verifier(&recovery.key)?,
            &current.key_verifier,
        ) {
            // Canceling a second reset before the first vault also returns NeedsVault.
            // Only a changed verifier distinguishes a replacement key from that cancellation.
            if matches!(
                response.status,
                CloudResetStatus::None | CloudResetStatus::NeedsVault
            ) && response.new_vault_only
                && current.pending_reset_id.is_none()
                && STANDARD
                    .decode(&current.key_verifier)
                    .is_ok_and(|key| key.len() == keys::SUBKEY_LEN)
            {
                return retire();
            }
            return Err(unconfirmed());
        }
        let cancel = match (response.status, current.pending_reset_id) {
            (CloudResetStatus::None | CloudResetStatus::NeedsVault, None) => false,
            (CloudResetStatus::Scheduled { request_id, .. }, Some(id))
                if request_id == recovery.request_id && id == request_id =>
            {
                true
            }
            _ => return Err(unconfirmed()),
        };
        self.finish_recovery(&recovery, cancel).await
    }
}
