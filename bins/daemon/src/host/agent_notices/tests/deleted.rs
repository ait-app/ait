//! Notices about targets that were deleted before their waiters heard from them.

use super::*;

/// Delete `id` at `at` as the runtime does: remove its record, then announce it.
fn delete(harness: &Harness, id: &str, at: &str) {
    let record = harness.agents.get_shared(id).unwrap().unwrap();
    assert!(harness.agents.remove(id).unwrap());
    harness.events.publish_agent_deleted(record, at);
}

fn running_target(waiters: &[&str]) -> PersistedAgentRuntimeRecord {
    record(
        TARGET,
        &json!({"lastStatus":"running","labels":waited_by(waiters)}),
    )
}

#[tokio::test(start_paused = true)]
async fn a_deleted_target_tells_each_of_its_waiters() {
    let mut harness = Harness::new(&[
        record(WAITER, &json!({})),
        record(OTHER, &json!({})),
        running_target(&[WAITER, OTHER]),
    ]);
    let _observer = harness.start();

    delete(&harness, TARGET, LATER);
    let mut inputs = [harness.input().await, harness.input().await];
    inputs.sort_by_key(|input| input["agentId"].as_str().map(str::to_owned));

    assert_eq!(inputs[0]["agentId"], WAITER);
    assert_eq!(inputs[1]["agentId"], OTHER);
    for input in &inputs {
        assert!(
            text(input).contains(&format!(
                "Agent \"Fix login\" ({TARGET}) was deleted at {LATER}. Its record and history \
                 are gone"
            )),
            "{}",
            text(input)
        );
    }
    // The delete took the registration along: there is nothing to release.
    harness.assert_quiet().await;
    assert!(harness.releases.try_recv().is_err());
}

#[tokio::test(start_paused = true)]
async fn a_delete_replaces_the_end_its_waiter_had_not_heard_of() {
    let mut harness = Harness::new(&[record(WAITER, &json!({})), running_target(&[WAITER])]);
    let _observer = harness.start();
    harness.finish(TARGET, AT);

    delete(&harness, TARGET, LATER);
    let input = harness.input().await;

    assert!(text(&input).contains("was deleted at"), "{}", text(&input));
    assert!(!text(&input).contains("finished at"), "{}", text(&input));
    harness.assert_quiet().await;
}

#[tokio::test(start_paused = true)]
async fn a_busy_waiter_hears_of_the_delete_when_its_turn_ends() {
    let mut harness = Harness::new(&[
        record(WAITER, &json!({"lastStatus":"running"})),
        running_target(&[WAITER]),
    ]);
    let _observer = harness.start();
    delete(&harness, TARGET, AT);
    harness.assert_quiet().await;

    harness.set(WAITER, &json!({}));
    harness.events.publish_agent_stopped(WAITER, LATER);

    let input = harness.input().await;
    assert_eq!(input["agentId"], WAITER);
    assert!(text(&input).contains(&format!("({TARGET}) was deleted at {AT}")));
}

#[tokio::test(start_paused = true)]
async fn a_delete_is_not_told_for_a_schedule_run_or_while_notifications_are_off() {
    let mut scheduled = waited_by(&[WAITER]);
    scheduled[labels::SCHEDULE_RUN] = json!("run-1");
    let mut harness = Harness::new(&[
        record(WAITER, &json!({})),
        running_target(&[WAITER]),
        record(OTHER, &json!({"lastStatus":"running","labels":scheduled})),
    ]);
    let _observer = harness.start();

    delete(&harness, OTHER, AT);
    harness.assert_quiet().await;
    harness
        .config
        .patch(&json!({"agentWaitNotifications":false}))
        .unwrap();
    delete(&harness, TARGET, AT);

    harness.assert_quiet().await;
}
