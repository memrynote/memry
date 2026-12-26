//! A page the user waits on when no browser opens (#7445), in a process of its own because it
//! empties `PATH`, which leaves Linux no launcher to start.
#![cfg(target_os = "linux")]

use std::sync::{Arc, Mutex};

use memry_desktop::billing::{OpenFailed, UrlOpener};
use memry_tauri::events::ExternalLinkOfferedEvent;
use memry_tauri::shell::billing::Browser;
use tauri::Listener;
use tauri::test::mock_app;
use tauri_specta::Event;

/// The launcher fails after the open started, so a fire-and-forget open would report a checkout
/// that never showed: the open fails instead and the windows offer the link to copy.
#[test]
fn a_checkout_no_browser_opens_fails_and_offers_its_link() {
    let empty = tempfile::tempdir().expect("temp dir");
    // SAFETY: the only test in this binary, set before any other thread starts.
    unsafe { std::env::set_var("PATH", empty.path()) };
    let app = mock_app();
    let offered = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&offered);
    app.listen_any(ExternalLinkOfferedEvent::NAME, move |event| {
        sink.lock().expect("lock").push(event.payload().to_owned());
    });
    let url = "https://memrynote.com/checkout#token=t";

    let opened = Browser(app.handle().clone()).open(url);

    assert_eq!(opened, Err(OpenFailed::Failed));
    assert_eq!(
        *offered.lock().expect("lock"),
        [serde_json::json!({ "url": url }).to_string()]
    );
}
