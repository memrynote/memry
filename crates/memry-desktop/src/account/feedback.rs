use serde::{Deserialize, Serialize};

use super::{AccountService, AuthState};
use crate::telemetry::report::{self, FeedbackSubmit};
use memry_core::seams::transport::Transport;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub enum FeedbackMode {
    SignedOut,
    SignedIn,
}

#[derive(Debug, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FeedbackSubmission {
    pub success: bool,
    pub error: Option<String>,
    pub mode: Option<FeedbackMode>,
}

impl AccountService {
    /// Refuse a stale dialog's mode rather than send it with a different identity.
    pub async fn submit_feedback(
        &self,
        transport: &dyn Transport,
        url: &str,
        mut input: FeedbackSubmit,
        mode: FeedbackMode,
    ) -> FeedbackSubmission {
        let refuse = || {
            tracing::warn!(
                scope = "Feedback",
                "account not ready for the requested feedback mode"
            );
            FeedbackSubmission {
                success: false,
                error: Some("FEEDBACK_ACCOUNT_NOT_READY".into()),
                mode: None,
            }
        };
        let info = self.info();
        let bearer = match mode {
            FeedbackMode::SignedOut => {
                if info.signed_in
                    || !matches!(
                        self.session.state(),
                        AuthState::SignedOut | AuthState::Revoked
                    )
                    || self
                        .restore_unreadable
                        .load(std::sync::atomic::Ordering::Acquire)
                {
                    return refuse();
                }
                None
            }
            FeedbackMode::SignedIn => {
                if !info.signed_in || info.needs_recovery_confirmation {
                    return refuse();
                }
                let Some(term) = self.term() else {
                    return refuse();
                };
                let Some(token) = self.access_token_if_signed_in().await else {
                    return refuse();
                };
                let Some(email) = self.write_in_term(term, || self.sync_fields().0) else {
                    return refuse();
                };
                input.email = email;
                Some(token)
            }
        };
        let result = report::submit_feedback(transport, url, input, bearer.as_deref()).await;
        FeedbackSubmission {
            success: result.success,
            error: result.error,
            mode: result.success.then_some(mode),
        }
    }
}
