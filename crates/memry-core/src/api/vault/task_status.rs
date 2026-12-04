use std::sync::Arc;

use crate::api::errors::AuthError;
use crate::api::task_store::{StatusFollower, TaskStore};
use crate::seams::secure_store::SecureStore;

use super::Vault;

impl Vault {
    /// The desktop task surface ([`TaskStore`]). Not on the FFI
    /// surface; needs the keychain as [`Vault::tasks`] does.
    pub fn task_store(&self, store: &Arc<dyn SecureStore>) -> Result<TaskStore, AuthError> {
        TaskStore::over(self.db.clone(), store, self.task_status.clone())
    }

    /// Installs the shell's [`StatusFollower`]: every task write of this vault that refreshes
    /// header statuses ([`crate::domain::note_status::refresh`]) through the [`TaskStore`] or the
    /// [`crate::api::external_feed::ExternalFeed`] hands it the notes it reached, on the writer
    /// after the write committed. A later call replaces it. Not on the FFI surface: iOS notes
    /// have no files to follow.
    pub fn follow_task_status(&self, follower: StatusFollower) {
        self.task_status.set(follower);
    }
}
