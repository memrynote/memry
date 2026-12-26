//! `agent_get_preferences` and `agent_set_preferences` through the IPC a renderer calls, on a
//! mock app with no vault open: Electron's defaults and answer shape, a change stored under the
//! `agent` keys Electron's store wrote, and an unknown key refused as Electron's strict parse does.

use std::sync::Arc;

use memry_desktop::registry::{AppConfig, VaultRegistry};
use memry_desktop::session::Session;
use serde_json::{Value, json};
use tauri::test::{mock_builder, mock_context, noop_assets};
use tauri::{Manager, WebviewUrl, WebviewWindowBuilder};
use tauri_specta::{ErrorHandlingMode, collect_commands};

use crate::support::invoke_on;

struct Fixture {
    dir: tempfile::TempDir,
    webview: tauri::WebviewWindow<tauri::test::MockRuntime>,
}

fn app_with(config: Value) -> Fixture {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memry-config.json");
    std::fs::write(&path, config.to_string()).unwrap();
    let session = Session::new(VaultRegistry::new(Arc::new(AppConfig::load(path))));
    // As `registry::builder` lists them, with its error handling.
    let commands = tauri_specta::Builder::new()
        .error_handling(ErrorHandlingMode::Throw)
        .commands(collect_commands![
            memry_tauri::commands::agent::agent_get_preferences::<tauri::test::MockRuntime>,
            memry_tauri::commands::agent::agent_set_preferences::<tauri::test::MockRuntime>,
        ]);
    let app = mock_builder()
        .invoke_handler(commands.invoke_handler())
        .build(mock_context(noop_assets()))
        .unwrap();
    app.manage(session);
    let webview = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .unwrap();
    std::mem::forget(app);
    Fixture { dir, webview }
}

impl Fixture {
    fn stored(&self) -> Value {
        let text = std::fs::read_to_string(self.dir.path().join("memry-config.json")).unwrap();
        serde_json::from_str(&text).unwrap()
    }
}

#[test]
fn preferences_answer_electrons_defaults_without_a_vault() {
    let app = app_with(json!({}));
    assert_eq!(
        invoke_on(&app.webview, "agent_get_preferences", json!({})),
        Ok(json!({ "accessMode": "vault_only", "toolApprovalMode": "ask" }))
    );
}

#[test]
fn a_change_is_stored_in_electrons_keys_and_read_back() {
    let app = app_with(json!({ "agent": { "disclosureAccepted": true } }));
    let saved = invoke_on(
        &app.webview,
        "agent_set_preferences",
        json!({ "input": { "toolApprovalMode": "always_accept" } }),
    );
    assert_eq!(
        saved,
        Ok(json!({ "accessMode": "vault_only", "toolApprovalMode": "always_accept" }))
    );
    invoke_on(
        &app.webview,
        "agent_set_preferences",
        json!({ "input": { "accessMode": "computer_access" } }),
    )
    .unwrap();
    assert_eq!(
        app.stored(),
        json!({ "agent": {
            "disclosureAccepted": true,
            "toolApprovalMode": "always_accept",
            "accessMode": "computer_access"
        } })
    );
    assert_eq!(
        invoke_on(&app.webview, "agent_get_preferences", json!({})),
        Ok(json!({ "accessMode": "computer_access", "toolApprovalMode": "always_accept" }))
    );
}

#[test]
fn an_unknown_key_is_refused_and_nothing_is_written() {
    let app = app_with(json!({}));
    let refused = invoke_on(
        &app.webview,
        "agent_set_preferences",
        json!({ "input": { "toolApprovalMode": "ask", "mode": "x" } }),
    );
    assert!(refused.is_err(), "{refused:?}");
    assert_eq!(app.stored(), json!({}));
}
