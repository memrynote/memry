//! A folder the watcher saw appear or stay gone, handed to the identity, which owns the folder
//! records (`NoteIdentity::folder_found`, `NoteIdentity::folder_gone`). Applied under the lane,
//! so the app's own folder move or delete is over or not begun when the records are read.

use super::{Applier, SCOPE, Step};

impl Applier {
    pub(super) fn folder_found(&self, path: &str) -> Step {
        match self.identity.folder_found(&self.ctx(), path) {
            Ok(()) => Step::Done,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder made outside the app got no record, retried: {error}"
                );
                Step::Retry(path.to_owned())
            }
        }
    }

    pub(super) fn folder_gone(&self, path: &str) -> Step {
        match self.identity.folder_gone(&self.ctx(), path) {
            Ok(()) => Step::Done,
            Err(error) => {
                tracing::warn!(
                    scope = SCOPE,
                    "a folder removed outside the app keeps its records, retried: {error}"
                );
                Step::Retry(path.to_owned())
            }
        }
    }
}
