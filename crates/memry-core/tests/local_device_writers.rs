//! Every local writer built from a `LocalDevice` (the public half of the signing key, which is
//! all desktop's command line has) writes the clock entries the same writer built from the
//! secure store writes, under the same device id (#3552, option b').
//!
//! Each test runs one write twice, on two fresh vaults: once through the store-taking accessor,
//! once through the `LocalDevice` one, then compares every clock column of the two databases and
//! the Yjs clients and clocks of every update, whose client id is derived from the device id.

use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use memry_core::api::auth::LocalDevice;
use memry_core::api::calendar_records::CalendarEventDraft;
use memry_core::api::crypto::local_device_id_hex;
use memry_core::api::errors::{AuthError, SecureStoreError};
use memry_core::api::projects::ProjectDraft;
use memry_core::api::vault::Vault;
use memry_core::crdt::body_edit::BlockEdit;
use memry_core::crdt::registry::client_id_from_device_id;
#[cfg(feature = "markdown")]
use memry_core::domain::external_feed::FeedInput;
#[cfg(feature = "markdown")]
use memry_core::markdown::convert::api::Converter;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use rusqlite::Connection;
use yrs::Update;
use yrs::updates::decoder::Decode;

const PUBLIC: [u8; 32] = [9; 32];

struct MemoryStore(Mutex<HashMap<String, Vec<u8>>>);

impl SecureStore for MemoryStore {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self
            .0
            .lock()
            .expect("lock")
            .get(&format!("{key:?}"))
            .cloned())
    }
    fn set(&self, key: SecureStoreKey, value: Vec<u8>) -> Result<(), SecureStoreError> {
        self.0
            .lock()
            .expect("lock")
            .insert(format!("{key:?}"), value);
        Ok(())
    }
    fn delete(&self, key: SecureStoreKey) -> Result<(), SecureStoreError> {
        self.0.lock().expect("lock").remove(&format!("{key:?}"));
        Ok(())
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        self.0.lock().expect("lock").clear();
        Ok(())
    }
}

/// A registered device: a 64-byte Ed25519 secret with [`PUBLIC`] in its tail.
fn store() -> Arc<dyn SecureStore> {
    let mut secret = vec![7u8; 32];
    secret.extend_from_slice(&PUBLIC);
    let key = format!("{:?}", SecureStoreKey::DeviceSigningKey);
    Arc::new(MemoryStore(Mutex::new(HashMap::from([(key, secret)]))))
}

fn device() -> LocalDevice {
    LocalDevice::from_public_key(&PUBLIC).expect("a 32-byte public key")
}

fn open(label: &str) -> (tempfile::TempDir, Vault) {
    let dir = tempfile::Builder::new()
        .prefix(&format!("memry-local-device-{label}-"))
        .tempdir()
        .expect("the scratch directory");
    let vault = Vault::open("vault-1".to_string(), dir.path().display().to_string()).expect("open");
    (dir, vault)
}

/// Every non-null value of every `clock` column and the clients of every Yjs update, sorted.
fn clocks(dir: &tempfile::TempDir) -> Vec<String> {
    let conn = Connection::open(dir.path().join("data.db")).expect("a second connection");
    let mut columns = conn
        .prepare(
            "SELECT m.name, c.name FROM sqlite_master m, pragma_table_info(m.name) c \
             WHERE m.type = 'table' AND c.name = 'clock'",
        )
        .expect("the columns");
    let tables: Vec<(String, String)> = columns
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))
        .expect("the columns")
        .map(|row| row.expect("a column"))
        .collect();
    let mut found = Vec::new();
    for (table, column) in tables {
        let sql = format!("SELECT \"{column}\" FROM \"{table}\" WHERE \"{column}\" IS NOT NULL");
        let mut rows = conn.prepare(&sql).expect("the values");
        for value in rows
            .query_map([], |row| row.get::<_, String>(0))
            .expect("the values")
        {
            found.push(format!("{table}: {}", value.expect("a value")));
        }
    }
    let mut updates = conn
        .prepare("SELECT update_blob FROM yjs_updates")
        .expect("the updates");
    for blob in updates
        .query_map([], |row| row.get::<_, Vec<u8>>(0))
        .expect("the updates")
    {
        let update = Update::decode_v1(&blob.expect("an update")).expect("a v1 update");
        let mut clients: Vec<_> = update
            .state_vector()
            .iter()
            .map(|(c, n)| (*c, *n))
            .collect();
        clients.sort_unstable();
        found.push(format!("yjs_updates: {clients:?}"));
    }
    found.sort();
    found
}

/// Runs `by_store` and `by_device` on two fresh vaults and holds their clocks equal, non-empty
/// and naming the device the public key derives.
fn same_clocks(
    label: &str,
    by_store: impl FnOnce(&Vault),
    by_device: impl FnOnce(&Vault),
) -> Vec<String> {
    let (store_dir, store_vault) = open(&format!("{label}-store"));
    by_store(&store_vault);
    let (device_dir, device_vault) = open(&format!("{label}-device"));
    by_device(&device_vault);

    let expected = clocks(&store_dir);
    let id = local_device_id_hex(PUBLIC.to_vec()).expect("the device id");
    let ticked: Vec<_> = expected
        .iter()
        .filter(|row| !row.starts_with("yjs_updates: "))
        .collect();
    assert!(!ticked.is_empty(), "{label}: the write ticked no clock");
    for clock in ticked {
        assert!(clock.contains(&id), "{label}: {clock} does not name {id}");
    }
    assert_eq!(clocks(&device_dir), expected, "{label}");
    expected
}

/// The updates were authored by the Yjs client the device id derives (chapter 07).
fn authored_by_device(written: &[String]) -> bool {
    let id = local_device_id_hex(PUBLIC.to_vec()).expect("the device id");
    let client = client_id_from_device_id(&id);
    // A delete-only update carries no client in its state vector.
    let authored: Vec<_> = written
        .iter()
        .filter(|row| row.starts_with("yjs_updates: ") && *row != "yjs_updates: []")
        .collect();
    !authored.is_empty()
        && authored
            .iter()
            .all(|row| row.starts_with(&format!("yjs_updates: [(ClientID({client}), ")))
}

#[test]
fn a_local_device_is_the_device_the_store_holds() {
    let from_store = LocalDevice::from_store(store().as_ref()).expect("the store's device");
    assert_eq!(from_store, device());
    assert_eq!(
        device().device_id(),
        local_device_id_hex(PUBLIC.to_vec()).expect("the id")
    );
}

#[test]
fn a_public_key_of_another_length_is_refused() {
    let refused = LocalDevice::from_public_key(&[9; 64]);
    assert!(matches!(refused, Err(AuthError::MalformedToken { .. })));
}

#[test]
fn notes_writer() {
    let create = |writer: Arc<memry_core::api::notes_write::NotesWriter>| {
        writer.create("Plan".into(), None).expect("create");
    };
    same_clocks(
        "notes",
        |vault| create(vault.notes_writer(store()).expect("writer")),
        |vault| create(vault.notes_writer_for(&device())),
    );
    let writer = open("notes-id").1.notes_writer_for(&device());
    assert_eq!(writer.device_id(), device().device_id());
}

#[test]
fn journal() {
    let edit = |journal: Arc<memry_core::api::journal::Journal>| {
        let paragraph = BlockEdit::InsertParagraph {
            after_block_id: None,
            text: "Walked to the lake.".into(),
            new_block_id: "b1".into(),
        };
        journal
            .edit_day("2099-06-15".into(), paragraph)
            .expect("edit");
    };
    let written = same_clocks(
        "journal",
        |vault| edit(vault.journal(store()).expect("journal")),
        |vault| edit(vault.journal_for(&device())),
    );
    assert!(authored_by_device(&written), "{written:?}");
}

#[test]
fn tasks() {
    let create = |tasks: Arc<memry_core::api::tasks::Tasks>| {
        tasks
            .create_project(ProjectDraft {
                name: "Home".into(),
                description: None,
                color: None,
                icon: None,
                statuses: None,
            })
            .expect("create");
    };
    same_clocks(
        "tasks",
        |vault| create(vault.tasks(store()).expect("tasks")),
        |vault| create(vault.tasks_for(&device())),
    );
}

#[test]
fn inbox() {
    let capture = |inbox: Arc<memry_core::api::inbox::Inbox>| {
        inbox
            .capture_text("Call the bank".into(), None, None, false)
            .expect("capture");
    };
    same_clocks(
        "inbox",
        |vault| capture(vault.inbox(store()).expect("inbox")),
        |vault| capture(vault.inbox_for(&device())),
    );
}

#[test]
fn calendar() {
    let create = |calendar: Arc<memry_core::api::calendar::VaultCalendar>| {
        calendar
            .create_event(CalendarEventDraft {
                title: "Dentist".into(),
                description: None,
                location: None,
                start_at: "2099-06-15T09:00:00.000Z".into(),
                end_at: None,
                timezone: "UTC".into(),
                is_all_day: false,
                target_calendar_id: None,
                color: None,
                reminders_json: None,
            })
            .expect("create");
    };
    same_clocks(
        "calendar",
        |vault| create(vault.calendar(store()).expect("calendar")),
        |vault| create(vault.calendar_for(&device())),
    );
}

#[test]
fn canvases() {
    let create = |canvases: Arc<memry_core::api::canvas::Canvases>| {
        canvases
            .create(Some("Board".into()), None, None)
            .expect("create");
    };
    same_clocks(
        "canvases",
        |vault| create(vault.canvases(store()).expect("canvases")),
        |vault| create(vault.canvases_for(&device())),
    );
    let canvases = open("canvases-id").1.canvases_for(&device());
    assert_eq!(canvases.device_id(), device().device_id());
}

#[test]
fn home_pages() {
    let create = |pages: memry_core::api::home_pages::HomePages| {
        pages
            .create("Today".into(), None, 1.0, "[]".into())
            .expect("create");
    };
    same_clocks(
        "home-pages",
        |vault| create(vault.home_pages(store()).expect("home pages")),
        |vault| create(vault.home_pages_for(&device())),
    );
}

#[cfg(feature = "markdown")]
#[test]
fn external_feed() {
    // The note's clock comes from the writer; the body's Yjs updates come from the feed.
    let feed = |writer: Arc<memry_core::api::notes_write::NotesWriter>,
                feed: memry_core::api::external_feed::ExternalFeed| {
        let note = writer.create("Plan".into(), None).expect("create");
        let input = FeedInput {
            note_id: &note,
            markdown: "Walked to the lake.\n",
            note_path: None,
            writing: None,
            frontmatter: None,
            embeds: None,
        };
        feed.feed(&Converter::new(Default::default()), input)
            .expect("feed");
    };
    let written = same_clocks(
        "external-feed",
        |vault| {
            feed(
                vault.notes_writer(store()).expect("writer"),
                vault.external_feed(store()).expect("feed"),
            );
        },
        |vault| {
            feed(
                vault.notes_writer_for(&device()),
                vault.external_feed_for(&device()),
            );
        },
    );
    assert!(authored_by_device(&written), "{written:?}");
}
