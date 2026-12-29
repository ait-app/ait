use super::*;

#[test]
fn only_failures_of_the_start_itself_are_transient() {
    for error in [
        AgentManagerError::ProviderUnavailable("codex".to_owned()),
        AgentManagerError::Session,
        AgentManagerError::SignInRequired,
        AgentManagerError::Busy,
    ] {
        assert!(transient(&error), "{error}");
    }
    for error in [
        AgentManagerError::InvalidRequest,
        AgentManagerError::NotFound("agent-1".to_owned()),
        AgentManagerError::AlreadyExists("agent-1".to_owned()),
        AgentManagerError::MissingPersistence("agent-1".to_owned()),
        AgentManagerError::History("page 1".to_owned()),
        AgentManagerError::SessionRejected,
        AgentManagerError::Registry,
        AgentManagerError::PresetPending,
        AgentManagerError::CommandCatalogChanged,
        AgentManagerError::ConfinementUnsupported("codex".to_owned()),
    ] {
        assert!(!transient(&error), "{error}");
    }
}

#[tokio::test(start_paused = true)]
async fn attempts_back_off_exponentially_and_run_out() {
    let retries = StartRetries::default();
    let start = Instant::now();
    assert!(!retries.waiting("agent-1", "m1", start));

    let mut now = start;
    for (failed, seconds) in [(1, 2), (2, 4), (3, 8), (4, 16)] {
        let delay = Duration::from_secs(seconds);
        assert_eq!(retries.failed("agent-1", "m1", now), Some((failed, delay)));
        assert!(retries.waiting("agent-1", "m1", now));
        assert!(retries.waiting("agent-1", "m1", now + delay - Duration::from_millis(1)));
        now += delay;
        assert!(!retries.waiting("agent-1", "m1", now));
    }

    assert_eq!(retries.failed("agent-1", "m1", now), None);
    // The count is forgotten, so the next input starts over.
    assert_eq!(
        retries.failed("agent-1", "m1", now),
        Some((1, Duration::from_secs(2)))
    );
}

#[tokio::test(start_paused = true)]
async fn attempts_belong_to_one_input_and_one_agent() {
    let retries = StartRetries::default();
    let now = Instant::now();
    retries.failed("agent-1", "m1", now);
    retries.failed("agent-1", "m1", now);

    // Another input at the head of the queue starts its own count and is not held back.
    assert!(!retries.waiting("agent-1", "m2", now));
    assert!(!retries.waiting("agent-2", "m1", now));
    assert_eq!(
        retries.failed("agent-1", "m2", now),
        Some((1, Duration::from_secs(2)))
    );

    retries.clear("agent-1");
    assert!(!retries.waiting("agent-1", "m2", now));
}

#[tokio::test(start_paused = true)]
async fn clones_share_the_count() {
    let retries = StartRetries::default();
    let now = Instant::now();
    retries.failed("agent-1", "m1", now);

    assert!(retries.clone().waiting("agent-1", "m1", now));
}

#[tokio::test(start_paused = true)]
async fn state_and_clear_if_message_match_only_the_tracked_input() {
    let retries = StartRetries::default();
    let now = Instant::now();
    retries.failed("agent-1", "m1", now);

    assert_eq!(
        retries.state("agent-1", "m1"),
        Some(QueuedInputRetry {
            attempt: 1,
            max_attempts: MAX_ATTEMPTS,
        })
    );
    assert_eq!(retries.state("agent-1", "other"), None);
    assert_eq!(retries.state("agent-2", "m1"), None);

    retries.clear_if_message("agent-1", "other");
    assert!(retries.state("agent-1", "m1").is_some());

    retries.clear_if_message("agent-1", "m1");
    assert_eq!(retries.state("agent-1", "m1"), None);
}
