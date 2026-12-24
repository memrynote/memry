//! Desktop's write-time inbox indexing (`upsertInboxItem`, `search-projector.ts`). iOS finds
//! captures through the reindex pass, so this is not on the FFI surface.

use super::Search;
use crate::api::errors::StorageError;
use crate::domain::search;

impl Search {
    /// Re-indexes one capture in `fts_inbox` after a write, so it is findable before the
    /// next reindex pass.
    pub fn refresh_inbox_item(&self, id: &str) -> Result<(), StorageError> {
        let index = self.index.clone();
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| search::inbox::upsert(data, index, id))
        })
    }
}
