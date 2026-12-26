//! The run's error and its check name, which the report's `failure.check` and telemetry's
//! `errorCode` carry.

use std::path::PathBuf;

use crate::electron_import::ImportError;
use crate::electron_import::secrets_import::SecretsError;

#[derive(Debug, thiserror::Error)]
pub enum RunError {
    #[error("Quit the previous MemryNote app, then start MemryNote again.")]
    ElectronRunning,
    /// A vault opened before the first-launch run finished.
    #[error(
        "MemryNote has not finished moving your data from the previous MemryNote app. Finish \
         moving your data first, then open this vault."
    )]
    NotMigrated,
    /// A folder with Electron data that the first-launch run did not list.
    #[error(
        "The vault at {vault} holds data from the previous MemryNote app that MemryNote did not \
         move. Keep using the previous MemryNote app for it."
    )]
    NotMoved { vault: String },
    /// A folder holding Electron's `data.db` and no core, on a machine with no Electron profile
    /// and no first-launch run (#6138): a copied or file-synced vault. Nothing here can import it,
    /// and the CLI refuses the same folder (`HeadlessOpen::NotMigrated`). The text is the key
    /// of the message the renderer shows (`extractErrorMessage` translates `errors:` keys).
    #[error("errors:vault.electronNotImported")]
    ElectronNotImported,
    /// "Re-import from this folder" on a vault whose core is not the empty Electron one any
    /// more (`reimport::offers_reimport`): nothing was changed.
    #[error("errors:vault.electronReimportUnavailable")]
    ReimportUnavailable,
    /// The empty core to replace holds `rows` the user made or queued there (a task, an inbox
    /// item, an outbox row): moving it aside would hide them, so nothing was changed (#6138).
    #[error("errors:vault.electronReimportHeld")]
    CoreHoldsData { rows: u64 },
    #[error(
        "There is not enough free space on {}: moving your data needs {needed} bytes and \
         {available} are free. Free some space and try again.",
        volume.display()
    )]
    DiskSpace {
        volume: PathBuf,
        needed: u64,
        available: u64,
    },
    /// The vault's `data.db` is not at the schema of the last Electron release.
    #[error(
        "The previous MemryNote app has not finished updating the vault at {vault}. Update the \
         previous app, open the vault in it once, quit it, then start MemryNote again."
    )]
    ElectronSchema {
        vault: String,
        found: Option<i64>,
        expected: &'static [i64],
    },
    #[error(
        "These vaults share one sync history, so MemryNote cannot move them: {}. Nothing was \
         changed. Keep using the previous MemryNote app for them.",
        paths.join(", ")
    )]
    SharedStore { paths: Vec<String> },
    #[error(
        "The vault at {vault} cannot be read now. Check that its drive is connected and try again."
    )]
    VaultUnreachable { vault: String },
    #[error(transparent)]
    Secrets(SecretsError),
    #[error("{vault}: {source}")]
    Vault {
        vault: String,
        #[source]
        source: ImportError,
    },
    #[error(transparent)]
    Import(#[from] ImportError),
}

impl RunError {
    /// The failing check or error kind: the report's `failure.check` and telemetry's
    /// `errorCode`. Never a path.
    pub fn check(&self) -> String {
        match self {
            Self::ElectronRunning => "electron-running".into(),
            Self::NotMigrated => "not-migrated".into(),
            Self::NotMoved { .. } => "not-moved".into(),
            Self::ElectronNotImported => "electron-not-imported".into(),
            Self::ReimportUnavailable => "reimport-unavailable".into(),
            Self::CoreHoldsData { .. } => "reimport-core-holds-data".into(),
            Self::DiskSpace { .. } => "disk-space".into(),
            Self::ElectronSchema { .. } => "electron-schema".into(),
            Self::SharedStore { .. } => "shared-store".into(),
            Self::VaultUnreachable { .. } => "vault-unreachable".into(),
            Self::Secrets(error) => format!("secrets:{}", secrets_code(error)),
            Self::Vault { source, .. } | Self::Import(source) => import_code(source),
        }
    }

    pub(super) fn vault(&self) -> Option<String> {
        match self {
            Self::ElectronSchema { vault, .. }
            | Self::VaultUnreachable { vault }
            | Self::NotMoved { vault }
            | Self::Vault { vault, .. } => Some(vault.clone()),
            _ => None,
        }
    }

    /// The journal day files a journal day refusal names, each joined to its vault when the
    /// refusal names one: what the migration page's advice for that check points the user to.
    /// Empty for every other error.
    pub fn day_files(&self) -> Vec<String> {
        let (vault, source) = match self {
            Self::Vault { vault, source } => (Some(vault.as_str()), source),
            Self::Import(source) => (None, source),
            _ => return Vec::new(),
        };
        let (ImportError::UnreadableJournalDay { day_files }
        | ImportError::UndrainedJournalDay { day_files, .. }) = source
        else {
            return Vec::new();
        };
        day_files
            .iter()
            .map(|rel| match vault {
                Some(vault) => rel
                    .split('/')
                    .fold(PathBuf::from(vault), |path, part| path.join(part))
                    .display()
                    .to_string(),
                None => rel.clone(),
            })
            .collect()
    }
}

fn secrets_code(error: &SecretsError) -> &'static str {
    match error {
        SecretsError::Read(_) => "read",
        SecretsError::DoneMarker(_) => "done-marker",
        SecretsError::Unreadable(_) => "unreadable",
        SecretsError::KeytarUnlisted(_) => "keytar-unlisted",
        SecretsError::Malformed { .. } => "malformed",
        SecretsError::DeviceKeyMismatch => "device_key_mismatch",
        SecretsError::KeyVerifierMismatch => "KeyVerifierMismatch",
        SecretsError::TargetOccupied { .. } => "target-occupied",
        SecretsError::Keychain(_) => "keychain",
        SecretsError::RollbackIncomplete { cause, .. } => secrets_code(cause),
    }
}

fn import_code(error: &ImportError) -> String {
    match error {
        ImportError::CheckFailed { check, .. } => format!("check-{check}"),
        ImportError::UnfinishedTagRename => "unfinished-tag-rename".into(),
        ImportError::ProfileInUse(_) => "electron-running".into(),
        ImportError::SourceSchema { .. } => "electron-schema".into(),
        ImportError::DeleteWithoutDevice => "delete-without-device".into(),
        ImportError::MalformedRow { .. } | ImportError::NonTextId { .. } => "malformed-row".into(),
        ImportError::CoreFileExists(_) => "core-file-exists".into(),
        ImportError::SourceChanged(_) => "source-changed".into(),
        ImportError::Io { .. } => "io".into(),
        ImportError::UnreadableJournalDay { .. } => "unreadable-journal-day".into(),
        ImportError::UndrainedJournalDay { .. } => "undrained-journal-day".into(),
        ImportError::LibraryKeyUnavailable { .. } => "library-key-unavailable".into(),
        ImportError::UnreadableCanvas { .. } => "unreadable-canvas".into(),
        _ => "import".into(),
    }
}

#[cfg(test)]
mod tests {
    use std::path::Path;

    use super::*;

    fn in_vault(source: ImportError) -> RunError {
        RunError::Vault {
            vault: "/vaults/Home".to_owned(),
            source,
        }
    }

    /// The migration page gives each journal day refusal its own advice, keyed by its check.
    #[test]
    fn a_journal_day_refusal_has_its_own_check() {
        let unreadable = in_vault(ImportError::UnreadableJournalDay {
            day_files: vec!["journal/2026-02-01.md".to_owned()],
        });
        let undrained = in_vault(ImportError::UndrainedJournalDay {
            foreign_ids: vec!["f".to_owned()],
            day_files: vec!["journal/2026-02-02.md".to_owned()],
        });
        assert_eq!(unreadable.check(), "unreadable-journal-day");
        assert_eq!(undrained.check(), "undrained-journal-day");
        let in_home = |rel: &str| {
            Path::new("/vaults/Home")
                .join("journal")
                .join(rel)
                .display()
                .to_string()
        };
        assert_eq!(unreadable.day_files(), [in_home("2026-02-01.md")]);
        assert_eq!(undrained.day_files(), [in_home("2026-02-02.md")]);
        assert!(
            in_vault(ImportError::DeleteWithoutDevice)
                .day_files()
                .is_empty()
        );
    }
}
