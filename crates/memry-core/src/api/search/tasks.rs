//! Desktop's write-time task indexing (`upsertTask` and `deleteFtsTask` on `task.upserted` and
//! `task.deleted`, `search-projector.ts:104-118,587-591`). The vault's desktop search hears every
//! task write ([`crate::storage::task_writes`]); iOS finds tasks through the reindex pass, so
//! this is not on the FFI surface.

use super::Search;
use crate::api::errors::StorageError;
use crate::domain::search;
use crate::storage::task_writes::TaskObserver;

impl Search {
    /// Re-indexes `task_ids` in `fts_tasks` from the committed rows, so a written task is
    /// findable, under its new title, or gone before the next reindex pass.
    pub fn refresh_tasks(&self, task_ids: &[String]) -> Result<(), StorageError> {
        let index = self.index.clone();
        self.data.read_blocking(|data| {
            index.call_blocking(|index| search::refresh_tasks(data, index, task_ids))
        })
    }
}

/// A failed refresh is logged: the write landed, and the next reindex pass writes the rows.
impl TaskObserver for Search {
    fn tasks_written(&self, task_ids: &[String]) {
        if let Err(error) = self.refresh_tasks(task_ids) {
            eprintln!(
                "memry-core: {} written tasks not refreshed in search: {error}",
                task_ids.len()
            );
        }
    }
}
