use std::path::Path;
use std::sync::Arc;

use super::Vault;
use crate::api::errors::StorageError;
use crate::api::task_store::StatusFollow;
use crate::crypto::agent_envelope::AtRestKey;
use crate::storage::recovery::MissingQuarantine;
use crate::storage::{OpenOptions, open_data_reporting};

impl Vault {
    /// [`Vault::open`] with explicit [`OpenOptions`], for desktop. Not on the FFI surface.
    ///
    /// Desktop's session opens with `verify_integrity: true` because it also offers the
    /// recovery that a `Corrupt` result needs; iOS keeps the default open. The vault's id is
    /// the one stored in `meta.vault.id` (minted on first open, see
    /// [`crate::storage::vault_identity`]), not a caller-supplied label, so it does not
    /// change when the folder moves.
    pub fn open_with(directory: String, options: OpenOptions) -> Result<Self, StorageError> {
        Self::open_reporting(directory, options, MissingQuarantine::report)
    }

    /// Reports a missing quarantine to the shell opening the vault.
    pub fn open_reporting(
        directory: String,
        options: OpenOptions,
        warn: impl FnOnce(MissingQuarantine),
    ) -> Result<Self, StorageError> {
        let (db, integrity_deferred) =
            open_data_reporting(&Path::new(&directory).join("data.db"), options, warn)?;
        let id = db.call_blocking(crate::storage::vault_identity::resolve)?;
        reconcile_pdf_sidecars_on_open(&db, &directory)?;
        Ok(Self {
            id,
            db,
            reindexing: Arc::default(),
            directory,
            #[cfg(feature = "markdown")]
            editor: std::sync::OnceLock::new(),
            excluded: Default::default(),
            at_rest_key: AtRestKey::default(),
            task_status: StatusFollow::default(),
            integrity_deferred,
        })
    }

    /// True when [`Vault::open_reporting`] deferred synchronous `PRAGMA quick_check(1)`
    /// because a valid clean-close sentinel matched `data.db`. Not on the FFI surface.
    pub fn integrity_deferred(&self) -> bool {
        self.integrity_deferred
    }
}

pub(super) fn reconcile_pdf_sidecars_on_open(
    db: &crate::storage::Db,
    directory: &str,
) -> Result<(), StorageError> {
    let sidecar_dir = crate::domain::pdf_highlights::resolve_sidecar_dir(Path::new(directory));
    if !sidecar_dir.is_dir() {
        return Ok(());
    }
    let now_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis() as i64)
        .unwrap_or_default();
    db.call_blocking(move |conn| {
        crate::domain::pdf_highlights::reconcile_sidecars(conn, &sidecar_dir, None, now_ms)
            .map(drop)
    })
}
