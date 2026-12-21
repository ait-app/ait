use super::*;
use provider_core::ports::usage_ledger::{CacheCoverage, RequestMetrics};

fn request(id: &str) -> RequestUsage {
    RequestUsage {
        segment_id: id.into(),
        parent: None,
        model: None,
        boundary: UsageBoundary::Request,
        input_tokens: 8,
        cache_read_tokens: 72,
        cache_write_tokens: 10,
        cache_write_1h_tokens: Some(5),
        output_tokens: 21,
        reasoning_tokens: Some(3),
        complete: true,
        cost_usd_reported: Some(0.25),
        metrics: RequestMetrics {
            input_known: true,
            output_known: true,
            cache: CacheCoverage {
                read: true,
                write: true,
            },
            first_token_ms: Some(100),
            duration_ms: Some(1100),
            generation: Some(Generation {
                tokens: 20,
                elapsed_ms: 1000,
                content_only: false,
            }),
        },
    }
}

#[test]
fn session_sums_disjoint_buckets_and_weights_only_the_current_turn() {
    let mut session = Session::default();
    session.begin("a");
    session.observe_text("  ");
    assert_eq!(session.snapshot().first_text_ms, None);
    session.observe_text("answer");
    session.record(&request("1"));
    session.record(&request("1"));
    let mut child = request("2");
    child.parent = Some("child".into());
    session.record(&child);
    let mut later = request("3");
    later.metrics.duration_ms = Some(3100);
    later.metrics.generation.as_mut().unwrap().elapsed_ms = 3000;
    session.record(&later);
    assert!(session.snapshot().running);
    session.finish(CallOutcome::Completed);
    let stats = session.snapshot();
    assert!(!stats.partial);
    assert_eq!(stats.requests, Some(2));
    assert_eq!(stats.input_tokens, Some(16));
    assert_eq!(stats.cache_read_tokens, Some(144));
    assert_eq!(stats.cache_write_tokens, Some(20));
    assert_eq!(stats.cache_write_1h_tokens, Some(10));
    assert_eq!(stats.output_tokens, Some(42));
    assert_eq!(stats.reasoning_tokens, Some(6));
    assert_eq!(stats.child_tokens, Some(111));
    assert!(!stats.child_partial);
    assert_eq!(stats.reported_cost_usd, Some(0.5));
    assert_eq!(stats.request_duration_ms, Some(4200));
    let generation = stats.generation.unwrap();
    assert_eq!(
        (
            generation.tokens,
            generation.elapsed_ms,
            generation.requests
        ),
        (40, 4000, 2)
    );
    session.begin("b");
    assert!(session.snapshot().generation.is_none());
    assert!(session.snapshot().first_text_ms.is_none());
    session.record(&request("4"));
    session.finish(CallOutcome::Completed);
    let second = session.snapshot();
    assert_eq!(second.calls, 2);
    assert_eq!(second.requests, Some(3));
    assert_eq!(second.turn_requests, Some(1));
    assert_eq!(second.turn_output_tokens, Some(21));
    assert_eq!(second.output_tokens, Some(63));
    assert_eq!(Session::default().snapshot().calls, 0);
}

#[test]
fn an_incomplete_child_does_not_lower_foreground_coverage() {
    let mut session = Session::default();
    session.begin("turn");
    session.record(&request("main"));
    let mut child = request("child");
    child.parent = Some("tool".into());
    child.complete = false;
    session.record(&child);
    session.finish(CallOutcome::Completed);
    let stats = session.snapshot();
    assert_eq!(stats.child_tokens, Some(111));
    assert!(stats.child_partial);
    assert!(!stats.partial);
    assert_eq!(stats.cache_read_tokens, Some(72));
    assert_eq!(stats.requests, Some(1));
}

#[test]
fn a_dropped_child_preserves_reported_zero_and_does_not_affect_the_main_request() {
    let mut session = Session::default();
    session.begin("turn");
    session.record(&request("main"));
    let mut child = request("child");
    child.parent = Some("tool".into());
    child.input_tokens = 0;
    child.output_tokens = 0;
    child.cache_read_tokens = 0;
    child.cache_write_tokens = 0;
    child.reasoning_tokens = None;
    child.cache_write_1h_tokens = None;
    child.metrics.generation = None;
    session.record(&child);
    child.segment_id.clear();
    session.record(&child);
    session.finish(CallOutcome::Completed);
    let stats = session.snapshot();
    assert_eq!(stats.child_tokens, Some(0));
    assert!(stats.child_partial);
    assert!(!stats.partial);
}

#[test]
fn combined_counters_stay_representable_even_when_each_request_is_at_the_limit() {
    let max = MAX_EXACT_COUNTER;
    let mut session = Session::default();
    session.begin("turn");
    let mut large = request("large");
    large.output_tokens = max;
    large.reasoning_tokens = Some(max);
    large.metrics.generation.as_mut().unwrap().tokens = max - 1;
    assert!(large.is_valid());
    session.record(&large);
    session.record(&request("next"));
    session.finish(CallOutcome::Completed);
    let stats = session.snapshot();
    assert!(stats.partial);
    assert_eq!(stats.output_tokens, Some(max));
    assert_eq!(stats.input_tokens, Some(16));
    assert_eq!(stats.reasoning_tokens, None);
    assert_eq!(stats.turn_output_tokens, None);
    assert_eq!(stats.generation, None);
}

#[test]
fn unknown_coverage_and_incompatible_measurements_do_not_create_false_rates() {
    let mut session = Session::default();
    session.begin("a");
    let mut first = request("1");
    first.metrics.cache.read = false;
    first.cache_read_tokens = 0;
    session.record(&first);
    assert_eq!(session.snapshot().cache_read_tokens, None);
    let mut next = request("2");
    next.metrics.generation.as_mut().unwrap().content_only = true;
    next.cost_usd_reported = None;
    session.record(&next);
    session.record(&request("3"));
    session.finish(CallOutcome::Completed);
    let stats = session.snapshot();
    assert_eq!(stats.cache_read_tokens, Some(144));
    assert!(stats.partial);
    assert_eq!(stats.reported_cost_usd, None);
    assert!(stats.generation.is_none());
    session.begin("b");
    session.finish(CallOutcome::Cancelled);
    assert!(session.snapshot().first_token_ms.is_none());
    assert!(session.snapshot().partial);
}
