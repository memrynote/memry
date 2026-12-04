//! What the vault commands hand the renderer: `VaultStatus` and `SelectVaultResponse` of
//! `packages/contracts/src/vault-api.ts`.

use std::sync::atomic::Ordering;

use serde::{Deserialize, Serialize};

use super::{CreateOrOpenError, Session, SessionError, SessionStatus, VaultOpened};
use crate::notes::index::IndexProgress;
use crate::registry::{StoredVault, VaultInfo};

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultStatus {
    pub is_open: bool,
    pub path: Option<String>,
    pub is_indexing: bool,
    /// 0 to 100.
    pub index_progress: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_built: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub index_total: Option<u32>,
    pub error: Option<String>,
    /// The folder the last open refused as holding the previous app's data that was never
    /// moved, for "Move this vault now" (`vault_move_electron`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub not_moved: Option<String>,
    /// What the open's sweep of interrupted folder moves did, while that vault is open.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub moves_recovered: Option<MovesRecovered>,
    /// Higher is newer. The window receives statuses as events and as `vault_get_status`
    /// answers, which travel apart, so it keeps the one with the higher revision. The shell sets
    /// it; [`From<SessionStatus>`] leaves it at 0.
    pub revision: u32,
}

/// What the open's sweep of interrupted folder moves did ([`crate::vault::move_journal`]), for
/// the notice the renderer shows once per `id`. Counts only: the folders' names are the user's.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct MovesRecovered {
    /// New for each open that swept something, so each notice shows once.
    pub id: String,
    /// Moves this app journaled that were put back where they were.
    pub undone: u32,
    /// Notes that came back beside the note that took their name, as `<name> (conflict copy)`.
    pub conflict_copies: u32,
    /// `(incomplete move)` folders holding what an undone move could not put back.
    pub kept_folders: u32,
    /// Hidden folders of a move no usable record names (Electron's, a newer build's), shown as
    /// `(incomplete move)` folders: nothing was undone, the notes are only in sight again.
    pub shown_folders: u32,
}

impl VaultStatus {
    /// The status while the index works ([`crate::notes::index::NoteIndex::indexing`]):
    /// indexing, at its last step, as Electron's open-time build, `reindex` and
    /// `emitIndexProgress` set it. Electron sets counts only from a step with files, so `0` of
    /// `0` (nothing reported yet) reads "Indexing…" without them.
    pub fn with_indexing(mut self, step: Option<IndexProgress>) -> Self {
        if let Some(IndexProgress { built, total }) = step.filter(|_| self.is_open) {
            let count = |n: usize| u32::try_from(n).unwrap_or(u32::MAX);
            self.is_indexing = true;
            self.index_progress = count(
                (built.min(total) * 100 + total / 2)
                    .checked_div(total)
                    .unwrap_or(0),
            );
            if total > 0 {
                self.index_built = Some(count(built));
                self.index_total = Some(count(total));
            }
        }
        self
    }

    /// The status to send again when what the note index does changed: none while no vault is
    /// open, whose statuses are the session's own, or once the app quits (no status reaches the
    /// window after [`Session::begin_shutdown`], as for the session's own).
    pub fn resend(session: &Session, indexing: Option<IndexProgress>) -> Option<Self> {
        if session.inner.shutdown.load(Ordering::SeqCst) {
            return None;
        }
        let status = session.status();
        status
            .is_open
            .then(|| Self::from(status).with_indexing(indexing))
    }
}

impl From<SessionStatus> for VaultStatus {
    /// Not indexing: [`VaultStatus::with_indexing`] adds what the index does.
    fn from(status: SessionStatus) -> Self {
        Self {
            is_open: status.is_open,
            path: status.path,
            is_indexing: false,
            index_progress: 0,
            index_built: None,
            index_total: None,
            error: status.error,
            not_moved: status.not_moved,
            moves_recovered: status.moves_recovered,
            revision: 0,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SelectVaultResponse {
    pub success: bool,
    pub vault: Option<VaultInfo>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    /// `already-exists` or `invalid-name`; absent on success and on other failures.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
}

impl SelectVaultResponse {
    pub fn failure(message: impl Into<String>) -> Self {
        Self {
            success: false,
            vault: None,
            error: Some(message.into()),
            error_code: None,
        }
    }

    /// The folder picker was cancelled.
    pub fn no_folder() -> Self {
        Self::failure("No folder selected")
    }
}

/// `createVaultInfo` of Electron: the registry entry, without the fields only `vault:get-all`
/// computes.
fn info_of(stored: StoredVault) -> VaultInfo {
    VaultInfo {
        path: stored.path,
        name: stored.name,
        note_count: stored.note_count,
        task_count: stored.task_count,
        last_opened: stored.last_opened,
        is_default: stored.is_default,
        vault_uuid: stored.vault_uuid,
        is_missing: None,
        accent_color: None,
        icon: None,
    }
}

/// The vocabulary of the renderer's `IndexRecoveredEvent.reason`: `missing` for a first open
/// (nothing was repaired, the notice stays quiet) and `corrupt` for every repair.
pub fn index_recovery_reason(core_reason: &str) -> &'static str {
    if core_reason == memry_core::storage::index_db::MISSING_REASON {
        "missing"
    } else {
        "corrupt"
    }
}

pub fn open_response(outcome: Result<VaultOpened, SessionError>) -> SelectVaultResponse {
    match outcome {
        Ok(opened) => {
            let vault = opened.stored.map(info_of).or_else(|| {
                // The registry write failed (logged); the vault is open all the same.
                Some(VaultInfo {
                    path: opened.vault.path.to_string_lossy().into_owned(),
                    name: opened.vault.name.clone(),
                    note_count: 0,
                    task_count: 0,
                    last_opened: String::new(),
                    is_default: false,
                    vault_uuid: None,
                    is_missing: None,
                    accent_color: None,
                    icon: None,
                })
            });
            SelectVaultResponse {
                success: true,
                vault,
                error: None,
                error_code: None,
            }
        }
        Err(error) => SelectVaultResponse::failure(error.to_string()),
    }
}

pub fn create_response(outcome: Result<VaultOpened, CreateOrOpenError>) -> SelectVaultResponse {
    match outcome {
        Ok(opened) => open_response(Ok(opened)),
        Err(CreateOrOpenError::Create(error)) => SelectVaultResponse {
            error_code: error.code().map(str::to_owned),
            ..SelectVaultResponse::failure(error.to_string())
        },
        Err(CreateOrOpenError::Open(error)) => open_response(Err(error)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::session::fixture::*;

    #[test]
    fn a_taken_name_answers_already_exists_and_a_bad_one_invalid_name() {
        let f = fixture();
        let parent = f.vault("parent");
        std::fs::create_dir(parent.join("Taken")).expect("taken");
        let taken = create_response(f.session.create(&parent, "Taken"));
        assert!(!taken.success && taken.vault.is_none());
        assert_eq!(taken.error_code.as_deref(), Some("already-exists"));
        let bad = create_response(f.session.create(&parent, ".hidden"));
        assert_eq!(bad.error_code.as_deref(), Some("invalid-name"));
        let ok = create_response(f.session.create(&parent, "Fresh"));
        assert!(ok.success && ok.error_code.is_none());
        assert_eq!(ok.vault.expect("vault").name, "Fresh");
    }

    #[test]
    fn a_new_vault_reports_its_index_as_missing_and_a_damaged_one_as_corrupt() {
        let f = fixture();
        let vault = f.vault("v");
        let rx = f.session.subscribe();
        f.session.open(&vault, OpenSource::Select).expect("open");
        let reasons = |events: Vec<SessionEvent>| -> Vec<&'static str> {
            events
                .into_iter()
                .filter_map(|e| match e {
                    SessionEvent::IndexRecovered { reason } => Some(index_recovery_reason(&reason)),
                    _ => None,
                })
                .collect()
        };
        assert_eq!(reasons(drain(&rx)), vec!["missing"]);
        f.session.close();
        let index = vault.join(".memry/core/index.db");
        let mut bytes = std::fs::read(&index).expect("read");
        bytes[..64].copy_from_slice(&[0xAB; 64]);
        std::fs::write(&index, bytes).expect("damage");
        f.session.open(&vault, OpenSource::Select).expect("reopen");
        assert_eq!(reasons(drain(&rx)), vec!["corrupt"]);
    }

    #[test]
    fn the_index_marks_an_open_vault_indexing_with_counts_once_a_step_has_files() {
        let open = |is_open| SessionStatus {
            is_open,
            path: Some("/v".into()),
            error: None,
            not_moved: None,
            moves_recovered: None,
        };
        let step = |built, total| Some(IndexProgress { built, total });
        let status = VaultStatus::from(open(true)).with_indexing(step(2, 3));
        assert!(status.is_indexing);
        assert_eq!(
            (
                status.index_progress,
                status.index_built,
                status.index_total
            ),
            (67, Some(2), Some(3))
        );
        // Before the first step, "Indexing…" (Electron's `indexingUnknown`), not `0 / 0`.
        let first = VaultStatus::from(open(true)).with_indexing(step(0, 0));
        assert!(first.is_indexing);
        assert_eq!(
            (first.index_progress, first.index_built, first.index_total),
            (0, None, None)
        );
        let start = VaultStatus::from(open(true)).with_indexing(step(0, 3));
        assert_eq!((start.index_built, start.index_total), (Some(0), Some(3)));
        assert_eq!(
            VaultStatus::from(open(true)).with_indexing(None),
            VaultStatus::from(open(true))
        );
        assert!(
            !VaultStatus::from(open(false))
                .with_indexing(step(1, 3))
                .is_indexing
        );
    }

    #[test]
    fn a_failed_switch_reads_as_the_electron_message() {
        let response = open_response(Err(SessionError::SwitchInProgress));
        assert_eq!(
            response.error.as_deref(),
            Some("A vault switch is already in progress")
        );
        assert!(!response.success);
    }
}
