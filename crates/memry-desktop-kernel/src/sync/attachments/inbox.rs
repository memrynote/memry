//! The Inbox pass (#4188): Electron's `reconcileInboxAttachments` (`inbox/attachment-sync.ts`)
//! over core's `VaultSync::sync_inbox_attachments`, which reads and lands capture files under the
//! vault folder. It runs at sync start, on a reconnect, after a pass that pushed (a capture
//! requests one) and after a pulled capture; a failed upload keeps its mark for the next run, with
//! no backoff, as in Electron. A capture that names its upload now, or whose file landed, is told
//! to the renderer (`attachment-sync.ts:153-154,215`).

use std::sync::atomic::Ordering;

use memry_core::api::errors::SyncError;

use super::runners::may_upload;
use super::{Inner, Live, lock};
use crate::sync::events::SyncEvent;

pub(super) async fn round(inner: &Inner, live: &Live) {
    let Some(sync) = &live.inbox else { return };
    // A vault folder that is not there reads every capture file as deleted: the pass would drop
    // their marks.
    if inner.paused.load(Ordering::SeqCst)
        || !inner.vault.is_reachable()
        || !may_upload(inner, live).await
    {
        return;
    }
    let reachable = *lock(&inner.reachable);
    // Asked again before each upload: sync may pause while the pass waits for the vault's pass
    // gate or runs, and a capture made after the pause then waits for the resume.
    let not_paused = || !inner.paused.load(Ordering::SeqCst);
    // Told from what the pass settled inside its gate (#3967): a read from before the gate misses
    // a capture pulled while the pass waited, and the next round finds its file already there.
    let (mut uploaded, mut downloaded) = (Vec::new(), Vec::new());
    match sync
        .sync_inbox_attachments_while(reachable, &not_paused, &mut uploaded, &mut downloaded)
        .await
    {
        Ok(summary) if summary.failed > 0 => {
            tracing::warn!(
                ?summary,
                "inbox attachments: some failed; the next run retries them"
            );
        }
        Ok(_) | Err(SyncError::Locked) => {}
        Err(error) => tracing::warn!(%error, "inbox attachment pass failed; the next run retries"),
    }
    if !uploaded.is_empty() || !downloaded.is_empty() {
        (inner.on_event)(&SyncEvent::InboxAttachments {
            uploaded,
            downloaded,
        });
    }
}
