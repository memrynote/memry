//! Coordination helpers for parallel chunk writes and post-verification sidecar
//! persistence in attachment downloads.

use std::collections::BTreeSet;
use std::fs;
use std::path::Path;
use std::pin::pin;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use tokio::sync::Notify;

use super::{blocking, io_error};
use crate::protocol::attachment_manifest::AttachmentManifest;
use crate::sync::attachments::resume;

/// Tracks in-flight `spawn_blocking(decode_and_write)` threads so aborting
/// worker tasks never detaches a writer racing `sync_all`, `discard`, or `_held`.
#[derive(Default)]
pub(super) struct WriteTracker {
    active: AtomicUsize,
    drained: Notify,
}

pub(super) struct WriteGuard(Arc<WriteTracker>);

impl Drop for WriteGuard {
    fn drop(&mut self) {
        if self.0.active.fetch_sub(1, Ordering::AcqRel) == 1 {
            self.0.drained.notify_waiters();
        }
    }
}

impl WriteTracker {
    pub(super) fn enter(self: &Arc<Self>) -> WriteGuard {
        self.active.fetch_add(1, Ordering::AcqRel);
        WriteGuard(Arc::clone(self))
    }

    pub(super) async fn wait_drained(&self) {
        loop {
            let mut done = pin!(self.drained.notified());
            done.as_mut().enable();
            if self.active.load(Ordering::Acquire) == 0 {
                return;
            }
            done.await;
        }
    }
}

/// Persists a completed sidecar when `lands()` or `fs::rename` fails after all
/// chunks verified on disk, so the retry skips re-downloading and only renames.
pub(super) async fn persist_completed_sidecar(
    manifest: &AttachmentManifest,
    partial: &Path,
    state_path: &Path,
) {
    let manifest = manifest.clone();
    let partial = partial.to_path_buf();
    let state_path = state_path.to_path_buf();
    let _ = blocking(move || {
        let chunks = resume::ordered_chunks(&manifest);
        let completed: BTreeSet<u32> = (0..chunks.len() as u32).collect();
        let len = fs::metadata(&partial).map(|m| m.len()).ok();
        let state = resume::build_state(&manifest, &chunks, &completed, manifest.size, len);
        resume::persist(&state_path, &state).map_err(io_error)
    })
    .await;
}
