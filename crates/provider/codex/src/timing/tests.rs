use super::*;
use serde_json::json;

#[test]
fn codex_measures_only_matching_multi_frame_content_once() {
    let mut timing = ContentTiming::default();
    let delta = |at| json!({"emittedAtMs":at,"params":{"itemId":"a","delta":"text"}});
    let end = json!({"params":{"item":{"type":"agentMessage","id":"a"},"contentTokenCount":31}});
    for (times, turn, expected) in [
        (vec![1], "t", None),
        (vec![1, 501], "other", None),
        (
            vec![1, 501],
            "t",
            Some(Generation {
                tokens: 30,
                elapsed_ms: 500,
                content_only: true,
            }),
        ),
    ] {
        for time in times {
            timing.observe("t", "item/agentMessage/delta", &delta(time));
        }
        timing.observe("t", "item/completed", &end);
        assert_eq!(timing.take(Some(turn)), expected);
        assert_eq!(timing.take(Some(turn)), None);
    }
}
