//! The quick capture window's commands: the height clamp of `quick-capture:resize` and the
//! settings hand-off of `quick-capture:open-settings`, which reaches only the main window.

use std::sync::{Arc, Mutex};

use memry_tauri::events::SettingsOpenSectionEvent;
use memry_tauri::windows::quick_capture::{self, LABEL, clamp_height};
use serde_json::{Value, json};
use tauri::test::{MockRuntime, mock_app};
use tauri::{App, Listener, WebviewUrl, WebviewWindowBuilder};
use tauri_specta::Event;

#[test]
fn a_measured_height_is_rounded_and_held_to_120_to_400() {
    for (measured, height) in [
        (99.0, 120.0),
        (-5.0, 120.0),
        (120.4, 120.0),
        (250.5, 251.0),
        (399.6, 400.0),
        (1000.0, 400.0),
    ] {
        assert_eq!(clamp_height(measured), height, "{measured}");
    }
}

fn window(app: &App<MockRuntime>, label: &str) {
    WebviewWindowBuilder::new(app, label, WebviewUrl::default())
        .build()
        .expect("window");
}

/// What each window heard of `SettingsOpenSectionEvent`, by the label it listened on.
fn listen(app: &App<MockRuntime>, labels: &[&str]) -> Arc<Mutex<Vec<(String, Value)>>> {
    let heard = Arc::new(Mutex::new(Vec::new()));
    for label in labels {
        let sink = heard.clone();
        let name = (*label).to_owned();
        tauri::Manager::get_webview_window(app, label)
            .expect("window")
            .listen(SettingsOpenSectionEvent::NAME, move |event| {
                sink.lock()
                    .unwrap()
                    .push((name.clone(), serde_json::from_str(event.payload()).unwrap()));
            });
    }
    heard
}

#[test]
fn open_settings_asks_the_main_window_for_the_section_or_general() {
    let app = mock_app();
    window(&app, "main");
    window(&app, LABEL);
    let heard = listen(&app, &["main", LABEL]);

    quick_capture::open_settings(app.handle(), Some("ai:voice-local-model".to_owned()));
    quick_capture::open_settings(app.handle(), None);

    assert_eq!(
        *heard.lock().unwrap(),
        vec![
            (
                "main".to_owned(),
                json!({"section": "ai:voice-local-model"})
            ),
            ("main".to_owned(), json!({"section": "general"})),
        ]
    );
}

#[test]
fn open_settings_without_a_main_window_sends_nothing() {
    let app = mock_app();
    window(&app, LABEL);
    let heard = listen(&app, &[LABEL]);

    quick_capture::open_settings(app.handle(), Some("ai".to_owned()));

    assert!(heard.lock().unwrap().is_empty());
}
