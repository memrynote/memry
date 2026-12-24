//! `import_list` and `onboarding_detect_agents` over IPC, on an app with no vault open: the
//! first-run wizard calls both before it creates one, and the renderer reads Electron's shapes.

use std::sync::Arc;

use memry_desktop::import::Registry;
use memry_desktop::import::runner::ImportRunner;
use serde_json::Value;
use tauri::ipc::{CallbackFn, InvokeBody, InvokeResponseBody};
use tauri::test::{
    INVOKE_KEY, MockRuntime, get_ipc_response, mock_builder, mock_context, noop_assets,
};
use tauri::webview::InvokeRequest;
use tauri::{Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[cfg(windows)]
const LOCAL_ORIGIN: &str = "http://tauri.localhost";
#[cfg(not(windows))]
const LOCAL_ORIGIN: &str = "tauri://localhost";

fn window() -> WebviewWindow<MockRuntime> {
    let commands = tauri_specta::Builder::<MockRuntime>::new()
        .error_handling(tauri_specta::ErrorHandlingMode::Throw)
        .commands(tauri_specta::collect_commands![
            memry_tauri::commands::import::import_list::<MockRuntime>,
            memry_tauri::commands::onboarding::onboarding_detect_agents,
        ]);
    let app = mock_builder()
        .invoke_handler(commands.invoke_handler())
        .build(mock_context(noop_assets()))
        .expect("mock app");
    app.manage(Arc::new(ImportRunner::new(Arc::new(Registry::builtin()))));
    let window = WebviewWindowBuilder::new(&app, "main", WebviewUrl::default())
        .build()
        .expect("window");
    std::mem::forget(app);
    window
}

fn call(window: &WebviewWindow<MockRuntime>, cmd: &str) -> Value {
    let response = get_ipc_response(
        window,
        InvokeRequest {
            cmd: cmd.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: LOCAL_ORIGIN.parse().expect("url"),
            body: InvokeBody::Json(serde_json::json!({})),
            headers: tauri::http::HeaderMap::new(),
            invoke_key: INVOKE_KEY.to_string(),
        },
    )
    .unwrap_or_else(|error| panic!("{cmd} failed: {error}"));
    let InvokeResponseBody::Json(json) = response else {
        panic!("expected a JSON response");
    };
    serde_json::from_str(&json).unwrap()
}

#[test]
fn import_list_answers_electrons_importer_meta_without_a_vault() {
    let listed = call(&window(), "import_list");

    let rows = listed.as_array().unwrap();
    let ids: Vec<&str> = rows.iter().map(|row| row["id"].as_str().unwrap()).collect();
    assert!(
        ids.contains(&"markdown") && ids.contains(&"readwise"),
        "{ids:?}"
    );
    let readwise = rows.iter().find(|row| row["id"] == "readwise").unwrap();
    assert_eq!(
        readwise,
        &serde_json::json!({
            "id": "readwise",
            "name": "Readwise",
            "descriptionKey": "import.sources.readwise",
            "fileSpec": { "label": "Readwise", "extensions": [], "allowMultiple": false },
            "supportsPreview": true,
            "accountBased": true,
        })
    );
}

#[test]
fn detect_agents_answers_one_row_per_backend_in_electrons_order() {
    memry_tauri::install_crypto_provider();
    let found = call(&window(), "onboarding_detect_agents");

    let rows = found.as_array().unwrap();
    let backends: Vec<&str> = rows
        .iter()
        .map(|row| row["backend"].as_str().unwrap())
        .collect();
    assert_eq!(
        backends,
        [
            "claude_cli",
            "codex_cli",
            "antigravity_cli",
            "local_openai_compatible"
        ]
    );
    for row in rows {
        let state = row["state"].as_str().unwrap();
        assert!(
            ["found", "outdated", "missing", "not_running"].contains(&state),
            "{row}"
        );
        assert!(
            row["version"].is_string() || row["version"].is_null(),
            "{row}"
        );
    }
}
