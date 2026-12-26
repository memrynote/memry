//! "Sync here instead" (`takeOverReadwise`, `apps/desktop/src/main/readwise/connection.ts`, D8):
//! another device pulls from Readwise and the user moves the pulling here. The token never
//! travels between devices (D2), so it is pasted again.
//!
//! Order, each step a guard for the next:
//! 1. Sync must be decided and on: with no sync there is no peer to stop.
//! 2. Readwise checks the pasted token, so a bad token leaves the claim where it was.
//! 3. The claim is written and the call waits until the server has it ([`PullGate::take_claim`]),
//!    so the old device stops at its next sync pull before this one reads anything.
//! 4. The run state is cleared, then the token stored: the first run is a full export that
//!    adopts the notes by `readwise_url` instead of writing a second copy. Clearing before the
//!    token means a scheduler tick never starts a run over a stale cursor (Electron's two steps
//!    cannot interleave with a tick; a thread here can).
//!
//! A crash after step 3 leaves this device holding the claim with no token: nobody pulls, the
//! panel shows "not connected", and a plain connect resumes here. The claim has no lease, so a
//! restart before the first run changes nothing ([`super::claim`]).
//!
//! [`PullGate::take_claim`]: super::pull_gate::PullGate::take_claim

use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use super::connection::{ConnectFailure, ReadwiseStatus, connect_event};
use super::pull_gate::PullGateError;
use super::run_types::RunError;
use super::scheduler::ReadwiseRuns;
use super::telemetry::ConnectSource;
use super::token::ReadwiseToken;

impl ReadwiseRuns {
    /// `takeOverReadwise`: one `readwise_connected` (source `takeover`) per attempt.
    pub async fn take_over(
        self: &Arc<Self>,
        pasted: String,
    ) -> Result<ReadwiseStatus, ConnectFailure> {
        let outcome = self.take_over_untracked(pasted).await;
        (self.parts().track)(connect_event(ConnectSource::Takeover, &outcome));
        outcome
    }

    async fn take_over_untracked(
        self: &Arc<Self>,
        pasted: String,
    ) -> Result<ReadwiseStatus, ConnectFailure> {
        let runs = Arc::clone(self);
        let env = blocking(move || Ok(runs.parts().sync.env())).await?;
        if !env.decided || !env.eligible {
            return Err(ConnectFailure::Gate(PullGateError::NeedsSync));
        }
        let parts = self.parts();
        let token =
            ReadwiseToken::verify(&parts.client, &pasted, &CancellationToken::new()).await?;
        let runs = Arc::clone(self);
        blocking(move || {
            runs.gate().take_claim().map_err(|error| match error {
                RunError::Gate(error) => ConnectFailure::Gate(error),
                error => ConnectFailure::Failed(error.to_string()),
            })?;
            let store = runs.library().store();
            store
                .clear_run_state()
                .map_err(|error| ConnectFailure::Failed(error.to_string()))?;
            runs.status().clear_failure();
            Ok(())
        })
        .await?;
        parts.token.store(token).await?;
        let runs = Arc::clone(self);
        blocking(move || runs.status_view().map_err(ConnectFailure::Failed)).await
    }
}

/// The gate polls, the data DB and the keychain block: off the async runtime.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> Result<T, ConnectFailure> + Send + 'static,
) -> Result<T, ConnectFailure> {
    tokio::task::spawn_blocking(work)
        .await
        .map_err(|error| ConnectFailure::Failed(error.to_string()))?
}
