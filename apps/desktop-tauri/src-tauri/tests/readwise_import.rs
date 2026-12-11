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

/// #7464 H1: "Import now" while the scheduler's run is in flight joins that run instead of
/// starting another, waits without holding the schedule the run needs to end, and answers the
/// joined run's counts. The books are fetched and written once.
#[test]
fn the_dialogs_import_joins_the_scheduled_run_and_both_end_after_one_run() {
    let mut server = readwise(
        json!([
            book(1, "books", "Dune", json!([live(1)])),
            book(2, "articles", "Essay", json!([live(2)])),
        ]),
        json!([]),
        true,
    );
    let f = fixture_at(server.origin.clone());
    let keys = tempfile::tempdir().unwrap();
    import_target(&f, keys.path());
    f.store_token(TOKEN);
    // A first import ran before: the schedule is due.
    RunState::new(f.runs.library().store())
        .set_cursor("2026-10-22T00:00:00.000Z")
        .unwrap();
    let ticking = Arc::clone(&f.runs);
    let tick = std::thread::spawn(move || ticking.tick());
    let deadline = std::time::Instant::now() + crate::support::WAIT;
    while !server.asked("/api/v2/export/") {
        assert!(
            std::time::Instant::now() < deadline,
            "the scheduled run never started"
        );
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    assert!(f.runs.is_running());

    let webview = f.mocked.webview.clone();
    let (answered, answer) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let _ = answered.send(crate::support::invoke_on(
            &webview,
            "import_start",
            json!({ "input": { "importId": "import-now", "importerId": "readwise", "sourcePaths": [] } }),
        ));
    });
    // Time for the dialog's run to join; joined or not, the run must be able to end.
    std::thread::sleep(std::time::Duration::from_millis(300));
    drop(server.release.take());

    let summary = answer
        .recv_timeout(crate::support::WAIT)
        .expect("the dialog's import never returned")
        .expect("the joined run's summary");
    tick.join().unwrap();
    assert_eq!(summary["imported"], 2, "{summary}");
    assert_eq!(notes(&f).len(), 2, "{:?}", notes(&f));
    let scans = server
        .requests
        .lock()
        .unwrap()
        .iter()
        .filter(|target| target.contains("/api/v2/export/") && !target.contains("ids="))
        .count();
    assert_eq!(scans, 1, "a second run read the export");
    f.runs.stop();
}

/// The dialog on a device that does not pull Readwise: Electron's "Readwise syncs on <device>",
/// nothing written, the claim where it was.
#[test]
fn the_dialogs_import_on_a_device_that_does_not_pull_names_the_one_that_does() {
    let server = readwise(
        json!([book(1, "books", "Dune", json!([live(1)]))]),
        json!([]),
        false,
    );
    let f = fixture_at(server.origin.clone());
    let keys = tempfile::tempdir().unwrap();
    import_target(&f, keys.path());
    f.store_token(TOKEN);
    f.claim(Some(("dev-a", Some("Desk Mac"))));

    let refused = import(&f, "first-import").unwrap_err();

    let args = Args::from([("device".to_owned(), i18n::Arg::from("Desk Mac"))]);
    assert_eq!(
        refused["message"],
        i18n::t("en", "errors:importer.readwiseSyncsOnDevice", &args)
    );
    assert!(notes(&f).is_empty());
    assert_eq!(f.holder().as_deref(), Some("dev-a"));
    assert!(!server.asked("/api/v2/export/"));
    f.runs.stop();
}
