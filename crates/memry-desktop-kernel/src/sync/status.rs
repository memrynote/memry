//! The sync status the renderer shows (`GetSyncStatusResult` in `ipc-sync-ops.ts`), derived from
//! what the supervisor knows. Electron reports a sync that never started as `idle`
//! (`sync-core-handlers.ts:205-216`) and demotes an unpaid account to `local_only` (#2201,
//! `sync-state-manager.ts:79-89`); both are kept.

use memry_core::api::errors::StorageError;
use memry_core::storage::Db;
use memry_core::sync::outbox;
use memry_core::sync::state::SyncState;
use serde::Serialize;

use super::error_category::SyncErrorCategory;
use super::gate::{GateDecision, SyncNotStartedReason};

/// `SyncStatusValue`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "snake_case")]
pub enum SyncStatusValue {
    Idle,
    Syncing,
    Offline,
    Error,
    LocalOnly,
    Paused,
}

/// `GetSyncStatusResult`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SyncStatus {
    pub status: SyncStatusValue,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_sync_at: Option<i64>,
    pub pending_count: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_category: Option<SyncErrorCategory>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub offline_since: Option<i64>,
    /// The title of the note a `note_too_large` status names.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_note_title: Option<String>,
    /// Past every gate: this install syncs (`sync-eligibility.ts`). Not on the wire; the note
    /// sync state reads it.
    #[serde(skip)]
    #[specta(skip)]
    pub sync_eligible: bool,
}

/// What the status is derived from.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusFacts {
    pub gate: GateDecision,
    pub paused: bool,
    pub online: bool,
    pub syncing: bool,
    /// Where the last pass left the engine.
    pub engine: Option<SyncState>,
    /// The last pass's failure, as shown and as categorized.
    pub last_error: Option<(String, SyncErrorCategory)>,
    pub last_sync_at: Option<i64>,
    pub pending: u32,
    pub offline_since: Option<i64>,
    /// The keychain did not answer; sync waits on its retry ladder (`keychain-retry.ts`).
    pub keychain_unavailable: bool,
    /// The realtime socket was refused 426 or closed 4009.
    pub socket_version_incompatible: bool,
}

/// `KEYCHAIN_UNAVAILABLE_STATUS`'s message, a renderer translation key.
pub const KEYCHAIN_UNAVAILABLE: &str = "errors:sync.keychainUnavailable";

/// `errors:sync.deviceRevoked`, the message of a revoked device's status.
pub const DEVICE_REVOKED: &str = "errors:sync.deviceRevoked";

/// Message surfaced for `SyncErrorCategory::VersionIncompatible`.
pub const VERSION_INCOMPATIBLE: &str = "Update Memry to keep syncing changes";

/// The status of a revoked device once its supervisor stopped: Electron keeps the engine's
/// `error` / `device_revoked` until sign-out (`error-recovery-handler.ts:64-71`), with the queue
/// still counted. The last sync time died with the supervisor.
pub fn device_revoked(pending: u32) -> SyncStatus {
    SyncStatus {
        status: SyncStatusValue::Error,
        last_sync_at: None,
        pending_count: pending,
        error: Some(DEVICE_REVOKED.to_owned()),
        error_category: Some(SyncErrorCategory::DeviceRevoked),
        offline_since: None,
        error_note_title: None,
        sync_eligible: false,
    }
}

/// `pendingCount` read from the outbox now: every queued row, saturated to `u32`.
pub async fn pending_count(db: &Db) -> Result<u32, StorageError> {
    let depth = db.read(outbox::depth).await?;
    Ok(u32::try_from(depth).unwrap_or(u32::MAX))
}

/// The status with no supervisor running: Electron's `{ status: 'idle', pendingCount: 0 }`.
pub fn idle() -> SyncStatus {
    derive(&StatusFacts {
        gate: GateDecision::NotStarted(SyncNotStartedReason::Unavailable),
        paused: false,
        online: true,
        syncing: false,
        engine: None,
        last_error: None,
        last_sync_at: None,
        pending: 0,
        offline_since: None,
        keychain_unavailable: false,
        socket_version_incompatible: false,
    })
}

pub fn derive(facts: &StatusFacts) -> SyncStatus {
    use SyncStatusValue as V;
    let mut error = None;
    let status = match facts.gate {
        _ if facts.keychain_unavailable => {
            error = Some((
                KEYCHAIN_UNAVAILABLE.to_owned(),
                SyncErrorCategory::KeychainUnavailable,
            ));
            V::Error
        }
        GateDecision::NotStarted(SyncNotStartedReason::Unavailable) => V::Idle,
        GateDecision::NotStarted(_) => V::LocalOnly,
        GateDecision::Start if facts.paused => V::Paused,
        GateDecision::Start if !facts.online => V::Offline,
        GateDecision::Start if facts.syncing => V::Syncing,
        GateDecision::Start => match facts.engine {
            Some(SyncState::Unentitled) => V::LocalOnly,
            Some(SyncState::ReadOnly) => {
                error = Some((
                    "Sync writes are turned off for this app right now".to_owned(),
                    SyncErrorCategory::ServerError,
                ));
                V::Error
            }
            Some(SyncState::BlockedUpgrade) => {
                error = Some((
                    VERSION_INCOMPATIBLE.to_owned(),
                    SyncErrorCategory::VersionIncompatible,
                ));
                V::Error
            }
            _ if facts.last_error.is_some() => {
                error.clone_from(&facts.last_error);
                V::Error
            }
            _ if facts.socket_version_incompatible => {
                error = Some((
                    VERSION_INCOMPATIBLE.to_owned(),
                    SyncErrorCategory::VersionIncompatible,
                ));
                V::Error
            }
            _ => V::Idle,
        },
    };
    let (error, error_category) = error.unzip();
    SyncStatus {
        status,
        last_sync_at: facts.last_sync_at,
        pending_count: facts.pending,
        error,
        error_category,
        offline_since: (status == V::Offline)
            .then_some(facts.offline_since)
            .flatten(),
        error_note_title: None,
        sync_eligible: facts.gate == GateDecision::Start,
    }
}

/// Electron's one-shot status for a note a push gave up on as too large to sync, naming it when
/// its title is known (`emitNoteTooLarge`, `runtime.ts:230-250`; `reportItemTooLarge`,
/// `push-coordinator.ts:812-838`). Sent once over `current`, never kept as the loop's status.
pub fn note_too_large(current: &SyncStatus, title: Option<String>) -> SyncStatus {
    SyncStatus {
        status: SyncStatusValue::Error,
        error: Some("A note is too large to sync".to_owned()),
        error_category: Some(SyncErrorCategory::NoteTooLarge),
        offline_since: None,
        error_note_title: title.filter(|title| !title.is_empty()),
        ..current.clone()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use SyncStatusValue as V;

    fn started() -> StatusFacts {
        StatusFacts {
            gate: GateDecision::Start,
            paused: false,
            online: true,
            syncing: false,
            engine: Some(SyncState::Idle),
            last_error: None,
            last_sync_at: Some(5),
            pending: 2,
            offline_since: None,
            keychain_unavailable: false,
            socket_version_incompatible: false,
        }
    }

    #[test]
    fn an_unreadable_keychain_is_an_error_whatever_the_gate_says() {
        for gate in [
            GateDecision::Start,
            GateDecision::NotStarted(SyncNotStartedReason::Unavailable),
        ] {
            let status = derive(&StatusFacts {
                gate,
                keychain_unavailable: true,
                ..started()
            });
            assert_eq!(status.status, V::Error);
            assert_eq!(
                status.error_category,
                Some(SyncErrorCategory::KeychainUnavailable)
            );
            assert_eq!(status.error.as_deref(), Some(KEYCHAIN_UNAVAILABLE));
        }
    }

    #[test]
    fn a_sync_that_never_started_is_idle_and_a_gated_one_local_only() {
        let not = |reason| StatusFacts {
            gate: GateDecision::NotStarted(reason),
            ..started()
        };
        assert_eq!(
            derive(&not(SyncNotStartedReason::Unavailable)).status,
            V::Idle
        );
        for reason in [
            SyncNotStartedReason::VaultBinding,
            SyncNotStartedReason::VaultForeign,
            SyncNotStartedReason::Entitlement,
            SyncNotStartedReason::EncryptionSetupRequired,
        ] {
            assert_eq!(derive(&not(reason)).status, V::LocalOnly, "{reason:?}");
        }
    }

    #[test]
    fn paused_offline_and_syncing_in_that_order() {
        let all = StatusFacts {
            paused: true,
            online: false,
            syncing: true,
            offline_since: Some(9),
            ..started()
        };
        assert_eq!(derive(&all).status, V::Paused);
        let offline = derive(&StatusFacts {
            paused: false,
            ..all.clone()
        });
        assert_eq!(offline.status, V::Offline);
        assert_eq!(offline.offline_since, Some(9));
        assert_eq!(
            derive(&StatusFacts {
                paused: false,
                online: true,
                ..all
            })
            .status,
            V::Syncing
        );
    }

    #[test]
    fn blocked_engine_states_map_to_their_category() {
        let at = |state| {
            derive(&StatusFacts {
                engine: Some(state),
                ..started()
            })
        };
        assert_eq!(at(SyncState::Unentitled).status, V::LocalOnly);
        let read_only = at(SyncState::ReadOnly);
        assert_eq!(read_only.status, V::Error);
        assert_eq!(
            read_only.error_category,
            Some(SyncErrorCategory::ServerError)
        );
        let upgrade = at(SyncState::BlockedUpgrade);
        assert_eq!(
            upgrade.error_category,
            Some(SyncErrorCategory::VersionIncompatible)
        );
    }

    #[test]
    fn a_failed_pass_is_an_error_with_its_category_and_serializes_as_the_contract() {
        let failed = derive(&StatusFacts {
            engine: Some(SyncState::Failed),
            last_error: Some(("rate limited".into(), SyncErrorCategory::RateLimited)),
            ..started()
        });
        assert_eq!(
            serde_json::to_value(&failed).unwrap(),
            serde_json::json!({
                "status": "error",
                "lastSyncAt": 5,
                "pendingCount": 2,
                "error": "rate limited",
                "errorCategory": "rate_limited",
            })
        );
        let idle = serde_json::to_value(derive(&started())).unwrap();
        assert_eq!(
            idle,
            serde_json::json!({"status": "idle", "lastSyncAt": 5, "pendingCount": 2})
        );
    }

    #[test]
    fn a_note_too_large_status_names_the_note_and_leaves_out_an_empty_title() {
        let syncing = derive(&StatusFacts {
            syncing: true,
            ..started()
        });
        assert_eq!(
            serde_json::to_value(note_too_large(&syncing, Some("Server log dump".into()))).unwrap(),
            serde_json::json!({
                "status": "error",
                "lastSyncAt": 5,
                "pendingCount": 2,
                "error": "A note is too large to sync",
                "errorCategory": "note_too_large",
                "errorNoteTitle": "Server log dump",
            })
        );
        for title in [None, Some(String::new())] {
            let unnamed = note_too_large(&syncing, title);
            assert_eq!(
                unnamed.error_category,
                Some(SyncErrorCategory::NoteTooLarge)
            );
            assert_eq!(unnamed.error_note_title, None);
        }
    }

    #[test]
    fn socket_version_incompatible_surfaces_when_idle_and_yields_to_higher_precedence() {
        let base = StatusFacts {
            socket_version_incompatible: true,
            ..started()
        };
        let status = derive(&base);
        assert_eq!(status.status, V::Error);
        assert_eq!(
            status.error_category,
            Some(SyncErrorCategory::VersionIncompatible)
        );
        assert_eq!(status.error.as_deref(), Some(VERSION_INCOMPATIBLE));

        assert_eq!(
            derive(&StatusFacts {
                paused: true,
                ..base.clone()
            })
            .status,
            V::Paused
        );
        assert_eq!(
            derive(&StatusFacts {
                online: false,
                ..base.clone()
            })
            .status,
            V::Offline
        );
        assert_eq!(
            derive(&StatusFacts {
                syncing: true,
                ..base.clone()
            })
            .status,
            V::Syncing
        );
        assert_eq!(
            derive(&StatusFacts {
                engine: Some(SyncState::Unentitled),
                ..base.clone()
            })
            .status,
            V::LocalOnly
        );
        let read_only = derive(&StatusFacts {
            engine: Some(SyncState::ReadOnly),
            ..base.clone()
        });
        assert_eq!(read_only.status, V::Error);
        assert_eq!(
            read_only.error_category,
            Some(SyncErrorCategory::ServerError)
        );

        for (message, category) in [
            (DEVICE_REVOKED, SyncErrorCategory::DeviceRevoked),
            ("errors:sync.authExpired", SyncErrorCategory::AuthExpired),
            (
                "errors:sync.certificatePinFailed",
                SyncErrorCategory::CertificatePinFailed,
            ),
            ("rate limited", SyncErrorCategory::RateLimited),
        ] {
            let masked = derive(&StatusFacts {
                last_error: Some((message.into(), category)),
                ..base.clone()
            });
            assert_eq!(masked.status, V::Error);
            assert_eq!(masked.error_category, Some(category));
            assert_eq!(masked.error.as_deref(), Some(message));
        }

        let resurfaced = derive(&StatusFacts {
            last_error: None,
            ..base
        });
        assert_eq!(resurfaced.status, V::Error);
        assert_eq!(
            resurfaced.error_category,
            Some(SyncErrorCategory::VersionIncompatible)
        );
        assert_eq!(resurfaced.error.as_deref(), Some(VERSION_INCOMPATIBLE));
    }
}
