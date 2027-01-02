use zeroize::Zeroizing;

use super::{DeviceLink, now_epoch_s};
use crate::api::auth::{AuthSession, AuthState};
use crate::api::errors::{ApiError, AuthError};
use crate::crypto::keys;
use crate::protocol::linking::{LinkingError, assert_not_expired};

pub(super) struct ApprovedRecovery {
    pub session_id: String,
    pub expires_at_s: u64,
    pub owner: String,
    pub request_id: String,
    pub key: Zeroizing<Vec<u8>>,
}

pub(super) async fn verify_link(
    session: &AuthSession,
    key: &[u8],
) -> Result<Option<(String, String)>, LinkingError> {
    let owner = session
        .account_user_id()
        .ok_or(LinkingError::SessionExpired)?;
    let material = session.key_material().await?;
    if !matches!(
        session.state(),
        AuthState::Registered | AuthState::Refreshing
    ) || session.account_user_id().as_ref() != Some(&owner)
    {
        return Err(LinkingError::SessionExpired);
    }
    let verifier = keys::account_key_verifier(key)?;
    if !keys::account_key_verifier_matches(&verifier, &material.key_verifier) {
        return Err(ApiError::Status {
            status: 403,
            code: Some("LINKING_ACCOUNT_MISMATCH".into()),
            message: "The linked key does not belong to this account".into(),
        }
        .into());
    }
    Ok(material.pending_reset_id.map(|id| (owner, id)))
}

#[uniffi::export(async_runtime = "tokio")]
impl DeviceLink {
    /// Once accepted, Stop cannot interrupt the durable handoff to recovery.
    pub async fn finalize_recovery(&self, session_id: String) -> Result<(), LinkingError> {
        let recovery = self
            .scans
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .recovery
            .take_if(|r| r.session_id == session_id)
            .ok_or(LinkingError::NotScanned)?;
        assert_not_expired(recovery.expires_at_s, now_epoch_s())?;
        let session = self.session.as_ref().ok_or(LinkingError::SessionExpired)?;
        session
            .save_verified_recovery(recovery.owner, recovery.request_id, recovery.key.to_vec())
            .await
            .map_err(|error| match error {
                AuthError::Api { source } => LinkingError::from(source),
                AuthError::SecureStore { source } => LinkingError::from(source),
                _ => LinkingError::SessionExpired,
            })
    }
}
