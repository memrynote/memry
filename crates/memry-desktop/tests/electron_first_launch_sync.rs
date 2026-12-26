//! Step 37 (#3554), A8 and A3: the Electron profile fixture migrated by the first launch, then
//! synced through the real Worker (`--features harness`, `tests/sync-harness/scripts/serve.ts`,
//! which needs `pnpm install`). Instance A is the migrated vault with the secrets the import put
//! in its keychain; instance B is a clean vault of the same account on another device.
//!
//! The server stands in for the one Electron synced with: it knows the fixture's device under
//! its id and signing key, and its change cursor is past the fixture's record cursor (41). The
//! fixture's access token is a placeholder no server issued, so A holds one the Worker minted
//! for that device, as a refresh would leave it.

#![cfg(feature = "harness")]

#[path = "device_key/mod.rs"]
mod device_key;
#[path = "support/electron_db.rs"]
mod electron_db;
#[path = "electron_profile/mod.rs"]
mod electron_profile;
#[path = "harness_server/mod.rs"]
mod harness_server;

use std::collections::BTreeMap;
use std::fs;
use std::sync::{Arc, Mutex};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as BASE64;
use harness_server::{NoPins, Online, Server};
use memry_core::api::auth::{AuthSession, DeviceDescriptor};
use memry_core::api::errors::TransportError;
use memry_core::api::vault::Vault;
use memry_core::crypto::keys::derive_vault_key;
use memry_core::protocol::auth::DevicePlatform;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::seams::transport::{
    HttpRequest, HttpResponse, SocketHandle, SocketListener, SocketRequest, Transport,
};
use memry_core::sync::driver::{DriverConfig, SyncDriver};
use memry_core::sync::engine::PassReport;
use memry_core::sync::outbox;
use memry_core::sync::state::PassTrigger;
use memry_desktop::electron_import::orchestrator::preflight::Volume;
use memry_desktop::electron_import::orchestrator::{
    FirstLaunch, FirstLaunchInput, ImportContext, MigrationEvent, MigrationTelemetry,
    run_first_launch,
};
use memry_desktop::electron_import::progress::ProgressRecorder;
use memry_desktop::electron_import::secrets::NoKeytar;
use memry_desktop::electron_import::secrets_import::SecretsMode;
use memry_desktop::registry::AppConfig;
use memry_desktop::seams::secure_store::{
    DEADLINE, DeviceIdentityStore, KeyringStore, Store, StoreFactory,
};
use memry_desktop::seams::transport::app_transport;
use serde_json::{Value, json};
use zeroize::Zeroizing;

use crate::electron_profile::ElectronProfileFixture;

/// The OS credential store, as keyring-core's in-memory mock.
struct Mock(Store);

impl StoreFactory for Mock {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct NoTelemetry;

impl MigrationTelemetry for NoTelemetry {
    fn record(&self, _event: MigrationEvent) {}
}

/// The desktop transport, keeping the `since` of every document each body probe
/// (`POST /sync/crdt/updates/batch`) asks for, in order: the server's request log.
struct Recording {
    inner: Arc<dyn Transport>,
    probes: Mutex<Vec<(String, i64)>>,
}

#[async_trait::async_trait]
impl Transport for Recording {
    async fn send(&self, request: HttpRequest) -> Result<HttpResponse, TransportError> {
        if request.method == "POST" && request.url.ends_with("/sync/crdt/updates/batch") {
            let body: Value = serde_json::from_slice(request.body.as_deref().unwrap()).unwrap();
            let mut probes = self.probes.lock().unwrap();
            for note in body["notes"].as_array().unwrap() {
                let doc = note["noteId"].as_str().unwrap().to_owned();
                probes.push((doc, note["since"].as_i64().unwrap()));
            }
        }
        self.inner.send(request).await
    }

    fn open_socket(
        &self,
        request: SocketRequest,
        listener: Arc<dyn SocketListener>,
    ) -> Result<Arc<dyn SocketHandle>, TransportError> {
        self.inner.open_socket(request, listener)
    }
}

impl Recording {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
            probes: Mutex::new(Vec::new()),
        })
    }

    /// The `since` each document's first body probe asked from.
    fn first_probes(&self) -> BTreeMap<String, i64> {
        let mut first = BTreeMap::new();
        for (doc, since) in self.probes.lock().unwrap().iter() {
            first.entry(doc.clone()).or_insert(*since);
        }
        first
    }
}

/// Applies the frozen Electron migrations the captured databases predate, as the previous app's
/// last release does at its open (as `electron_first_launch.rs` does).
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

/// What the profile holds when the first launch reads it.
enum Profile {
    /// As Electron's last release leaves the captured profile at its open: the note
    /// `crdt-pending-notes.json` lists, the offline-edited one, owes the server its whole state
    /// (`importLegacyPendingCrdtNotes`, `note-body-outbox.ts:397-410`).
    Captured,
    /// The same profile before the offline edit, the task it created and the note delete it
    /// queued, every body owed the server: what Electron had pushed by the time of its
    /// watermark. Its sync seeds the server.
    BeforeTheOfflineEdit,
}

/// The captured profile with its one owed row, the Inbox capture, pushed since its last edit,
/// migrated by the first launch in `Full` mode. Returns the fixture and the keychain it filled,
/// as the app reads it: the device signing key through the device identity store.
fn migrate(
    data_root: &tempfile::TempDir,
    profile: Profile,
) -> (ElectronProfileFixture, Arc<DeviceIdentityStore>) {
    let fixture = ElectronProfileFixture::install();
    let clock = json!({ &fixture.expected.device_id: 1 }).to_string();
    rusqlite::Connection::open(fixture.data_db())
        .unwrap()
        .execute(
            "UPDATE inbox_items SET clock = ?1, synced_at = modified_at",
            [clock],
        )
        .unwrap();
    upgrade(&fixture);
    let pending = fixture.profile.join("crdt-pending-notes.json");
    let owed: Vec<String> = match profile {
        Profile::Captured => serde_json::from_slice(&fs::read(&pending).unwrap()).unwrap(),
        Profile::BeforeTheOfflineEdit => {
            forget_the_offline_edit(&fixture);
            // The task's create and the note's delete were queued after Electron's last push: the
            // server never had the task, and only A owes both.
            rusqlite::Connection::open(fixture.data_db())
                .unwrap()
                .execute_batch(
                    "DELETE FROM sync_queue; DELETE FROM sync_pending_deletes;
                     DELETE FROM tasks WHERE id = 'task-fixture-weekly';",
                )
                .unwrap();
            fixture
                .expected
                .notes
                .iter()
                .filter(|n| n.id != fixture.expected.legacy_doc_id)
                .map(|n| n.id.clone())
                .collect()
        }
    };
    let data = rusqlite::Connection::open(fixture.data_db()).unwrap();
    for (at, doc) in owed.iter().enumerate() {
        // `SyncQueueManager.enqueueNoteBody(id, NOTE_BODY_FULL_STATE_PAYLOAD)`.
        data.execute(
            "INSERT INTO sync_queue (id, type, item_id, operation, payload, priority, attempts, created_at)
             VALUES (?1, 'note_body', ?2, 'update', '', 0, 0, 1736071300)",
            rusqlite::params![format!("queue-body-{at}"), doc],
        )
        .unwrap();
    }
    drop(data);
    fs::remove_file(&pending).unwrap();
    let keyring = Arc::new(KeyringStore::with_factory(
        Mock(keyring_core::mock::Store::new().unwrap()),
        None,
        DEADLINE,
    ));
    let identity = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        data_root.path(),
        || false,
    ));
    let progress = ProgressRecorder::default();
    let ctx = ImportContext {
        env: fixture.profile_env(),
        tauri_data_dir: data_root.path().to_owned(),
        progress: &progress,
        telemetry: &NoTelemetry,
        crash_after: None,
        now_ms: || 1_800_000_000_000,
        volume_of: |_| {
            Ok(Volume {
                id: None,
                available: u64::MAX,
            })
        },
        keychain: None,
    };
    let launched = run_first_launch(
        &ctx,
        &FirstLaunchInput {
            app_config: &AppConfig::load(data_root.path().join("memry-config.json")),
            keyring: &keyring,
            identity: &identity,
            key_source: &fixture.key_source(),
            keytar: &NoKeytar,
            secrets_mode: SecretsMode::Full,
        },
    );
    assert!(
        matches!(launched, Ok(FirstLaunch::Migrated(_))),
        "{launched:?}"
    );
    (fixture, identity)
}

/// One desktop vault bound to the fixture's server vault, synced by the driver the desktop
/// supervisor builds.
struct Instance {
    label: &'static str,
    vault: Vault,
    driver: SyncDriver,
}

impl Instance {
    async fn open(
        label: &'static str,
        server: &Server,
        vault_id: &str,
        core_dir: &std::path::Path,
        store: Arc<dyn SecureStore>,
        transport: Arc<dyn Transport>,
    ) -> Self {
        let vault = Vault::open(vault_id.into(), core_dir.to_string_lossy().into_owned()).unwrap();
        let master = Zeroizing::new(store.get(SecureStoreKey::MasterKey).unwrap().unwrap());
        let key: [u8; 32] = derive_vault_key(&master)
            .unwrap()
            .as_slice()
            .try_into()
            .unwrap();
        vault.set_at_rest_key(Some(Zeroizing::new(key))).unwrap();
        let session = Arc::new(
            AuthSession::new(
                transport,
                store,
                server.url.clone(),
                "desktop".into(),
                DeviceDescriptor {
                    name: format!("harness-{label}"),
                    platform: DevicePlatform::Macos,
                    form_factor: None,
                    os_version: None,
                    app_version: "1.0.0".into(),
                    vault_id: None,
                },
                None,
            )
            .unwrap(),
        );
        session
            .register_vault(vault_id.into(), "Fixture Vault".into())
            .await
            .expect("the vault is on the account");
        vault.bind_server_vault(vault_id).unwrap();
        let driver = vault
            .sync_driver(
                session,
                Arc::new(Online),
                DriverConfig::desktop(),
                Vec::new(),
                Vec::new(),
            )
            .await
            .expect("the driver");
        Self {
            label,
            vault,
            driver,
        }
    }

    async fn sync(&self) -> PassReport {
        let report = self
            .driver
            .run_pass(PassTrigger::Explicit)
            .await
            .expect("not paused");
        assert!(report.error().is_none(), "{}: {report:?}", self.label);
        report
    }

    /// Passes until one pushes nothing; then the outbox is empty.
    async fn settle(&self) {
        for _ in 0..6 {
            if !self.sync().await.pushed {
                let queued = self
                    .vault
                    .db_handle()
                    .call_blocking(|c| outbox::depth(c))
                    .unwrap();
                assert_eq!(queued, 0, "{} still queues rows", self.label);
                return;
            }
        }
        panic!("{} never went quiet", self.label);
    }

    /// `(payload, deleted)` of every stored record of `item_type`, by id.
    fn records(&self, item_type: &'static str) -> BTreeMap<String, (Value, bool)> {
        let rows: Vec<(String, Option<String>, Option<i64>)> = self
            .vault
            .db_handle()
            .call_blocking(move |conn| {
                let mut statement = conn
                    .prepare(
                        "SELECT item_id, payload, deleted_at FROM sync_items WHERE item_type = ?1",
                    )
                    .unwrap();
                let rows = statement
                    .query_map([item_type], |row| {
                        Ok((row.get(0)?, row.get(1)?, row.get(2)?))
                    })
                    .unwrap()
                    .collect::<Result<_, _>>()
                    .unwrap();
                Ok(rows)
            })
            .unwrap();
        rows.into_iter()
            .map(|(id, payload, deleted_at)| {
                let payload =
                    payload.map_or(Value::Null, |text| serde_json::from_str(&text).unwrap());
                (id, (payload, deleted_at.is_some()))
            })
            .collect()
    }

    /// The text of each block of document `doc_id`, empty blocks left out.
    fn texts(&self, doc_id: &str) -> Vec<String> {
        let blocks = self.vault.notes().blocks(doc_id.to_owned()).unwrap();
        blocks
            .unwrap_or_default()
            .iter()
            .map(|block| block.inline.iter().map(|run| run.text.as_str()).collect())
            .filter(|text: &String| !text.is_empty())
            .collect()
    }
}

/// Removes the offline edit, the last update of the offline-edited note in the fixture's store,
/// leaving the document as Electron had pushed it.
fn forget_the_offline_edit(fixture: &ElectronProfileFixture) {
    let store = fixture
        .profile
        .join("crdt-stores")
        .join(&fixture.expected.vault_uuid);
    // y-leveldb's `keyEncoding`: a string is 0x00, a varuint length and UTF-8.
    let mut prefix = Vec::new();
    for part in ["v1", fixture.expected.offline_doc_id.as_str(), "update"] {
        prefix.push(0);
        prefix.push(u8::try_from(part.len()).unwrap());
        prefix.extend_from_slice(part.as_bytes());
    }
    let mut db = rusty_leveldb::DB::open(&store, rusty_leveldb::Options::default()).unwrap();
    let mut updates = Vec::new();
    let mut iter = db.new_iter().unwrap();
    while let Some((key, _)) = rusty_leveldb::LdbIterator::next(&mut iter) {
        if key.starts_with(&prefix) {
            updates.push(key);
        }
    }
    drop(iter);
    assert_eq!(updates.len(), 2, "the synced state and the offline edit");
    db.delete(updates.last().unwrap()).unwrap();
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

/// Instance A, after the Electron install it migrated from had synced up to the fixture's
/// cursors: its first pass pulls each body above the watermark it holds, pushes what Electron
/// still owed, and a clean instance B ends with every document and record A holds, once.
#[tokio::test(flavor = "multi_thread")]
async fn the_migrated_vault_syncs_everything_it_owed_to_a_clean_second_instance() {
    let mut server = Server::start();
    server.advance_cursor(41);

    // The Electron install's own pushes, up to its watermark, from the same device.
    let past_root = tempfile::tempdir().unwrap();
    let (past, past_keys) = migrate(&past_root, Profile::BeforeTheOfflineEdit);
    let expected = &past.expected;
    let signing = past_keys
        .get(SecureStoreKey::DeviceSigningKey)
        .unwrap()
        .expect("the migrated signing key");
    let token = server.adopt(&expected.device_id, &BASE64.encode(&signing[32..]));
    past_keys
        .set(SecureStoreKey::AccessToken, token.clone().into_bytes())
        .unwrap();
    let past_log = Recording::new();
    let electron = Instance::open(
        "electron",
        &server,
        &expected.vault_uuid,
        &past.vault.join(".memry").join("core"),
        past_keys,
        past_log.clone(),
    )
    .await;
    electron.settle().await;
    drop(electron);
    // A3, on a server that holds no body yet: the first body probe of the watermarked document
    // asks above its `appliedSequence`, and every document Electron kept no watermark for asks
    // from 0.
    let watermark = i64::try_from(expected.watermark.applied_sequence).unwrap();
    let probed = past_log.first_probes();
    for note in &expected.notes {
        let want = if note.id == expected.offline_doc_id {
            watermark
        } else {
            0
        };
        assert_eq!(
            probed.get(&note.id),
            Some(&want),
            "{}: {probed:?}",
            note.path
        );
    }

    let data_root = tempfile::tempdir().unwrap();
    let (fixture, keyring) = migrate(&data_root, Profile::Captured);
    keyring
        .set(SecureStoreKey::AccessToken, token.into_bytes())
        .unwrap();
    let log = Recording::new();
    let a = Instance::open(
        "a",
        &server,
        &expected.vault_uuid,
        &fixture.vault.join(".memry").join("core"),
        keyring.clone(),
        log.clone(),
    )
    .await;
    let migrated: Vec<_> = expected.notes.iter().map(|n| a.texts(&n.id)).collect();
    assert!(
        migrated
            .iter()
            .flatten()
            .any(|t| t == "Edited offline, never pushed."),
        "{migrated:?}"
    );
    a.settle().await;

    // The server's copy of the watermarked document, at a sequence under the watermark, is not
    // asked for again; the feed brought the others' copies, which double nothing.
    let probed = log.first_probes();
    assert_eq!(
        probed.get(&expected.offline_doc_id),
        Some(&watermark),
        "{probed:?}"
    );
    let synced: Vec<_> = expected.notes.iter().map(|n| a.texts(&n.id)).collect();
    assert_eq!(synced, migrated, "A's documents after its first sync");

    // B: a clean vault of the same account on the server's own device.
    let b_dir = tempfile::tempdir().unwrap();
    let b_core = b_dir.path().join("vault/.memry/core");
    fs::create_dir_all(&b_core).unwrap();
    let boot = &server.devices[0];
    let b_store = device_key::with_device_key();
    b_store
        .set(
            SecureStoreKey::DeviceSigningKey,
            BASE64
                .decode(boot["signingSecretKey"].as_str().unwrap())
                .unwrap(),
        )
        .unwrap();
    b_store
        .set(
            SecureStoreKey::AccessToken,
            boot["accessToken"].as_str().unwrap().as_bytes().to_vec(),
        )
        .unwrap();
    let master = keyring.get(SecureStoreKey::MasterKey).unwrap().unwrap();
    b_store.set(SecureStoreKey::MasterKey, master).unwrap();
    let b = Instance::open(
        "b",
        &server,
        &expected.vault_uuid,
        &b_core,
        b_store,
        app_transport(&["127.0.0.1".to_owned()], Arc::new(NoPins)),
    )
    .await;
    b.settle().await;

    // Every document as A holds it, the offline-edited one with its unsent edit. Each note with
    // a body in the store has text (the legacy partition's note has none).
    for note in &expected.notes {
        let text = a.texts(&note.id);
        assert_eq!(
            text.is_empty(),
            note.id == expected.legacy_doc_id,
            "{}: {text:?}",
            note.path
        );
        assert_eq!(b.texts(&note.id), text, "{}", note.path);
    }
    assert_eq!(
        b.texts(&expected.offline_doc_id),
        [
            "This paragraph was synced.",
            "Edited offline, never pushed."
        ]
    );

    // The pending delete is a tombstone.
    let deleted = b.records("note").remove(&expected.deleted_doc_id);
    assert_eq!(deleted.map(|(_, gone)| gone), Some(true));

    // The task only A owed: the server never had it before A's push.
    let tasks = b.records("task");
    let task = &tasks
        .get("task-fixture-weekly")
        .expect("B holds A's task")
        .0;
    assert_eq!(task["title"], "Weekly review");
    assert!(
        task["clock"].is_object() && task["fieldClocks"]["title"].is_object(),
        "{task}"
    );

    // Every record A holds, once, with its clocks and field clocks.
    for item_type in ["note", "journal", "task", "project", "inbox"] {
        let (on_a, on_b) = (a.records(item_type), b.records(item_type));
        assert!(!on_a.is_empty(), "A holds {item_type} records");
        assert_eq!(
            on_a.keys().collect::<Vec<_>>(),
            on_b.keys().collect::<Vec<_>>(),
            "{item_type}: the same records, none missing or added"
        );
        for (id, (payload, deleted)) in &on_a {
            let (theirs, gone) = &on_b[id];
            assert_eq!(gone, deleted, "{item_type} {id}");
            if !deleted {
                assert!(payload["clock"].is_object(), "{item_type} {id}: {payload}");
                assert_eq!(
                    theirs.get("clock"),
                    payload.get("clock"),
                    "{item_type} {id}"
                );
                if item_type == "task" || item_type == "project" {
                    assert!(
                        payload["fieldClocks"].is_object(),
                        "{item_type} {id}: {payload}"
                    );
                }
                assert_eq!(
                    theirs.get("fieldClocks"),
                    payload.get("fieldClocks"),
                    "{item_type} {id}"
                );
            }
        }
    }
}
