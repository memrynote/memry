//! One pull on demand for the e2e build: Electron's `pullSyncForTests`
//! (`apps/desktop/src/main/sync/sync-test-hooks.ts:193`), which answers whether one record pull
//! delivered. Not feature-gated so its tests run in the crate's default suite; only the e2e build
//! of `memry-tauri` calls it.

use crate::sync::status::SyncStatusValue;
use crate::sync::supervisor::SyncSupervisor;

/// Runs one pass of the open vault's supervisor through Sync Now and answers once it has ended:
/// true when it ended clean and pulled, so what it pulled is applied. A paused supervisor answers
/// false and stays paused, as Electron's pull is refused while paused; Sync Now would end the pause.
pub async fn pull_once(supervisor: &SyncSupervisor) -> bool {
    if supervisor.status().status == SyncStatusValue::Paused {
        tracing::warn!("e2e pull refused: sync is paused");
        return false;
    }
    let before = supervisor.completed_pulls();
    let result = supervisor.sync_now().await;
    if !result.success {
        tracing::warn!(?result, "e2e pull did not deliver");
        return false;
    }
    supervisor.completed_pulls() > before
}

#[cfg(test)]
mod tests {
    use memry_core::api::errors::{ApiError, SyncError};

    use super::pull_once;
    use crate::sync::status::SyncStatusValue;
    use crate::sync::supervisor::rig::{Rig, lock, settle};

    #[tokio::test(start_paused = true)]
    async fn a_clean_pass_pulls_and_answers_true() {
        let rig = Rig::new();
        let supervisor = rig.start().await;
        let (passes, pulls) = (rig.passes(), supervisor.completed_pulls());

        let (delivered, ()) = tokio::join!(pull_once(&supervisor), settle());

        assert!(delivered);
        assert_eq!(rig.passes(), passes + 1);
        assert_eq!(supervisor.completed_pulls(), pulls + 1);
    }

    #[tokio::test(start_paused = true)]
    async fn a_failed_pass_answers_false() {
        let rig = Rig::new();
        let supervisor = rig.start().await;
        lock(&rig.backend.driver.errors).push(SyncError::Api {
            source: ApiError::RateLimited {
                retry_after_s: None,
                message: "slow down".into(),
            },
        });

        let (delivered, ()) = tokio::join!(pull_once(&supervisor), settle());

        assert!(!delivered);
    }

    #[tokio::test(start_paused = true)]
    async fn a_paused_supervisor_answers_false_and_stays_paused() {
        let rig = Rig::new();
        let supervisor = rig.start().await;
        supervisor.set_paused(true).await.unwrap();
        settle().await;
        let passes = rig.passes();

        let (delivered, ()) = tokio::join!(pull_once(&supervisor), settle());

        assert!(!delivered);
        assert_eq!(rig.passes(), passes);
        assert_eq!(supervisor.status().status, SyncStatusValue::Paused);
    }
}
