//! [`SessionError`]: why an open, switch, close or repair failed.

use memry_core::api::errors::StorageError;

use crate::error::{CoreError, FailureKind};
use crate::registry::RegistryError;

#[derive(Debug, thiserror::Error)]
pub enum SessionError {
    /// The folder cannot hold a vault: not a directory, or not writable.
    #[error("{0}")]
    Invalid(String),
    /// `data.db` is damaged, or an earlier recovery never finished. Nothing was changed; the
    /// shell asks the user and calls [`Session::repair`](super::Session::repair).
    #[error("the vault database is damaged: {path}")]
    Corrupt { path: String },
    #[error(transparent)]
    Storage(#[from] StorageError),
    #[error(transparent)]
    Registry(#[from] RegistryError),
    #[error("A vault switch is already in progress")]
    SwitchInProgress,
    #[error("a vault is already open; close or switch it first")]
    AlreadyOpen,
    /// A thread of the previous session (a close hook past its deadline, a projection lane)
    /// may still hold this vault's databases. Reopening or repairing it now would race it.
    #[error("the vault at {0} is still held by a thread that did not stop; restart the app")]
    Held(String),
    /// The folder a new vault was to be made in exists already: it appeared after the caller
    /// picked the name, so it is someone else's and stays untouched.
    #[error("A folder already exists at {0}")]
    FolderExists(String),
    /// The [`VaultMigrator`](super::VaultMigrator) refused the folder: the previous app's data
    /// has not moved into it yet. Never a verdict on the vault, so a startup open keeps it current and tries again.
    #[error("{0}")]
    NotMigrated(String),
    /// The [`VaultMigrator`](super::VaultMigrator) refused the folder at `0` as holding the
    /// previous app's data that its first-launch run never listed (a vault back at another
    /// path, a copied-in folder): [`Session::move_electron`](super::Session::move_electron)
    /// moves it. The text is the key of the message the renderer shows.
    #[error("errors:vault.electronNotMoved")]
    NotMoved(String),
}

impl CoreError for SessionError {
    fn kind_and_code(&self) -> (FailureKind, &'static str) {
        match self {
            Self::Invalid(_) => (FailureKind::Invalid, "invalid_vault"),
            Self::Corrupt { .. } => (FailureKind::Recovery, "storage_corrupt"),
            Self::Storage(error) => error.kind_and_code(),
            Self::Registry(_) => (FailureKind::Storage, "registry_failed"),
            Self::SwitchInProgress => (FailureKind::Invalid, "switch_in_progress"),
            Self::AlreadyOpen => (FailureKind::Invalid, "vault_already_open"),
            Self::Held(_) => (FailureKind::Locked, "vault_held"),
            Self::FolderExists(_) => (FailureKind::Invalid, "vault_folder_exists"),
            Self::NotMigrated(_) => (FailureKind::Invalid, "vault_not_migrated"),
            Self::NotMoved(_) => (FailureKind::Invalid, "vault_not_moved"),
        }
    }
}
