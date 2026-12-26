//! The shapes `client.ts` checks with zod before it trusts a Google answer: an event
//! (`GoogleEventSchema`), a calendar list entry (`GoogleCalendarListItemSchema`). The client
//! hands the raw resource on (the core maps it, `providers::google::remote_event`), so a check
//! here only says yes or no. As in zod, unknown keys pass and an optional key may be absent but
//! not `null`.

use serde_json::{Map, Value};

type Obj = Map<String, Value>;

fn object(value: &Value) -> Option<&Obj> {
    value.as_object()
}

fn optional(o: &Obj, key: &str, check: impl Fn(&Value) -> bool) -> bool {
    o.get(key).is_none_or(check)
}

fn is_text(value: &Value) -> bool {
    value.is_string()
}

fn non_empty(value: &Value) -> bool {
    value.as_str().is_some_and(|s| !s.is_empty())
}

fn one_of(values: &'static [&'static str]) -> impl Fn(&Value) -> bool {
    move |value| value.as_str().is_some_and(|s| values.contains(&s))
}

fn is_integer(value: &Value) -> bool {
    value.is_i64() || value.is_u64() || value.as_f64().is_some_and(|f| f.fract() == 0.0)
}

fn texts(o: &Obj, keys: &[&str]) -> bool {
    keys.iter().all(|key| optional(o, key, is_text))
}

fn array_of(check: impl Fn(&Value) -> bool) -> impl Fn(&Value) -> bool {
    move |value| {
        value
            .as_array()
            .is_some_and(|items| items.iter().all(&check))
    }
}

/// `GoogleEventDateSchema`.
fn event_date(value: &Value) -> bool {
    object(value).is_some_and(|o| texts(o, &["date", "dateTime", "timeZone"]))
}

fn attendee(value: &Value) -> bool {
    object(value).is_some_and(|o| {
        o.get("email").is_some_and(is_text)
            && texts(o, &["displayName"])
            && optional(
                o,
                "responseStatus",
                one_of(&["needsAction", "declined", "tentative", "accepted"]),
            )
            && ["optional", "organizer", "self"]
                .iter()
                .all(|key| optional(o, key, Value::is_boolean))
    })
}

fn reminders(value: &Value) -> bool {
    let reminder_override = |value: &Value| {
        object(value).is_some_and(|o| {
            o.get("method").is_some_and(one_of(&["email", "popup"]))
                && o.get("minutes").is_some_and(is_integer)
        })
    };
    object(value).is_some_and(|o| {
        optional(o, "useDefault", Value::is_boolean)
            && optional(o, "overrides", array_of(reminder_override))
    })
}

fn conference(value: &Value) -> bool {
    let entry_point = |value: &Value| {
        object(value).is_some_and(|o| {
            texts(
                o,
                &[
                    "entryPointType",
                    "uri",
                    "label",
                    "pin",
                    "meetingCode",
                    "passcode",
                    "regionCode",
                ],
            )
        })
    };
    let key = |value: &Value| object(value).is_some_and(|o| texts(o, &["type"]));
    let solution = |value: &Value| {
        object(value).is_some_and(|o| optional(o, "key", key) && texts(o, &["name", "iconUri"]))
    };
    object(value).is_some_and(|o| {
        texts(o, &["conferenceId", "notes"])
            && optional(o, "conferenceSolution", solution)
            && optional(o, "entryPoints", array_of(entry_point))
    })
}

/// `GoogleEventSchema`.
pub fn is_event(value: &Value) -> bool {
    object(value).is_some_and(|o| {
        o.get("id").is_some_and(non_empty)
            && optional(
                o,
                "status",
                one_of(&["confirmed", "tentative", "cancelled"]),
            )
            && texts(
                o,
                &[
                    "summary",
                    "description",
                    "location",
                    "etag",
                    "updated",
                    "colorId",
                    "recurringEventId",
                ],
            )
            && o.get("start").is_some_and(event_date)
            && optional(o, "end", event_date)
            && optional(o, "originalStartTime", event_date)
            && optional(o, "attendees", array_of(attendee))
            && optional(o, "reminders", reminders)
            && optional(
                o,
                "visibility",
                one_of(&["default", "public", "private", "confidential"]),
            )
            && optional(o, "conferenceData", conference)
    })
}

/// `GoogleCancelledEventStubSchema`: a cancelled item with no full event body, which a sync
/// answer sends for a deletion. Google guarantees only `id`, plus `recurringEventId` and
/// `originalStartTime` on an instance; the stub keeps those two when well formed, so the core
/// still knows the instance's series (#7731). `None` when it is not a cancellation.
pub fn cancelled_stub(value: &Value) -> Option<Value> {
    let o = object(value)?;
    if o.get("status")?.as_str()? != "cancelled" {
        return None;
    }
    let id = o.get("id")?.as_str().filter(|id| !id.is_empty())?;
    let mut stub =
        serde_json::json!({ "id": id, "status": "cancelled", "start": { "date": "1970-01-01" } });
    if let Some(series) = o.get("recurringEventId").filter(|v| non_empty(v)) {
        stub["recurringEventId"] = series.clone();
    }
    if let Some(original) = o.get("originalStartTime").filter(|v| event_date(v)) {
        stub["originalStartTime"] = original.clone();
    }
    Some(stub)
}

/// `GoogleCalendarListItemSchema`.
pub fn is_calendar(value: &Value) -> bool {
    object(value).is_some_and(|o| {
        o.get("id").is_some_and(non_empty)
            && texts(o, &["summary", "timeZone", "backgroundColor"])
            && optional(o, "primary", Value::is_boolean)
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn an_event_passes_with_unknown_keys_and_fails_on_a_wrong_type() {
        let good = json!({
            "id": "e1", "status": "confirmed", "summary": "s", "start": {"dateTime": "2026-01-01T10:00:00Z"},
            "end": {"date": "2026-01-02"}, "attendees": [{"email": "a@b", "responseStatus": "accepted", "self": true}],
            "reminders": {"useDefault": false, "overrides": [{"method": "popup", "minutes": 10}]},
            "visibility": "private", "conferenceData": {"entryPoints": [{"uri": "x"}], "conferenceSolution": {"key": {"type": "hangoutsMeet"}}},
            "originalStartTime": {"date": "2026-01-01"}, "kind": "calendar#event", "htmlLink": "x"
        });
        assert!(is_event(&good));
        assert!(
            is_event(&json!({"id": "e", "start": {}})),
            "status defaults"
        );
        for (key, bad) in [
            ("id", json!("")),
            ("status", json!("done")),
            ("summary", json!(null)),
            ("start", json!("2026")),
            ("end", json!({"date": 5})),
            ("attendees", json!([{"displayName": "x"}])),
            (
                "reminders",
                json!({"overrides": [{"method": "sms", "minutes": 1}]}),
            ),
            (
                "reminders",
                json!({"overrides": [{"method": "popup", "minutes": 1.5}]}),
            ),
            ("visibility", json!("secret")),
            ("conferenceData", json!({"entryPoints": [{"uri": 1}]})),
        ] {
            let mut event = good.clone();
            event[key] = bad.clone();
            assert!(!is_event(&event), "{key} = {bad}");
        }
        let mut no_start = good.clone();
        no_start.as_object_mut().unwrap().remove("start");
        assert!(!is_event(&no_start));
    }

    #[test]
    fn a_cancelled_stub_needs_only_its_id() {
        let stub =
            |id: &str| json!({"id": id, "status": "cancelled", "start": {"date": "1970-01-01"}});
        assert_eq!(
            cancelled_stub(&json!({"id": "x", "status": "cancelled", "start": 5})),
            Some(stub("x"))
        );
        assert_eq!(
            cancelled_stub(&json!({"id": "x", "status": "confirmed"})),
            None
        );
        assert_eq!(
            cancelled_stub(&json!({"id": "", "status": "cancelled"})),
            None
        );
    }

    #[test]
    fn a_minimal_cancelled_instance_keeps_its_series_and_original_start() {
        let original =
            json!({"dateTime": "2026-03-10T10:00:00+03:00", "timeZone": "Europe/Istanbul"});
        let item = json!({"id": "s_20260310T070000Z", "status": "cancelled",
            "recurringEventId": "s", "originalStartTime": original});
        let mut want = json!({"id": "s_20260310T070000Z", "status": "cancelled",
            "start": {"date": "1970-01-01"}});
        want["recurringEventId"] = json!("s");
        want["originalStartTime"] = original;
        assert_eq!(cancelled_stub(&item), Some(want));
        let broken = json!({"id": "x", "status": "cancelled", "recurringEventId": 5,
            "originalStartTime": {"date": 5}});
        assert_eq!(
            cancelled_stub(&broken),
            Some(json!({"id": "x", "status": "cancelled", "start": {"date": "1970-01-01"}}))
        );
    }

    #[test]
    fn a_calendar_entry_follows_the_list_schema() {
        assert!(is_calendar(
            &json!({"id": "c", "primary": true, "accessRole": "owner"})
        ));
        assert!(!is_calendar(&json!({"id": "c", "primary": "yes"})));
        assert!(!is_calendar(&json!({"summary": "no id"})));
    }
}
