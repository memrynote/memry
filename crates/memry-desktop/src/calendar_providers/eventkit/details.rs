//! An EventKit event's details in the shapes the mirror stores for Google (`attendees`,
//! `reminders`, `recurrenceRule`, `conferenceData`), so the read-only card shows them the same
//! way (`eventkit-details.ts`).

use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Value, json};

use super::{Event, Participant};

fn response_status(status: &str) -> &str {
    match status {
        "accepted" | "declined" | "tentative" => status,
        _ => "needsAction",
    }
}

fn same(left: &Participant, right: &Participant) -> bool {
    match (&left.email, &right.email) {
        (Some(l), Some(r)) => l.to_lowercase() == r.to_lowercase(),
        (None, None) => left.name == right.name,
        _ => false,
    }
}

fn attendee(participant: &Participant, organizer: bool) -> Value {
    json!({
        "email": participant.email.clone().unwrap_or_default(),
        "displayName": participant.name,
        "responseStatus": response_status(&participant.status),
        "optional": participant.role == "optional",
        "organizer": organizer,
        "self": participant.is_current_user,
    })
}

/// `eventKitAttendees`: the organizer first; `None` when EventKit lists nobody.
pub(super) fn attendees(event: &Event) -> Option<Value> {
    let organizer = event.organizer.as_ref();
    let is_organizer = |p: &Participant| p.role == "chair" || organizer.is_some_and(|o| same(p, o));
    let mut list: Vec<(bool, Value)> = event
        .attendees
        .iter()
        .filter(|p| p.email.is_some() || p.name.is_some())
        .map(|p| (is_organizer(p), attendee(p, is_organizer(p))))
        .collect();
    if let Some(organizer) = organizer
        && !event.attendees.iter().any(|p| same(p, organizer))
        && !list.is_empty()
        && (organizer.email.is_some() || organizer.name.is_some())
    {
        // A meeting's organizer is not always in its attendee list.
        list.insert(0, (true, attendee(organizer, true)));
    }
    // Stable, like `Array.prototype.sort`.
    list.sort_by_key(|(organizer, _)| !organizer);
    (!list.is_empty()).then(|| Value::Array(list.into_iter().map(|(_, a)| a).collect()))
}

fn number(minutes: f64) -> Value {
    if minutes.fract() == 0.0 && minutes.abs() < 1e15 {
        // A whole number, as `JSON.stringify` writes it. The guard keeps the cast exact.
        #[allow(clippy::cast_possible_truncation)]
        return json!(minutes as i64);
    }
    json!(minutes)
}

/// `eventKitReminders`: alerts before the start, soonest last, as popup reminders.
pub(super) fn reminders(event: &Event) -> Option<Value> {
    let mut minutes: Vec<f64> = Vec::new();
    for value in event.alarm_minutes.iter().copied().filter(|m| *m >= 0.0) {
        if !minutes.contains(&value) {
            minutes.push(value);
        }
    }
    minutes.sort_by(|l, r| r.total_cmp(l));
    (!minutes.is_empty()).then(|| {
        let overrides: Vec<Value> = minutes
            .into_iter()
            .map(|m| json!({ "method": "popup", "minutes": number(m) }))
            .collect();
        json!({ "useDefault": false, "overrides": overrides })
    })
}

/// `eventKitRecurrence`: `{ rrule: 'FREQ=...' }`, as Memry stores its own rules.
pub(super) fn recurrence(event: &Event) -> Option<Value> {
    event
        .recurrence_rule
        .as_ref()
        .map(|rule| json!({ "rrule": rule }))
}

struct Service {
    name: &'static str,
    key: &'static str,
    pattern: Regex,
}

static SERVICES: LazyLock<Vec<Service>> = LazyLock::new(|| {
    let service = |name, key, pattern: &str| Service {
        name,
        key,
        pattern: Regex::new(pattern).expect("a valid conference pattern"),
    };
    vec![
        service(
            "Google Meet",
            "hangoutsMeet",
            r#"(?i)https://meet\.google\.com/[a-z0-9-]+(?:\?[^\s<>"')\]]*)?"#,
        ),
        service(
            "Zoom",
            "zoom",
            r#"(?i)https://(?:[\w-]+\.)?zoom\.us/(?:j|my|w)/[^\s<>"')\]]+"#,
        ),
        service(
            "Microsoft Teams",
            "teams",
            r#"(?i)https://teams\.microsoft\.com/l/meetup-join/[^\s<>"')\]]+"#,
        ),
        service(
            "Webex",
            "webex",
            r#"(?i)https://[\w-]+\.webex\.com/[^\s<>"')\]]+"#,
        ),
    ]
});

static PHONE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)tel:\+?[0-9][0-9;,#*+-]*").expect("a valid phone pattern"));

/// `eventKitConference`: the join link in the URL, location or notes, found the way
/// Calendar.app finds it, so the card can offer a Join button.
pub(super) fn conference(event: &Event) -> Option<Value> {
    let haystacks: Vec<&str> = [&event.url, &event.location, &event.notes]
        .into_iter()
        .filter_map(|value| value.as_deref())
        .filter(|value| !value.is_empty())
        .collect();
    for service in SERVICES.iter() {
        for text in &haystacks {
            let Some(found) = service.pattern.find(text) else {
                continue;
            };
            let uri = found.as_str();
            let label = uri.strip_prefix("https://").unwrap_or(uri);
            let mut entry_points =
                vec![json!({ "entryPointType": "video", "uri": uri, "label": label })];
            if let Some(phone) = event.notes.as_deref().and_then(|n| PHONE.find(n)) {
                entry_points.push(json!({ "entryPointType": "phone", "uri": phone.as_str() }));
            }
            return Some(json!({
                "conferenceSolution": { "key": { "type": service.key }, "name": service.name },
                "entryPoints": entry_points,
            }));
        }
    }
    None
}
