use super::*;

#[test]
fn failures_double_the_pause_up_to_the_cap() {
    let mut backoff = Backoff::new();
    let pauses: Vec<_> = (0..7).map(|_| backoff.fail()).collect();
    assert_eq!(
        pauses,
        [2, 4, 8, 16, 32, 60, 60].map(Duration::from_secs).to_vec()
    );
}

#[test]
fn a_settled_attempt_waits_for_a_change_and_starts_over() {
    let mut backoff = Backoff::new();
    assert_eq!(backoff.after(true), Some(RETRY));
    assert_eq!(backoff.after(true), Some(RETRY * 2));
    assert_eq!(backoff.after(false), None);
    assert_eq!(backoff.after(true), Some(RETRY));
}
