//! The import dialog's commands that are not a run, over IPC on an app with no vault open, in
//! Electron's shapes: `import_preview` (`import:preview`), the Apple Notes panel's folder scan
//! and password check, and the OneNote panel's commands with and without a client id. A preview or
//! a scan reads only what the import picker returned and leaves the pick for the run it comes
//! before.

use std::collections::HashMap;
use std::fs;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::support::invoke_on;
use memry_core::api::errors::SecureStoreError;
use memry_desktop::import::Registry;
use memry_desktop::import::onenote::auth::{OneNoteAuth, SERVICE};
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::import::source_paths::ImportGrants;
use memry_desktop::seams::secure_store::GenericSecrets;
use memry_tauri::commands::import_sources::ONENOTE_NOT_CONFIGURED;
use serde_json::{Value, json};
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_specta::collect_commands;

struct App {
    app: tauri::AppHandle<MockRuntime>,
    window: WebviewWindow<MockRuntime>,
    grants: Arc<ImportGrants>,
    source: tempfile::TempDir,
}

fn app() -> App {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::import::import_preview::<MockRuntime>,
            memry_tauri::commands::import_sources::import_apple_notes_folders::<MockRuntime>,
            memry_tauri::commands::import_sources::import_apple_notes_check_unlock::<MockRuntime>,
            memry_tauri::commands::import_sources::import_onenote_status::<MockRuntime>,
            memry_tauri::commands::import_sources::import_onenote_connect::<MockRuntime>,
            memry_tauri::commands::import_sources::import_onenote_disconnect::<MockRuntime>,
            memry_tauri::commands::import_sources::import_onenote_notebooks::<MockRuntime>,
        ]);
    let app = mock_builder()
        .invoke_handler(commands.invoke_handler())
        .build(mock_context(noop_assets()))
        .expect("mock app");
    app.manage(Arc::new(ImportRunner::new(Arc::new(Registry::builtin()))));
    let grants = Arc::new(ImportGrants::default());
    app.manage(grants.clone());
    let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("window");
    let handle = app.handle().clone();
    std::mem::forget(app);
    App {
        app: handle,
        window,
        grants,
        source: tempfile::tempdir().unwrap(),
    }
}

impl App {
    fn call(&self, cmd: &str, args: Value) -> Result<Value, Value> {
        invoke_on(&self.window, cmd, args)
    }

    fn preview(&self, importer_id: &str, path: &str) -> Result<Value, Value> {
        self.call(
            "import_preview",
            json!({ "input": {
                "importId": "preview-1",
                "importerId": importer_id,
                "sourcePaths": [path],
            } }),
        )
    }

    /// A file in the source folder, picked as the import picker returns it.
    fn picked(&self, name: &str, text: &str) -> String {
        let path = self.source.path().join(name);
        fs::write(&path, text).unwrap();
        self.grants.grant_run(std::slice::from_ref(&path));
        path.to_string_lossy().into_owned()
    }
}

#[test]
fn import_preview_answers_electrons_preview_and_keeps_the_pick_for_the_run() {
    let app = app();
    let path = app.picked("books.csv", "title,author\nDune,Herbert\nEmma,Austen\n");

    let preview = app.preview("csv", &path).expect("a picked CSV previews");

    let group = &preview["groups"][0];
    assert_eq!(preview["groups"].as_array().unwrap().len(), 1, "{preview}");
    assert_eq!(group["label"], "books.csv", "{preview}");
    assert_eq!(
        group["counts"][0],
        json!({ "labelKey": "import.stats.notes", "value": 2 }),
        "{preview}"
    );
    assert_eq!(group["sampleTitles"], json!(["Dune", "Emma"]), "{preview}");
    assert!(group.get("error").is_none(), "{preview}");
    app.grants
        .admit_run(std::slice::from_ref(&path))
        .expect("the run after the preview reads the pick");
}

#[test]
fn import_preview_refuses_a_path_the_picker_did_not_return() {
    let app = app();
    let path = app.source.path().join("secret.csv");
    fs::write(&path, "title\nkey\n").unwrap();

    let refused = app.preview("csv", &path.to_string_lossy()).unwrap_err();

    assert_eq!(refused["code"], "import_path_refused", "{refused}");
}

#[test]
fn import_preview_rejects_with_electrons_message_for_no_preview_or_unknown_importer() {
    let app = app();
    let path = app.picked("note.md", "# Note\n");

    let markdown = app.preview("markdown", &path).unwrap_err();
    let unknown = app.preview("nope", &path).unwrap_err();

    assert_eq!(
        markdown["message"], "Importer \"markdown\" has no preview",
        "{markdown}"
    );
    assert_eq!(unknown["message"], "Unknown importer: nope", "{unknown}");
}

#[test]
fn onenote_answers_as_electron_without_a_client_id() {
    let app = app();

    let status = app.call("import_onenote_status", json!({})).unwrap();
    let connect = app.call("import_onenote_connect", json!({})).unwrap_err();
    let notebooks = app.call("import_onenote_notebooks", json!({})).unwrap_err();
    let disconnect = app.call("import_onenote_disconnect", json!({})).unwrap();

    assert_eq!(
        status,
        json!({ "configured": false, "connected": false, "account": null })
    );
    assert_eq!(connect["message"], ONENOTE_NOT_CONFIGURED, "{connect}");
    assert_eq!(notebooks["message"], ONENOTE_NOT_CONFIGURED, "{notebooks}");
    assert_eq!(disconnect, Value::Null);
}

/// The OS keychain's stand-in.
#[derive(Default)]
struct Keychain(Mutex<HashMap<(String, String), Vec<u8>>>);

impl GenericSecrets for Keychain {
    fn get_secret(
        &self,
        service: &str,
        account: &str,
    ) -> Result<Option<Vec<u8>>, SecureStoreError> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(&(service.to_owned(), account.to_owned()))
            .cloned())
    }
    fn set_secret(
        &self,
        service: &str,
        account: &str,
        value: &[u8],
    ) -> Result<(), SecureStoreError> {
        self.0
            .lock()
            .unwrap()
            .insert((service.to_owned(), account.to_owned()), value.to_vec());
        Ok(())
    }
    fn delete_secret(&self, service: &str, account: &str) -> Result<(), SecureStoreError> {
        self.0
            .lock()
            .unwrap()
            .remove(&(service.to_owned(), account.to_owned()));
        Ok(())
    }
}

#[test]
fn onenote_reports_the_stored_account_and_disconnect_forgets_it() {
    let app = app();
    let keychain = Arc::new(Keychain::default());
    for (account, value) in [
        ("refresh-token-__memry_onenote__", "ref"),
        ("access-token-__memry_onenote__", "acc"),
        (
            "profile-__memry_onenote__",
            r#"{"name":"Ada","email":"ada@example.com"}"#,
        ),
    ] {
        keychain
            .set_secret(SERVICE, account, value.as_bytes())
            .unwrap();
    }
    let http = memry_desktop::http::builder().no_proxy().build().unwrap();
    app.app.manage(OneNoteAuth::new(
        "cid",
        http,
        keychain.clone(),
        None,
        Duration::from_secs(1),
    ));

    let status = app.call("import_onenote_status", json!({})).unwrap();
    assert_eq!(
        status,
        json!({ "configured": true, "connected": true,
                "account": { "name": "Ada", "email": "ada@example.com" } })
    );
    assert_eq!(
        app.call("import_onenote_disconnect", json!({})).unwrap(),
        Value::Null
    );
    assert!(keychain.0.lock().unwrap().is_empty());
    assert_eq!(
        app.call("import_onenote_status", json!({})).unwrap(),
        json!({ "configured": true, "connected": false, "account": null })
    );
}

/// A `group.com.apple.notes` folder holding a `NoteStore.sqlite` with the columns Electron's
/// tests build (`apple-notes-importer.test.ts:71`): account 10 ("iCloud") with `Work` (two
/// notes), `Work/Clients` (one), a smart folder and the trash (one note each), one unfiled note
/// and, in `Work`, two locked notes whose key material no password opens.
fn notes_library(dir: &std::path::Path) -> std::path::PathBuf {
    let library = dir.join("group.com.apple.notes");
    fs::create_dir(&library).unwrap();
    let db = rusqlite::Connection::open(library.join("NoteStore.sqlite")).unwrap();
    db.execute_batch(
        "CREATE TABLE z_primarykey (Z_ENT INTEGER, Z_NAME TEXT);
         CREATE TABLE ziccloudsyncingobject (
           z_pk INTEGER PRIMARY KEY, z_ent INTEGER, zname TEXT, zidentifier TEXT, ztitle1 TEXT,
           ztitle2 TEXT, zfolder INTEGER, zparent INTEGER, zfoldertype INTEGER, zowner INTEGER,
           zispasswordprotected INTEGER, zcryptosalt BLOB, zcryptoiterationcount INTEGER,
           zcryptowrappedkey BLOB);
         CREATE TABLE zicnotedata (z_pk INTEGER PRIMARY KEY, znote INTEGER, zdata BLOB,
           zcryptoinitializationvector BLOB, zcryptotag BLOB);
         INSERT INTO z_primarykey VALUES (1, 'ICAccount'), (2, 'ICFolder'), (3, 'ICNote');
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, zname, zidentifier)
           VALUES (10, 1, 'iCloud', 'ACCT-UUID');
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, ztitle2, zparent, zidentifier, zfoldertype, zowner)
           VALUES (20, 2, 'Work', NULL, 'WORK-UUID', 0, 10),
                  (21, 2, 'Clients', 20, 'CLIENTS-UUID', 0, 10),
                  (22, 2, 'Smart', NULL, 'SMART-UUID', 3, 10),
                  (23, 2, 'Recently Deleted', NULL, 'TRASH-UUID', 1, 10);
         INSERT INTO ziccloudsyncingobject (z_pk, z_ent, ztitle1, zfolder, zispasswordprotected,
           zcryptosalt, zcryptoiterationcount, zcryptowrappedkey)
           VALUES (30, 3, 'One', 20, 0, NULL, NULL, NULL), (31, 3, 'Two', 20, 0, NULL, NULL, NULL),
                  (32, 3, 'Deep', 21, 0, NULL, NULL, NULL), (33, 3, 'Saved', 22, 0, NULL, NULL, NULL),
                  (34, 3, 'Gone', 23, 0, NULL, NULL, NULL), (35, 3, 'Loose', NULL, 0, NULL, NULL, NULL),
                  (36, 3, 'Secret', 20, 1, x'00112233445566778899aabbccddeeff', 1000,
                   x'000102030405060708090a0b0c0d0e0f1011121314151617'),
                  (37, 3, 'Diary', 20, 1, x'00112233445566778899aabbccddeeff', 1000,
                   x'000102030405060708090a0b0c0d0e0f1011121314151617');
         INSERT INTO zicnotedata (znote, zdata, zcryptoinitializationvector, zcryptotag)
           VALUES (30, x'00', NULL, NULL), (31, x'00', NULL, NULL), (32, x'00', NULL, NULL),
                  (33, x'00', NULL, NULL), (34, x'00', NULL, NULL), (35, x'00', NULL, NULL),
                  (36, x'deadbeef', x'000102030405060708090a0b0c0d0e0f', x'000102030405060708090a0b0c0d0e0f'),
                  (37, x'deadbeef', x'000102030405060708090a0b0c0d0e0f', x'000102030405060708090a0b0c0d0e0f');",
    )
    .unwrap();
    library
}

impl App {
    /// The library, picked as the import picker returns a folder.
    fn picked_library(&self) -> String {
        let library = notes_library(self.source.path());
        self.grants.grant_run(std::slice::from_ref(&library));
        library.to_string_lossy().into_owned()
    }
}

#[test]
fn apple_notes_scans_the_picked_librarys_folder_tree_as_electron_does() {
    let app = app();
    let path = app.picked_library();

    let folders = app
        .call(
            "import_apple_notes_folders",
            json!({ "input": { "sourcePath": path } }),
        )
        .expect("a picked library scans");

    // `scanAppleNotesFolders` (`note-store.ts:265`): nesting, direct and total counts, no smart
    // folder or trash, unfiled and locked notes counted apart.
    assert_eq!(
        folders,
        json!({
            "accounts": [{
                "id": "ACCT-UUID",
                "name": "iCloud",
                "folders": [{
                    "id": "WORK-UUID",
                    "title": "Work",
                    "noteCount": 4,
                    "totalNoteCount": 5,
                    "children": [{
                        "id": "CLIENTS-UUID",
                        "title": "Clients",
                        "noteCount": 1,
                        "totalNoteCount": 1,
                        "children": [],
                    }],
                }],
            }],
            "unfiledNoteCount": 1,
            "lockedNoteCount": 2,
        })
    );
    app.grants
        .admit_run(std::slice::from_ref(&path))
        .expect("the run after the scan reads the pick");
}

#[test]
fn apple_notes_counts_the_locked_notes_a_password_does_not_open() {
    let app = app();
    let path = app.picked_library();

    let checked = app
        .call(
            "import_apple_notes_check_unlock",
            json!({ "input": { "sourcePath": path, "password": "hunter2" } }),
        )
        .expect("a picked library is checked");

    assert_eq!(checked, json!({ "unlocked": 0, "total": 2 }));
}

#[test]
fn apple_notes_refuses_a_library_the_picker_did_not_return_and_an_empty_path() {
    let app = app();
    let library = notes_library(app.source.path());
    let path = library.to_string_lossy();

    let folders = app
        .call(
            "import_apple_notes_folders",
            json!({ "input": { "sourcePath": path } }),
        )
        .unwrap_err();
    let checked = app
        .call(
            "import_apple_notes_check_unlock",
            json!({ "input": { "sourcePath": path, "password": "hunter2" } }),
        )
        .unwrap_err();
    let empty = app
        .call(
            "import_apple_notes_folders",
            json!({ "input": { "sourcePath": "" } }),
        )
        .unwrap_err();

    assert_eq!(folders["code"], "import_path_refused", "{folders}");
    assert_eq!(checked["code"], "import_path_refused", "{checked}");
    assert_eq!(empty["code"], "invalid_input", "{empty}");
}

#[test]
fn apple_notes_answers_electrons_sentence_for_a_folder_without_a_library() {
    let app = app();
    let empty = app.source.path().join("empty");
    fs::create_dir(&empty).unwrap();
    app.grants.grant_run(std::slice::from_ref(&empty));

    let missing = app
        .call(
            "import_apple_notes_folders",
            json!({ "input": { "sourcePath": empty.to_string_lossy() } }),
        )
        .unwrap_err();

    // `openNoteStore` (`note-store.ts:134`).
    let message = missing["message"].as_str().unwrap();
    assert!(
        message.starts_with("Apple Notes database not found at ")
            && message.ends_with("Open the Notes app once to create it, or select the \u{201c}group.com.apple.notes\u{201d} folder."),
        "{missing}"
    );
}
