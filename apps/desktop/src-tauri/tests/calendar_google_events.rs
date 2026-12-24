//! What a Google pass changed reaches the renderer as the `CalendarChangedEvent` its calendar
//! listeners subscribe to (`calendar-service.ts` `onCalendarChanged`), with Electron's payload
//! (`emitCalendarChanged({ entityType: 'calendar_source' | 'calendar_event', id })`).

use std::sync::{Arc, Mutex};

use memry_desktop::calendar_providers::calendar_change::CalendarChange;
use memry_desktop::calendar_providers::google::errors::GoogleMessage;
use memry_tauri::commands::calendar_google::on_calendar_changed;
use memry_tauri::events::{CalendarChangedEvent, CalendarWriteFailedEvent};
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

/// #7367: a write Google refused for good reaches the renderer with the words the user reads,
/// and no `calendar:changed` (the item's own change already sent one).
#[test]
fn a_refused_write_is_broadcast_with_its_message() {
    let app = mock_app();
    let heard = Arc::new(Mutex::new(Vec::<Value>::new()));
    for name in [CalendarChangedEvent::NAME, CalendarWriteFailedEvent::NAME] {
        let sink = heard.clone();
        app.listen_any(name, move |event| {
            sink.lock()
                .unwrap()
                .push(serde_json::from_str(event.payload()).unwrap());
        });
    }

    on_calendar_changed(app.handle().clone())(CalendarChange::WriteRefused {
        source_type: "event".to_owned(),
        source_id: "ev-1".to_owned(),
        message: GoogleMessage::CalendarReadOnly,
    });

    assert_eq!(
        *heard.lock().unwrap(),
        vec![json!({
            "sourceType": "event",
            "sourceId": "ev-1",
            "message": GoogleMessage::CalendarReadOnly.text("en"),
        })]
    );
}

/// The e2e switch that shortens a push channel's lifetime: honoured only by an e2e build under an
/// open gate, so a release build (no `e2e` feature, as CI's test run) keeps Google's week.
#[test]
fn only_an_e2e_build_under_an_open_gate_shortens_the_push_channel_lifetime() {
    use memry_tauri::shell::calendar_push::{TEST_CHANNEL_TTL_VAR, test_channel_ttl};
    use std::time::Duration;

    let env = |gate: &str, seconds: Option<&str>| {
        let mut env = memry_desktop::launch_env::LaunchEnv::default();
        env.set("MEMRY_E2E", gate);
        if let Some(seconds) = seconds {
            env.set(TEST_CHANNEL_TTL_VAR, seconds);
        }
        env
    };
    assert_eq!(
        test_channel_ttl(&env("1", Some("3600"))),
        cfg!(feature = "e2e").then_some(Duration::from_secs(3600)),
    );
    assert_eq!(
        test_channel_ttl(&env("0", Some("3600"))),
        None,
        "closed gate"
    );
    assert_eq!(test_channel_ttl(&env("1", None)), None, "no switch");
    for bad in ["0", "-5", "soon"] {
        assert_eq!(test_channel_ttl(&env("1", Some(bad))), None, "{bad}");
    }
}
