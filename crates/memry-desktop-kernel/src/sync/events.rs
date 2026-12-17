//! The sync events besides the status that the supervisor tells the shell, each from the source
//! Electron's engine emits it at. The shell maps each one to its typed event.

use std::sync::Arc;

pub use memry_core::sync::attachments::upload::TransferPhase;
use memry_core::sync::driver::progress::InitialSyncSink;
pub use memry_core::sync::driver::progress::{InitialSyncPhase, InitialSyncProgress};
use memry_core::sync::driver::{
    AppliedOutcome, AppliedRecord, ApplyObserver, CorruptItem, SecurityWarning,
};
use memry_core::sync::policy::ServerClock;

use super::error_category::SyncErrorCategory;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SyncEvent {
    /// The records one committed page changed in this vault, told once per page, each record
    /// once with its last operation. A skipped record changed nothing and is not told
    /// (`pull-coordinator.ts:964-969`), and notes and journals are not told here.
    Pulled(Vec<PulledItem>),
    /// These tasks' activity logs grew in a committed page, by a pulled peer row or a
    /// `superseded` row this device wrote, each told after its row committed
    /// (`task-activity-handler.ts:76`, `task-handler.ts`).
    TaskActivityCreated(Vec<String>),
    /// A pass pushed rows and left the outbox empty (`push-coordinator.ts:518-535`).
    QueueCleared { item_count: u32, duration_ms: i64 },
    /// The local clock is off from the server's by more than five minutes and sync paused, in
    /// whole seconds (`sync-state-manager.ts:285-300`).
    ClockSkew {
        local_s: i64,
        server_s: i64,
        skew_s: i64,
    },
    /// A pulled record's signature did not verify and its quarantine counted it
    /// (`quarantine-manager.ts:64`).
    SecurityWarning(SecurityWarning),
    /// A pulled record did not decode and its row is held corrupt, on the feed or on the hourly
    /// refetch (`pull-breaker.ts:52`, `item-recovery.ts:177`).
    Corrupt {
        item_type: String,
        item_id: String,
        reason: String,
    },
    /// A row held corrupt was refetched and applied (`item-recovery.ts:78`).
    Recovered { item_type: String, item_id: String },
    /// A download of the note's attachment landed and is recorded, so an open note resolves
    /// its attachment again (`sync-attachment-handlers.ts:703`).
    AttachmentMaterialized { note_id: String },
    /// An attachment of the note failed to download (`disk_path` is where it was going,
    /// `sync-attachment-handlers.ts:743`) or will not upload (`disk_path` is the file: dropped,
    /// or stuck after its last attempt). Electron sends both as `ATTACHMENT_UPLOAD_FAILED`.
    AttachmentFailed {
        note_id: String,
        disk_path: String,
        error: String,
        /// Which way the file did not move. Electron tells both alike, so a failed download
        /// read "It stays on this device"; the renderer says each its own sentence.
        direction: AttachmentDirection,
        /// `FileTooLarge` when the server refused the file as over the plan, so the renderer
        /// says `sync.fileTooLarge`; `None` gets the generic message.
        category: Option<SyncErrorCategory>,
        /// The `errors:*` key of why the file will never upload, for a media file that holds
        /// text (#5415): Electron's `reason` (`sync-activity.ts:56-66`), which the shell
        /// localizes and the renderer shows under the generic message.
        reason: Option<String>,
    },
    /// The first sync of this vault on this device moved on (`full-sync-runner.ts:447,536`).
    InitialSyncProgress(InitialSyncProgress),
    /// An attachment upload moved on (`sync-attachment-handlers.ts:242`).
    UploadProgress(TransferStep),
    /// An attachment download a user waits on moved on (`sync-attachment-handlers.ts:252`).
    DownloadProgress(TransferStep),
    /// The Inbox pass uploaded the files of these captures, each now naming its upload, and
    /// landed the files of these pulled ones (`inbox/attachment-sync.ts:153-154,215`).
    InboxAttachments {
        uploaded: Vec<String>,
        downloaded: Vec<String>,
    },
}

/// Which way an attachment that did not move was going.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize, specta::Type)]
#[serde(rename_all = "lowercase")]
pub enum AttachmentDirection {
    Upload,
    Download,
}

/// One step of an attachment transfer: its phase and the whole percent of its chunks done.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TransferStep {
    pub attachment_id: String,
    /// The vault-relative, `/`-separated file it moves, the form of
    /// [`SyncEvent::AttachmentFailed`]'s `disk_path`; `None` when unknown or outside the vault.
    pub disk_path: Option<String>,
    pub progress: u8,
    pub status: TransferPhase,
}

/// One record a page applied.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PulledItem {
    pub item_type: String,
    pub item_id: String,
    pub operation: ItemOperation,
}

/// What a pulled record did to the local row.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ItemOperation {
    Create,
    Update,
    Delete,
}

/// Notes and journals reach the renderer from the vault tier (`shell/note_events.rs`,
/// `journal_events.rs`), which writes their files; the sync feed does not tell them.
const DOCUMENT_TYPES: [&str; 2] = ["note", "journal"];

pub type OnSyncEvent = Arc<dyn Fn(&SyncEvent) + Send + Sync>;

impl SyncEvent {
    pub(super) fn clock_skew(clock: ServerClock) -> Self {
        let local_s = clock.local_ms.div_euclid(1000);
        let server_s = clock.server_ms.div_euclid(1000);
        Self::ClockSkew {
            local_s,
            server_s,
            skew_s: (local_s - server_s).abs(),
        }
    }
}

/// Tells the shell the first sync's progress.
pub(super) struct ProgressEvents(pub(super) OnSyncEvent);

impl InitialSyncSink for ProgressEvents {
    fn progress(&self, progress: InitialSyncProgress) {
        (self.0)(&SyncEvent::InitialSyncProgress(progress));
    }
}

/// Tells the shell what each committed page applied, each row it held corrupt or recovered,
/// and each quarantine it counted.
pub(super) struct EventObserver(pub(super) OnSyncEvent);

impl ApplyObserver for EventObserver {
    fn name(&self) -> &str {
        "sync-events"
    }

    fn records_applied(&self, batch: &[AppliedRecord]) {
        let mut items: Vec<PulledItem> = Vec::new();
        for record in batch {
            let operation = match record.outcome {
                AppliedOutcome::Created => ItemOperation::Create,
                AppliedOutcome::Updated | AppliedOutcome::Merged => ItemOperation::Update,
                AppliedOutcome::Deleted => ItemOperation::Delete,
                AppliedOutcome::Skipped => continue,
            };
            if DOCUMENT_TYPES.contains(&record.item_type.as_str()) {
                continue;
            }
            match items
                .iter_mut()
                .find(|item| item.item_type == record.item_type && item.item_id == record.item_id)
            {
                Some(item) => item.operation = operation,
                None => items.push(PulledItem {
                    item_type: record.item_type.clone(),
                    item_id: record.item_id.clone(),
                    operation,
                }),
            }
        }
        if !items.is_empty() {
            (self.0)(&SyncEvent::Pulled(items));
        }
    }

    fn task_activity_created(&self, task_ids: &[String]) {
        (self.0)(&SyncEvent::TaskActivityCreated(task_ids.to_vec()));
    }

    fn security_warning(&self, warning: &SecurityWarning) {
        (self.0)(&SyncEvent::SecurityWarning(warning.clone()));
    }

    fn item_corrupt(&self, item: &CorruptItem) {
        (self.0)(&SyncEvent::Corrupt {
            item_type: item.item_type.clone(),
            item_id: item.item_id.clone(),
            reason: item.reason.clone(),
        });
    }

    fn item_recovered(&self, record: &AppliedRecord) {
        (self.0)(&SyncEvent::Recovered {
            item_type: record.item_type.clone(),
            item_id: record.item_id.clone(),
        });
    }
}
