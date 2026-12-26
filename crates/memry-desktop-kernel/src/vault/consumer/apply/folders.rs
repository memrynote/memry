//! A folder the watcher saw appear or stay gone, handed to the identity, which owns the folder
//! records (`NoteIdentity::folder_found`, `NoteIdentity::folder_gone`,
//! `NoteIdentity::reconcile_folders`). Applied under the lane, so the app's own folder move or
//! delete is over or not begun when the records are read.

use super::super::Applied;
use super::super::rows::Lane;
use super::{Applier, SCOPE, Step};

impl Applier {
    pub(super) fn folder_found(&self, lane: &mut Lane<'_>, path: &str) -> Step {
        match self.identity.folder_found(&self.ctx(), path) {
            Ok(changed) => {
                if changed {
                    lane.publish(Applied::FolderChanged {
                        path: path.to_owned(),
                    });
                }
                Step::Done
            }
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder made outside the app got no record, retried: {error}"
                );
                Step::Retry(path.to_owned())
            }
        }
    }

    pub(super) fn folder_gone(&self, lane: &mut Lane<'_>, path: &str) -> Step {
        match self.identity.folder_gone(&self.ctx(), path) {
            Ok(changed) => {
                if changed {
                    lane.publish(Applied::FolderChanged {
                        path: path.to_owned(),
                    });
                }
                Step::Done
            }
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder removed outside the app keeps its records, retried: {error}"
                );
                Step::Retry(path.to_owned())
            }
        }
    }

    pub(in crate::vault::consumer) fn reconcile_folders_in_lane(
        &self,
        lane: &Lane<'_>,
        removals_withheld: bool,
    ) {
        match self
            .identity
            .reconcile_folders(&self.ctx(), removals_withheld)
        {
            Ok(tombstoned) => {
                for path in tombstoned {
                    lane.publish(Applied::FolderChanged { path });
                }
            }
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "offline folder delete reconciliation failed: {error}"
                );
            }
        }
    }

    pub(in crate::vault::consumer) fn refresh_observed_folders(&self) {
        let stopped = || self.stopped();
        let lane = (self.rows).lane_owed(self.session, "folder refresh", &stopped);
        if let Ok(lane) = lane {
            match self.identity.refresh_observed_folders(&self.ctx()) {
                Ok(changed) => {
                    for path in changed {
                        lane.publish(Applied::FolderChanged { path });
                    }
                }
                Err(error) => {
                    tracing::warn!(
                        scope = SCOPE,
                        "post-rescan folder observation refresh failed: {error}"
                    );
                }
            }
        }
    }
}
