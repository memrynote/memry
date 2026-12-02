//! The import dialog's commands that are not a run, over IPC on an app with no vault open, in
//! Electron's shapes: `import_preview` (`import:preview`) and the Apple Notes and OneNote panels'
//! commands of a build that has neither importer. A preview reads only what the import picker
//! returned and leaves the pick for the run it comes before.

use std::fs;
use std::sync::Arc;

use crate::support::invoke_on;
use memry_desktop::import::Registry;
use memry_desktop::import::runner::ImportRunner;
use memry_desktop::import::source_paths::ImportGrants;
use memry_tauri::commands::import_sources::{APPLE_NOTES_UNAVAILABLE, ONENOTE_NOT_CONFIGURED};
use serde_json::{Value, json};
use tauri::test::{MockRuntime, mock_builder, mock_context, noop_assets};
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_specta::collect_commands;

struct App {
    window: WebviewWindow<MockRuntime>,
    grants: Arc<ImportGrants>,
    source: tempfile::TempDir,
}

fn app() -> App {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::import::import_preview::<MockRuntime>,
            memry_tauri::commands::import_sources::import_apple_notes_folders,
            memry_tauri::commands::import_sources::import_apple_notes_check_unlock,
            memry_tauri::commands::import_sources::import_onenote_status,
            memry_tauri::commands::import_sources::import_onenote_connect,
            memry_tauri::commands::import_sources::import_onenote_disconnect,
            memry_tauri::commands::import_sources::import_onenote_notebooks,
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
    std::mem::forget(app);
    App {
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

#[test]
fn apple_notes_refuses_its_folder_scan_and_password_check_as_unavailable() {
    let app = app();
    let source = json!({ "input": { "sourcePath": "/Users/me/group.com.apple.notes" } });
    let unlock = json!({ "input": {
        "sourcePath": "/Users/me/group.com.apple.notes",
        "password": "hunter2",
    } });

    let folders = app.call("import_apple_notes_folders", source).unwrap_err();
    let checked = app
        .call("import_apple_notes_check_unlock", unlock)
        .unwrap_err();
    let empty = app
        .call(
            "import_apple_notes_folders",
            json!({ "input": { "sourcePath": "" } }),
        )
        .unwrap_err();

    assert_eq!(folders["message"], APPLE_NOTES_UNAVAILABLE, "{folders}");
    assert_eq!(folders["code"], "apple_notes_unavailable", "{folders}");
    assert_eq!(checked["message"], APPLE_NOTES_UNAVAILABLE, "{checked}");
    assert_eq!(empty["code"], "invalid_input", "{empty}");
}
