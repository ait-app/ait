use std::time::Duration;

use serde_json::{Value, json};
use tokio::time::Instant;

use super::{NO_PREDICTION, Prediction, SAMPLE_TIMEOUT, is_method_refusal};

fn ok_response(id: u64, turn_id: &str, text: &Value) -> Value {
    json!({
        "id": id,
        "result": {
            "responseId": "resp-1",
            "sourceTurnId": turn_id,
            "text": text,
        }
    })
}

#[test]
fn only_a_completed_turn_of_an_enabled_idle_session_is_sampled() {
    let mut prediction = Prediction::new(true);
    prediction.turn_ended(Some("turn-1"));
    assert_eq!(prediction.take_due(true).as_deref(), Some("turn-1"));
    assert_eq!(prediction.take_due(true), None);

    prediction.turn_ended(Some("turn-2"));
    // A turn that already runs makes the pending sample stale before dispatch.
    assert_eq!(prediction.take_due(false), None);
    assert_eq!(prediction.take_due(true), None);

    prediction.turn_ended(None);
    assert_eq!(prediction.take_due(true), None);

    prediction.turn_ended(Some(""));
    assert_eq!(prediction.take_due(true), None);

    let mut disabled = Prediction::new(false);
    disabled.turn_ended(Some("turn-3"));
    assert_eq!(disabled.take_due(true), None);
}

#[test]
fn valid_sample_response_is_trimmed_and_sentinel_or_invalid_replies_are_ignored() {
    let now = Instant::now();
    for (message, idle, expected) in [
        (
            ok_response(1, "turn-1", &json!("  run the tests \n")),
            true,
            Some("run the tests"),
        ),
        (ok_response(1, "turn-1", &json!(NO_PREDICTION)), true, None),
        (ok_response(1, "turn-1", &json!("   ")), true, None),
        (ok_response(1, "turn-1", &Value::Null), true, None),
        (
            ok_response(1, "turn-other", &json!("stale turn")),
            true,
            None,
        ),
        (
            json!({"id":1,"result":{"responseId":"","sourceTurnId":"turn-1","text":"hi"}}),
            true,
            None,
        ),
        (ok_response(1, "turn-1", &json!("too late")), false, None),
    ] {
        let mut prediction = Prediction::new(true);
        prediction.requested(1, "turn-1".to_owned(), now);
        assert_eq!(
            prediction
                .observe_response(1, &message, idle, now)
                .as_deref(),
            expected,
            "message={message}, idle={idle}"
        );
    }
}

#[test]
fn method_refusal_stops_future_samples_until_transport_resets() {
    let now = Instant::now();
    for error in [
        json!({"code": -32601, "message": "Method not found"}),
        json!({"code": -32600, "message": "Invalid request: unknown variant `thread/sample`, expected ..."}),
    ] {
        assert!(is_method_refusal(&error));
        let mut prediction = Prediction::new(true);
        prediction.requested(7, "turn-1".to_owned(), now);
        assert_eq!(
            prediction.observe_response(7, &json!({"id": 7, "error": error}), true, now),
            None
        );
        prediction.turn_ended(Some("turn-2"));
        assert_eq!(prediction.take_due(true), None);

        prediction.reset_transport();
        prediction.turn_ended(Some("turn-3"));
        assert_eq!(prediction.take_due(true).as_deref(), Some("turn-3"));
    }

    // Transient server errors do not permanently disable sampling.
    let mut prediction = Prediction::new(true);
    prediction.requested(9, "turn-1".to_owned(), now);
    assert_eq!(
        prediction.observe_response(
            9,
            &json!({"id": 9, "error": {"code": -32603, "message": "temporary failure"}}),
            true,
            now
        ),
        None
    );
    prediction.turn_ended(Some("turn-2"));
    assert_eq!(prediction.take_due(true).as_deref(), Some("turn-2"));
}

#[test]
fn invalidation_and_timeout_schedule_cancellation_and_drop_late_responses() {
    let start = Instant::now();
    let mut prediction = Prediction::new(true);
    prediction.requested(11, "turn-1".to_owned(), start);
    prediction.invalidate();
    assert_eq!(prediction.take_cancel(start), Some(11));
    assert_eq!(prediction.take_cancel(start), None);
    assert_eq!(
        prediction.observe_response(11, &ok_response(11, "turn-1", &json!("late")), true, start),
        None
    );

    prediction.requested(12, "turn-2".to_owned(), start);
    assert_eq!(
        prediction.take_cancel(start + Duration::from_secs(10)),
        None
    );
    let expired_at = start + SAMPLE_TIMEOUT;
    assert_eq!(prediction.take_cancel(expired_at), Some(12));
    assert_eq!(
        prediction.observe_response(
            12,
            &ok_response(12, "turn-2", &json!("after timeout")),
            true,
            expired_at
        ),
        None
    );
}
