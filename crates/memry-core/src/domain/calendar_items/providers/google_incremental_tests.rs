use serde_json::json;

use super::*;

const NOW: i64 = 1_773_000_000_000;

#[test]
fn a_row_an_older_build_wrote_reads_as_an_ordinary_calendar() {
    assert!(!suspended(&Value::Null, NOW));
    assert!(!suspended(&json!({"email": "me@example.com"}), NOW));
    let (metadata, unsupported) = after_cursor_refused(&Value::Null, NOW).unwrap();
    assert!(
        !unsupported,
        "a token never recorded as unproven is an expiry"
    );
    assert_eq!(metadata, Value::Null);
}

#[test]
fn the_suspension_ends_at_its_instant() {
    let (metadata, unsupported) =
        after_cursor_refused(&json!({"cursorUnproven": true}), NOW).unwrap();
    assert!(unsupported);
    assert!(suspended(&metadata, NOW + RETRY_MS - 1));
    assert!(!suspended(&metadata, NOW + RETRY_MS));
}

#[test]
fn an_unreadable_instant_suspends_nothing() {
    assert!(!suspended(
        &json!({"incrementalUnsupportedUntil": "soon"}),
        NOW
    ));
    assert!(!suspended(&json!({"incrementalUnsupportedUntil": 5}), NOW));
}

#[test]
fn other_metadata_keys_ride_along_and_an_emptied_record_is_null() {
    let stored = json!({"email": "me@example.com", "incrementalUnsupportedUntil": "x"});
    assert_eq!(
        after_full_listing(&stored, true),
        json!({"email": "me@example.com", "cursorUnproven": true})
    );
    assert_eq!(
        after_incremental_pass(
            &json!({"cursorUnproven": true, "incrementalUnsupportedUntil": "x"})
        ),
        json!({"incrementalUnsupportedUntil": "x"})
    );
    assert_eq!(
        after_full_listing(&json!({"cursorUnproven": true}), false),
        Value::Null
    );
}
