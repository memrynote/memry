use serde::Deserialize;
use serde_json::json;

use super::{AuthSession, AuthState};
use crate::api::errors::AuthError;
use crate::protocol::http::{ApiRequest, Auth};

#[derive(Deserialize, uniffi::Record)]
#[serde(rename_all = "camelCase")]
pub struct CloudResetChallenge {
    pub challenge_id: String,
    pub expires_at: i64,
}

#[derive(Deserialize, uniffi::Enum)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum CloudResetStatus {
    None,
    Scheduled { request_id: String, delete_at: i64 },
    Deleting,
    Completed,
    NeedsVault,
}

#[derive(Deserialize)]
pub(super) struct ResetStatusResponse {
    #[serde(flatten)]
    pub status: CloudResetStatus,
    #[serde(default, rename = "newVaultOnly")]
    pub new_vault_only: bool,
}

impl AuthSession {
    async fn reset_auth(&self) -> Result<Auth, AuthError> {
        match self.live_setup_token().await? {
            AuthState::SetupPending => Ok(Auth::Bearer(
                self.tokens.setup_token()?.ok_or(AuthError::NoSetupToken)?,
            )),
            AuthState::Registered | AuthState::Refreshing => Ok(Auth::Session),
            _ => Err(AuthError::NoSetupToken),
        }
    }

    pub(super) async fn reset_status_response(&self) -> Result<ResetStatusResponse, AuthError> {
        let req = ApiRequest::get("/auth/reset/status").auth(self.reset_auth().await?);
        Ok(self.http.send_json(req).await?)
    }

    pub async fn new_vault_only(&self) -> Result<bool, AuthError> {
        Ok(self.reset_status_response().await?.new_vault_only)
    }

    pub async fn additional_vault_id(&self, creation_id: &str) -> Result<String, AuthError> {
        let req = ApiRequest::post("/auth/reset/new-vault")
            .auth(Auth::Session)
            .json(&json!({"creationId": creation_id}));
        let created: CreatedVault = self.http.send_json(req).await?;
        Ok(created.vault_uuid)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreatedVault {
    vault_uuid: String,
}

#[uniffi::export(async_runtime = "tokio")]
impl AuthSession {
    pub async fn cloud_reset_status(&self) -> Result<CloudResetStatus, AuthError> {
        Ok(self.reset_status_response().await?.status)
    }

    pub async fn create_fresh_vault(&self) -> Result<String, AuthError> {
        let req = ApiRequest::post("/auth/reset/new-vault").auth(Auth::Session);
        let created: CreatedVault = self.http.send_json(req).await?;
        Ok(created.vault_uuid)
    }

    pub async fn request_cloud_reset_code(&self) -> Result<CloudResetChallenge, AuthError> {
        let req = ApiRequest::post("/auth/reset/request").auth(self.reset_auth().await?);
        Ok(self.http.send_json(req).await?)
    }

    pub async fn schedule_cloud_reset(
        &self,
        challenge_id: String,
        code: String,
        confirmation: String,
    ) -> Result<CloudResetStatus, AuthError> {
        let req = ApiRequest::post("/auth/reset/schedule")
            .auth(self.reset_auth().await?)
            .json(
                &json!({"challengeId": challenge_id, "code": code, "confirmation": confirmation}),
            );
        Ok(self.http.send_json(req).await?)
    }

    pub async fn cancel_cloud_reset(
        &self,
        request_id: String,
    ) -> Result<CloudResetStatus, AuthError> {
        let req = ApiRequest::post("/auth/reset/cancel")
            .auth(self.reset_auth().await?)
            .json(&json!({"requestId": request_id}));
        Ok(self.http.send_json(req).await?)
    }
}
