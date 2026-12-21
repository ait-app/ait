use super::*;
use std::time::Duration;

#[test]
fn measures_only_the_time_between_separate_samples() {
    let mut timing = StreamTiming::default();
    assert_eq!(timing.measure(30), None);
    let first = Instant::now();
    timing.observe_at(first);
    assert_eq!(timing.measure(30), None);
    timing.observe_at(first + Duration::from_secs(2));
    assert_eq!(timing.measure(1), None);
    assert_eq!(
        timing.measure(31),
        Some(Generation {
            tokens: 30,
            elapsed_ms: 2000,
            content_only: false,
        })
    );
    assert_eq!(generation(31, 40, true), None);
    assert_eq!(generation(31, u64::MAX, false), None);
}
