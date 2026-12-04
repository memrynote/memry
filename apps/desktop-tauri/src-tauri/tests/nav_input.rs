use std::sync::{Arc, Mutex};

use memry_tauri::events::AppNavigationRequestedEvent;
use memry_tauri::windows::{MAIN_LABEL, nav_input};
use tauri::test::mock_app;
use tauri::{Listener, WebviewUrl, WebviewWindowBuilder};
use tauri_specta::Event;

#[test]
fn nav_input_swipe_navigates_the_main_window_only_when_it_happened_there() {
    let app = mock_app();
    let main = WebviewWindowBuilder::new(&app, MAIN_LABEL, WebviewUrl::App("index.html".into()))
        .build()
        .expect("main window");
    let received = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&received);
    main.listen(AppNavigationRequestedEvent::NAME, move |event| {
        sink.lock().expect("lock").push(event.payload().to_owned());
    });

    // A swipe in a sticky note or quick capture window.
    nav_input::on_swipe(app.handle(), false, 1.0);
    nav_input::on_swipe(app.handle(), true, 1.0);
    nav_input::on_swipe(app.handle(), true, -1.0);

    assert_eq!(
        received.lock().expect("lock").as_slice(),
        ["{\"direction\":\"back\"}", "{\"direction\":\"forward\"}"]
    );
}
