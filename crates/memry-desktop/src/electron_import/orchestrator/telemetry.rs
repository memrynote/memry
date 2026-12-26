//! Structured migration telemetry (`MigrationMode`, `MigrationValidation`, `MigrationEventDetail`)
//! so first-launch runs, retries, sign-in retries, and deferred imports never collide.

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::{MigrationEvent, MigrationEventName};
use crate::electron_import::report::{VaultSection, VaultStatus, VerificationReport};
use crate::electron_import::secrets_import::SecretsMode;
use crate::electron_import::vault_db::sync_state::{KeyRule, SYNC_STATE_KEYS};
use crate::telemetry::Service;
use crate::telemetry::events::{Metrics, TelemetryEvent};

/// Which path triggered a migration run (`migration_mode` telemetry dimension).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MigrationMode {
    First,
    Retry,
    SignInRetry,
    DeferredOpen,
    DeferredMove,
}

impl MigrationMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::First => "first",
            Self::Retry => "retry",
            Self::SignInRetry => "sign_in_retry",
            Self::DeferredOpen => "deferred_open",
            Self::DeferredMove => "deferred_move",
        }
    }
}

/// Summary of what the migration verified and carried (`migration_validation` telemetry dimension).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MigrationValidation {
    Clean,
    Partial,
    KeptVaults,
    DroppedRows,
    SignInAgain,
}

impl MigrationValidation {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Clean => "clean",
            Self::Partial => "partial",
            Self::KeptVaults => "kept_vaults",
            Self::DroppedRows => "dropped_rows",
            Self::SignInAgain => "sign_in_again",
        }
    }
}

/// Structured migration telemetry payload passed to [`super::MigrationTelemetry::record_detailed`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MigrationEventDetail {
    pub event: MigrationEvent,
    pub mode: MigrationMode,
    pub validation: Option<MigrationValidation>,
    pub retry_count: u32,
}

impl MigrationEventDetail {
    /// Converts this detail into a contract-valid [`TelemetryEvent`].
    pub fn to_telemetry_event(&self) -> TelemetryEvent {
        let (action, result) = match self.event.name {
            MigrationEventName::Started => ("started", None),
            MigrationEventName::Completed => ("completed", Some("success")),
            MigrationEventName::Failed => ("failed", Some("failed")),
        };
        let mut event = Service::event(self.event.name.as_str(), "app", action);
        event.source = Some("electron_import".to_owned());
        event.result = result.map(str::to_owned);
        event.error_code.clone_from(&self.event.error_code);

        let mut dims =
            BTreeMap::from([("migration_mode".to_owned(), self.mode.as_str().to_owned())]);
        if let Some(validation) = self.validation {
            dims.insert(
                "migration_validation".to_owned(),
                validation.as_str().to_owned(),
            );
        }
        event.dimensions = Some(dims);

        event.metrics = Some(Metrics {
            duration_ms: (self.event.name != MigrationEventName::Started)
                .then_some(self.event.duration_ms as f64),
            item_count: Some(f64::from(self.event.item_count)),
            queue_count: (self.event.queue_count > 0).then_some(f64::from(self.event.queue_count)),
            retry_count: (self.retry_count > 0).then_some(f64::from(self.retry_count)),
            ..Metrics::default()
        });
        event
    }
}

/// Classifies the overall validation outcome of a completed migration report.
pub fn classify_validation(
    report: &VerificationReport,
    secrets_mode: Option<SecretsMode>,
) -> MigrationValidation {
    if secrets_mode == Some(SecretsMode::SignInAgain) {
        return MigrationValidation::SignInAgain;
    }
    if report
        .vaults
        .iter()
        .any(|vault| vault.status == VaultStatus::Kept)
    {
        return MigrationValidation::KeptVaults;
    }
    if report.vaults.iter().any(has_meaningful_drops) {
        return MigrationValidation::DroppedRows;
    }
    let skipped_local_storage = report
        .app_state
        .as_ref()
        .and_then(|state| state.local_storage.as_ref())
        .is_some_and(|ls| ls.skipped > 0);
    let partial_vault = report.vaults.iter().any(|vault| {
        matches!(
            vault.status,
            VaultStatus::Deferred | VaultStatus::Unreadable
        ) || !vault.checks_not_run.is_empty()
            || has_partial_notices(vault)
    });
    if skipped_local_storage || partial_vault {
        MigrationValidation::Partial
    } else {
        MigrationValidation::Clean
    }
}

fn positive(value: &Value) -> bool {
    value.as_u64().is_some_and(|count| count > 0)
}

fn has_meaningful_drops(vault: &VaultSection) -> bool {
    let Some(dropped) = vault
        .stage
        .as_ref()
        .and_then(|stage| stage.get("dropped"))
        .and_then(Value::as_object)
    else {
        return false;
    };
    dropped
        .iter()
        .filter(|(_, count)| positive(count))
        .any(|(reason, _)| {
            !matches!(
                reason.as_str(),
                "overSyncCapQueueRows"
                    | "vectorsOfAnotherWidth"
                    | "settingsSessionStatus"
                    | "crdtUnmergedDebt"
            ) && !SYNC_STATE_KEYS
                .iter()
                .any(|key| matches!(key.rule, KeyRule::Skip { .. }) && key.report_name() == reason)
        })
}

fn has_partial_notices(vault: &VaultSection) -> bool {
    let Some(notices) = vault
        .stage
        .as_ref()
        .and_then(|stage| stage.get("notices"))
        .and_then(Value::as_object)
    else {
        return false;
    };
    const PARTIAL_NOTICES: [&str; 9] = [
        "canvasesOverSyncCap",
        "unreadNoteFiles",
        "inboxJobPayloadsDropped",
        "reminderFireTimesUnreadable",
        "reminderLocalTimesUnreadable",
        "unreadableQuarantineEntries",
        "unreadableSchemaInvalidEntries",
        "unreadableWeekdayTemplates",
        "unreadableSyncedSettings",
    ];
    PARTIAL_NOTICES
        .iter()
        .any(|key| notices.get(*key).is_some_and(positive))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn classify_validation_distinguishes_all_five_outcomes() {
        let clean = VerificationReport {
            vaults: vec![VaultSection::new("/v/clean", VaultStatus::Imported)],
            ..VerificationReport::default()
        };
        assert_eq!(
            classify_validation(&clean, Some(SecretsMode::Full)),
            MigrationValidation::Clean
        );
        assert_eq!(
            classify_validation(&clean, Some(SecretsMode::SignInAgain)),
            MigrationValidation::SignInAgain
        );

        let kept = VerificationReport {
            vaults: vec![VaultSection::new("/v/kept", VaultStatus::Kept)],
            ..VerificationReport::default()
        };
        assert_eq!(
            classify_validation(&kept, None),
            MigrationValidation::KeptVaults
        );

        let mut dropped_vault = VaultSection::new("/v/dropped", VaultStatus::Imported);
        dropped_vault.stage = Some(json!({ "dropped": { "unknownRows": 2 } }));
        let dropped = VerificationReport {
            vaults: vec![dropped_vault],
            ..VerificationReport::default()
        };
        assert_eq!(
            classify_validation(&dropped, None),
            MigrationValidation::DroppedRows
        );

        let deferred = VerificationReport {
            vaults: vec![VaultSection::new("/v/later", VaultStatus::Deferred)],
            ..VerificationReport::default()
        };
        assert_eq!(
            classify_validation(&deferred, None),
            MigrationValidation::Partial
        );
    }

    #[test]
    fn migration_event_detail_maps_to_contract_valid_telemetry_event() {
        let detail = MigrationEventDetail {
            event: MigrationEvent {
                name: MigrationEventName::Completed,
                duration_ms: 450,
                item_count: 2,
                queue_count: 1,
                error_code: None,
            },
            mode: MigrationMode::Retry,
            validation: Some(MigrationValidation::Partial),
            retry_count: 1,
        };
        let event = detail.to_telemetry_event();
        assert!(event.is_known());
        assert_eq!(event.name, "migration_completed");
        assert_eq!(event.result.as_deref(), Some("success"));
        let dims = event.dimensions.as_ref().expect("dims");
        assert_eq!(dims["migration_mode"], "retry");
        assert_eq!(dims["migration_validation"], "partial");
        let metrics = event.metrics.as_ref().expect("metrics");
        assert_eq!(metrics.duration_ms, Some(450.0));
        assert_eq!(metrics.item_count, Some(2.0));
        assert_eq!(metrics.queue_count, Some(1.0));
        assert_eq!(metrics.retry_count, Some(1.0));
    }

    #[test]
    fn orchestrator_emits_distinct_modes_for_first_retry_signin_deferred_and_move() {
        use std::fs;
        use std::path::PathBuf;
        use std::sync::Mutex;

        use rusqlite::Connection;
        use rusqlite::types::Value as Sql;

        use super::super::{
            FirstLaunch, FirstLaunchInput, ImportContext, MigrationTelemetry, migrate_vault,
            move_vault, preflight, run_first_launch,
        };
        use crate::electron_import::progress::ProgressRecorder;
        use crate::electron_import::secrets::{FixedKeySource, NoKeytar};
        use crate::electron_import::vault_db::electron_db;
        use crate::electron_import::{HostOs, ProfileEnv};
        use crate::registry::AppConfig;
        use crate::seams::secure_store::DeviceIdentityStore;
        use crate::seams::secure_store::fake::rig;

        #[derive(Default)]
        struct DetailedTelemetry(Mutex<Vec<MigrationEventDetail>>);
        impl MigrationTelemetry for DetailedTelemetry {
            fn record(&self, _: MigrationEvent) {}
            fn record_detailed(&self, detail: MigrationEventDetail) {
                self.0.lock().unwrap().push(detail);
            }
        }

        let make_vault = |root: &std::path::Path, name: &str, uuid: &str| -> PathBuf {
            let dir = root.join("vaults").join(name);
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("note.md"), "# Note\n").unwrap();
            let pair = electron_db::create_pair(&dir.join(".memry"));
            let conn = Connection::open(&pair.data).unwrap();
            electron_db::seed(
                &conn,
                "vault_metadata",
                &[
                    ("id", Sql::Text("singleton".into())),
                    ("vault_uuid", Sql::Text(uuid.into())),
                ],
            );
            dir
        };

        let root = tempfile::tempdir().unwrap();
        let profile = root.path().join("electron").join("memrynote");
        let data = root.path().join("tauri");
        fs::create_dir_all(&profile).unwrap();
        fs::create_dir_all(&data).unwrap();

        let primary = make_vault(
            root.path(),
            "Primary",
            "4a5b6c7d-0000-4000-8000-000000000010",
        );
        let deferred = root.path().join("vaults").join("Deferred");
        let moved = make_vault(root.path(), "Moved", "4a5b6c7d-0000-4000-8000-000000000012");

        // Block primary on first attempt with an unfinished tag rename so first run fails.
        {
            let conn = Connection::open(primary.join(".memry/data.db")).unwrap();
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES ('tags.renameJob', '{}')",
                [],
            )
            .unwrap();
        }
        fs::write(
            profile.join("memry-config.json"),
            serde_json::to_vec(&json!({
                "vaults": [
                    { "path": primary.to_string_lossy(), "name": "Primary" },
                    { "path": deferred.to_string_lossy(), "name": "Deferred" },
                ],
                "currentVault": primary.to_string_lossy(),
            }))
            .unwrap(),
        )
        .unwrap();

        let rig = rig();
        let identity = DeviceIdentityStore::with_probe(&rig.store, &data, || false);
        let app_config = AppConfig::load(data.join("memry-config.json"));
        let progress = ProgressRecorder::default();
        let telemetry = DetailedTelemetry::default();
        let ctx = ImportContext {
            env: ProfileEnv {
                app_data: profile.parent().unwrap().to_owned(),
                override_dir: Some(profile.clone()),
                host: HostOs::current(),
            },
            tauri_data_dir: data.clone(),
            progress: &progress,
            telemetry: &telemetry,
            crash_after: None,
            now_ms: || 1_800_000_000_000,
            volume_of: |_| {
                Ok(preflight::Volume {
                    id: None,
                    available: u64::MAX,
                })
            },
            keychain: None,
        };
        let key_source = FixedKeySource::default();
        let input = |secrets_mode| FirstLaunchInput {
            app_config: &app_config,
            keyring: &rig.store,
            identity: &identity,
            key_source: &key_source,
            keytar: &NoKeytar,
            secrets_mode,
        };

        // 1. First attempt fails -> First mode, retry_count 0.
        assert!(run_first_launch(&ctx, &input(SecretsMode::Full)).is_err());

        // 2. Retry after failure with SignInAgain still fails -> SignInRetry mode, retry_count 1.
        assert!(run_first_launch(&ctx, &input(SecretsMode::SignInAgain)).is_err());

        // 3. Unblock primary and retry with Full -> Retry mode, Partial validation (Deferred vault).
        {
            let conn = Connection::open(primary.join(".memry/data.db")).unwrap();
            conn.execute("DELETE FROM settings WHERE key = 'tags.renameJob'", [])
                .unwrap();
        }
        let FirstLaunch::Migrated(report) =
            run_first_launch(&ctx, &input(SecretsMode::Full)).unwrap()
        else {
            panic!("expected migrated");
        };
        assert_eq!(report.validation, Some(MigrationValidation::Partial));

        // 4. Deferred vault appears later and is opened -> DeferredOpen mode.
        make_vault(
            root.path(),
            "Deferred",
            "4a5b6c7d-0000-4000-8000-000000000011",
        );
        migrate_vault(&ctx, &deferred).unwrap();

        // 5. Unlisted Electron vault is moved explicitly -> DeferredMove mode.
        move_vault(&ctx, &moved).unwrap();

        let recorded: Vec<_> = telemetry
            .0
            .lock()
            .unwrap()
            .iter()
            .map(|d| (d.event.name, d.mode, d.validation, d.retry_count))
            .collect();
        assert_eq!(
            recorded,
            [
                (MigrationEventName::Started, MigrationMode::First, None, 0),
                (MigrationEventName::Failed, MigrationMode::First, None, 0),
                (
                    MigrationEventName::Started,
                    MigrationMode::SignInRetry,
                    None,
                    1
                ),
                (
                    MigrationEventName::Failed,
                    MigrationMode::SignInRetry,
                    None,
                    1
                ),
                (MigrationEventName::Started, MigrationMode::Retry, None, 1),
                (
                    MigrationEventName::Completed,
                    MigrationMode::Retry,
                    Some(MigrationValidation::Partial),
                    1
                ),
                (
                    MigrationEventName::Started,
                    MigrationMode::DeferredOpen,
                    None,
                    0
                ),
                (
                    MigrationEventName::Completed,
                    MigrationMode::DeferredOpen,
                    Some(MigrationValidation::Clean),
                    0
                ),
                (
                    MigrationEventName::Started,
                    MigrationMode::DeferredMove,
                    None,
                    0
                ),
                (
                    MigrationEventName::Completed,
                    MigrationMode::DeferredMove,
                    Some(MigrationValidation::Clean),
                    0
                ),
            ]
        );
    }
}
