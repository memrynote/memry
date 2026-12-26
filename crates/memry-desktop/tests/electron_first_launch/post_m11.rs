//! Post-M11 Electron migration integrity, Tauri-write and downgrade-isolation coverage (#3554 D21).
//!
//! Covers a real WAL-mode Electron profile and vault seeded with post-M11 `sync_state` keys
//! (`#7746`/`#7779`) and a journal day picture (`#7781`/`#7850`):
//! - Variant A: clean post-M11 vault migrates with zero unexpected omissions, survives a real
//!   `Session::open` (`VaultTier` + `NotesIdentity`, `SettingsService`, `templates_legacy`) and
//!   Tauri-side write into `.memry/core/data.db` without touching Electron's profile, Electron's
//!   `.memry/` files or pre-existing vault files, and stays isolated when Electron later writes its
//!   own `data.db` on downgrade.
//! - Variant B: active `caseTwinHeldChanges` hold surfaces `caseTwinHolds` in the real
//!   `electron-import-report.json` on disk while still keeping every Electron snapshot byte-equal.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use memry_core::domain::notes;
use memry_core::seams::secure_store::SecureStore;
use memry_core::sync::attachments::revival;
use memry_core::sync::attachments::store::files;
use memry_desktop::electron_import::orchestrator::FirstLaunch;
use memry_desktop::electron_import::orchestrator::marker::{Marker, take_change_notice};
use memry_desktop::electron_import::report::{REPORT_FILE, VaultStatus, VerificationReport};
use memry_desktop::electron_import::templates_legacy as legacy;
use memry_desktop::electron_import::vault_db::sync_state::{KeyRule, SYNC_STATE_KEYS};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::DeviceIdentityStore;
use memry_desktop::session::{OpenSource, OpenStage, Session};
use memry_desktop::settings::SettingsService;
use memry_desktop::tasks::service::TasksService;
use memry_desktop::tasks::write_contract::TaskCreateInput;
use memry_desktop::vault::consumer::{Applied, VaultTier};
use rusqlite::Connection;
use rusqlite::types::Value as SqlValue;
use serde_json::{Map, Value, json};
use tokio::sync::broadcast::Receiver;
use tokio::sync::broadcast::error::TryRecvError;

use super::{Launch, electron_db, electron_profile};
use crate::electron_profile::ElectronProfileFixture;

const WAIT: Duration = Duration::from_secs(25);
const DAY_ID: &str = "j2025-01-01";
const DAY_PICTURE_ID: &str = "att-day-photo";
const DAY_PICTURE_PATH: &str = "attachments/j2025-01-01/photo.png";
const DAY_PICTURE_BYTES: &[u8] = b"\x89PNG\r\n\x1a\nfixture-day-photo";
const REPLAYED_FILES: [&str; 2] = ["notes/Replayed one.md", "notes/Replayed two.md"];

type Snapshot = BTreeMap<String, (u64, String)>;

fn text(value: &str) -> SqlValue {
    SqlValue::Text(value.to_owned())
}

/// Switches Electron's `data.db` and `index.db` to WAL mode, seeds post-M11 `sync_state` rows and
/// a journal day picture (`#7781`/`#7850`), and closes cleanly with no `-wal`/`-shm` sidecars left.
fn seed_post_m11_wal_fixture(fixture: &ElectronProfileFixture, extra_sync_state: &[(&str, &str)]) {
    for db in [fixture.data_db(), fixture.index_db()] {
        let conn = Connection::open(db).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
    }

    // Empty `.memry/templates/` makes `templates_legacy` probe Electron's WAL `data.db` on open
    // (`#7558`), proving the open reads a temp copy and leaves no `-wal`/`-shm` in `.memry/`.
    fs::create_dir_all(fixture.vault.join(".memry").join("templates")).unwrap();

    let picture_file = fixture.vault.join(DAY_PICTURE_PATH);
    fs::create_dir_all(picture_file.parent().unwrap()).unwrap();
    fs::write(&picture_file, DAY_PICTURE_BYTES).unwrap();

    let conn = Connection::open(fixture.data_db()).unwrap();
    let updated = conn
        .execute(
            "UPDATE note_metadata SET attachment_id = ?1, attachment_references = ?2 WHERE id = ?3",
            rusqlite::params![DAY_PICTURE_ID, json!([DAY_PICTURE_ID]).to_string(), DAY_ID],
        )
        .unwrap();
    assert_eq!(updated, 1, "fixture journal day row present");

    electron_db::seed(
        &conn,
        "attachment_files",
        &[
            ("note_id", text(DAY_ID)),
            ("path", text(DAY_PICTURE_PATH)),
            ("attachment_id", text(DAY_PICTURE_ID)),
            ("recorded_at", SqlValue::Integer(1_736_071_200)),
        ],
    );

    let base_sync_state = [
        ("journalClockEra", "2026-12-01T00:00:00.000Z"),
        ("caseTwinLandedHashes", "{}"),
        ("crdtUnmergedDebt", "0"),
        ("attachmentRecheckPending", "1"),
    ];
    for &(key, value) in base_sync_state.iter().chain(extra_sync_state) {
        electron_db::seed(
            &conn,
            "sync_state",
            &[
                ("key", text(key)),
                ("value", text(value)),
                ("updated_at", SqlValue::Integer(1_736_071_200)),
            ],
        );
    }
    drop(conn);
}

/// Every entry under `vault/.memry/` excluding `core/`.
fn memry_electron_snapshot(vault: &Path) -> Snapshot {
    let mut tree = electron_profile::tree_hash(&vault.join(".memry"));
    tree.retain(|path, _| path != "core/" && !path.starts_with("core/"));
    tree
}

/// Every regular file in `vault` outside `.memry/` (notes, journals, attachments).
fn vault_files_snapshot(vault: &Path) -> Snapshot {
    let mut tree = electron_profile::tree_hash(vault);
    tree.retain(|path, _| !path.ends_with('/') && !path.starts_with(".memry/"));
    tree
}

fn assert_clean_wal_memry_snapshot(snapshot: &Snapshot) {
    for required in ["data.db", "index.db", "config.json", "templates/"] {
        assert!(snapshot.contains_key(required), "missing {required}");
    }
    for sidecar in [
        "data.db-wal",
        "data.db-shm",
        "data.db-journal",
        "index.db-wal",
        "index.db-shm",
        "index.db-journal",
    ] {
        assert!(
            !snapshot.contains_key(sidecar),
            "unexpected SQLite sidecar {sidecar} after clean WAL close"
        );
    }
}

fn added_vault_files(before: &Snapshot, after: &Snapshot) -> Vec<String> {
    after
        .keys()
        .filter(|path| !before.contains_key(*path))
        .cloned()
        .collect()
}

fn wait_for_indexed(facts: &mut Receiver<Applied>) {
    let deadline = Instant::now() + WAIT;
    let mut seen = Vec::new();
    loop {
        match facts.try_recv() {
            Ok(Applied::Indexed { .. }) => return,
            Ok(other) => seen.push(other),
            Err(TryRecvError::Empty) => {
                assert!(
                    Instant::now() < deadline,
                    "timed out waiting for Indexed after {seen:?}"
                );
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(error) => panic!("vault tier fact channel failed: {error}"),
        }
    }
}

fn is_silent_sync_state_drop(reason: &str) -> bool {
    reason == "crdtUnmergedDebt"
        || SYNC_STATE_KEYS
            .iter()
            .any(|rule| matches!(rule.rule, KeyRule::Skip { .. }) && rule.report_name() == reason)
}

fn real_now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |elapsed| {
            i64::try_from(elapsed.as_millis()).unwrap_or(i64::MAX)
        })
}

#[test]
fn post_m11_clean_migration_preserves_electron_trees_through_tauri_write_and_downgrade() {
    let launch = Launch::inbox_synced();
    seed_post_m11_wal_fixture(&launch.fixture, &[]);

    // Three independent pre-migration SHA-256 snapshots.
    let before_profile = electron_profile::tree_hash(&launch.fixture.profile);
    let before_memry = memry_electron_snapshot(&launch.fixture.vault);
    let before_vault_files = vault_files_snapshot(&launch.fixture.vault);
    let before_vault_config: Map<String, Value> =
        serde_json::from_slice(&fs::read(launch.fixture.vault.join(".memry/config.json")).unwrap())
            .unwrap();
    assert_clean_wal_memry_snapshot(&before_memry);
    assert!(before_vault_files.contains_key(DAY_PICTURE_PATH));
    for note in &launch.fixture.expected.notes {
        assert!(
            before_vault_files.contains_key(&note.path),
            "missing pre-existing fixture note {}",
            note.path
        );
    }

    // Run real first-launch migration at wall-clock `now_ms` (so `Session::open`'s write-back
    // timestamps advance past the imported body stamps) and verify the report written to disk.
    let mut ctx = launch.ctx(None);
    ctx.now_ms = real_now_ms;
    let report = match launch.run_with(&ctx) {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("expected FirstLaunch::Migrated, got {other:?}"),
    };
    let saved =
        VerificationReport::parse(&fs::read(launch.data().join(REPORT_FILE)).unwrap()).unwrap();
    assert_eq!(saved, *report);
    assert!(saved.failure.is_none());
    let vault_report = &saved.vaults[0];
    assert_eq!(vault_report.status, VaultStatus::Imported);
    assert_eq!(vault_report.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);

    let stage = vault_report.stage.as_ref().unwrap();
    let dropped = stage["dropped"].as_object().unwrap();
    assert_eq!(dropped.get("journalClockEra"), Some(&json!(1)));
    assert_eq!(dropped.get("caseTwinLandedHashes"), Some(&json!(1)));
    assert_eq!(dropped.get("crdtUnmergedDebt"), Some(&json!(1)));
    let unexpected_drops: Vec<&String> = dropped
        .iter()
        .filter(|(_, count)| count.as_u64().is_some_and(|n| n > 0))
        .map(|(reason, _)| reason)
        .filter(|reason| !is_silent_sync_state_drop(reason))
        .collect();
    assert_eq!(unexpected_drops, Vec::<&String>::new());
    assert!(
        stage["notices"]
            .as_object()
            .is_none_or(|notices| notices.values().all(|v| v.as_u64() == Some(0))),
        "unexpected omission notices: {}",
        stage["notices"]
    );

    // Verify journal day picture (#7781/#7850) and attachmentRecheckPending landed in core.
    {
        memry_core::storage::vec::register().unwrap();
        let core = Connection::open(launch.core_data()).unwrap();
        assert_eq!(
            notes::read_attachment_references(&core, DAY_ID).unwrap(),
            [DAY_PICTURE_ID]
        );
        assert_eq!(
            files::recorded_id(&core, DAY_ID, DAY_PICTURE_PATH)
                .unwrap()
                .as_deref(),
            Some(DAY_PICTURE_ID)
        );
        assert_eq!(revival::revived(&core).unwrap(), [DAY_ID]);
    }

    // Checkpoint 1: immediately after migration, all 3 snapshots stay byte-for-byte intact and
    // only the two valid bulk-apply journal entries were added outside `.memry/`.
    assert_eq!(
        electron_profile::tree_hash(&launch.fixture.profile),
        before_profile,
        "Electron profile modified by migration"
    );
    assert_eq!(
        memry_electron_snapshot(&launch.fixture.vault),
        before_memry,
        "Electron .memry/ modified by migration"
    );
    let after_migrate_files = vault_files_snapshot(&launch.fixture.vault);
    for (path, hash) in &before_vault_files {
        assert_eq!(
            after_migrate_files.get(path),
            Some(hash),
            "pre-existing vault file changed by migration: {path}"
        );
    }
    assert_eq!(
        added_vault_files(&before_vault_files, &after_migrate_files),
        REPLAYED_FILES
    );

    // Open migrated vault via real Session using the migrated `memry-config.json` (matching
    // `vault_boot.rs`), with VaultTier + NotesIdentity, SettingsService, and templates_legacy,
    // then perform real Tauri-side writes into `.memry/core/data.db`.
    let created_task_id = {
        let config = Arc::new(AppConfig::load(launch.data().join("memry-config.json")));
        let store: Arc<dyn SecureStore> = Arc::new(DeviceIdentityStore::with_probe(
            &launch.keyring,
            &launch.data(),
            || false,
        ));
        let session = Session::new(VaultRegistry::new(config.clone()));
        let tier = VaultTier::new(store.clone());
        tier.set_identity(NotesIdentity::new(store.clone()));
        tier.register(&session);
        let settings = SettingsService::new(store.clone(), config);
        let settings_open = settings.clone();
        session.on_open(
            "settings",
            OpenStage::Settings,
            Arc::new(move |vault| {
                settings_open
                    .on_open(vault)
                    .map_err(|error| error.to_string())
            }),
        );
        legacy::register(&session, store.clone(), tier.activity());

        let mut facts = tier.subscribe();
        let opened = session
            .open(&launch.fixture.vault, OpenSource::Select)
            .unwrap();
        wait_for_indexed(&mut facts);

        let tasks = TasksService::open(&opened.vault, store.clone()).unwrap();
        let created = tasks
            .create(TaskCreateInput {
                project_id: "project-fixture".to_owned(),
                title: "Post-M11 Tauri task".to_owned(),
                ..TaskCreateInput::default()
            })
            .unwrap();
        assert!(created.mutation.success, "{:?}", created.mutation.error);
        let task_id = created.mutation.task.unwrap().task.id;
        settings
            .set_local(Some(&opened.vault), "postM11TauriWrite", &json!(true))
            .unwrap();

        drop(tasks);
        // `after_walk` runs right after `Applied::Indexed` is published, scheduling write-back
        // for any note whose folded Yjs body is ahead of disk (`notes/Offline edits.md`). Wait
        // deterministically for that reconcile + flush before closing so CI never races.
        let deadline = Instant::now() + WAIT;
        while !opened
            .vault
            .vault
            .note_files()
            .behind_bodies()
            .unwrap()
            .is_empty()
        {
            assert!(
                Instant::now() < deadline,
                "timed out waiting for post-migration write-back reconcile"
            );
            assert!(tier.flush(WAIT));
            std::thread::sleep(Duration::from_millis(20));
        }
        drop(opened);
        assert!(tier.flush(WAIT));
        session.close();
        task_id
    };

    // Confirm the Tauri-side task write persisted in `.memry/core/data.db`.
    {
        let core = Connection::open(launch.core_data()).unwrap();
        let title: String = core
            .query_row(
                "SELECT title FROM tasks WHERE id = ?1",
                [&created_task_id],
                |row| row.get(0),
            )
            .unwrap();
        assert_eq!(title, "Post-M11 Tauri task");
    }

    // Checkpoint 2: after Session open + Tauri writes + close, Electron's profile and Electron's
    // `.memry/` files remain byte-for-byte identical, pre-existing synced vault files + attachments
    // remain byte-for-byte identical, added vault files stay strictly the bulk-apply targets, and
    // no downgrade change notice fires.
    assert_eq!(
        electron_profile::tree_hash(&launch.fixture.profile),
        before_profile,
        "Electron profile modified by Tauri session"
    );
    let mut after_session_memry = memry_electron_snapshot(&launch.fixture.vault);
    // Opening the migrated vault with the migrated `memry-config.json` legitimately writes only
    // shared runtime files outside `core/`:
    // - `.memry/config.json` (+ `.lock`): `SettingsService::on_open` seeds `preferences.language`
    //   from the migrated locale (`"tr"`) while keeping every original key intact;
    // - `.memry/activity.jsonl`: `VaultTier` records adoption of the two replayed notes;
    // - `.memry/properties.md`: `PropertyDefinitions` syncs the migrated `status` definition.
    // Every Electron-owned database and directory stays byte-for-byte identical, with zero
    // `-wal`/`-shm`/`-journal` sidecars.
    let mut after_vault_config: Map<String, Value> =
        serde_json::from_slice(&fs::read(launch.fixture.vault.join(".memry/config.json")).unwrap())
            .unwrap();
    assert_eq!(
        after_vault_config.remove("preferences"),
        Some(json!({ "language": "tr" })),
        "SettingsService::on_open should seed only preferences.language from migrated locale"
    );
    assert_eq!(
        after_vault_config, before_vault_config,
        "original vault .memry/config.json keys must be preserved"
    );
    after_session_memry.remove("config.json");
    after_session_memry.remove("config.json.lock");
    after_session_memry.remove("activity.jsonl");
    if after_session_memry.remove("properties.md").is_some() {
        let props = fs::read_to_string(launch.fixture.vault.join(".memry/properties.md")).unwrap();
        assert!(
            props.contains("status:"),
            "unexpected properties.md: {props}"
        );
    }
    let mut expected_electron_memry = before_memry.clone();
    expected_electron_memry.remove("config.json");
    assert_eq!(
        after_session_memry, expected_electron_memry,
        "Electron .memry/ modified by Tauri session"
    );
    let after_session_files = vault_files_snapshot(&launch.fixture.vault);
    let offline_note = launch
        .fixture
        .expected
        .notes
        .iter()
        .find(|n| n.id == launch.fixture.expected.offline_doc_id)
        .unwrap()
        .path
        .as_str();
    for (path, hash) in &before_vault_files {
        if path == offline_note {
            // The fixture's `offline_doc_id` deliberately carries an un-written-back Yjs edit
            // ahead of its disk hash, which `VaultTier`'s write-back reconciles on first open.
            let body = fs::read_to_string(launch.fixture.vault.join(path)).unwrap();
            assert!(
                body.contains("Edited offline, never pushed."),
                "expected offline Yjs write-back in {path}, got: {body:?}"
            );
            continue;
        }
        assert_eq!(
            after_session_files.get(path),
            Some(hash),
            "pre-existing vault file modified by Tauri session: {path}"
        );
    }
    assert_eq!(
        added_vault_files(&before_vault_files, &after_session_files),
        REPLAYED_FILES
    );
    assert_eq!(take_change_notice(&launch.data()).unwrap(), None);

    // Checkpoint 3: downgrade isolation + one-shot change notice.
    let core_bytes_before = fs::read(launch.core_data()).unwrap();
    let marker_before = Marker::read(&launch.data()).unwrap().unwrap();
    let vault_before = &marker_before.vaults[0];
    assert!(vault_before.source_fingerprint.is_some());
    assert!(vault_before.noticed_fingerprint.is_none());

    // Simulate a downgrade Electron write into Electron's WAL-mode `.memry/data.db`.
    let electron_bytes_before = fs::read(launch.fixture.data_db()).unwrap();
    {
        let electron_conn = Connection::open(launch.fixture.data_db()).unwrap();
        electron_db::seed(&electron_conn, "tag_definitions", &[]);
    }
    assert_ne!(
        fs::read(launch.fixture.data_db()).unwrap(),
        electron_bytes_before,
        "simulated downgrade write must change Electron data.db"
    );

    assert_eq!(
        fs::read(launch.core_data()).unwrap(),
        core_bytes_before,
        "downgrade Electron write must not affect .memry/core/data.db"
    );
    assert_eq!(
        take_change_notice(&launch.data()).unwrap(),
        Some(launch.fixture.profile.to_string_lossy().into_owned())
    );
    let marker_after = Marker::read(&launch.data()).unwrap().unwrap();
    let vault_after = &marker_after.vaults[0];
    assert_eq!(
        vault_after.source_fingerprint, vault_before.source_fingerprint,
        "source_fingerprint must stay fixed at the imported snapshot"
    );
    assert!(vault_after.noticed_fingerprint.is_some());
    assert_ne!(
        vault_after.noticed_fingerprint,
        vault_after.source_fingerprint
    );
    assert_eq!(take_change_notice(&launch.data()).unwrap(), None);
    assert!(matches!(launch.run().unwrap(), FirstLaunch::AlreadyDone));
    assert_eq!(
        fs::read(launch.core_data()).unwrap(),
        core_bytes_before,
        "AlreadyDone rerun must leave .memry/core/data.db byte-identical"
    );
}

#[test]
fn post_m11_active_case_twin_hold_surfaces_omission_while_preserving_trees() {
    let launch = Launch::inbox_synced();
    seed_post_m11_wal_fixture(
        &launch.fixture,
        &[("caseTwinHeldChanges", r#"["notes/Getting Started.md"]"#)],
    );

    let before_profile = electron_profile::tree_hash(&launch.fixture.profile);
    let before_memry = memry_electron_snapshot(&launch.fixture.vault);
    let before_vault_files = vault_files_snapshot(&launch.fixture.vault);
    assert_clean_wal_memry_snapshot(&before_memry);

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("expected FirstLaunch::Migrated, got {other:?}"),
    };
    let saved =
        VerificationReport::parse(&fs::read(launch.data().join(REPORT_FILE)).unwrap()).unwrap();
    assert_eq!(saved, *report);
    assert!(saved.failure.is_none());
    let vault_report = &saved.vaults[0];
    assert_eq!(vault_report.status, VaultStatus::Imported);
    assert_eq!(vault_report.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);

    let dropped = vault_report.stage.as_ref().unwrap()["dropped"]
        .as_object()
        .unwrap();
    assert_eq!(dropped.get("caseTwinHolds"), Some(&json!(1)));
    assert_eq!(dropped.get("caseTwinLandedHashes"), Some(&json!(1)));
    assert_eq!(dropped.get("unknownSyncStateKeys"), None);
    assert!(
        !is_silent_sync_state_drop("caseTwinHolds"),
        "caseTwinHolds must trigger a partial-migration notice"
    );

    assert_eq!(
        electron_profile::tree_hash(&launch.fixture.profile),
        before_profile,
        "Electron profile modified"
    );
    assert_eq!(
        memry_electron_snapshot(&launch.fixture.vault),
        before_memry,
        "Electron .memry/ modified"
    );
    let after_vault_files = vault_files_snapshot(&launch.fixture.vault);
    for (path, hash) in &before_vault_files {
        assert_eq!(
            after_vault_files.get(path),
            Some(hash),
            "pre-existing vault file modified: {path}"
        );
    }
    assert_eq!(
        added_vault_files(&before_vault_files, &after_vault_files),
        REPLAYED_FILES
    );
    assert!(
        !launch
            .fixture
            .vault
            .join("notes")
            .join("Torn.md")
            .try_exists()
            .unwrap()
    );
}
