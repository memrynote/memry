//! The activity log's share of the watcher's facts, as `watcher.ts` records them: a watched
//! file that got a new note, a move, a deletion that deleted its note, a file of a type the
//! vault does not open, and one it could not read. What the open walk found goes into its
//! [`ScanActivity`], which the walk records as `recordScanActivity` does once it ended.

use super::apply::{Applier, SCOPE, Step};
use super::rows::Lane;
use crate::vault::activity::{
    ActivityInput, ActivityKind, ActivitySource, ScanActivity, UNREADABLE_REPORT_MS, failure_key,
};
use crate::vault::watch::VaultEvent;

impl Applier {
    /// A fact that changes no row. A vault the identity leaves as it is gets none of these
    /// entries, nor the walk's: they name files that have no note.
    pub(super) fn report(&self, event: &VaultEvent) {
        let (path, unreadable) = match event {
            VaultEvent::Unsupported { path } => (path, None),
            VaultEvent::Unreadable { path, reason } => (path, Some(reason)),
            _ => return,
        };
        if self.leaves_vault() {
            return;
        }
        match unreadable {
            None => {
                self.activity
                    .record_skipped(&self.root, path, ActivitySource::Watcher);
            }
            Some(reason) => {
                self.activity.record(
                    &self.root,
                    ActivityInput::new(ActivityKind::Failed, ActivitySource::Watcher)
                        .path(path.as_str())
                        .reason("read-failed")
                        .message(reason.as_str())
                        .dedupe(failure_key("read-failed", path), UNREADABLE_REPORT_MS),
                );
            }
        }
    }

    /// A file that got its note. Only a new one is `added`, as Electron records an add no note
    /// claimed: a watched file's at once, a walked file's in the walk's `scan`. The watcher is
    /// told a watched file's note, since its report of the file named none (#5579).
    pub(super) fn report_found(
        &self,
        path: &str,
        note_id: &str,
        created: bool,
        scan: Option<&mut ScanActivity>,
    ) {
        match scan {
            Some(scan) if created => scan.add(path),
            Some(_) => {}
            None => {
                if let Some(watch) = &self.watch {
                    watch.named(path.to_owned(), note_id.to_owned());
                }
                if created {
                    self.activity.record(
                        &self.root,
                        ActivityInput::new(ActivityKind::Added, ActivitySource::Watcher).path(path),
                    );
                }
            }
        }
    }

    /// A watched file at its row's path: the watcher's report of it names the row's note from
    /// now on. A file put back where a kept note's row stayed was reported new, naming no note,
    /// so the row going with the file's folder left it reported, never new again (#5579).
    pub(super) fn found_at_row(
        &self,
        lane: &mut Lane<'_>,
        note_id: &str,
        path: &str,
        size: u64,
        modified_ms: i64,
        scan: Option<&mut ScanActivity>,
    ) -> Step {
        if scan.is_none()
            && let Some(watch) = &self.watch
        {
            watch.named(path.to_owned(), note_id.to_owned());
        }
        self.changed(lane, note_id, path, size, modified_ms, scan)
    }

    /// What the open walk found (`recordScanActivity`), but in a vault the identity leaves as
    /// it is: its activity log is not written.
    pub(super) fn report_scan(&self, scan: &ScanActivity) {
        if !self.leaves_vault() {
            self.activity.record_scan(&self.root, scan, scan.mode());
        }
    }

    fn leaves_vault(&self) -> bool {
        self.identity.leaves_vault(&self.ctx())
    }

    /// A removed file whose note was deleted.
    pub(super) fn report_removed(&self, path: &str) {
        self.activity.record(
            &self.root,
            ActivityInput::new(ActivityKind::Removed, ActivitySource::Watcher).path(path),
        );
    }

    pub(super) fn report_renamed(&self, old_path: &str, new_path: &str) {
        self.activity.record(
            &self.root,
            ActivityInput::new(ActivityKind::Renamed, ActivitySource::Watcher)
                .path(new_path)
                .old_path(old_path),
        );
    }
}

/// A walked file that is there and whose read failed (`failure`, the error). A watcher's fact
/// reports nothing here: the watcher reports a file it could not read itself (`Unreadable`).
pub(super) fn report_unread(scan: Option<&mut ScanActivity>, path: &str, failure: Option<String>) {
    if let (Some(scan), Some(message)) = (scan, failure) {
        scan.fail(path, "read-failed", Some(message));
    }
}

pub(super) fn log_watch(event: &VaultEvent) {
    match event {
        VaultEvent::WatchFailed { limit, .. } => {
            tracing::warn!(scope = SCOPE, limit, "the vault watcher failed");
        }
        VaultEvent::Unreachable | VaultEvent::Reachable => {
            tracing::warn!(
                scope = SCOPE,
                kind = event.kind(),
                "vault reachability changed"
            );
        }
        other => tracing::debug!(scope = SCOPE, kind = other.kind()),
    }
}
