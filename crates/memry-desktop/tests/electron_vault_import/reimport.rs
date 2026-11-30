//! "Re-import from this folder" (#6138): a vault a build before #6147 opened on a machine with no
//! Electron profile has an empty core tagged `electron` over Electron's `data.db`, and shows no
//! notes. Built here the way that build made it, a session with no migrator opening the folder.
//! The open offers the re-import (`electronNotImported`), the click brings the notes in under
//! their Electron ids, a crash part way is finished by the next click or open, and no other
//! vault is offered.

use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::Arc;

use memry_core::storage::import::DATA_FILE;
use memry_desktop::electron_import::orchestrator::reimport::{
    offers_reimport, register_notice, reimport_vault,
};
use memry_desktop::electron_import::orchestrator::{
    MigrationEvent, MigrationTelemetry, RunError, vault_migrator,
};
use memry_desktop::electron_import::vault_db::{
    CORE_DIR, VaultImportInput, crash, stage_vault_import,
};
use memry_desktop::electron_import::{HostOs, ProfileEnv, ProfileLock};
use memry_desktop::notes::identity::NotesIdentity;
use memry_desktop::vault::notices::{VaultNotice, VaultNotices};
use rusqlite::Connection;
use rusqlite::types::Value;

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
        self.notices
            .list()
            .contains(&VaultNotice::ElectronNotImported)
    }

    /// The click: the session closes the vault, re-imports it and opens it again.
    fn reimport(&mut self) -> Result<(), String> {
        self.e.core = None;
        let opened = self.e.session.reimport(&self.e.vault, |folder| {
            reimport_vault(None, folder, NOW_MS).map_err(|e| e.to_string())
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

/// The #6138 state, opened: an empty core tagged `electron` beside Electron's `data.db`.
fn stranded() -> Seeded {
    let mut s = session();
    electron_vault(&s);
    s.e.open();
    s.e.facts_until(indexed);
    assert!(s.e.rows().is_empty(), "the empty core adopts no file");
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

#[test]
fn a_vault_that_is_not_stranded_is_never_offered_and_never_reimported() {
    // Native: no Electron data beside the core.
    let mut native = session();
    native.e.write("Alpha.md", "Text\n");
    native.e.open();
    native.e.facts_until(indexed);
    assert!(!native.offered() && !offers_reimport(&native.e.vault));
    let refused = reimport_vault(None, &native.e.vault, NOW_MS);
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

#[test]
fn an_empty_core_that_synced_note_records_is_not_replaced() {
    let mut s = stranded();
    s.e.close();
    Connection::open(s.core_data())
        .unwrap()
        .execute(
            "INSERT INTO outbox (item_type, item_id, op, enqueued_at) VALUES ('note', 'n', 'upsert', 1)",
            [],
        )
        .unwrap();
    s.e.open();
    let refused = s.reimport();
    assert_eq!(refused, Err("errors:vault.electronReimportSynced".into()));
    assert!(s.e.rows().is_empty(), "the empty core stays, open");
    assert!(
        !s.e.vault
            .join(".memry")
            .join("core-empty-electron")
            .exists()
    );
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
            reimport_vault(None, &s.e.vault, NOW_MS)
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
            s.e.session
                .set_vault_migrator(vault_migrator(env, app, Arc::new(NoTelemetry), None));
            s.e.open();
        } else {
            reimport_vault(None, &s.e.vault, NOW_MS).unwrap();
            s.e.open();
        }
        reimported(&mut s);
    }
}
