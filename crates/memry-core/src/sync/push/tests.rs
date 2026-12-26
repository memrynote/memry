//! Unit tests of the push wave's pure helpers.

use super::*;
use crate::protocol::http::DEFAULT_BASE_DELAY_MS;
use crate::sync::outbox::RecordOp;

#[test]
fn every_5xx_halves_and_nothing_below_it_does() {
    let status = |status| ApiError::Status {
        status,
        code: None,
        message: String::new(),
    };
    for server in [500, 501, 502, 503, 504, 520, 599] {
        assert!(is_5xx(&status(server)));
    }
    for other in [400, 402, 404, 429, 499] {
        assert!(!is_5xx(&status(other)));
    }
}

#[test]
fn the_retry_ladder_is_base_times_two_to_the_attempt_with_no_jitter() {
    assert_eq!(retry_at(0, 0), DEFAULT_BASE_DELAY_MS as i64);
    assert_eq!(retry_at(0, 1), 2 * DEFAULT_BASE_DELAY_MS as i64);
    assert_eq!(retry_at(0, 2), 4 * DEFAULT_BASE_DELAY_MS as i64);
    assert!(retry_at(100, 40) > 100, "the shift is clamped, not wrapped");
}

#[test]
fn an_upsert_is_an_update_on_the_wire() {
    let row = |op: RecordOp| OutboxRow {
        id: 1,
        item_type: "task".to_owned(),
        item_id: "t1".to_owned(),
        op: op.as_str().to_owned(),
        payload: None,
        enqueued_at: 0,
        attempt_count: 0,
        last_error: None,
        next_attempt_at: None,
    };
    assert_eq!(
        operation_of(&row(RecordOp::Upsert)),
        Some(SyncOperation::Update)
    );
    assert_eq!(
        operation_of(&row(RecordOp::Delete)),
        Some(SyncOperation::Delete)
    );
    assert_eq!(
        operation_of(&row(RecordOp::Create)),
        Some(SyncOperation::Create)
    );
}

#[test]
fn a_rejection_reason_is_read_per_item() {
    let body = json!({
        "accepted": ["a"],
        "rejected": [{"id": "b", "reason": REASON_REPLAY_DETECTED}],
    });
    assert_eq!(string_set(&body, "accepted"), vec!["a".to_owned()]);
    assert_eq!(rejection_reason(&body, "b"), REASON_REPLAY_DETECTED);
    assert_eq!(rejection_reason(&body, "c"), "rejected without a reason");
}
