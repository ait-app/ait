use serde_json::json;

use super::{detail, duration};

#[test]
fn durations_keep_their_two_largest_units() {
    for (milliseconds, expected) in [
        (1, "<1s"),
        (999, "<1s"),
        (30_000, "30s"),
        (60_000, "1m"),
        (90_500, "1m 30s"),
        (7_200_000, "2h"),
        (9_000_000, "2h 30m"),
        (9_059_000, "2h 30m"),
    ] {
        assert_eq!(duration(milliseconds), expected);
    }
}

#[test]
fn a_sleep_is_labelled_with_its_duration() {
    assert_eq!(
        detail(&json!({"type":"sleep","id":"nap","durationMs":90_000})),
        json!({"type":"plain_text","label":"1m 30s","text":"Sleep for 1m 30s"})
    );
}

#[test]
fn a_sleep_without_a_usable_duration_keeps_an_unlabelled_row() {
    for native in [
        json!({"type":"sleep","id":"nap"}),
        json!({"type":"sleep","id":"nap","durationMs":0}),
        json!({"type":"sleep","id":"nap","durationMs":-5}),
        json!({"type":"sleep","id":"nap","durationMs":"30000"}),
    ] {
        assert_eq!(detail(&native), json!({"type":"plain_text"}));
    }
}
