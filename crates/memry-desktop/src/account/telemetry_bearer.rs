//! Non-blocking, non-refreshing, non-looping bearer token lookup for telemetry and diagnostics.

use std::sync::Arc;

use memry_core::api::auth::AuthState;

use super::AccountService;

impl AccountService {
    /// Returns the cached, unexpired access token for telemetry and diagnostic uploads, or `None`
    /// when signed out, expired, or unavailable.
    ///
    /// Never triggers a network refresh: optional telemetry attribution must not rotate refresh
    /// tokens during shutdown or stall behind an offline refresh flight. Runs the synchronous
    /// keychain read on `spawn_blocking` so a wedged OS keychain never blocks a Tokio worker or
    /// defeats a caller's timeout, and logs failures at `debug` under `scope = "Telemetry"`
    /// (in `LogShip::SKIP_SCOPES`) so no warning loop is possible.
    pub async fn telemetry_bearer_token(&self) -> Option<String> {
        if !matches!(
            self.session.state(),
            AuthState::Registered | AuthState::Refreshing
        ) {
            return None;
        }
        let session = Arc::clone(&self.session);
        let joined = tokio::task::spawn_blocking(move || session.cached_valid_access_token()).await;
        match joined {
            Ok(Ok(token)) => token,
            Ok(Err(error)) => {
                tracing::debug!(
                    scope = "Telemetry",
                    "no access token for telemetry request: {error}"
                );
                None
            }
            Err(error) => {
                tracing::debug!(
                    scope = "Telemetry",
                    "telemetry token lookup aborted: {error}"
                );
                None
            }
        }
    }
}
