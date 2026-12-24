//! A transfer's steps as the renderer hears them: `throttlePerTransfer` and the upload and
//! download broadcasters (`sync-attachment-handlers.ts:226-259`).

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use memry_core::sync::attachments::queue::{VaultFiles, relative};
use memry_core::sync::attachments::upload::{OnProgress, TransferPhase, TransferProgress};

use crate::sync::events::{OnSyncEvent, SyncEvent, TransferStep};

/// Tells `on_event` each transfer's step as `event` once per phase and whole percent of its
/// chunks. Electron keeps that memory per transfer; here it is per attachment until its end.
/// Each step names its file relative to `vault`.
pub fn progress_events(
    on_event: OnSyncEvent,
    event: fn(TransferStep) -> SyncEvent,
    vault: Arc<dyn VaultFiles>,
) -> OnProgress {
    let told: Mutex<HashMap<String, (TransferPhase, u8)>> = Mutex::default();
    Arc::new(move |progress: &TransferProgress| {
        let percent = match progress.total_chunks {
            0 => 0,
            total => {
                let share = f64::from(progress.chunks_completed) / f64::from(total);
                (share * 100.0).round().clamp(0.0, 100.0) as u8
            }
        };
        let key = (progress.phase, percent);
        let ended = matches!(
            progress.phase,
            TransferPhase::Completed | TransferPhase::Failed
        );
        {
            let mut told = told.lock().unwrap_or_else(PoisonError::into_inner);
            let id = &progress.attachment_id;
            if ended {
                told.remove(id);
            } else if told.insert(id.clone(), key) == Some(key) {
                return;
            }
        }
        on_event(&event(TransferStep {
            attachment_id: progress.attachment_id.clone(),
            disk_path: progress
                .path
                .as_deref()
                .and_then(Path::to_str)
                .and_then(|path| relative(vault.as_ref(), path)),
            progress: percent,
            status: progress.phase,
        }));
    })
}
