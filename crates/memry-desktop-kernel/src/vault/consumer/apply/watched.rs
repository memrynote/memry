//! A watcher's change of a note's file, and the typing of the windows that have the note open
//! (`editor::typing`).

use std::sync::atomic::Ordering;

use super::super::rows::{Lane, RowError, RowStat};
use super::{Applier, SCOPE, Step};
use crate::editor::BARRIER_WAIT;
use crate::tasks::service::local_now;
use crate::vault::file_types::{FileType, extension, file_type_of_extension};
use crate::vault::note_file::{large_file_class, record_large_file};
use crate::vault::watch::VaultEvent;

impl Applier {
    /// The lane for `event`. The watcher reports a file again when told to forget it
    /// ([`Step::no_lane`]), but not a removal, a move or a vault fact it settled already: those
    /// wait for the lane.
    pub(super) fn event_lane(&self, event: &VaultEvent) -> Result<Lane<'_>, Step> {
        match event {
            VaultEvent::Added { path, .. } | VaultEvent::Changed { path, .. } => {
                (self.rows.lane_of(self.session)).map_err(|e| Step::no_lane(path, e))
            }
            other => (self.rows)
                .lane_owed(self.session, other.kind(), &|| self.stopped())
                .map_err(|_| Step::Done),
        }
    }

    pub(in crate::vault::consumer) fn stopped(&self) -> bool {
        self.stop.load(Ordering::Relaxed)
    }

    /// A change that feeds the note's document waits for the typing of its windows first
    /// (`hold_typing`): before the lane, so a window that does not answer holds up no write of
    /// the rows, and dropped after the change applied, so a window hears the release after the
    /// edit. A window refuses what is typed while it holds, so a file that is already the text
    /// its row names asks no window: the app's own write, which the watcher reads as a change
    /// once its echo's record is gone, or a change applied already. Asked for
    /// those, a window refused the typing of every save of a note with an inline tag (#3967).
    /// Either way the file is protected after, under the lane (`protected`).
    pub(super) fn watched_change(
        &self,
        mut lane: Lane<'_>,
        note_id: &str,
        path: &str,
        size: u64,
        modified_ms: i64,
    ) -> Step {
        if self.read_back(&mut lane, note_id, path, size) {
            self.protected(path);
            return Step::Done;
        }
        drop(lane);
        let _typing = self
            .editor
            .upgrade()
            .and_then(|editor| editor.hold_typing(note_id, BARRIER_WAIT));
        let mut lane = match self.rows.lane_of(self.session) {
            Ok(lane) => lane,
            Err(error) => return Step::no_lane(path, error),
        };
        let checkboxes = self.task_checkboxes(note_id);
        let step = self.changed(&mut lane, note_id, path, size, modified_ms, None);
        if let Some(before) = checkboxes {
            self.follow_task_checkboxes(note_id, &before, modified_ms);
        }
        self.protected(path);
        step
    }

    /// The checkbox of each task line in the note's body before the change reaches it; `None`
    /// without a feed (no edit reaches the body) or a body to read.
    fn task_checkboxes(&self, note_id: &str) -> Option<Vec<(String, bool)>> {
        match self.feed.as_ref()?.task_checkboxes(note_id) {
            Ok(states) => states,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the task lines were not read: {error}"
                );
                None
            }
        }
    }

    /// A task line the change ticked or unticked in the body completes or reopens its task
    /// (`reconcileTaskCheckboxesFromMarkdown`, `watcher.ts:1483`). Whatever the step came to:
    /// a body that took the file before a retry holds the flip already, and its retry finds
    /// nothing to compare. A body that did not take the file (it won over it) flipped nothing.
    fn follow_task_checkboxes(&self, note_id: &str, before: &[(String, bool)], modified_ms: i64) {
        let Some(feed) = &self.feed else {
            return;
        };
        match feed.follow_task_checkboxes(note_id, before, modified_ms, local_now()) {
            Ok(followed) if !followed.is_empty() => {
                tracing::info!(
                    scope = SCOPE,
                    note_id,
                    count = followed.len(),
                    "tasks followed their checkboxes in the file"
                );
            }
            Ok(_) => {}
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    note_id,
                    "the task lines were not followed: {error}"
                );
            }
        }
    }

    /// Whether the markdown file at `path` is the text the note's row names, as `changed` reads
    /// it back; the row then records the read.
    fn read_back(&self, lane: &mut Lane<'_>, note_id: &str, path: &str, size: u64) -> bool {
        let Ok(Some(row)) = lane.files().by_id(note_id) else {
            return false;
        };
        if row.path != path {
            return false;
        }
        let Some(file_type) = file_type_of_extension(&extension(path)) else {
            return false;
        };
        let Ok(Some(file)) = self.read(path, file_type) else {
            return false;
        };
        if row.content_hash.as_deref() != Some(file.hash.as_str()) {
            return false;
        }
        record_large_file(lane.files(), note_id, large_file_class(&file.raw).is_some());
        refresh_read_back(lane, note_id, path, size, file.hash);
        true
    }
}

/// A file read back as recorded: the row's time moves on, so the walk does not read it again,
/// unless the body moved since (a pass a crash cut short): then the note stays behind its body
/// for the reconcile.
pub(super) fn refresh_read_back(
    lane: &mut Lane<'_>,
    note_id: &str,
    path: &str,
    size: u64,
    hash: String,
) {
    let stat = RowStat {
        file_type: FileType::Markdown,
        size,
        content_hash: Some(hash.clone()),
        file_hash: Some(hash),
    };
    if let Err(error) = lane.refresh(note_id, path, stat) {
        tracing::warn!(scope = SCOPE, note_id, "the row was not refreshed: {error}");
    }
}

impl Step {
    /// The file at `path` whose lane was not taken: a lane another process holds past the wait
    /// is retried at the path, which the watcher then reports again; a closed vault's is done.
    pub(in crate::vault::consumer) fn no_lane(path: &str, error: RowError) -> Self {
        match error {
            RowError::Busy => {
                tracing::warn!(scope = SCOPE, path, "the file is retried: {error}");
                Self::Retry(path.to_owned())
            }
            _ => Self::Done,
        }
    }
}
