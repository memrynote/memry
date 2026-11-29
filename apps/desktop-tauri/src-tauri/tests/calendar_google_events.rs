//! A Google pass that wrote a calendar reaches the renderer as the `CalendarChangedEvent` its
//! calendar listeners subscribe to (`calendar-service.ts` `onCalendarChanged`), with Electron's
//! payload (`emitCalendarChanged({ entityType: 'calendar_source', id })`).

use std::sync::{Arc, Mutex};

use memry_tauri::commands::calendar_google::on_source_changed;
use memry_tauri::events::CalendarChangedEvent;
use serde_json::{Value, json};
use tauri::Listener;
use tauri::test::mock_app;
use tauri_specta::Event;

#[test]
fn a_changed_calendar_is_broadcast_as_a_calendar_source_change() {
    let app = mock_app();
    let heard = Arc::new(Mutex::new(Vec::<Value>::new()));
    let sink = heard.clone();
    app.listen_any(CalendarChangedEvent::NAME, move |event| {
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(event.payload()).unwrap());
    });

    on_source_changed(app.handle().clone())("calendar_source:google:mine".to_owned());

    assert_eq!(
        *heard.lock().unwrap(),
        vec![json!({"entityType": "calendar_source", "id": "calendar_source:google:mine"})]
    );
}
