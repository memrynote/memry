//! The Import dialog's Readwise run (#7460): `import_start` with `importerId: 'readwise'`, as
//! the dialog's "Import N notes" and "Import now" send it, through the real import registry into
//! the open vault's Readwise runs, over a local Readwise stand-in. Electron registers
//! `readwiseImporter` (`register-builtins.ts:49`); its run is the sync engine's.

use std::sync::{Arc, Mutex};

use crate::readwise::{Fixture, TOKEN, fixture_at};
use crate::readwise_preview::{book, files, live, readwise};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::i18n::{self, Args};
use memry_desktop::import::source_paths::ImportGrants;
use memry_desktop::readwise::run_state::RunState;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_tauri::events::ImportProgressEvent;
use serde_json::{Value, json};
use tauri::{Listener, Manager};
use tauri_specta::Event;

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

/// What `import_start` writes through besides Readwise: the device store and the picks.
fn import_target(f: &Fixture, keys: &std::path::Path) {
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(
        keychain,
        None,
        crate::support::WAIT,
    ));
    let store = Arc::new(DeviceIdentityStore::with_probe(&keyring, keys, || false));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = f.mocked.webview.app_handle();
    app.manage(store);
    app.manage(Arc::new(ImportGrants::default()));
}

/// The dialog's confirm: no paths, the account panel's options.
fn import(f: &Fixture, import_id: &str) -> Result<Value, Value> {
    f.mocked.invoke(
        "import_start",
        json!({ "input": {
            "importId": import_id,
            "importerId": "readwise",
            "sourcePaths": [],
            "options": {},
        } }),
    )
}

fn notes(f: &Fixture) -> Vec<String> {
    let root = f.mocked.session().current().unwrap().path;
    files(&root, &root)
        .into_iter()
        .filter(|path| path.starts_with("Readwise"))
        .collect()
}

#[test]
fn the_dialogs_first_import_writes_the_notes_with_its_progress() {
    let server = readwise(
        json!([
            book(1, "books", "Dune", json!([live(1)])),
            book(2, "articles", "Essay", json!([live(2)])),
        ]),
        json!([]),
        false,
    );
    let f = fixture_at(server.origin.clone());
    let keys = tempfile::tempdir().unwrap();
    import_target(&f, keys.path());
    f.store_token(TOKEN);
    let heard: Arc<Mutex<Vec<Value>>> = Arc::default();
    let sink = Arc::clone(&heard);
    f.mocked
        .webview
        .app_handle()
        .listen_any(ImportProgressEvent::NAME, move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });

    let summary = import(&f, "first-import").expect("the dialog's import");

    assert_eq!(summary["imported"], 2, "{summary}");
    assert_eq!(summary["failed"], json!([]));
    assert_eq!(notes(&f).len(), 2, "{:?}", notes(&f));
    let state = RunState::new(f.runs.library().store());
    assert!(state.cursor().unwrap().is_some(), "the first import ran");
    assert_eq!(
        f.holder().as_deref(),
        Some("dev-b"),
        "the run claimed Readwise"
    );
    let done = heard.lock().unwrap().last().cloned().expect("progress");
    assert_eq!(done["done"], true);
    assert_eq!(done["completed"], 2);
    assert_eq!(done["total"], 2);

    // "Import now" after the import: the same run, nothing new.
    let again = import(&f, "import-now").expect("the dialog's second import");
    assert_eq!(again["imported"], 0, "{again}");
    assert_eq!(notes(&f).len(), 2);
    f.runs.stop();
}

#[test]
fn the_dialogs_import_without_a_token_answers_electrons_sentence_and_writes_nothing() {
    let server = readwise(
        json!([book(1, "books", "Dune", json!([live(1)]))]),
        json!([]),
        false,
    );
    let f = fixture_at(server.origin.clone());
    let keys = tempfile::tempdir().unwrap();
    import_target(&f, keys.path());

    let refused = import(&f, "first-import").unwrap_err();

    assert_eq!(refused["code"], "import_failed");
    assert_eq!(
        refused["message"],
        i18n::t("en", "errors:importer.readwiseNotConnected", &Args::new())
    );
    assert!(notes(&f).is_empty());
    f.runs.stop();
}

/// The dialog's Cancel (`import_cancel` with the run's `importId`) stops the Readwise run, which
/// answers the summary so far and keeps the cursor where it was.
#[test]
fn the_dialogs_cancel_stops_the_readwise_run() {
    let (reached, in_flight) = std::sync::mpsc::channel();
    let f = fixture_at(crate::readwise::hanging_readwise(reached));
    let keys = tempfile::tempdir().unwrap();
    import_target(&f, keys.path());
    f.store_token(TOKEN);
    let webview = f.mocked.webview.clone();
    let run = std::thread::spawn(move || {
        crate::support::invoke_on(
            &webview,
            "import_start",
            json!({ "input": { "importId": "held", "importerId": "readwise", "sourcePaths": [] } }),
        )
    });
    in_flight
        .recv_timeout(crate::support::WAIT)
        .expect("the run reached Readwise");

    f.mocked
        .invoke("import_cancel", json!({ "input": { "importId": "held" } }))
        .expect("the cancel");

    let summary = run
        .join()
        .unwrap()
        .expect("a cancelled run answers its summary");
    assert_eq!(summary["imported"], 0);
    assert!(!f.runs.is_running());
    let state = RunState::new(f.runs.library().store());
    assert_eq!(state.cursor().unwrap(), None);
    f.runs.stop();
}
