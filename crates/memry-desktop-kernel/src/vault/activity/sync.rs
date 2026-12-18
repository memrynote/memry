//! Sync failures in the activity log (`sync/sync-activity.ts`). The status that names a note too
//! large to sync, and an attachment that did not download, each raise a toast, gone in seconds;
//! the log keeps them so the user sees afterwards which note or file did not sync. One that keeps
//! failing is recorded once per window, not once per attempt.

use std::path::Path;

use super::ActivityLog;
use super::entry::{ActivityInput, ActivityKind, ActivitySource};
use crate::sync::error_category::SyncErrorCategory;
use crate::sync::events::{AttachmentDirection, SyncEvent};
use crate::sync::status::SyncStatus;

/// `SYNC_ACTIVITY_DEDUPE_MS`.
pub const SYNC_ACTIVITY_DEDUPE_MS: i64 = 6 * 60 * 60 * 1000;

impl ActivityLog {
    /// `recordSyncStatusActivity`: a `note_too_large` status is one `failed` entry in the open
    /// vault's log, its message the note's title when the status names one. Every other status
    /// records nothing; `false` then, as for a repeat inside the window or no open vault.
    pub fn record_sync_status(&self, status: &SyncStatus) -> bool {
        if status.error_category != Some(SyncErrorCategory::NoteTooLarge) {
            return false;
        }
        let title = status.error_note_title.as_deref().filter(|t| !t.is_empty());
        let mut input = ActivityInput::new(ActivityKind::Failed, ActivitySource::Sync)
            .reason("note-too-large")
            .dedupe(
                format!("note-too-large:{}", title.unwrap_or_default()),
                SYNC_ACTIVITY_DEDUPE_MS,
            );
        if let Some(title) = title {
            input = input.message(title);
        }
        // Electron records into whichever vault is open; the open vault's loop sends the status.
        let mut state = self.shared.state();
        let Some(root) = state.log.as_ref().map(|log| log.root.clone()) else {
            return false;
        };
        self.record_in(&mut state, &root, input)
    }

    /// `recordAttachmentUploadFailure` (`sync-activity.ts:35-49`) and
    /// `recordAttachmentDownloadFailure` (`sync-activity.ts:67-77`): an attachment that did not
    /// upload or download is one `failed` entry in the open vault's log, named by its vault path
    /// and carrying the error. Every other event records nothing; `false` then, as for a repeat
    /// inside the window or no open vault.
    pub fn record_sync_event(&self, event: &SyncEvent) -> bool {
        let SyncEvent::AttachmentFailed {
            disk_path,
            error,
            direction,
            category,
            ..
        } = event
        else {
            return false;
        };
        let mut state = self.shared.state();
        let Some(root) = state.log.as_ref().map(|log| log.root.clone()) else {
            return false;
        };
        let (reason, dedupe) = match direction {
            AttachmentDirection::Download => (
                "attachment-download-failed",
                format!("sync-download:{disk_path}"),
            ),
            AttachmentDirection::Upload => {
                let reason = if *category == Some(SyncErrorCategory::FileTooLarge) {
                    "file-too-large"
                } else {
                    "attachment-upload-failed"
                };
                let cat = category.map_or("unknown", SyncErrorCategory::as_str);
                (reason, format!("sync-upload:{disk_path}:{cat}"))
            }
        };
        let input = ActivityInput::new(ActivityKind::Failed, ActivitySource::Sync)
            .path(activity_path(&root, disk_path))
            .reason(reason)
            .message(error.as_str())
            .dedupe(dedupe, SYNC_ACTIVITY_DEDUPE_MS);
        self.record_in(&mut state, &root, input)
    }
}

/// `toActivityPath`: a path inside the vault as its vault-relative, `/`-separated form; one
/// outside it as its file name.
fn activity_path(root: &Path, disk_path: &str) -> String {
    let path = Path::new(disk_path);
    let relative = if path.is_absolute() {
        match path.strip_prefix(root) {
            Ok(inside) => inside,
            Err(_) => {
                return path
                    .file_name()
                    .map_or_else(String::new, |name| name.to_string_lossy().into_owned());
            }
        }
    } else {
        path
    };
    relative.to_string_lossy().replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicI64, Ordering};

    use super::*;
    use crate::sync::status::{SyncStatusValue, note_too_large};
    use crate::vault::activity::log_path;

    const NOW: i64 = 1_760_000_000_000;

    struct Fixture {
        dir: tempfile::TempDir,
        clock: Arc<AtomicI64>,
        log: Arc<ActivityLog>,
    }

    impl Fixture {
        fn new() -> Self {
            let dir = tempfile::tempdir().unwrap();
            std::fs::create_dir(dir.path().join(".memry")).unwrap();
            let clock = Arc::new(AtomicI64::new(NOW));
            let read = Arc::clone(&clock);
            let log = ActivityLog::with_clock(move || read.load(Ordering::SeqCst));
            log.open(dir.path());
            Self { dir, clock, log }
        }

        /// The lines on disk, each with its `id` and `at`.
        fn lines(&self) -> Vec<(String, String, String)> {
            self.log.flush().unwrap();
            let text = std::fs::read_to_string(log_path(self.dir.path())).unwrap_or_default();
            text.lines()
                .map(|line| {
                    let value: serde_json::Value = serde_json::from_str(line).unwrap();
                    let id = value["id"].as_str().unwrap().to_owned();
                    let at = value["at"].as_str().unwrap().to_owned();
                    (line.to_owned(), id, at)
                })
                .collect()
        }
    }

    fn idle() -> SyncStatus {
        SyncStatus {
            status: SyncStatusValue::Idle,
            last_sync_at: Some(NOW),
            pending_count: 0,
            error: None,
            error_category: None,
            offline_since: None,
            error_note_title: None,
            sync_eligible: true,
        }
    }

    /// The status the loop sends for a note a push parked or retired as too large
    /// (`run_loop_too_large.rs`): one entry with the bytes Electron's `recordActivity` writes.
    #[test]
    fn a_note_too_large_to_push_is_one_failed_sync_entry_named_by_its_title() {
        let f = Fixture::new();
        assert!(
            f.log
                .record_sync_status(&note_too_large(&idle(), Some("Server log dump".into())))
        );

        let lines = f.lines();
        let [(line, id, at)] = lines.as_slice() else {
            panic!("{lines:?}")
        };
        assert_eq!(at, "2025-10-09T08:53:20.000Z");
        assert_eq!(
            line,
            &format!(
                r#"{{"v":1,"id":"{id}","at":"{at}","kind":"failed","source":"sync","reason":"note-too-large","message":"Server log dump"}}"#
            )
        );
    }

    /// A journal, or a pass the server refused whole, names no note: the entry has no message.
    #[test]
    fn an_unnamed_note_too_large_is_an_entry_with_no_message() {
        let f = Fixture::new();
        assert!(f.log.record_sync_status(&note_too_large(&idle(), None)));
        let mut pass = idle();
        pass.status = SyncStatusValue::Error;
        pass.error = Some("Payload too large".into());
        pass.error_category = Some(SyncErrorCategory::NoteTooLarge);
        assert!(
            !f.log.record_sync_status(&pass),
            "the same unnamed key, inside its window"
        );

        let lines = f.lines();
        let [(line, id, at)] = lines.as_slice() else {
            panic!("{lines:?}")
        };
        assert_eq!(
            line,
            &format!(
                r#"{{"v":1,"id":"{id}","at":"{at}","kind":"failed","source":"sync","reason":"note-too-large"}}"#
            )
        );
    }

    /// A note that keeps failing each push is recorded once per six hours; another note is its
    /// own entry.
    #[test]
    fn a_note_failing_every_push_is_recorded_once_per_window() {
        let f = Fixture::new();
        let dump = note_too_large(&idle(), Some("Server log dump".into()));
        assert!(f.log.record_sync_status(&dump));
        f.clock
            .store(NOW + SYNC_ACTIVITY_DEDUPE_MS - 1, Ordering::SeqCst);
        assert!(!f.log.record_sync_status(&dump));
        assert!(
            f.log
                .record_sync_status(&note_too_large(&idle(), Some("Plan".into())))
        );
        f.clock
            .store(NOW + SYNC_ACTIVITY_DEDUPE_MS, Ordering::SeqCst);
        assert!(f.log.record_sync_status(&dump));

        let messages: Vec<String> = f
            .lines()
            .iter()
            .map(|(line, _, _)| {
                let value: serde_json::Value = serde_json::from_str(line).unwrap();
                value["message"].as_str().unwrap().to_owned()
            })
            .collect();
        assert_eq!(messages, ["Server log dump", "Plan", "Server log dump"]);
    }

    /// A normal push's statuses, and every other failure, leave the log as it is.
    #[test]
    fn a_status_that_is_not_note_too_large_records_nothing() {
        let f = Fixture::new();
        let mut syncing = idle();
        syncing.status = SyncStatusValue::Syncing;
        syncing.pending_count = 3;
        let mut failed = idle();
        failed.status = SyncStatusValue::Error;
        failed.error = Some("Storage quota exceeded".into());
        failed.error_category = Some(SyncErrorCategory::StorageQuotaExceeded);
        for status in [syncing, idle(), failed] {
            assert!(!f.log.record_sync_status(&status), "{status:?}");
        }
        assert!(f.lines().is_empty());
    }

    /// No vault open: nothing is recorded.
    #[test]
    fn no_open_vault_records_nothing() {
        let log = ActivityLog::with_clock(|| NOW);
        assert!(!log.record_sync_status(&note_too_large(&idle(), Some("Plan".into()))));
        let going = std::env::temp_dir().join("report.pdf");
        assert!(!log.record_sync_event(&download_failed(&going.to_string_lossy())));
    }

    fn failed(disk_path: &str, direction: AttachmentDirection) -> SyncEvent {
        SyncEvent::AttachmentFailed {
            note_id: "note-1".into(),
            disk_path: disk_path.into(),
            error: "attachment file: os error 32".into(),
            direction,
            category: None,
            reason: None,
        }
    }

    fn download_failed(disk_path: &str) -> SyncEvent {
        failed(disk_path, AttachmentDirection::Download)
    }

    /// The event the attachment runners send for a download that did not land
    /// (`failures.rs::record_failed`): one entry with the bytes Electron's `recordActivity` writes,
    /// so the toast's Details opens on it (#3535).
    #[test]
    fn a_failed_download_is_one_failed_sync_entry_named_by_its_vault_path() {
        let f = Fixture::new();
        let going = f.dir.path().join("attachments").join("report.pdf");
        assert!(
            f.log
                .record_sync_event(&download_failed(&going.to_string_lossy()))
        );

        let lines = f.lines();
        let [(line, id, at)] = lines.as_slice() else {
            panic!("{lines:?}")
        };
        assert_eq!(
            line,
            &format!(
                r#"{{"v":1,"id":"{id}","at":"{at}","kind":"failed","source":"sync","path":"attachments/report.pdf","reason":"attachment-download-failed","message":"attachment file: os error 32"}}"#
            )
        );
    }

    /// A download the re-drive keeps failing is recorded once per six hours; a file outside the
    /// vault is named by its file name.
    #[test]
    fn a_download_failing_every_re_drive_is_recorded_once_per_window() {
        let f = Fixture::new();
        let going = f.dir.path().join("report.pdf");
        let event = download_failed(&going.to_string_lossy());
        assert!(f.log.record_sync_event(&event));
        f.clock
            .store(NOW + SYNC_ACTIVITY_DEDUPE_MS - 1, Ordering::SeqCst);
        assert!(!f.log.record_sync_event(&event));
        let outside = tempfile::tempdir().unwrap();
        let elsewhere = outside.path().join("elsewhere.wav");
        assert!(
            f.log
                .record_sync_event(&download_failed(&elsewhere.to_string_lossy()))
        );

        let paths: Vec<String> = f
            .lines()
            .iter()
            .map(|(line, _, _)| {
                let value: serde_json::Value = serde_json::from_str(line).unwrap();
                value["path"].as_str().unwrap().to_owned()
            })
            .collect();
        assert_eq!(paths, ["report.pdf", "elsewhere.wav"]);
    }

    fn upload_failed(
        disk_path: &str,
        category: Option<SyncErrorCategory>,
        error: &str,
    ) -> SyncEvent {
        SyncEvent::AttachmentFailed {
            note_id: "note-1".into(),
            disk_path: disk_path.into(),
            error: error.into(),
            direction: AttachmentDirection::Upload,
            category,
            reason: None,
        }
    }

    /// A file over the plan limit (`runners.rs:142-153`) is one `file-too-large` entry in
    /// Problems with its vault-relative path, and retries inside the window do not duplicate it.
    #[test]
    fn a_file_too_large_upload_is_one_failed_sync_entry_deduped_across_retries() {
        let f = Fixture::new();
        let rel = "attachments/note-1/big.bin";
        let event = upload_failed(
            rel,
            Some(SyncErrorCategory::FileTooLarge),
            "the file is larger than the plan allows",
        );
        assert!(f.log.record_sync_event(&event));
        f.clock
            .store(NOW + SYNC_ACTIVITY_DEDUPE_MS - 1, Ordering::SeqCst);
        assert!(
            !f.log.record_sync_event(&event),
            "a retry inside the 6h window must not duplicate the Problems row"
        );

        let lines = f.lines();
        let [(line, id, at)] = lines.as_slice() else {
            panic!("{lines:?}")
        };
        assert_eq!(
            line,
            &format!(
                r#"{{"v":1,"id":"{id}","at":"{at}","kind":"failed","source":"sync","path":"{rel}","reason":"file-too-large","message":"the file is larger than the plan allows"}}"#
            )
        );
    }

    /// An upload failure without `FileTooLarge` (such as a local size cap or stuck upload) keeps
    /// `attachment-upload-failed` and its own dedupe key.
    #[test]
    fn a_generic_upload_failure_records_attachment_upload_failed() {
        let f = Fixture::new();
        let rel = "attachments/note-1/huge.bin";
        let event = upload_failed(rel, None, "file exceeds 500 MiB limit");
        assert!(f.log.record_sync_event(&event));
        assert!(!f.log.record_sync_event(&event));

        let lines = f.lines();
        let [(line, id, at)] = lines.as_slice() else {
            panic!("{lines:?}")
        };
        assert_eq!(
            line,
            &format!(
                r#"{{"v":1,"id":"{id}","at":"{at}","kind":"failed","source":"sync","path":"{rel}","reason":"attachment-upload-failed","message":"file exceeds 500 MiB limit"}}"#
            )
        );
    }
}
