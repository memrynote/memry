//! End-to-end IPC round-trip tests for `pdf_highlights_*` commands over a real vault (#1726, #6322).

use std::fs;
use std::sync::{Arc, Mutex};

use crate::support::{Mocked, WAIT};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore as _, SecureStoreKey};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_tauri::commands::pdf_highlights as pdf_hl;
use memry_tauri::events::PdfHighlightChangedEvent;
use serde_json::{Value, json};
use tauri::test::MockRuntime;
use tauri::{Listener, Manager};
use tauri_specta::{Event as _, collect_commands};

const NOTE_BODY: &str = "Research notes.\n";
const SAMPLE_PDF_BYTES: &[u8] = b"%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n";

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct Fixture {
    mocked: Mocked,
    _keys: tempfile::TempDir,
    note_id: String,
    heard: Arc<Mutex<Vec<Value>>>,
}

fn commands() -> tauri_specta::Builder<MockRuntime> {
    tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            pdf_hl::pdf_highlights_create::<MockRuntime>,
            pdf_hl::pdf_highlights_get::<MockRuntime>,
            pdf_hl::pdf_highlights_list::<MockRuntime>,
            pdf_hl::pdf_highlights_recolor::<MockRuntime>,
            pdf_hl::pdf_highlights_reconcile_sidecars::<MockRuntime>,
            pdf_hl::pdf_highlights_relocate::<MockRuntime>,
            pdf_hl::pdf_highlights_resolve_reference::<MockRuntime>,
            pdf_hl::pdf_highlights_resolve_source::<MockRuntime>,
            pdf_hl::pdf_highlights_search::<MockRuntime>,
            pdf_hl::pdf_highlights_set_comment::<MockRuntime>,
            pdf_hl::pdf_highlights_set_source_local_only::<MockRuntime>,
            pdf_hl::pdf_highlights_soft_delete::<MockRuntime>,
            pdf_hl::pdf_highlights_source_privacy::<MockRuntime>,
            pdf_hl::pdf_highlights_sync_enable_scope::<MockRuntime>,
            pdf_hl::pdf_highlights_undo_delete::<MockRuntime>,
            pdf_hl::pdf_highlights_used_in::<MockRuntime>,
        ])
}

fn opened() -> Fixture {
    let mocked = Mocked::open(&[("notes/Research.md", NOTE_BODY)], commands());
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[17u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle().clone();
    app.manage(store);

    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    app.listen_any(PdfHighlightChangedEvent::NAME, move |event| {
        let payload = serde_json::from_str(event.payload()).unwrap();
        sink.lock().unwrap().push(payload);
    });

    let note_id = mocked
        .session()
        .current()
        .unwrap()
        .vault
        .note_files()
        .by_path("notes/Research.md")
        .unwrap()
        .unwrap()
        .note_id;

    Fixture {
        mocked,
        _keys: keys,
        note_id,
        heard,
    }
}

impl Fixture {
    fn invoke(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        self.mocked.invoke(cmd, args)
    }

    fn ok(&self, cmd: &str, args: Value) -> Value {
        self.invoke(cmd, args)
            .unwrap_or_else(|error| panic!("{cmd}: {error}"))
    }

    fn heard(&self) -> Vec<Value> {
        std::mem::take(&mut *self.heard.lock().unwrap())
    }
}

#[test]
fn attachment_highlight_lifecycle_broadcasts_events_and_keeps_pdf_immutable() {
    let f = opened();
    let vault_root = f.mocked.session().current().unwrap().path.clone();
    let att_dir = vault_root.join("attachments").join(&f.note_id);
    fs::create_dir_all(&att_dir).unwrap();
    let pdf_path = att_dir.join("abc123-paper.pdf");
    fs::write(&pdf_path, SAMPLE_PDF_BYTES).unwrap();

    let resolved = f.ok(
        "pdf_highlights_resolve_source",
        json!({
            "input": {
                "kind": "attachment",
                "noteId": f.note_id,
                "url": format!("../attachments/{}/abc123-paper.pdf", f.note_id),
            }
        }),
    );
    let expected_source_id = format!("attachments/{}/abc123-paper.pdf", f.note_id);
    assert_eq!(resolved["sourceKind"], "attachment");
    assert_eq!(resolved["sourceId"], expected_source_id);
    assert_eq!(resolved["ownerNoteId"], f.note_id);
    assert_eq!(resolved["sourceFilename"], "abc123-paper.pdf");
    assert_eq!(resolved["privacy"], "syncable");
    assert!(
        resolved["sourceHash"]
            .as_str()
            .unwrap_or_default()
            .starts_with("sha256:")
    );

    let created = f.ok(
        "pdf_highlights_create",
        json!({
            "input": {
                "kind": "text",
                "color": "yellow",
                "sourceKind": resolved["sourceKind"],
                "sourceId": resolved["sourceId"],
                "ownerNoteId": resolved["ownerNoteId"],
                "sourceHash": resolved["sourceHash"],
                "sourceFilename": resolved["sourceFilename"],
                "page": 1,
                "quote": "copper meadow",
                "prefix": "Target: ",
                "suffix": " near the river.",
                "rects": [{ "x": 0.1, "y": 0.2, "width": 0.4, "height": 0.05 }],
                "comment": "Check soil moisture",
            }
        }),
    );
    let id = created["id"].as_str().unwrap().to_owned();
    assert_eq!(created["color"], "yellow");
    assert_eq!(created["comment"], "Check soil moisture");
    let events = f.heard();
    assert_eq!(events.len(), 1);
    assert_eq!(events[0]["reason"], "created");
    assert_eq!(events[0]["highlightId"], id);

    let listed = f.ok(
        "pdf_highlights_list",
        json!({ "input": { "sourceKind": "attachment", "sourceId": expected_source_id } }),
    );
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["id"], id);

    // Recolor keeps quote and comment untouched.
    let recolored = f.ok(
        "pdf_highlights_recolor",
        json!({ "input": { "id": id, "color": "green" } }),
    );
    assert_eq!(recolored["color"], "green");
    assert_eq!(recolored["quote"], "copper meadow");
    assert_eq!(recolored["comment"], "Check soil moisture");
    assert_eq!(f.heard()[0]["reason"], "recolored");

    // Independent comment edit and delete keep highlight intact.
    let edited = f.ok(
        "pdf_highlights_set_comment",
        json!({ "input": { "id": id, "comment": "Updated note" } }),
    );
    assert_eq!(edited["comment"], "Updated note");
    assert_eq!(f.heard()[0]["reason"], "comment_updated");

    let cleared = f.ok(
        "pdf_highlights_set_comment",
        json!({ "input": { "id": id, "comment": null } }),
    );
    assert!(cleared["comment"].is_null());
    assert_eq!(cleared["quote"], "copper meadow");
    assert_eq!(f.heard()[0]["reason"], "comment_updated");

    // Soft-delete hides from list/get and resolves as deleted; undo restores it.
    f.ok("pdf_highlights_soft_delete", json!({ "id": id }));
    assert_eq!(f.heard()[0]["reason"], "deleted");
    assert!(f.ok("pdf_highlights_get", json!({ "id": id })).is_null());
    let deleted_ref = f.ok("pdf_highlights_resolve_reference", json!({ "id": id }));
    assert_eq!(deleted_ref["status"], "deleted");
    assert_eq!(deleted_ref["page"], 1);

    let restored = f.ok("pdf_highlights_undo_delete", json!({ "id": id }));
    assert_eq!(restored["id"], id);
    assert!(restored["deletedAt"].is_null());
    assert_eq!(f.heard()[0]["reason"], "restored");

    // Validation errors reject cleanly.
    assert!(
        f.invoke(
            "pdf_highlights_create",
            json!({
                "input": {
                    "kind": "text",
                    "color": "blue",
                    "sourceKind": "attachment",
                    "sourceId": "",
                    "sourceFilename": "paper.pdf",
                    "page": 0,
                    "rects": [],
                }
            })
        )
        .is_err()
    );

    // Original PDF bytes on disk remain strictly unchanged.
    assert_eq!(fs::read(&pdf_path).unwrap(), SAMPLE_PDF_BYTES);
}

#[test]
fn copied_vault_rebinds_orphaned_standalone_pdf_highlights_on_resolve_and_reference_lookup() {
    let mocked = Mocked::open(&[("notes/Research.md", NOTE_BODY)], commands());
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[19u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle().clone();
    app.manage(store);

    let open = mocked.session().current().unwrap();
    let vault_root = open.path.clone();
    let pdf_path = vault_root.join("notes").join("Forest.pdf");
    fs::write(&pdf_path, SAMPLE_PDF_BYTES).unwrap();

    // Index the standalone PDF under a fresh note_id (simulating a newly copied vault with no SQLite DB).
    let new_pdf_id = "fresh-pdf-note-id";
    open.vault
        .db_handle()
        .call_blocking(|conn| {
            conn.execute(
                "INSERT INTO note_files (note_id, path, file_type, file_size, local_only, indexed_at)
                 VALUES (?1, 'notes/Forest.pdf', 'pdf', ?2, 0, 1776297600000)",
                rusqlite::params![new_pdf_id, SAMPLE_PDF_BYTES.len() as i64],
            )
            .map(drop)
            .map_err(|e| memry_core::api::errors::StorageError::Failed {
                what: e.to_string(),
            })
        })
        .unwrap();

    // Compute the exact SHA-256 of the standalone PDF via resolve_source first.
    let resolved_before = mocked
        .invoke(
            "pdf_highlights_resolve_source",
            json!({ "input": { "kind": "file_note", "fileId": new_pdf_id } }),
        )
        .unwrap();
    let pdf_hash = resolved_before["sourceHash"].as_str().unwrap().to_owned();

    // Plant an orphaned sidecar from a previous machine whose `sourceId` does not exist in this DB.
    let sidecar_dir = vault_root.join(".memry").join("pdf-annotations");
    fs::create_dir_all(&sidecar_dir).unwrap();
    let sidecar_json = json!({
        "version": 1,
        "sourceKind": "file_note",
        "sourceId": "old-machine-pdf-id",
        "ownerNoteId": null,
        "sourceHash": pdf_hash,
        "sourceFilename": "Forest.pdf",
        "highlights": [{
            "id": "hl-copied-standalone",
            "kind": "text",
            "color": "yellow",
            "page": 2,
            "quote": "Survival peaked at the gap edge.",
            "prefix": null,
            "suffix": null,
            "rects": [{ "x": 0.1, "y": 0.2, "width": 0.5, "height": 0.04 }],
            "anchorState": "anchored",
            "comment": "Restored after vault copy",
            "commentUpdatedAt": 1776297600000i64,
            "deletedAt": null,
            "createdAt": 1776297600000i64,
            "modifiedAt": 1776297600000i64,
            "clock": { "old-dev": 1 },
            "fieldClocks": { "color": { "old-dev": 1 }, "comment": { "old-dev": 1 } }
        }]
    });
    fs::write(
        sidecar_dir.join("file-note--old-machine-pdf-id.json"),
        serde_json::to_vec_pretty(&sidecar_json).unwrap(),
    )
    .unwrap();

    // Reconcile sidecars (as Vault::open does on a fresh copied vault).
    let report = mocked
        .invoke("pdf_highlights_reconcile_sidecars", json!({}))
        .unwrap();
    assert_eq!(report["highlightsApplied"], 1);

    // 1. Even BEFORE opening the PDF tab, resolving a note/canvas citation rebinds to `new_pdf_id`.
    let resolved_ref = mocked
        .invoke(
            "pdf_highlights_resolve_reference",
            json!({ "id": "hl-copied-standalone" }),
        )
        .unwrap();
    assert_eq!(resolved_ref["status"], "active");
    assert_eq!(resolved_ref["highlight"]["sourceId"], new_pdf_id);
    assert_eq!(
        resolved_ref["highlight"]["comment"],
        "Restored after vault copy"
    );

    // 2. Listing highlights for the freshly indexed standalone PDF returns the restored highlight.
    let listed = mocked
        .invoke(
            "pdf_highlights_list",
            json!({ "input": { "sourceKind": "file_note", "sourceId": new_pdf_id } }),
        )
        .unwrap();
    assert_eq!(listed.as_array().unwrap().len(), 1);
    assert_eq!(listed[0]["id"], "hl-copied-standalone");
    assert_eq!(fs::read(&pdf_path).unwrap(), SAMPLE_PDF_BYTES);
}
