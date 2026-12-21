//! A command's round trip through the IPC a renderer calls, over a 1000-note vault (#3530
//! 13q-7): the request parsed, the command run on the blocking pool, the answer serialized.
//! `the_step_30_commands_round_trip` is #3547's "command round trip p50 under 1 ms" row, over
//! the reads the sidebar, home board and graph make. Ignored, release-build measurements that
//! assert no time:
//!
//! ```text
//! MEMRY_ENV=development cargo test -p memry-tauri --release --test integration ipc_round_trip:: -- --ignored --nocapture --test-threads=1
//! ```

use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::support::{LOCAL_ORIGIN, Mocked, WAIT};
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_tauri::events::HomePageCreatedEvent;
use serde_json::{Value, json};
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{INVOKE_KEY, MockRuntime, get_ipc_response};
use tauri::webview::InvokeRequest;
use tauri::{Listener, Manager};
use tauri_specta::{ErrorHandlingMode, Event, collect_commands};

const NOTES: usize = 1000;
const CALLS: usize = 500;
const WARM_UP: usize = 10;

/// `p50`, `p95` and `p99` of `CALLS` calls of `call`, after `WARM_UP` that are not counted.
fn report(what: &str, mut call: impl FnMut()) {
    for _ in 0..WARM_UP {
        call();
    }
    let mut times: Vec<Duration> = (0..CALLS)
        .map(|_| {
            let started = Instant::now();
            call();
            started.elapsed()
        })
        .collect();
    times.sort();
    let at = |q: usize| times[(times.len() * q / 100).min(times.len() - 1)];
    println!(
        "{what}: p50 {:?}, p95 {:?}, p99 {:?}, max {:?}, n {CALLS}",
        at(50),
        at(95),
        at(99),
        times[times.len() - 1]
    );
}

fn round_trips(mocked: &Mocked, what: &str, cmd: &str, args: &Value) {
    report(what, || {
        mocked.invoke(cmd, args.clone()).unwrap();
    });
}

/// A binary command's answer bytes.
fn invoke_raw(mocked: &Mocked, cmd: &str, args: Value) -> Vec<u8> {
    let request = InvokeRequest {
        cmd: cmd.into(),
        callback: CallbackFn(0),
        error: CallbackFn(1),
        url: LOCAL_ORIGIN.parse().unwrap(),
        body: InvokeBody::Json(args),
        headers: tauri::http::HeaderMap::new(),
        invoke_key: INVOKE_KEY.to_string(),
    };
    match get_ipc_response(&mocked.webview, request) {
        Ok(InvokeResponseBody::Raw(bytes)) => bytes,
        other => panic!("{cmd} answered {other:?}"),
    }
}

#[test]
#[ignore = "a release-build measurement"]
fn a_commands_round_trip_over_a_1000_note_vault() {
    let texts: Vec<(String, String)> = (0..NOTES)
        .map(|i| {
            (
                format!("Folder {}/Note {i}.md", i % 20),
                format!("# Note {i}\n\nSome words, #tag{}.\n", i % 7),
            )
        })
        .collect();
    let files: Vec<(&str, &str)> = texts
        .iter()
        .map(|(path, text)| (path.as_str(), text.as_str()))
        .collect();
    // As `registry::builder` lists it, with its error handling.
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::notes::notes_list::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&files, commands);
    let one = json!({ "options": { "limit": 1 } });
    round_trips(&mocked, "notes_list, one note", "notes_list", &one);
    // What the sidebar asks for (`use-note-tree-data.ts`).
    let tree = json!({ "options": { "limit": 10_000, "fields": "tree" } });
    let answer = mocked.invoke("notes_list", tree.clone()).unwrap();
    assert_eq!(answer["notes"].as_array().map(Vec::len), Some(NOTES));
    round_trips(
        &mocked,
        "notes_list, the sidebar's tree",
        "notes_list",
        &tree,
    );
}

/// One in-memory keychain, shared by every build.
struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

fn manage_identity(mocked: &Mocked) -> tempfile::TempDir {
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(keychain, None, WAIT));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    mocked.webview.app_handle().manage(store);
    keys
}

#[test]
fn delayed_home_seed_cannot_write_to_the_next_vault() {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::home_pages::home_pages_list::<MockRuntime>,
            memry_tauri::commands::home_pages::home_pages_seed_if_empty::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let _keys = manage_identity(&mocked);
    let session = mocked.session();
    let seed = |path: &str| {
        mocked.invoke(
            "home_pages_seed_if_empty",
            json!({ "vaultPath": path, "name": "Home", "widgets": [
                { "id": "recent", "type": "recently-edited", "x": 0, "y": 0, "w": 4, "h": 4 },
                { "id": "marks", "type": "bookmarks", "x": 0, "y": 4, "w": 4, "h": 4 }
            ] }),
        )
    };
    let origin = session.status().path.unwrap();
    let list = || mocked.invoke("home_pages_list", json!({})).unwrap();
    let held = list();

    let next = tempfile::tempdir().unwrap();
    session.switch(next.path()).unwrap();
    let current = session.status().path.unwrap();
    assert_ne!(origin, current);
    let db = rusqlite::Connection::open(next.path().join(".memry/core/data.db")).unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    mocked
        .webview
        .app_handle()
        .listen_any(HomePageCreatedEvent::NAME, move |event| {
            tx.send(serde_json::from_str::<Value>(event.payload()).unwrap())
                .unwrap();
        });
    let effects = || {
        let queued: i64 = db
            .query_row(
                "SELECT count(*) FROM outbox WHERE item_type = 'home_page'",
                [],
                |row| row.get(0),
            )
            .unwrap();
        (list(), queued, rx.try_iter().collect::<Vec<_>>())
    };

    // The leaving workspace receives its preflight reply after the switch.
    assert_eq!(held, json!([]));
    let stale = seed(&origin);
    assert_eq!(effects(), (json!([]), 0, vec![]));
    assert_eq!(stale.unwrap_err()["code"], "vault_changed");

    let id = seed(&current).unwrap();
    assert!(id.is_string());
    let (boards, queued, events) = effects();
    assert_eq!(boards[0]["id"], id);
    assert_eq!(queued, 1);
    assert_eq!(events, [json!({ "id": id })]);
    session.close();
}

/// The Step 30 reads a window makes on navigation, over 1000 notes of two wiki links each,
/// 200 canvases, 50 bookmarks and 30 recents. The folder view commands take `AppHandle<Wry>`
/// and cannot run on the mock runtime; `memry-desktop`'s `nav_perf` times their call.
#[test]
#[ignore = "a release-build measurement"]
fn the_step_30_commands_round_trip() {
    const CANVASES: usize = 200;
    let texts: Vec<(String, String)> = (0..NOTES)
        .map(|i| {
            (
                format!("Folder {}/Note {i}.md", i % 20),
                format!(
                    "# Note {i}\n\nSee [[Note {}]] and [[Note {}]].\n",
                    (i + 1) % NOTES,
                    (i + 7) % NOTES
                ),
            )
        })
        .collect();
    let files: Vec<(&str, &str)> = texts
        .iter()
        .map(|(path, text)| (path.as_str(), text.as_str()))
        .collect();
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::bookmarks::bookmarks_create::<MockRuntime>,
            memry_tauri::commands::bookmarks::bookmarks_list::<MockRuntime>,
            memry_tauri::commands::canvas::canvas_create::<MockRuntime>,
            memry_tauri::commands::canvas::canvas_list::<MockRuntime>,
            memry_tauri::commands::canvas_folders::canvas_folder_list::<MockRuntime>,
            memry_tauri::commands::graph::graph_get_layout::<MockRuntime>,
            memry_tauri::commands::home_pages::home_pages_list::<MockRuntime>,
            memry_tauri::commands::recents::recents_list::<MockRuntime>,
            memry_tauri::commands::recents::recents_record::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&files, commands);
    let _keys = manage_identity(&mocked);

    for i in 0..CANVASES {
        mocked
            .invoke(
                "canvas_create",
                json!({ "input": { "title": format!("Canvas {i}") } }),
            )
            .unwrap();
    }
    let open = mocked.session().current().unwrap();
    for i in 0..50 {
        let id = open
            .vault
            .note_files()
            .by_path(&format!("Folder {}/Note {i}.md", i % 20))
            .unwrap()
            .expect("an indexed note")
            .note_id;
        let item = json!({ "input": { "itemType": "note", "itemId": id } });
        mocked.invoke("bookmarks_create", item.clone()).unwrap();
        if i < 30 {
            mocked.invoke("recents_record", item).unwrap();
        }
    }
    drop(open);

    let none = json!({});
    let canvases = mocked.invoke("canvas_list", none.clone()).unwrap();
    assert_eq!(
        canvases["canvases"].as_array().map(Vec::len),
        Some(CANVASES)
    );
    round_trips(&mocked, "canvas_folder_list", "canvas_folder_list", &none);
    round_trips(&mocked, "home_pages_list", "home_pages_list", &none);
    let layout = json!({ "viewKey": "global" });
    round_trips(&mocked, "graph_get_layout", "graph_get_layout", &layout);
    let recents = json!({ "limit": null });
    let listed = mocked.invoke("recents_list", recents.clone()).unwrap();
    assert_eq!(listed.as_array().map(Vec::len), Some(30));
    round_trips(
        &mocked,
        "recents_list, 30 recents",
        "recents_list",
        &recents,
    );
    let bookmarks = json!({ "input": {} });
    let listed = mocked.invoke("bookmarks_list", bookmarks.clone()).unwrap();
    assert_eq!(listed["total"], 50);
    round_trips(
        &mocked,
        "bookmarks_list, 50 bookmarks",
        "bookmarks_list",
        &bookmarks,
    );
    round_trips(&mocked, "canvas_list, 200 canvases", "canvas_list", &none);
    let graph: Value =
        serde_json::from_slice(&invoke_raw(&mocked, "graph_get_graph_data", none.clone())).unwrap();
    let edges = graph["edges"].as_array().map_or(0, Vec::len);
    assert!(edges >= 2 * NOTES, "{edges} edges");
    report("graph_get_graph_data, 1000 notes", || {
        invoke_raw(&mocked, "graph_get_graph_data", none.clone());
    });
}
