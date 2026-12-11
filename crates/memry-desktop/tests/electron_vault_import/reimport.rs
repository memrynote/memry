//! "Re-import from this folder" (#6138): a vault a build before #6147 opened on a machine with no
//! Electron profile has an empty core tagged `electron` over Electron's `data.db`, and shows no
//! notes. Built here the way that build made it, a session with no migrator opening the folder.
//! The open offers the re-import (`electronNotImported`), the click brings the notes in under
//! their Electron ids, a crash part way is finished by the next click or open, and no other
//! vault is offered. An empty core that holds anything the user made or queued there (a task,
//! an inbox item, an outbox row, an Inbox no longer the seed) is never moved aside: the notice
//! offers no re-import and the click is refused.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use memry_core::api::errors::{SecureStoreError, StorageError};
use memry_core::domain::projects::{ProjectEdit, StatusInput, StatusType};
use memry_core::domain::tasks::{self, NewTask};
use memry_core::domain::{inbox, projects};
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_core::storage::import::DATA_FILE;
use memry_desktop::electron_import::orchestrator::reimport::{
    offers_reimport, register_notice, reimport_vault,
};
use memry_desktop::electron_import::orchestrator::{
    DeferredImports, MigrationEvent, MigrationTelemetry, RunError,
};
use memry_desktop::electron_import::vault_db::{
    CORE_DIR, VaultImportInput, crash, stage_vault_import,
};
use memry_desktop::electron_import::{HostOs, ProfileEnv, ProfileLock};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::vault::notices::{VaultNotice, VaultNotices};
use rusqlite::Connection;
use rusqlite::types::Value;

use super::electron_canvas_library as library;
use super::vault_env::{Env, env, indexed};
use super::{NOW_MS, electron_db, electron_hashes, electron_profile, staged};

const NOTES: [(&str, &str); 2] = [("note-a", "Alpha.md"), ("note-b", "Work/Beta.md")];

struct Seeded {
    e: Env,
    notices: Arc<VaultNotices>,
}

impl Seeded {
    fn data(&self) -> PathBuf {
        self.e.vault.join(".memry").join("data.db")
    }

    fn core_data(&self) -> PathBuf {
        self.e.vault.join(".memry").join(CORE_DIR).join(DATA_FILE)
    }

    fn offered(&self) -> bool {
        self.notice(false)
    }

    /// The notice that offers no re-import: the empty core holds the user's rows.
    fn held(&self) -> bool {
        self.notice(true)
    }

    fn notice(&self, created_here: bool) -> bool {
        self.notices
            .list()
            .contains(&VaultNotice::ElectronNotImported { created_here })
    }

    /// Runs `write` on the open empty core.
    fn write_core(
        &self,
        write: impl FnOnce(&mut Connection) -> Result<(), StorageError> + Send + 'static,
    ) {
        self.e.core().db_handle().call_blocking(write).unwrap();
    }

    fn count(&self, table: &'static str) -> i64 {
        self.e
            .core()
            .db_handle()
            .call_blocking(move |conn| {
                Ok(conn
                    .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |row| {
                        row.get(0)
                    })
                    .unwrap())
            })
            .unwrap()
    }

    /// The click: the session closes the vault, re-imports it and opens it again.
    fn reimport(&mut self) -> Result<(), String> {
        self.reimport_with(None)
    }

    fn reimport_with(&mut self, keychain: Option<&dyn SecureStore>) -> Result<(), String> {
        self.e.core = None;
        let opened = self.e.session.reimport(&self.e.vault, |folder| {
            reimport_vault(None, keychain, folder, NOW_MS).map_err(|e| e.to_string())
        });
        self.e.core = self.e.session.current().map(|open| open.vault);
        opened.map(drop).map_err(|e| e.to_string())
    }

    fn files(&self) -> Vec<String> {
        NOTES.iter().map(|(_, path)| self.e.read(path)).collect()
    }
}

/// A session with the notice board and the re-import notice as the shell registers them, and
/// no migrator, as a launch before #6147 on a machine with no Electron profile ran.
fn session() -> Seeded {
    let e = env(|s| Some(NotesIdentity::new(s)));
    let notices = VaultNotices::new();
    notices.register(&e.session);
    register_notice(&notices, &e.session);
    Seeded { e, notices }
}

/// Electron's vault: `NOTES` in its `data.db` and as files.
fn electron_vault(s: &Seeded) {
    let pair = electron_db::create_pair(&s.e.vault.join(".memry"));
    let conn = Connection::open(&pair.data).unwrap();
    for (id, path) in NOTES {
        s.e.write(path, &format!("Text of {id}\n"));
        let text = |v: &str| Value::Text(v.into());
        electron_db::seed(
            &conn,
            "note_metadata",
            &[
                ("id", text(id)),
                ("path", text(path)),
                ("title", text(id)),
                ("file_type", text("markdown")),
                ("local_only", Value::Integer(0)),
                ("created_at", text("2026-01-02T03:04:05.000Z")),
                ("modified_at", text("2026-01-03T03:04:05.000Z")),
            ],
        );
    }
}

/// The #6138 state, opened: an empty core tagged `electron` beside Electron's `data.db`, with
/// the Inbox the shell seeds on every open (`tasks::defaults`), opened again to see it.
fn stranded() -> Seeded {
    let mut s = session();
    electron_vault(&s);
    s.e.open();
    s.e.facts_until(indexed);
    assert!(s.e.rows().is_empty(), "the empty core adopts no file");
    s.write_core(|conn| projects::ensure_inbox(conn, NOW_MS).map(drop));
    s.e.close();
    s.e.open();
    s
}

fn rows(s: &Seeded) -> Vec<(String, String)> {
    let mut rows = s.e.rows();
    rows.sort();
    rows
}

fn electron_rows() -> Vec<(String, String)> {
    NOTES
        .iter()
        .map(|(id, path)| ((*id).to_owned(), (*path).to_owned()))
        .collect()
}

fn reimported(s: &mut Seeded) {
    s.e.facts_until(indexed);
    assert_eq!(rows(s), electron_rows(), "every note under its Electron id");
    assert!(!s.offered());
    assert!(!offers_reimport(&s.e.vault));
}

#[test]
fn a_stranded_vault_is_offered_and_the_click_brings_its_notes_back_under_their_electron_ids() {
    let mut s = stranded();
    assert!(s.offered(), "the open raises the notice");
    let electron = electron_hashes(&s.data());
    let files = s.files();

    s.reimport().unwrap();
    reimported(&mut s);
    assert_eq!(
        electron_hashes(&s.data()),
        electron,
        "Electron's data.db as it was"
    );
    assert_eq!(s.files(), files, "the vault files as they were");
    let aside = s.e.vault.join(".memry").join("core-empty-electron");
    assert!(
        aside.join(DATA_FILE).is_file(),
        "the empty core is kept aside"
    );

    // A second click (a notice shown before the re-import) changes nothing.
    s.reimport().unwrap();
    reimported(&mut s);
}

/// A keychain holding only the master key of `support/electron_canvas_library.rs`.
struct MasterKey;

impl SecureStore for MasterKey {
    fn get(&self, key: SecureStoreKey) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok((key == SecureStoreKey::MasterKey).then(|| library::MASTER_KEY.to_vec()))
    }
    fn set(&self, _: SecureStoreKey, _: Vec<u8>) -> Result<(), SecureStoreError> {
        unreachable!("the re-import only reads the master key")
    }
    fn delete(&self, _: SecureStoreKey) -> Result<(), SecureStoreError> {
        unreachable!("the re-import only reads the master key")
    }
    fn clear(&self) -> Result<(), SecureStoreError> {
        unreachable!("the re-import only reads the master key")
    }
}

#[test]
fn the_reimport_opens_the_library_rows_with_the_app_keychain() {
    let mut s = stranded();
    library::seed_rows(&Connection::open(s.data()).unwrap());
    s.reimport_with(Some(&MasterKey)).unwrap();
    reimported(&mut s);
    assert_eq!(
        std::fs::read_to_string(s.e.vault.join("canvases").join("library.excalidrawlib")).unwrap(),
        library::FRESH_FILE
    );
}

/// `Work` gets no folder record while the vault waits for the click, which would make the empty
/// core hold a user row and withdraw the offer; the open after the re-import records it.
#[test]
fn a_stranded_vaults_folder_is_recorded_only_after_the_reimport() {
    let mut s = stranded();
    assert!(s.offered(), "the open raises the notice");
    assert_eq!(s.count("folders"), 0, "no folder record before the click");
    s.reimport().unwrap();
    reimported(&mut s);
    let deadline = Instant::now() + Duration::from_secs(60);
    while s.count("folders") == 0 {
        assert!(Instant::now() < deadline, "Work never recorded");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_vault_that_is_not_stranded_is_never_offered_and_never_reimported() {
    // Native: no Electron data beside the core.
    let mut native = session();
    native.e.write("Alpha.md", "Text\n");
    native.e.open();
    native.e.facts_until(indexed);
    assert!(!native.offered() && !offers_reimport(&native.e.vault));
    let refused = reimport_vault(None, None, &native.e.vault, NOW_MS);
    assert!(
        matches!(refused, Err(RunError::ReimportUnavailable)),
        "{refused:?}"
    );

    // Electron's data and an empty core, and no markdown file to bring.
    let mut empty = session();
    electron_db::create_pair(&empty.e.vault.join(".memry"));
    empty.e.open();
    empty.e.facts_until(indexed);
    assert!(!empty.offered() && !offers_reimport(&empty.e.vault));

    // Imported at first launch: the core carries the import marker.
    let mut imported = session();
    electron_vault(&imported);
    let profile = electron_profile(imported.e._dir.path());
    let lock = ProfileLock::probe(&profile).unwrap();
    let memry = imported.e.vault.join(".memry");
    let input = VaultImportInput {
        electron_closed: &lock,
        vault_dir: imported.e.vault.clone(),
        vault_id: "vault-imported".into(),
        electron_data_db: memry.join("data.db"),
        electron_index_db: memry.join("index.db"),
        docs: Vec::new(),
        extra_owed_docs: Vec::new(),
        vault_key: None,
        electron_device_id: None,
        now_ms: NOW_MS,
        progress: None,
    };
    staged(stage_vault_import(input).unwrap())
        .install()
        .unwrap();
    imported.e.open();
    imported.e.facts_until(indexed);
    assert_eq!(rows(&imported), electron_rows());
    assert!(!imported.offered() && !offers_reimport(&imported.e.vault));
}

/// The stranded vault was offered at its open; `write` then adds something the user made there.
/// The click refuses and moves nothing, and every later open says why instead of offering it.
fn held_after(write: impl FnOnce(&mut Connection) -> Result<(), StorageError> + Send + 'static) {
    let mut s = stranded();
    assert!(s.offered(), "truly empty: offered");
    s.write_core(write);
    let outbox = s.count("outbox");

    let refused = s.reimport();
    assert_eq!(refused, Err("errors:vault.electronReimportHeld".into()));
    assert!(
        !s.e.vault
            .join(".memry")
            .join("core-empty-electron")
            .exists(),
        "the empty core is not moved aside"
    );
    assert_eq!(s.count("outbox"), outbox, "the empty core stays, open");
    assert!(s.held() && !s.offered(), "the reopen says why");
    assert!(!offers_reimport(&s.e.vault));

    s.e.close();
    s.e.open();
    assert!(s.held() && !s.offered(), "every open says why");
    assert!(!offers_reimport(&s.e.vault));
}

#[test]
fn an_empty_core_holding_a_task_is_not_offered_and_not_replaced() {
    held_after(|conn| {
        let task = NewTask {
            id: "task-made-here",
            title: "Made while stuck",
            project_id: projects::INBOX_ID,
            due_date: None,
            due_time: None,
            priority: 0,
            repeat_config: None,
            tags: &[],
        };
        tasks::create(conn, &task, "device", NOW_MS).map(drop)
    });
}

#[test]
fn an_empty_core_holding_an_inbox_item_is_not_offered_and_not_replaced() {
    held_after(|conn| {
        inbox::write::capture_text(
            conn,
            "Captured while stuck",
            None,
            None,
            false,
            "device",
            NOW_MS,
        )
        .map(drop)
    });
}

/// Signed out, nothing is pushed: a record queued for the server is only in the outbox.
#[test]
fn an_empty_core_with_a_pending_outbox_row_is_not_offered_and_not_replaced() {
    held_after(|conn| {
        conn.execute(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('task', 't', 'upsert', 1)",
            [],
        )
        .map(drop)
        .map_err(|e| StorageError::Failed { what: e.to_string() })
    });
}

#[test]
fn an_empty_core_that_queued_a_note_record_is_not_replaced() {
    held_after(|conn| {
        conn.execute(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('note', 'n', 'upsert', 1)",
            [],
        )
        .map(drop)
        .map_err(|e| StorageError::Failed { what: e.to_string() })
    });
}

#[test]
fn an_empty_core_whose_inbox_was_renamed_is_not_offered_and_not_replaced() {
    held_after(|conn| {
        let edit = ProjectEdit {
            name: Some("Errands"),
            ..ProjectEdit::default()
        };
        projects::update(conn, projects::INBOX_ID, &edit, "device", NOW_MS).map(drop)
    });
}

#[test]
fn an_empty_core_whose_inbox_got_a_new_status_is_not_offered_and_not_replaced() {
    held_after(|conn| {
        let status = |id, name, status_type, order| StatusInput {
            id,
            name,
            color: "#6b7280",
            status_type,
            order,
        };
        let statuses = [
            status(Some("inbox-todo"), "To Do", StatusType::Todo, 0),
            status(
                Some("inbox-in-progress"),
                "In Progress",
                StatusType::InProgress,
                1,
            ),
            status(None, "Waiting", StatusType::InProgress, 2),
            status(Some("inbox-done"), "Done", StatusType::Done, 3),
        ];
        let edit = ProjectEdit {
            statuses: Some(&statuses),
            ..ProjectEdit::default()
        };
        projects::update(conn, projects::INBOX_ID, &edit, "device", NOW_MS).map(drop)
    });
}

/// The seed's own create, queued once a sync pass gives it a clock, is still the seed.
#[test]
fn an_empty_core_whose_seeded_inbox_was_queued_is_still_offered() {
    let mut s = stranded();
    s.write_core(|conn| projects::seed_unclocked(conn, "device", NOW_MS).map(drop));
    assert_eq!(s.count("outbox"), 1, "the seed's create is queued");
    s.e.close();
    s.e.open();
    assert!(s.offered() && offers_reimport(&s.e.vault));
    s.reimport().unwrap();
    reimported(&mut s);
}

#[derive(Default)]
struct NoTelemetry;

impl MigrationTelemetry for NoTelemetry {
    fn record(&self, _: MigrationEvent) {}
}

/// A crash after the empty core moved aside and before the import's `data.db` is in place: the
/// next click finishes it, and so does the next open through the shell's migrator.
#[test]
fn a_reimport_cut_off_by_a_crash_is_finished_by_the_next_click_or_open() {
    for (point, by_open) in [
        ("stage:staged", false),
        ("install:index-renamed", false),
        ("stage:writer-created", true),
        ("install:index-renamed", true),
    ] {
        let mut s = stranded();
        s.e.close();
        crash::arm(point);
        let crashed = catch_unwind(AssertUnwindSafe(|| {
            reimport_vault(None, None, &s.e.vault, NOW_MS)
        }));
        assert!(crashed.is_err(), "{point} did not fire");
        assert!(
            !s.core_data().exists(),
            "{point}: cut off before the commit"
        );

        if by_open {
            let app = s.e._dir.path().join("tauri-data");
            std::fs::create_dir_all(&app).unwrap();
            let env = ProfileEnv {
                app_data: s.e._dir.path().join("no-app-data"),
                override_dir: Some(s.e._dir.path().join("no-profile")),
                host: HostOs::current(),
            };
            let imports = DeferredImports {
                env,
                tauri_data_dir: app,
                telemetry: Arc::new(NoTelemetry),
                crash_after: None,
                keychain: None,
            };
            s.e.session.set_vault_migrator(imports.migrator());
            s.e.open();
        } else {
            reimport_vault(None, None, &s.e.vault, NOW_MS).unwrap();
            s.e.open();
        }
        reimported(&mut s);
    }
}
