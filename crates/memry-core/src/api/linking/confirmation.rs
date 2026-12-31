use super::DeviceLink;
use crate::api::auth::{AuthSession, AuthState, CloudResetStatus};
use crate::api::errors::{ApiError, AuthError};
use crate::crypto::keys;
use crate::protocol::linking::LinkingError;

// A restart trusts a matching key in the secure store. Until reset cancellation
// succeeds the linked key must live only in the approval future.
pub(super) async fn confirm_link(
    link: &DeviceLink,
    session_id: &str,
    session: &AuthSession,
    key: &[u8],
) -> Result<(), LinkingError> {
    let owner = session
        .account_user_id()
        .ok_or(LinkingError::SessionExpired)?;
    let check_owner = || {
        if matches!(
            session.state(),
            AuthState::Registered | AuthState::Refreshing
        ) && session.account_user_id().as_ref() == Some(&owner)
        {
            Ok(())
        } else {
            Err(LinkingError::SessionExpired)
        }
    };
    let material = session.key_material().await?;
    check_owner()?;
    let verifier = keys::account_key_verifier(key)?;
    if !keys::account_key_verifier_matches(&verifier, &material.key_verifier) {
        return Err(ApiError::Status {
            status: 403,
            code: Some("LINKING_ACCOUNT_MISMATCH".into()),
            message: "The linked key does not belong to this account".into(),
        }
        .into());
    }
    if let Some(id) = material.pending_reset_id {
        // The user can leave the scanner while key_material is in flight.
        if link
            .scans
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .pending
            .as_ref()
            .is_none_or(|p| p.session_id != session_id)
        {
            return Err(LinkingError::NotScanned);
        }
        let status = session
            .cancel_cloud_reset(id)
            .await
            .map_err(|error| match error {
                AuthError::Api { source } => LinkingError::from(source),
                AuthError::SecureStore { source } => LinkingError::from(source),
                _ => LinkingError::SessionExpired,
            })?;
        if !matches!(status, CloudResetStatus::None) {
            return Err(LinkingError::SessionExpired);
        }
        check_owner()?;
    }
    Ok(())
}
