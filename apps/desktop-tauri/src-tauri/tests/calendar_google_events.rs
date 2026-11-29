//! What a Google pass changed reaches the renderer as the `CalendarChangedEvent` its calendar
//! listeners subscribe to (`calendar-service.ts` `onCalendarChanged`), with Electron's payload
//! (`emitCalendarChanged({ entityType: 'calendar_source' | 'calendar_event', id })`).

use std::sync::{Arc, Mutex};

use memry_desktop::calendar_providers::google_sync::CalendarChange;
use memry_tauri::commands::calendar_google::on_calendar_changed;
use memry_tauri::events::CalendarChangedEvent;
use serde_json::{Value, json};
use tauri::Listener;
use tauri::test::mock_app;
use tauri_specta::Event;

#[test]
fn a_changed_calendar_and_event_are_broadcast_with_their_entity_types() {
    let app = mock_app();
    let heard = Arc::new(Mutex::new(Vec::<Value>::new()));
    let sink = heard.clone();
    app.listen_any(CalendarChangedEvent::NAME, move |event| {
        sink.lock()
            .unwrap()
            .push(serde_json::from_str(event.payload()).unwrap());
    });

    let changed = on_calendar_changed(app.handle().clone());
    changed(CalendarChange::Event("ev-1".to_owned()));
    changed(CalendarChange::Source(
        "calendar_source:google:mine".to_owned(),
    ));

    assert_eq!(
        *heard.lock().unwrap(),
        vec![
            json!({"entityType": "calendar_event", "id": "ev-1"}),
            json!({"entityType": "calendar_source", "id": "calendar_source:google:mine"}),
        ]
    );
}
