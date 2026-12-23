//! The first-launch migration (Step 37e2, #3554) over the Electron profile fixture (Step 37a):
//! a captured profile and its vault with Yjs stores and a bulk-apply journal, real SQLite, and
//! the secrets into keyring-core's in-memory mock. Its own binary: a crash point panics through
//! `catch_unwind` and arms Step 36's process-wide install hook.

#[path = "electron_first_launch/d01a.rs"]
mod d01a;
#[path = "support/electron_db.rs"]
mod electron_db;
#[path = "support/electron_owed.rs"]
mod electron_owed;
#[path = "electron_profile/mod.rs"]
mod electron_profile;
#[path = "electron_first_launch/owed.rs"]
mod owed;
#[path = "support/peak_rss.rs"]
mod peak_rss;
#[path = "electron_first_launch/perf.rs"]
mod perf;
#[path = "electron_first_launch/post_m11.rs"]
mod post_m11;

use std::fs;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use memry_core::crdt::{DocumentRegistry, canonical_fragment};
use memry_core::domain::external_feed::{FeedInput, FeedOutcome, seed_body_if_empty};
use memry_core::markdown::convert::api::Converter;
use memry_core::markdown::schema::callout_types::CalloutTypes;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_core::storage::import::document_state;
use memry_core::sync::body_debt;
use memry_core::sync::store::RECORD_CURSOR_SCOPE;
use memry_desktop::electron_import::ImportError;
use memry_desktop::electron_import::orchestrator::marker::{Marker, take_change_notice};
use memry_desktop::electron_import::orchestrator::preflight::Volume;
use memry_desktop::electron_import::orchestrator::{
    FirstLaunch, FirstLaunchInput, ImportContext, MigrationEvent, MigrationTelemetry, RunError,
    run_first_launch,
};
use memry_desktop::electron_import::progress::ProgressRecorder;
use memry_desktop::electron_import::report::{REPORT_FILE, VaultStatus};
use memry_desktop::electron_import::secrets::NoKeytar;
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::electron_import::templates_legacy as legacy;
use memry_desktop::electron_import::vault_db::crash;
use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::seams::secure_store::{
    DEADLINE, DeviceIdentityStore, KeyringStore, Store, StoreFactory,
};
use memry_desktop::session::{OpenSource, Session};
use memry_desktop::vault::activity::ActivityLog;
use serde_json::json;
use tempfile::TempDir;

use crate::electron_profile::ElectronProfileFixture;

/// The OS credential store, as keyring-core's in-memory mock.
struct Mock(Store);

impl StoreFactory for Mock {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

#[derive(Default)]
struct Telemetry(Mutex<Vec<MigrationEvent>>);

impl MigrationTelemetry for Telemetry {
    fn record(&self, event: MigrationEvent) {
        self.0.lock().unwrap().push(event);
    }
}

/// The fixture installed, and a fresh Tauri data dir with its keychain.
struct Launch {
    fixture: ElectronProfileFixture,
    data_root: TempDir,
    keyring: Arc<KeyringStore>,
    identity: DeviceIdentityStore,
    app_config: AppConfig,
    progress: ProgressRecorder,
    telemetry: Telemetry,
}

/// Applies the frozen Electron migrations the captured databases predate, as the previous app's
/// last release does at its open: the import accepts only the ledger ends `TABLE_MAP` reads.
fn upgrade(fixture: &ElectronProfileFixture) {
    memry_core::storage::vec::register().unwrap();
    for (path, dir) in [
        (fixture.data_db(), electron_db::DATA_DIR),
        (fixture.index_db(), electron_db::INDEX_DIR),
    ] {
        let conn = rusqlite::Connection::open(path).unwrap();
        let end: i64 = conn
            .query_row(
                "SELECT max(CAST(created_at AS INTEGER)) FROM __drizzle_migrations",
                [],
                |row| row.get(0),
            )
            .unwrap();
        for (tag, when) in electron_db::journal(dir)
            .into_iter()
            .filter(|(_, when)| *when > end)
        {
            let sql = fs::read_to_string(
                electron_db::schema_root()
                    .join(dir)
                    .join(format!("{tag}.sql")),
            )
            .unwrap();
            for statement in sql.split("--> statement-breakpoint") {
                conn.execute_batch(statement).unwrap();
            }
            conn.execute(
                "INSERT INTO __drizzle_migrations (hash, created_at) VALUES (?1, ?2)",
                rusqlite::params![tag, when],
            )
            .unwrap();
        }
    }
}

impl Launch {
    /// The fixture as captured: its vault holds an Inbox capture Electron never pushed.
    fn new() -> Self {
        Self::with(ElectronProfileFixture::install())
    }

    /// The fixture's vault as a never-synced vault of notes only: without its sync cursor and
    /// the rows of its other record tables, so it stages. Its Yjs stores, journal and note tables
    /// are the captured ones.
    fn notes_only() -> Self {
        let fixture = ElectronProfileFixture::install();
        let conn = rusqlite::Connection::open(fixture.data_db()).unwrap();
        conn.execute_batch(
            "DELETE FROM sync_state WHERE key = 'lastCursor';
             DELETE FROM inbox_items; DELETE FROM projects; DELETE FROM tasks;
             DELETE FROM settings; DELETE FROM sync_pending_deletes;
             DELETE FROM sync_queue WHERE type IN ('task', 'project', 'inbox', 'settings');",
        )
        .unwrap();
        drop(conn);
        Self::with(fixture)
    }

    /// The fixture's vault with its one owed row, the Inbox capture, pushed since its last edit
    /// (`synced_at = modified_at`, a clock): every other row of the capture stays, its tasks,
    /// projects, settings, pending delete, queue and cursor included.
    fn inbox_synced() -> Self {
        let fixture = ElectronProfileFixture::install();
        let clock = json!({ &fixture.expected.device_id: 1 }).to_string();
        rusqlite::Connection::open(fixture.data_db())
            .unwrap()
            .execute(
                "UPDATE inbox_items SET clock = ?1, synced_at = modified_at",
                [clock],
            )
            .unwrap();
        Self::with(fixture)
    }

    fn with(fixture: ElectronProfileFixture) -> Self {
        upgrade(&fixture);
        let data_root = tempfile::tempdir().unwrap();
        let keyring = Arc::new(KeyringStore::with_factory(
            Mock(keyring_core::mock::Store::new().unwrap()),
            None,
            DEADLINE,
        ));
        let identity = DeviceIdentityStore::with_probe(&keyring, data_root.path(), || false);
        Self {
            app_config: AppConfig::load(data_root.path().join("memry-config.json")),
            fixture,
            data_root,
            keyring,
            identity,
            progress: ProgressRecorder::default(),
            telemetry: Telemetry::default(),
        }
    }

    fn data(&self) -> PathBuf {
        self.data_root.path().to_owned()
    }

    fn ctx(&self, crash_after: Option<&str>) -> ImportContext<'_> {
        ImportContext {
            env: self.fixture.profile_env(),
            tauri_data_dir: self.data(),
            progress: &self.progress,
            telemetry: &self.telemetry,
            crash_after: crash_after.map(str::to_owned),
            now_ms: || 1_800_000_000_000,
            volume_of: |_| {
                Ok(Volume {
                    id: None,
                    available: u64::MAX,
                })
            },
            keychain: None,
        }
    }

    fn run_with(&self, ctx: &ImportContext<'_>) -> Result<FirstLaunch, RunError> {
        run_first_launch(
            ctx,
            &FirstLaunchInput {
                app_config: &self.app_config,
                keyring: &self.keyring,
                identity: &self.identity,
                key_source: &self.fixture.key_source(),
                keytar: &NoKeytar,
                secrets_mode: SecretsMode::Full,
            },
        )
    }

    fn run(&self) -> Result<FirstLaunch, RunError> {
        self.run_with(&self.ctx(None))
    }

    /// The saved report with this launch's temp roots replaced, to compare across launches.
    fn report(&self) -> String {
        let text = fs::read_to_string(self.data().join(REPORT_FILE)).unwrap();
        let fixture_root = self.fixture.profile.parent().unwrap().parent().unwrap();
        // A path as it reads inside a JSON string: on Windows its backslashes are doubled.
        let json = |path: &std::path::Path| {
            let quoted = serde_json::to_string(&*path.to_string_lossy()).unwrap();
            quoted[1..quoted.len() - 1].to_owned()
        };
        text.replace(&json(fixture_root), "<fixture>")
            .replace(&json(&self.data()), "<data>")
    }

    fn core_data(&self) -> PathBuf {
        self.fixture.vault.join(".memry/core/data.db")
    }
}

/// Check 3 compares the six folded note documents with the staged ones and check 7 the vault
/// tree around the journal replay's two writes, so neither is vacuous here.
#[test]
fn the_fixture_profile_migrates_with_every_check_green() {
    let launch = Launch::notes_only();
    let before = launch.fixture.snapshot();

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("not migrated: {other:?}"),
    };

    let vault = &report.vaults[0];
    assert_eq!(vault.path, launch.fixture.vault.to_string_lossy());
    assert_eq!(vault.status, VaultStatus::Imported);
    assert_eq!(vault.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);
    let prep = vault.prep.as_ref().unwrap();
    assert_eq!(prep["fold"]["docs"], 6, "documents check 3 compared");
    assert_eq!(
        prep["replay"]["written"].as_array().unwrap().len(),
        2,
        "journal replayed"
    );
    // The third entry's sha256 is not its content's: listed, and its file never written.
    let torn = launch.fixture.vault.join("notes").join("Torn.md");
    assert_eq!(
        prep["replay"]["skipped"],
        json!([{ "index": 2, "path": torn.to_string_lossy(), "reason": "shaMismatch" }])
    );
    assert!(!torn.exists());
    // C9/C11: what the fold and the replay left out, by count or entry.
    for key in [
        "skipped",
        "incomplete",
        "tornTails",
        "ignoredKeys",
        "legacy",
        "owedCompactions",
    ] {
        assert!(prep["fold"].get(key).is_some(), "fold.{key}");
    }
    for key in ["skipped", "otherVault", "unknown"] {
        assert!(prep["replay"].get(key).is_some(), "replay.{key}");
    }
    assert!(launch.core_data().is_file());
    assert_eq!(launch.fixture.snapshot(), before, "Electron data untouched");
    assert!(Marker::read(&launch.data()).unwrap().is_some());
    let saved = fs::read(launch.data().join(REPORT_FILE)).unwrap();
    assert!(matches!(launch.run().unwrap(), FirstLaunch::AlreadyDone));
    assert_eq!(
        fs::read(launch.data().join(REPORT_FILE)).unwrap(),
        saved,
        "second run no-op"
    );
}

/// #7561: `crdt-pending-notes.json` names the offline note, whose edit Electron never queued
/// (`sync_queue` holds no `note_body` row). Electron's next start queues its full state
/// (`importLegacyPendingCrdtNotes`, `note-body-outbox.ts:397-410`) and owes no pull, so the
/// migrated outbox holds that push: without it the edit never leaves this device.
#[test]
fn a_pending_note_electron_never_queued_is_pushed_as_its_full_state() {
    let launch = Launch::notes_only();
    let offline = launch.fixture.expected.offline_doc_id.clone();
    let pending =
        fs::read_to_string(launch.fixture.profile.join("crdt-pending-notes.json")).unwrap();
    assert!(pending.contains(&offline));
    let queued: i64 = rusqlite::Connection::open(launch.fixture.data_db())
        .unwrap()
        .query_row(
            "SELECT count(*) FROM sync_queue WHERE type = 'note_body'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(queued, 0, "Electron queued no body push");

    assert!(matches!(launch.run(), Ok(FirstLaunch::Migrated(_))));

    let core = rusqlite::Connection::open(launch.core_data()).unwrap();
    let mut stmt = core
        .prepare("SELECT payload FROM outbox WHERE item_id = ?1 AND op = 'crdt-update'")
        .unwrap();
    let payloads: Vec<Vec<u8>> = stmt
        .query_map([&offline], |row| row.get(0))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert_eq!(payloads.len(), 1, "one full-state push");
    let pushed = DocumentRegistry::new("pushed", Arc::new(|_: &str, _: &[u8]| {}))
        .get_or_open(&offline)
        .unwrap();
    pushed.apply_durable_update(&payloads[0]).unwrap();
    let stored = document_state(&launch.core_data(), &offline)
        .unwrap()
        .unwrap();
    assert!(!stored.text.is_empty());
    assert_eq!(pushed.state_vector().unwrap(), stored.state_vector);
    assert_eq!(canonical_fragment(&pushed).unwrap(), stored.text);
    assert!(!body_debt::owed(&core).unwrap().contains(&offline));
}

/// #3554 (the 13 Dec rehearsal's Sandbox vault): Electron queued a full-state body push for a
/// note created offline whose Yjs document its store never held. Electron's next flush merges
/// the server's state into the empty document, reads it unseeded and pushes nothing this device
/// holds (`readMergedFullState`, `full-state-read.ts:17-44`), so the migration drops the row and
/// counts it instead of refusing the vault. Red with the refusal: `OrphanBodyQueueRow`.
#[test]
fn a_full_state_body_push_of_a_note_the_store_never_held_is_dropped_not_refused() {
    let launch = Launch::notes_only();
    let id = "storeless001";
    let conn = rusqlite::Connection::open(launch.fixture.data_db()).unwrap();
    let text = |value: &str| rusqlite::types::Value::Text(value.into());
    electron_db::seed(
        &conn,
        "note_metadata",
        &[
            ("id", text(id)),
            ("path", text("notes/Storeless.md")),
            ("title", text("Storeless")),
            ("created_at", text("2026-12-06T20:39:01.987Z")),
            ("modified_at", text("2026-12-06T20:39:01.987Z")),
        ],
    );
    electron_db::seed(
        &conn,
        "sync_queue",
        &[
            ("type", text("note_body")),
            ("item_id", text(id)),
            ("operation", text("update")),
            ("payload", text("")),
            ("attempts", rusqlite::types::Value::Integer(0)),
            ("created_at", rusqlite::types::Value::Integer(1_796_589_542)),
        ],
    );
    drop(conn);
    fs::write(launch.fixture.vault.join("notes/Storeless.md"), "\n\n").unwrap();

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("not migrated: {other:?}"),
    };

    let vault = &report.vaults[0];
    assert_eq!(vault.status, VaultStatus::Imported);
    let stage = vault.stage.as_ref().unwrap();
    assert_eq!(stage["dropped"]["storelessFullStateBodyRows"], 1);
    assert_eq!(stage["tables"]["data.db/sync_queue"]["dropped"], 1);
    let core = rusqlite::Connection::open(launch.core_data()).unwrap();
    let bodies: i64 = core
        .query_row(
            "SELECT count(*) FROM outbox WHERE item_id = ?1 AND op = 'crdt-update'",
            [id],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bodies, 0, "no body push");
    assert!(document_state(&launch.core_data(), id).unwrap().is_none());
}

/// The same full-state push of a note whose document the store holds and `yrs` cannot read is
/// still refused: Electron's flush reads that document and pushes it, and the import has no
/// state to send. Red when the orchestrator does not name the unreadable documents.
#[test]
fn a_full_state_body_push_of_an_unreadable_document_is_still_refused() {
    let launch = Launch::notes_only();
    let note = launch.fixture.expected.notes[1].id.clone();
    corrupt_doc(&launch.fixture, &note);
    let conn = rusqlite::Connection::open(launch.fixture.data_db()).unwrap();
    let text = |value: &str| rusqlite::types::Value::Text(value.into());
    electron_db::seed(
        &conn,
        "sync_queue",
        &[
            ("type", text("note_body")),
            ("item_id", text(&note)),
            ("operation", text("update")),
            ("payload", text("")),
            ("attempts", rusqlite::types::Value::Integer(0)),
            ("created_at", rusqlite::types::Value::Integer(1_796_589_542)),
        ],
    );
    drop(conn);

    match launch.run() {
        Err(RunError::Vault {
            source: ImportError::OrphanBodyQueueRow { doc_ids },
            ..
        }) => assert_eq!(doc_ids, [note]),
        other => panic!("not refused: {other:?}"),
    }
    assert!(!launch.core_data().exists());
}

/// #7558: the first launch over a vault Electron left in WAL mode, as it leaves every vault, then
/// the vault's first open, whose template import reads Electron's settings flag, leave
/// Electron's `.memry/` as found and raise no change notice. Red with any open of Electron's
/// database in place, read-only included: SQLite adds `data.db-wal` and `data.db-shm` beside it,
/// and the WAL changes the downgrade fingerprint (#7546).
#[test]
fn a_first_launch_and_open_leave_electrons_memry_folder_as_found_with_no_change_notice() {
    let launch = Launch::notes_only();
    for db in [launch.fixture.data_db(), launch.fixture.index_db()] {
        let conn = rusqlite::Connection::open(db).unwrap();
        let mode: String = conn
            .query_row("PRAGMA journal_mode = WAL", [], |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
    }
    let memry = launch.fixture.vault.join(".memry");
    let electron_files = || {
        let mut files = electron_profile::tree_hash(&memry);
        files.retain(|path, _| !path.starts_with("core/"));
        files
    };
    let before = electron_files();
    assert!(!before.contains_key("data.db-wal"), "Electron quit cleanly");

    assert!(matches!(launch.run(), Ok(FirstLaunch::Migrated(_))));
    let config = Arc::new(AppConfig::load(launch.data().join("session-config.json")));
    let session = Session::new(VaultRegistry::new(config));
    let store = DeviceIdentityStore::with_probe(&launch.keyring, &launch.data(), || false);
    legacy::register(&session, Arc::new(store), ActivityLog::new());
    session
        .open(&launch.fixture.vault, OpenSource::Select)
        .unwrap();
    session.close();

    assert_eq!(electron_files(), before, "Electron's .memry/ untouched");
    assert_eq!(take_change_notice(&launch.data()).unwrap(), None);
}

#[test]
fn a_crash_at_any_point_reruns_to_the_report_of_an_uninterrupted_run() {
    let clean = Launch::notes_only();
    clean.run().unwrap();
    let expected = clean.report();
    let points = ["app-state", "secrets", "vault", "finish"].iter().chain(
        crash::POINTS
            .iter()
            .filter(|p| !p.starts_with("native-first")),
    );
    for point in points {
        let launch = Launch::notes_only();
        let crashed = catch_unwind(AssertUnwindSafe(|| {
            launch.run_with(&launch.ctx(Some(point)))
        }));
        assert!(crashed.is_err(), "{point} crashed");
        assert!(
            Marker::read(&launch.data()).unwrap().is_none(),
            "{point}: no marker"
        );
        assert!(
            matches!(launch.run(), Ok(FirstLaunch::Migrated(_))),
            "{point}: rerun"
        );
        assert_eq!(launch.report(), expected, "{point}: same report");
    }
}

/// The captured vault once its Inbox capture is pushed: every row it holds imports, the secrets
/// included. Electron stored each sync secret as base64 of its bytes, and this app's keychain
/// holds the bytes.
#[test]
fn the_captured_vault_with_its_inbox_capture_synced_migrates_with_every_check_green() {
    let launch = Launch::inbox_synced();
    let before = launch.fixture.snapshot();

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("not migrated: {other:?}"),
    };

    let vault = &report.vaults[0];
    assert_eq!(vault.status, VaultStatus::Imported);
    assert_eq!(vault.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);
    let tables = &vault.stage.as_ref().unwrap()["tables"];
    for (table, rows) in [
        ("tasks", 1),
        ("projects", 2),
        ("inbox_items", 1),
        ("settings", 1),
        ("sync_pending_deletes", 1),
    ] {
        let counts = &tables[format!("data.db/{table}")];
        assert_eq!(
            (
                &counts["sourceCount"],
                &counts["targetCount"],
                &counts["dropped"]
            ),
            (&json!(rows), &json!(rows), &json!(0)),
            "{table}"
        );
    }
    let core = rusqlite::Connection::open(launch.core_data()).unwrap();
    let cursor: String = core
        .query_row(
            "SELECT cursor FROM sync_cursors WHERE scope = ?1",
            [RECORD_CURSOR_SCOPE],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(cursor, "41");
    let secrets = report.secrets.as_ref().unwrap();
    assert_eq!(secrets["mode"], "Full");
    assert_eq!(secrets["signInRequired"], false);
    for (key, token) in [
        (SecureStoreKey::AccessToken, "fixture.access.token"),
        (
            SecureStoreKey::RefreshToken,
            "fixture-refresh-token-0123456789abcdef",
        ),
        (SecureStoreKey::SetupToken, "fixture-setup-token"),
    ] {
        assert_eq!(
            launch.keyring.get(key).unwrap().as_deref(),
            Some(token.as_bytes()),
            "{key:?}"
        );
    }
    assert_eq!(launch.fixture.snapshot(), before, "Electron data untouched");
    assert!(Marker::read(&launch.data()).unwrap().is_some());
}

/// Electron's sandbox vault, `<userData>/Sandbox`, listed in `vaults[]` as Electron lists it
/// once opened: reported, never migrated, and nothing is written inside the profile.
#[test]
fn a_sandbox_vault_under_the_profile_is_left_out_and_the_profile_untouched() {
    let launch = Launch::notes_only();
    let sandbox = launch.fixture.profile.join("Sandbox");
    let config_file = launch.fixture.profile.join("memry-config.json");
    let mut config: serde_json::Value =
        serde_json::from_slice(&fs::read(&config_file).unwrap()).unwrap();
    config["vaults"]
        .as_array_mut()
        .unwrap()
        .push(json!({ "path": sandbox.to_string_lossy(), "name": "Sandbox" }));
    fs::write(&config_file, serde_json::to_vec_pretty(&config).unwrap()).unwrap();
    let before = launch.fixture.snapshot();

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("not migrated: {other:?}"),
    };

    let statuses: Vec<_> = report
        .vaults
        .iter()
        .map(|v| (v.path.as_str(), v.status))
        .collect();
    let fixture_vault = launch.fixture.vault.to_string_lossy();
    let sandbox_path = sandbox.to_string_lossy();
    assert_eq!(
        statuses,
        [
            (&*fixture_vault, VaultStatus::Imported),
            (&*sandbox_path, VaultStatus::Sandbox)
        ]
    );
    assert!(!sandbox.join(".memry").exists());
    assert_eq!(launch.fixture.snapshot(), before, "profile tree untouched");
}

/// A note document whose updates `yrs` cannot read is skipped by name, the rest of the vault
/// installs, and the note's body stays empty, so the first walk seeds it from the note's
/// markdown file (Electron re-seeds it there too, `crdt-provider.ts` `seedFromMarkdown`).
#[test]
fn an_unreadable_document_is_listed_and_its_note_seeds_from_its_markdown() {
    let launch = Launch::notes_only();
    let note = launch
        .fixture
        .expected
        .notes
        .iter()
        .find(|n| n.path == "notes/Tagged.md")
        .unwrap();
    let readable = launch
        .fixture
        .expected
        .notes
        .iter()
        .find(|n| n.path == "notes/Getting Started.md")
        .unwrap();
    corrupt_doc(&launch.fixture, &note.id);
    let before = launch.fixture.snapshot();

    let report = match launch.run() {
        Ok(FirstLaunch::Migrated(report)) => report,
        other => panic!("not migrated: {other:?}"),
    };

    let vault = &report.vaults[0];
    assert_eq!(vault.status, VaultStatus::Imported);
    assert_eq!(vault.checks_passed, [1, 2, 3, 4, 5, 6, 7, 8]);
    let fold = &vault.prep.as_ref().unwrap()["fold"];
    assert_eq!(fold["docs"], 5);
    assert_eq!(
        fold["skipped"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|s| s["reason"] == "unreadable")
            .map(|s| s["docId"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [note.id.as_str()]
    );
    assert_eq!(launch.fixture.snapshot(), before, "Electron data untouched");

    memry_core::storage::vec::register().unwrap();
    let core = rusqlite::Connection::open(launch.core_data()).unwrap();
    let converter = Converter::new(CalloutTypes::new([]));
    let seed = |id: &str, path: &str| {
        let markdown = fs::read_to_string(launch.fixture.vault.join(path)).unwrap();
        let body = markdown
            .split_once("\n---\n")
            .map_or(&*markdown, |(_, b)| b);
        let input = FeedInput {
            note_id: id,
            markdown: body,
            note_path: Some(path),
            writing: None,
            frontmatter: None,
            embeds: None,
        };
        seed_body_if_empty(&core, &converter, input, "device-test", 1_800_000_000_000).unwrap()
    };
    // A readable note's body already holds its file's text; the unreadable one's is empty.
    assert_eq!(seed(&readable.id, &readable.path), FeedOutcome::Unchanged);
    assert_eq!(seed(&note.id, &note.path), FeedOutcome::Fed);
}

/// Adds an update `yrs` cannot decode to `doc` in the fixture's per-vault store, as the next
/// clock after the captured ones, the way a torn or foreign write leaves one.
fn corrupt_doc(fixture: &ElectronProfileFixture, doc: &str) {
    let store = fixture
        .profile
        .join("crdt-stores")
        .join(&fixture.expected.vault_uuid);
    // y-leveldb's `keyEncoding`: a string is 0x00, a varuint length and UTF-8; a number 0x01 and
    // a big-endian u32.
    let mut key = Vec::new();
    for part in ["v1", doc, "update"] {
        key.push(0);
        key.push(u8::try_from(part.len()).unwrap());
        key.extend_from_slice(part.as_bytes());
    }
    key.push(1);
    key.extend_from_slice(&1000_u32.to_be_bytes());
    let mut db = rusty_leveldb::DB::open(&store, rusty_leveldb::Options::default()).unwrap();
    db.put(&key, &[0xff, 0xff, 0xff]).unwrap();
    db.flush().unwrap();
    db.close().unwrap();
    drop(db);
    // Process state a closed classic-level store does not leave behind either.
    for name in ["LOCK", "LOG", "LOG.old"] {
        let path = store.join(name);
        if path.exists() {
            fs::remove_file(path).unwrap();
        }
    }
}
