//! The quick capture window's commands: the height clamp of `quick-capture:resize` and the
//! settings hand-off of `quick-capture:open-settings`, which reaches only the main window.

use std::sync::{Arc, Mutex};

use memry_tauri::events::SettingsOpenSectionEvent;
use memry_tauri::windows::quick_capture::{self, BlurRule, LABEL, Press, clamp_height};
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

#[test]
fn a_press_focuses_a_shown_window_and_leaves_a_loading_one_hidden() {
    assert_eq!(Press::of(None), Press::Build);
    assert_eq!(Press::of(Some(true)), Press::Focus);
    // Shown early, the window would be an empty frame until its page loads.
    assert_eq!(Press::of(Some(false)), Press::WaitForLoad);
}

/// Whether a blur after the `before` events closes the window: its close is still due once the
/// delay has passed and the `after` events came in.
fn blur_closes(before: &[&str], after: &[&str]) -> bool {
    let mut rule = BlurRule::default();
    let mut ticket = None;
    for event in before
        .iter()
        .copied()
        .chain(["blur"])
        .chain(after.iter().copied())
    {
        match event {
            "open" => rule.opened(),
            "show" => rule.shown(),
            "focus" => rule.focused(),
            "blur" => ticket = rule.blurred().or(ticket),
            other => panic!("unknown event {other}"),
        }
    }
    ticket.is_some_and(|ticket| rule.closes(ticket))
}

#[test]
fn a_blur_closes_a_shown_window_that_stays_unfocused() {
    assert!(blur_closes(&["open", "show", "focus"], &[]));
    // Windows: WebView2 takes focus in the hidden window, then gives it up; shown, it is the
    // window's first real focus loss that closes it.
    assert!(blur_closes(
        &["open", "focus", "blur", "show", "focus"],
        &[]
    ));
}

#[test]
fn a_hidden_window_ignores_its_blur() {
    // Windows: the hidden window gains and loses focus before its page loads.
    assert!(!blur_closes(&["open", "focus"], &[]));
    assert!(!blur_closes(&["open", "focus"], &["show", "focus"]));
}

#[test]
fn a_focus_that_comes_back_before_the_close_keeps_the_window() {
    // Windows: `set_focus` on the shown window reports a lost and a gained focus.
    assert!(!blur_closes(&["open", "show", "focus"], &["focus"]));
}

#[test]
fn a_blur_of_a_closed_window_never_closes_the_next_one() {
    assert!(!blur_closes(&["open", "show", "focus"], &["open"]));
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
