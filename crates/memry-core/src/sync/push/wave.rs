//! The push wave behind the engine's [`PushWave`] seam.

use crate::api::errors::{ApiError, StorageError};
use crate::sync::engine::PushWave;
use crate::sync::outbox;

use super::{PushCoordinator, PushError, PushReport, now_ms};

#[async_trait::async_trait]
impl PushWave for PushCoordinator {
    async fn pending(&self) -> Result<usize, ApiError> {
        let now = now_ms();
        self.db
            .call(move |conn| outbox::pending(conn, now))
            .await
            .map_err(local_failure)
    }

    async fn drain(&self) -> Result<usize, ApiError> {
        accepted(self.drain_wave().await)
    }

    async fn drain_bodies(&self) -> Result<usize, ApiError> {
        accepted(PushCoordinator::drain_bodies(self).await)
    }
}

/// The rows a wave's server accepted, or its failure across the seam.
fn accepted(wave: Result<PushReport, PushError>) -> Result<usize, ApiError> {
    match wave {
        Ok(report) => Ok(report.accepted),
        Err(PushError::Api { source }) => Err(source),
        Err(PushError::Storage { source }) => Err(local_failure(source)),
    }
}

/// A local failure crossing the [`PushWave`] boundary, whose other arms are
/// all server answers.
///
/// It reports [`ApiError::Storage`] and no longer dresses a disk failure as a
/// transport one. The state it reaches is unchanged — the engine's
/// `is_offline` matches only [`TransportError::Offline`], so this was already
/// landing in `Failed` rather than `Offline` — but a reader can now tell "the
/// server is unreachable" from "this device cannot read its own database".
/// [`PushError`] remains the undamaged type and is what a non-engine caller
/// should use.
fn local_failure(error: StorageError) -> ApiError {
    ApiError::Storage {
        what: error.to_string(),
    }
}
