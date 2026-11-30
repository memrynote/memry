use super::*;
use crate::domain::calendar_items::zone::FixedZone;

#[test]
fn a_timed_push_body_carries_the_memry_source() {
    let input = json!({"sourceType": "event", "sourceId": "e1", "title": "Plan", "description": null,
        "location": "Room 1", "startAt": "2026-03-10T09:00:00.000Z", "endAt": "2026-03-10T10:00:00.000Z",
        "isAllDay": false, "timezone": "Europe/Istanbul", "recurrence": null, "colorId": "11"});
    let body = event_body(&input, &FixedZone(3 * 3_600_000));
    assert_eq!(
        body["start"],
        json!({"dateTime": "2026-03-10T09:00:00.000Z", "timeZone": "Europe/Istanbul"})
    );
    assert_eq!(
        body["extendedProperties"]["private"]["memrySourceId"],
        json!("e1")
    );
    assert_eq!(body["location"], json!("Room 1"));
    assert!(body.get("description").is_none());
    assert_eq!(body["colorId"], json!("11"));
}

#[test]
fn an_all_day_push_sends_local_days_and_a_pull_reads_utc_midnights() {
    let input = json!({"sourceType": "task", "sourceId": "t", "title": "Day", "startAt": "2026-10-11T21:00:00.000Z",
        "endAt": "2026-10-12T21:00:00.000Z", "isAllDay": true, "timezone": "Europe/Istanbul"});
    let body = event_body(&input, &FixedZone(3 * 3_600_000));
    assert_eq!(body["start"]["date"], json!("2026-10-12"));
    assert_eq!(body["end"]["date"], json!("2026-10-13"));
    let pulled = remote_event(
        "primary",
        &json!({"id": "x", "status": "confirmed", "start": {"date": "2026-10-12"}, "end": {"date": "2026-10-13"}}),
    );
    assert_eq!(pulled["startAt"], json!("2026-10-12T00:00:00.000Z"));
    assert_eq!(pulled["isAllDay"], json!(true));
    assert_eq!(pulled["timezone"], json!("UTC"));
    assert_eq!(pulled["title"], json!("Untitled event"));
}
