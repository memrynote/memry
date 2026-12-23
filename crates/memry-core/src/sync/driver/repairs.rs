//! The driver's half of the repairs ([`crate::sync::hardening`]): when they
//! run, under the pass gate.

use super::SyncDriver;
use crate::sync::engine::{PassReport, PullSink};
use crate::sync::hardening::body_republish;
use crate::sync::pull::PullError;
use crate::sync::state::SyncState;

impl SyncDriver {
    /// The manifest check, after a pass whose pull delivered and reached the
    /// head of the feed (`reuploadLocalOnly`), under the pass gate. Transient
    /// failures are logged and retried at the next due pass; a hard
    /// `cryptoVersion` refusal (chapter 00 §0.2.1) fails the pass visibly and
    /// closes the snapshot gate.
    pub(super) async fn check_manifest(&self, pass: &mut PassReport) {
        let pull = &pass.pull;
        if pass.pull_error.is_some() || pull.pages == 0 || pull.refused || pull.has_more {
            return;
        }
        let _gate = self.engine.hold_gate().await;
        let now = crate::sync::pull::now_ms();
        let republishing = self
            .db
            .call(|conn| body_republish::is_pending(conn))
            .await
            .unwrap_or(false);
        match self.manifest.run(&self.first.pull, now).await {
            // During a key-change republish, `manifest::settle` durably marks
            // each re-uploaded note/journal (`body_republish::mark_doc`) so the
            // push wave pushes its snapshot before `POST /sync/push` even across
            // a restart. Outside a key change, the in-memory scheduler follows.
            Ok(Some(outcome)) if !republishing => {
                for (_, id) in outcome
                    .reuploaded
                    .iter()
                    .filter(|(item_type, _)| body_republish::is_body_item(item_type))
                {
                    self.snapshot_requests.request(id, now);
                }
            }
            Ok(Some(_) | None) => {}
            Err(
                error @ (PullError::UnsupportedCryptoVersion { .. }
                | PullError::InvalidCryptoVersion { .. }),
            ) => {
                pass.pull_error = Some(error.into());
                pass.final_state = SyncState::Failed;
                self.snapshots.pulled(&pass.pull, true);
            }
            Err(error) => eprintln!("memry-core: the manifest check failed: {error}"),
        }
    }
}
