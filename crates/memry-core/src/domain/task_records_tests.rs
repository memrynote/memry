//! [`read_keys`] holds exactly what the whole payload parsed to a [`Value`] holds under
//! [`READ_KEYS`], so a record reads the same fields either way.

use std::collections::HashMap;

use proptest::prelude::*;
use serde_json::{Map, Value, json};

use super::{READ_KEYS, read_keys, record};

/// The whole payload parsed, as `record` read it before [`read_keys`]: a non-object is no keys.
fn whole(payload: &str) -> Map<String, Value> {
    match serde_json::from_str::<Value>(payload).expect("JSON") {
        Value::Object(object) => object
            .into_iter()
            .filter(|(key, _)| READ_KEYS.contains(&key.as_str()))
            .collect(),
        _ => Map::new(),
    }
}

fn nested(depth: usize) -> String {
    format!("{}{}", "[".repeat(depth), "]".repeat(depth))
}

#[test]
fn read_keys_reads_what_the_whole_payload_holds() {
    let payloads = [
        json!({
            "title": "T", "projectId": "p", "priority": 2.5, "position": "7",
            "tags": ["a", 1, null], "fields": {"f": {"value": 1}}, "repeatConfig": null,
            "createdAt": 1_700_000_000_000_i64, "clock": {"d": 1}, "fieldClocks": {"title": {"d": 1}},
        })
        .to_string(),
        // A repeated key keeps its last value; an escaped key is the key it spells.
        r#"{"title":"first","ti\u0074le":"second","clock":{"d":[1,{"x":2}]},"title":"third"}"#
            .to_owned(),
        r#"[{"title":"in an array"}]"#.to_owned(),
        r#""a string""#.to_owned(),
        "null".to_owned(),
        "42".to_owned(),
    ];
    for payload in payloads {
        assert_eq!(
            read_keys("t", &payload).expect("read"),
            whole(&payload),
            "{payload}"
        );
    }
}

/// Every field of a record comes from its payload key, so a key [`READ_KEYS`] lacks fails here.
#[test]
fn a_record_reads_every_field_from_its_payload() {
    let payload = json!({
        "title": "T", "description": "D", "projectId": "p", "statusId": "s", "parentId": "q",
        "priority": 2, "position": 7, "dueDate": "2026-01-02", "dueTime": "09:00",
        "durationMinutes": 30, "startDate": "2026-01-01", "repeatConfig": {"every": 1},
        "repeatFrom": "due", "sourceNoteId": "n", "completedAt": "2026-01-03",
        "archivedAt": "2026-01-04", "tags": ["x"], "linkedNoteIds": ["n1"],
        "linkedCanvasIds": ["c1"], "fields": {"f": {"v": 1, "c": {"d": 1}}},
        "createdAt": "2026-01-01T00:00:00.000Z", "modifiedAt": "2026-01-05T00:00:00.000Z",
        "clock": {"d": 1}, "fieldClocks": {"title": {"d": 1}},
    });
    let task = record("t", &payload.to_string(), &HashMap::new()).expect("record");
    let read = json!([
        task.title,
        task.description,
        task.project_id,
        task.status_id,
        task.parent_id,
        task.priority,
        task.position,
        task.due_date,
        task.due_time,
        task.duration_minutes,
        task.start_date,
        task.repeat_config,
        task.repeat_from,
        task.source_note_id,
        task.completed_at,
        task.archived_at,
        task.tags,
        task.linked_note_ids,
        task.linked_canvas_ids,
        task.fields,
        task.created_at,
        task.modified_at,
    ]);
    assert_eq!(
        read,
        json!([
            "T", "D", "p", "s", "q", 2, 7, "2026-01-02", "09:00", 30, "2026-01-01",
            {"every": 1}, "due", "n", "2026-01-03", "2026-01-04", ["x"], ["n1"], ["c1"],
            {"f": 1}, "2026-01-01T00:00:00.000Z", "2026-01-05T00:00:00.000Z",
        ])
    );
}

#[test]
fn read_keys_reports_malformed_json_as_the_whole_payload_error() {
    for payload in [
        "",
        "{",
        r#"{"title":"T""#,
        r#"{"clock":{"d":1},"title":}"#,
        "{} x",
    ] {
        let error = serde_json::from_str::<Value>(payload).expect_err("malformed");
        let got = read_keys("t", payload).expect_err("malformed").to_string();
        assert!(
            got.contains(&format!("task t payload will not read: {error}")),
            "{payload}: {got}"
        );
    }
}

/// A read key nested past serde_json's recursion limit fails closed on a thread's stack. A
/// skipped key is passed over without recursion, so its depth costs no stack either.
#[test]
fn read_keys_depth_fails_closed_on_a_small_stack() {
    let deep = nested(200_000);
    let read = memry_test_kit::on_small_stack({
        let payload = format!(r#"{{"fields":{deep}}}"#);
        move || read_keys("t", &payload).is_err()
    });
    assert!(read, "a read key past the recursion limit is an error");
    let skipped = memry_test_kit::on_small_stack({
        let payload = format!(r#"{{"title":"T","clock":{deep}}}"#);
        move || read_keys("t", &payload).map(|read| read.get("title").cloned())
    });
    assert_eq!(skipped.expect("skipped"), Some(json!("T")));
}

fn value() -> impl Strategy<Value = Value> {
    let leaf = prop_oneof![
        Just(Value::Null),
        any::<bool>().prop_map(Value::Bool),
        any::<i64>().prop_map(Value::from),
        any::<f64>()
            .prop_filter("finite", |n| n.is_finite())
            .prop_map(Value::from),
        "[a-z\\\\\"\u{e9} ]{0,8}".prop_map(Value::String),
    ];
    leaf.prop_recursive(3, 24, 4, |inner| {
        prop_oneof![
            prop::collection::vec(inner.clone(), 0..4).prop_map(Value::Array),
            prop::collection::vec(("[a-z]{1,3}", inner), 0..4)
                .prop_map(|entries| Value::Object(entries.into_iter().collect())),
        ]
    })
}

fn key() -> impl Strategy<Value = String> {
    prop_oneof![
        prop::sample::select(READ_KEYS.to_vec())
            .prop_map(|key| serde_json::to_string(key).unwrap()),
        Just(r#""ti\u0074le""#.to_owned()),
        Just(r#""clock""#.to_owned()),
        Just(r#""fieldClocks""#.to_owned()),
        "[a-z]{1,6}".prop_map(|key| format!("\"{key}\"")),
    ]
}

proptest! {
    #![proptest_config(memry_test_kit::proptest_config(memry_test_kit::DEFAULT_CASES))]

    /// Any object, repeated keys included, reads the same keys and values as the whole parse.
    #[test]
    fn read_keys_matches_the_whole_parse(entries in prop::collection::vec((key(), value()), 0..12)) {
        let body: Vec<String> = entries
            .iter()
            .map(|(key, value)| format!("{key}:{value}"))
            .collect();
        let payload = format!("{{{}}}", body.join(","));
        prop_assert_eq!(read_keys("t", &payload).expect("read"), whole(&payload));
    }
}
