//! The desktop's and the command line's [`Search`] opens on [`Vault`]. Not on the FFI surface.

use std::sync::Arc;

use crate::api::errors::StorageError;
use crate::api::search::Search;
use crate::api::vault::Vault;
use crate::storage::task_writes::TaskObserver;
use crate::sync::attachments::queue::VaultFiles;

impl Vault {
    /// [`Vault::search`] for a process that is not the index's owner (the command line beside
    /// a running app): an `index.db` that needs a rebuild is an error and stays in place, so
    /// only the app ever sets it aside. `files` is the shell's reader of this vault's files
    /// (memry-desktop `DesktopVaultFiles`), through which the index reads a note the app has not
    /// fed (`domain::search::unfed_file`). Not on the FFI surface.
    #[doc(hidden)]
    pub fn search_keeping_index(
        &self,
        files: Option<Arc<dyn VaultFiles>>,
    ) -> Result<Arc<Search>, StorageError> {
        Ok(Arc::new(Search::over_keeping(
            self.db.clone(),
            Arc::clone(&self.reindexing),
            &self.directory,
            files,
        )?))
    }

    /// [`Vault::search_keeping_index`] that also keeps `fts_tasks` in step with every task write
    /// on this vault while it lives, as [`Vault::search_reporting`] does for the app: a task the
    /// command line writes is findable in the app's search with no reindex. Not on the FFI
    /// surface.
    #[doc(hidden)]
    pub fn search_keeping_index_following_tasks(
        &self,
        files: Option<Arc<dyn VaultFiles>>,
    ) -> Result<Arc<Search>, StorageError> {
        let search = self.search_keeping_index(files)?;
        self.follow_tasks(&search)?;
        Ok(search)
    }

    /// [`Vault::search`] that also says why `index.db` was rebuilt (`None` when the file
    /// was reused or migrated in place), and keeps `fts_tasks` in step with every task write
    /// on this vault while it lives ([`crate::storage::task_writes`]). `files` as
    /// [`Vault::search_keeping_index`] takes it. Not on the FFI surface.
    pub fn search_reporting(
        &self,
        files: Option<Arc<dyn VaultFiles>>,
    ) -> Result<(Arc<Search>, Option<String>), StorageError> {
        self.search_reporting_with(files, false)
            .map(|(search, reason, _)| (search, reason))
    }

    /// [`Vault::search_reporting`] with explicit `trust_clean_close` for desktop's
    /// session open, returning `(search, rebuild_reason, index_integrity_deferred)`.
    pub fn search_reporting_with(
        &self,
        files: Option<Arc<dyn VaultFiles>>,
        trust_clean_close: bool,
    ) -> Result<(Arc<Search>, Option<String>, bool), StorageError> {
        // Desktop has no on-device semantic search (the `semantic` feature is iOS-only).
        let pass = Arc::clone(&self.reindexing);
        let (search, reason, deferred) = Search::over_reporting_with(
            self.db.clone(),
            pass,
            &self.directory,
            None,
            files,
            trust_clean_close,
        )?;
        let search = Arc::new(search);
        self.follow_tasks(&search)?;
        Ok((search, reason, deferred))
    }

    /// Registers `search` as the observer that keeps `fts_tasks` in step with this vault's task
    /// writes ([`crate::storage::task_writes`]). A vault has one.
    fn follow_tasks(&self, search: &Arc<Search>) -> Result<(), StorageError> {
        let observer: Arc<dyn TaskObserver> = search.clone();
        if !self.db.observe_tasks(Arc::downgrade(&observer)) {
            return Err(StorageError::Failed {
                what: "the vault's task writes already have a search".to_owned(),
            });
        }
        Ok(())
    }
}
