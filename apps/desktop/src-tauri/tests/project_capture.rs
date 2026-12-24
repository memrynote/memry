//! `tasks_project_capture_url` and `tasks_project_import_files` (Electron's
//! `tasks:project-capture-url` and `tasks:project-import-files`; Step 21, #3538) through the IPC a
//! renderer calls, over a real vault: a pasted link becomes a note linked to the project, titled
//! by the page or by the URL when the page cannot be read; picked files are copied in and linked,
//! and a path the import dialog never answered refuses the call before any file is read.

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener};
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use crate::support::Mocked;
use memry_core::crypto::sodium;
use memry_core::seams::secure_store::{SecureStore, SecureStoreKey};
use memry_desktop::import::source_paths::ImportGrants;
use memry_desktop::notes::read;
use memry_desktop::seams::secure_store::{DeviceIdentityStore, KeyringStore, Store, StoreFactory};
use memry_desktop::services::web_fetch::{Limits, WebFetch};
use serde_json::{Value, json};
use tauri::Manager;
use tauri::test::MockRuntime;
use tauri_specta::collect_commands;

struct Keychain(Store);

impl StoreFactory for Keychain {
    fn build(&self) -> keyring_core::Result<Store> {
        Ok(self.0.clone())
    }
}

struct Fixture {
    mocked: Mocked,
    _keys: tempfile::TempDir,
    grants: Arc<ImportGrants>,
    project: String,
}

/// A vault with one project; `web` reads the pages of `hosts`, each pinned to a local address.
fn opened(hosts: &[(&str, SocketAddr)]) -> Fixture {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::task_projects::tasks_project_create::<MockRuntime>,
            memry_tauri::commands::task_projects::tasks_project_list_links::<MockRuntime>,
            memry_tauri::commands::project_capture::tasks_project_capture_url::<MockRuntime>,
            memry_tauri::commands::project_capture::tasks_project_import_files::<MockRuntime>,
        ]);
    let mocked = Mocked::open(&[], commands);
    let keys = tempfile::tempdir().unwrap();
    let keychain = Keychain(keyring_core::mock::Store::new().unwrap());
    let keyring = Arc::new(KeyringStore::with_factory(
        keychain,
        None,
        crate::support::WAIT,
    ));
    let store = Arc::new(DeviceIdentityStore::with_probe(
        &keyring,
        keys.path(),
        || false,
    ));
    let (_, secret) = sodium::sign_seed_keypair(&[9u8; 32]).unwrap();
    store
        .set(SecureStoreKey::DeviceSigningKey, secret.to_vec())
        .unwrap();
    let app = mocked.webview.app_handle().clone();
    app.manage(store);
    let grants = Arc::new(ImportGrants::default());
    app.manage(grants.clone());
    app.manage(WebFetch::for_tests(Limits::default(), hosts).unwrap());
    let created = mocked
        .invoke(
            "tasks_project_create",
            json!({ "input": { "name": "Research" } }),
        )
        .expect("the project");
    let project = created["project"]["id"].as_str().unwrap().to_owned();
    Fixture {
        mocked,
        _keys: keys,
        grants,
        project,
    }
}

impl Fixture {
    fn links(&self) -> Vec<Value> {
        let links = self
            .mocked
            .invoke("tasks_project_list_links", json!({ "id": self.project }))
            .expect("the links");
        links.as_array().unwrap().clone()
    }

    fn capture(&self, url: &str) -> Result<Value, Value> {
        self.mocked.invoke(
            "tasks_project_capture_url",
            json!({ "input": { "projectId": self.project, "url": url } }),
        )
    }

    fn import(&self, paths: &[&Path]) -> Result<Value, Value> {
        let paths: Vec<String> = paths
            .iter()
            .map(|path| path.to_string_lossy().into_owned())
            .collect();
        self.mocked.invoke(
            "tasks_project_import_files",
            json!({ "input": { "projectId": self.project, "sourcePaths": paths } }),
        )
    }

    fn note(&self, id: &str) -> (String, String) {
        let open = self.mocked.session().current().unwrap();
        let note = read::get(&open, id, None).unwrap().expect("the note");
        (note.title, note.content)
    }
}

/// A server that answers one request with `html`.
fn page(html: &'static str) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        let mut request = [0u8; 4096];
        let _ = stream.read(&mut request);
        let response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/html; charset=utf-8\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{html}",
            html.len()
        );
        stream.write_all(response.as_bytes()).unwrap();
    });
    addr
}

#[test]
fn a_captured_link_is_a_note_titled_by_its_page_and_linked_to_the_project() {
    let addr = page("<html><head><title>Yjs [CRDT]</title></head><body></body></html>");
    let fixture = opened(&[("wiki.example.org", addr)]);
    let url = format!("http://wiki.example.org:{}/wiki/Yjs_(CRDT)", addr.port());

    let result = fixture.capture(&url).expect("the capture");

    assert_eq!(result["success"], true, "{result}");
    let note_id = result["noteId"].as_str().unwrap();
    let (title, content) = fixture.note(note_id);
    assert_eq!(title, "Yjs [CRDT]");
    assert_eq!(content.trim_end(), format!("[Yjs \\[CRDT\\]](<{url}>)"));
    let links = fixture.links();
    assert_eq!(links.len(), 1, "{links:?}");
    assert_eq!(links[0]["itemType"], "note");
    assert_eq!(links[0]["itemId"], note_id);
}

#[test]
fn a_link_whose_page_cannot_be_read_is_titled_by_its_address() {
    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = closed.local_addr().unwrap();
    drop(closed);
    let fixture = opened(&[("gone.test", addr)]);
    let url = format!("http://gone.test:{}/a/b/", addr.port());

    let result = fixture.capture(&url).expect("the capture");

    assert_eq!(result["success"], true, "{result}");
    let (title, content) = fixture.note(result["noteId"].as_str().unwrap());
    assert_eq!(title, format!("gone.test:{}/a/b", addr.port()));
    assert_eq!(content.trim_end(), format!("[{url}]({url})"));
    assert_eq!(fixture.links().len(), 1);
}

/// Electron's `withDb` (`ipc/validate.ts:223-233`) refuses before `fetchUrlMetadata` runs:
/// with no vault open, the page is never requested.
#[test]
fn a_capture_with_no_vault_open_refuses_before_reading_the_page() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let requested = Arc::new(AtomicBool::new(false));
    let seen = requested.clone();
    std::thread::spawn(move || {
        let Ok((mut stream, _)) = listener.accept() else {
            return;
        };
        seen.store(true, Ordering::SeqCst);
        let mut request = [0u8; 4096];
        let _ = stream.read(&mut request);
        let html = "<html><head><title>Read</title></head></html>";
        let response = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: text/html\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{html}",
            html.len()
        );
        let _ = stream.write_all(response.as_bytes());
    });
    let fixture = opened(&[("closed.test", addr)]);
    fixture.mocked.session().close();

    let refused = fixture
        .capture(&format!("http://closed.test:{}/page", addr.port()))
        .expect_err("no vault is open");

    assert_eq!(refused["code"], "no_vault_open", "{refused}");
    assert!(
        !requested.load(Ordering::SeqCst),
        "the page was requested with no vault open"
    );
}

#[test]
fn a_capture_into_a_missing_project_answers_the_note_it_left() {
    let fixture = opened(&[]);
    let result = fixture
        .mocked
        .invoke(
            "tasks_project_capture_url",
            json!({ "input": { "projectId": "nope", "url": "http://127.0.0.1:1/x" } }),
        )
        .expect("the envelope");

    assert_eq!(result["success"], false, "{result}");
    assert!(result["noteId"].is_string(), "{result}");
    assert!(result["error"].is_string(), "{result}");
}

#[test]
fn picked_files_are_copied_in_and_linked_a_markdown_note_through_its_file() {
    // #7535: Electron's `linkProjectItem` decides by the item's type, so the copied note's file
    // names the project and the hub holds it as a note; a PDF stays a file.
    let fixture = opened(&[]);
    let outside = tempfile::tempdir().unwrap();
    let note = outside.path().join("brief.md");
    let pdf = outside.path().join("scan.pdf");
    fs::write(&note, "# Brief\n").unwrap();
    fs::write(&pdf, "%PDF-1.4\n").unwrap();
    fixture.grants.grant(&[note.clone(), pdf.clone()]);

    let result = fixture.import(&[&note, &pdf]).expect("the import");

    assert_eq!(result["success"], true, "{result}");
    assert_eq!(result["failed"], json!([]));
    let text = fs::read_to_string(fixture.mocked.vault.join("brief.md")).unwrap();
    assert_eq!(text, "---\nproject:\n  - Research\n---\n# Brief\n");
    assert_eq!(
        fs::read_to_string(fixture.mocked.vault.join("scan.pdf")).unwrap(),
        "%PDF-1.4\n"
    );
    let mut kinds: Vec<(String, String)> = fixture
        .links()
        .iter()
        .map(|link| {
            let kind = link["itemType"].as_str().unwrap().to_owned();
            (kind, link["itemId"].as_str().unwrap().to_owned())
        })
        .collect();
    kinds.sort();
    let linked = result["linked"].as_array().unwrap();
    assert_eq!(kinds.len(), 2, "{kinds:?}");
    assert_eq!(kinds[0].0, "file");
    assert_eq!(kinds[1].0, "note");
    assert!(kinds.iter().all(|(_, id)| linked.contains(&json!(id))));
}

#[test]
fn a_path_the_import_dialog_never_answered_refuses_the_call_before_any_read() {
    let fixture = opened(&[]);
    let outside = tempfile::tempdir().unwrap();
    let picked = outside.path().join("picked.md");
    let secret = outside.path().join("secret.md");
    fs::write(&picked, "picked").unwrap();
    fs::write(&secret, "secret").unwrap();
    fixture.grants.grant(std::slice::from_ref(&picked));

    let refused = fixture
        .import(&[&picked, &secret])
        .expect_err("a path outside the grant");

    assert_eq!(refused["code"], "import_path_refused", "{refused}");
    assert!(!fixture.mocked.vault.join("picked.md").exists());
    assert!(!fixture.mocked.vault.join("secret.md").exists());
    assert!(fixture.links().is_empty());
}
