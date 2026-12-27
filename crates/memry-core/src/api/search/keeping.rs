//! The command line's [`Search`] beside a running app: an open that never sets `index.db`
//! aside, and a reindex that reports every count. Not on the FFI surface.

use std::path::PathBuf;
use std::sync::Arc;

use super::{Search, SharedPass, now_ms};
use crate::api::errors::StorageError;
use crate::domain::search;
use crate::storage::Db;
use crate::sync::attachments::queue::VaultFiles;

impl Search {
    /// [`Search::over`] over [`crate::storage::index_db::open_keeping`]: never sets
    /// `index.db` aside. Reads the vault's files through `files`.
    pub(crate) fn over_keeping(
        data: Db,
        pass: SharedPass,
        directory: &str,
        files: Option<Arc<dyn VaultFiles>>,
    ) -> Result<Self, StorageError> {
        let directory = PathBuf::from(directory);
        let opened = crate::storage::index_db::open_keeping(&directory.join("index.db"))?;
        Ok(Self {
            data,
            index: opened.db,
            pass,
            directory,
            semantic: None,
            files,
        })
    }

    /// [`Search::reindex`] with every count of the pass, inbox items included. For the command
    /// line's `vault reindex`. Not on the FFI surface.
    #[doc(hidden)]
    pub fn reindex_counts(&self) -> Result<search::Reindexed, StorageError> {
        let (index, files) = (self.index.clone(), self.files.clone());
        self.data.call_blocking(move |data| {
            index.call_blocking(|index| {
                search::reindex_until(data, index, files, now_ms(), &|| false)
                    .map(|done| done.unwrap_or_default())
            })
        })
    }

    /// Freshness-partitioned link and optional FTS mention scan for `memrynote-cli`
    /// `notes links` and `notes unlinked-mentions`. Not on the FFI surface.
    #[cfg(feature = "markdown")]
    #[doc(hidden)]
    pub fn cli_link_scan(
        &self,
        target_id: &str,
        fts_query: Option<&str>,
    ) -> Result<crate::domain::note_stats::IndexedLinkScan, StorageError> {
        let target_id = target_id.to_owned();
        let fts_query = fts_query.map(str::to_owned);
        let index = self.index.clone();
        self.data.read_blocking(move |data| {
            index.read_blocking(|index| {
                crate::domain::note_stats::cli_reads::scan_markdown_links(
                    data,
                    index,
                    &target_id,
                    fts_query.as_deref(),
                )
            })
        })
    }
}
