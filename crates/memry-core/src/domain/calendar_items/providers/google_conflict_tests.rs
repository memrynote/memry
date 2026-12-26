use serde_json::json;

use super::*;

/// The snapshot a local push recorded (`upsert_input`) and Google's event resource for it.
fn pushed() -> (Value, Value) {
    let snapshot = json!({"sourceType": "event", "sourceId": "e1", "title": "Plan",
        "description": null, "location": null, "startAt": "2026-03-10T09:00:00.000Z",
        "endAt": "2026-03-10T10:00:00.000Z", "isAllDay": false, "timezone": "Europe/Istanbul",
        "recurrence": ["RRULE:FREQ=WEEKLY"],
        "attendees": [{"email": "a@example.com", "responseStatus": "needsAction"}],
        "reminders": {"useDefault": false, "overrides": [{"method": "popup", "minutes": 10}]},
        "visibility": "private", "colorId": "11"});
    let raw = json!({"id": "g1", "status": "confirmed", "summary": "Plan",
        "start": {"dateTime": "2026-03-10T12:00:00+03:00", "timeZone": "Europe/Istanbul"},
        "end": {"dateTime": "2026-03-10T13:00:00+03:00", "timeZone": "Europe/Istanbul"},
        "recurrence": ["RRULE:FREQ=WEEKLY"],
        "attendees": [{"email": "a@example.com", "responseStatus": "needsAction"}],
        "reminders": {"useDefault": false, "overrides": [{"method": "popup", "minutes": 10}]},
        "visibility": "private", "colorId": "11"});
    (snapshot, raw)
}

fn kept(snapshot: &Value, raw: &Value) -> Vec<String> {
    let remote = google::remote_event("primary", raw);
    kept_in_google(base(Some(snapshot)), &remote, raw)
        .keys()
        .cloned()
        .collect()
}

#[test]
fn a_field_group_google_left_alone_is_sent_on_the_retry() {
    let (snapshot, raw) = pushed();
    assert!(kept(&snapshot, &raw).is_empty());
}

#[test]
fn each_field_group_google_changed_is_left_out_of_the_retry() {
    let changes = [
        ("recurrence", json!(["RRULE:FREQ=DAILY"])),
        (
            "attendees",
            json!([{"email": "a@example.com", "responseStatus": "accepted"},
                {"email": "b@example.com"}]),
        ),
        (
            "reminders",
            json!({"useDefault": false, "overrides": [{"method": "email", "minutes": 30}]}),
        ),
        ("visibility", json!("public")),
        ("colorId", json!("5")),
    ];
    for (key, value) in changes {
        let (snapshot, mut raw) = pushed();
        raw[key] = value;
        let remote = google::remote_event("primary", &raw);
        let kept = kept_in_google(base(Some(&snapshot)), &remote, &raw);
        assert_eq!(kept.keys().collect::<Vec<_>>(), vec![key], "{key}");
        let mut now = remote.clone();
        now["recurrence"] = raw["recurrence"].clone();
        assert_eq!(
            Some(&kept[key]),
            google::extras(&now).get(key),
            "{key}: Google's value"
        );
    }
}

#[test]
fn a_time_google_answers_with_an_offset_is_the_same_instant() {
    let (snapshot, raw) = pushed();
    let remote = google::remote_event("primary", &raw);
    let base = base(Some(&snapshot));
    assert!(!changed(base, &remote, "startAt"));
    assert!(!changed(base, &remote, "endAt"));
    assert!(!changed(base, &remote, "title"));
    let mut moved = raw;
    moved["start"]["dateTime"] = json!("2026-03-10T13:00:00+03:00");
    assert!(changed(
        base,
        &google::remote_event("primary", &moved),
        "startAt"
    ));
}

#[test]
fn without_a_snapshot_google_wins_every_field() {
    let (_, raw) = pushed();
    let remote = google::remote_event("primary", &raw);
    for snapshot in [None, Some(json!({}))] {
        let base = base(snapshot.as_ref());
        for key in ["title", "startAt", "endAt", "timezone", "isAllDay"] {
            assert!(changed(base, &remote, key), "{key}");
        }
        assert_eq!(kept_in_google(base, &remote, &raw).len(), 5);
    }
}
