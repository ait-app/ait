//! Notices between Agents that wait on each other or along a chain, and for targets whose next
//! turn has yet to start.

use super::*;

const A: &str = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B: &str = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C: &str = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const T1: &str = "2026-12-04T08:00:01.000Z";
const T2: &str = "2026-12-04T08:00:02.000Z";
const T3: &str = "2026-12-04T08:00:03.000Z";
const T4: &str = "2026-12-04T08:00:04.000Z";
const T5: &str = "2026-12-04T08:00:05.000Z";

/// An Agent in a turn that `waiters` wait on.
fn running(id: &str, waiters: &[&str]) -> PersistedAgentRuntimeRecord {
    record(
        id,
        &json!({"lastStatus":"running","labels":waited_by(waiters)}),
    )
}

/// The Agent `input` wakes and the Agent its notice is about.
fn woken(input: &Value) -> (&str, &str) {
    let agent = input["agentId"].as_str().unwrap();
    let about = [A, B, C]
        .into_iter()
        .find(|id| text(input).contains(&format!("({id})")))
        .expect("the notice names its target");
    (agent, about)
}

/// The next input and the release that follows its admission.
async fn wake(harness: &mut Harness) -> (String, String) {
    let input = harness.input().await;
    let (agent, about) = woken(&input);
    let woken = (agent.to_owned(), about.to_owned());
    harness.release().await;
    woken
}

/// Let every admitted notice start a running turn of its waiter, as the runtime does.
fn start_turns(harness: &Harness) {
    harness
        .fake
        .starts_turns
        .store(true, std::sync::atomic::Ordering::Relaxed);
}

#[tokio::test(start_paused = true)]
async fn a_target_that_still_waits_on_a_running_agent_is_not_told_as_finished() {
    // A waits on B, B waits on C. B ended its turn only to wait for C: that is no news for A.
    let mut harness = Harness::new(&[record(A, &json!({})), running(B, &[A]), running(C, &[B])]);
    start_turns(&harness);
    let _observer = harness.start();
    harness.finish(B, T1);
    harness.assert_quiet().await;
    assert_eq!(harness.waiters(B), [A], "A still waits for B's result");

    // C's end wakes B; the turn that follows is still not told to A.
    harness.finish(C, T2);
    assert_eq!(wake(&mut harness).await, (B.to_owned(), C.to_owned()));
    harness.assert_quiet().await;

    // B, woken with C's result, finishes for real: now A is told.
    harness.finish(B, T3);
    let input = harness.input().await;
    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T3}")));
    harness.release().await;
    assert!(harness.waiters(B).is_empty());
    assert!(harness.waiters(C).is_empty());
    harness.assert_quiet().await;
}

#[tokio::test(start_paused = true)]
async fn a_chain_of_waits_is_told_from_its_far_end() {
    // WAITER waits on A, A on B, B on C; only C is still in a turn.
    let mut harness = Harness::new(&[
        record(WAITER, &json!({})),
        running(A, &[WAITER]),
        running(B, &[A]),
        running(C, &[B]),
    ]);
    start_turns(&harness);
    let _observer = harness.start();
    // B's end is kept from A while C runs, and A's end from WAITER while that notice waits.
    harness.finish(B, T1);
    harness.finish(A, T2);
    harness.assert_quiet().await;

    harness.finish(C, T3);
    assert_eq!(wake(&mut harness).await, (B.to_owned(), C.to_owned()));
    harness.finish(B, T4);
    assert_eq!(wake(&mut harness).await, (A.to_owned(), B.to_owned()));
    harness.assert_quiet().await;
    harness.finish(A, T5);

    let input = harness.input().await;
    assert_eq!(input["agentId"], WAITER);
    assert!(text(&input).contains(&format!("({A}) finished at {T5}")));
    harness.assert_quiet().await;
}

#[tokio::test(start_paused = true)]
async fn a_failed_or_stopped_target_is_told_although_it_still_waits() {
    // A waits on B and on C, which both wait on OTHER, still in its turn.
    let mut harness = Harness::new(&[
        record(A, &json!({})),
        running(B, &[A]),
        running(C, &[A]),
        running(OTHER, &[B, C]),
    ]);
    let _observer = harness.start();

    harness.change(
        B,
        &json!({"lastStatus":"error","lastError":"quota","requiresAttention":true,
            "attentionReason":"error","attentionTimestamp":T1}),
    );
    harness.attention(B, "error", T1);
    harness.change(C, &json!({"lastStatus":"idle","lastActivityAt":T1}));
    harness.events.publish_agent_stopped(C, T1);

    let input = harness.input().await;
    assert_eq!(input["agentId"], A);
    assert!(text(&input).contains(&format!("({B}) failed at {T1}: quota")));
    assert!(text(&input).contains(&format!("({C}) was stopped at {T1}")));
}

#[tokio::test(start_paused = true)]
async fn a_held_notice_is_told_once_its_target_waits_no_more() {
    let mut harness = Harness::new(&[record(A, &json!({})), running(B, &[A]), running(C, &[B])]);
    let observer = harness.start();
    harness.finish(B, T1);
    harness.assert_quiet().await;

    // B read C's result itself before the notice of it was due: nothing is going to wake B,
    // so the end already seen is told.
    harness.finish(C, T2);
    tokio::time::sleep(Duration::from_secs(1)).await; // virtual time
    observer.observed(B, C, Observed::Terminal);
    assert_eq!(harness.release().await, (C.to_owned(), B.to_owned()));

    let input = harness.input().await;
    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T1}")));
    harness.assert_quiet().await;
}

#[tokio::test(start_paused = true)]
async fn a_registration_that_outlived_its_notice_delays_the_news_only_briefly() {
    // B is registered on C, which is at rest, and the notice of C's end is lost: every
    // delivery to B fails until it is dropped. Nothing is going to wake B then.
    let mut harness = Harness::new(&[record(A, &json!({})), running(B, &[A]), running(C, &[B])]);
    harness
        .fake
        .replies
        .lock()
        .unwrap()
        .extend(std::iter::repeat_n(Err(ErrorCode::AgentIo), 5));
    let _observer = harness.start();
    harness.finish(C, T1);
    harness.finish(B, T2);
    for _ in 0..5 {
        assert_eq!(woken(&harness.input().await), (B, C));
    }
    let dropped = tokio::time::Instant::now();

    let input = harness.input().await;

    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T2}")));
    assert!(dropped.elapsed() >= Duration::from_secs(10), "it settles");
    assert!(dropped.elapsed() < Duration::from_secs(15));
    assert_eq!(harness.waiters(C), [B], "the registration is still there");
}

#[tokio::test(start_paused = true)]
async fn waits_that_share_a_target_tell_each_end_when_it_is_news() {
    // A waits on B and on C, B waits on C.
    let mut harness = Harness::new(&[record(A, &json!({})), running(B, &[A]), running(C, &[A, B])]);
    start_turns(&harness);
    let _observer = harness.start();

    harness.finish(B, T1);
    harness.finish(C, T2);
    let mut inputs = [harness.input().await, harness.input().await];
    inputs.sort_by_key(|input| input["agentId"].as_str().map(str::to_owned));

    // C's end is told to both; B's end, made to wait for C, is not.
    assert_eq!(woken(&inputs[0]), (A, C));
    assert!(!text(&inputs[0]).contains(&format!("({B})")));
    assert_eq!(woken(&inputs[1]), (B, C));
    harness.assert_quiet().await;

    harness.finish(A, T3);
    harness.finish(B, T4);
    let input = harness.input().await;
    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T4}")));
}

#[tokio::test(start_paused = true)]
async fn a_mutual_wait_tells_the_later_end_first_and_wakes_each_agent_once() {
    // A asked B for work; B asked A a question and ended its turn to wait for the answer.
    let mut harness = Harness::new(&[running(A, &[B]), running(B, &[A])]);
    start_turns(&harness);
    let _observer = harness.start();
    harness.finish(B, T1);
    harness.finish(A, T2);

    // A's answer is the news. B's end, made only to wait for A, is not told to A.
    assert_eq!(wake(&mut harness).await, (B.to_owned(), A.to_owned()));
    harness.assert_quiet().await;
    assert_eq!(harness.waiters(B), [A], "A still waits for B's result");

    // B, woken with the answer, finishes for real: now A is told, and nobody is woken again.
    harness.finish(B, T3);
    let input = harness.input().await;
    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T3}")));
    harness.release().await;
    harness.finish(A, T4);

    harness.assert_quiet().await;
    assert!(harness.waiters(A).is_empty());
    assert!(harness.waiters(B).is_empty());
}

#[tokio::test(start_paused = true)]
async fn a_triangle_of_waits_is_held_except_for_its_latest_end() {
    // A waits on B, B waits on C, C waits on A; all three ended their turns.
    let mut harness = Harness::new(&[running(A, &[C]), running(B, &[A]), running(C, &[B])]);
    start_turns(&harness);
    let _observer = harness.start();
    harness.finish(A, T1);
    harness.finish(B, T2);
    harness.finish(C, T3);

    // Around the cycle only C's end, the latest, is told.
    assert_eq!(wake(&mut harness).await, (B.to_owned(), C.to_owned()));
    // That broke the cycle and left a chain: C waits on A, A on B, and B runs again. B's
    // earlier end is never told, and A's end is no news for C while A still waits for B.
    harness.assert_quiet().await;
    assert_eq!(harness.waiters(B), [A], "A still waits for B");
    assert_eq!(harness.waiters(A), [C], "C still waits for A");

    harness.finish(B, T4);
    let input = harness.input().await;
    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T4}")));
    harness.release().await;
    harness.finish(A, T5);
    let input = harness.input().await;
    assert_eq!(woken(&input), (C, A));
    assert!(text(&input).contains(&format!("finished at {T5}")));
    harness.release().await;
    harness.finish(C, T5);

    harness.assert_quiet().await;
    for agent in [A, B, C] {
        assert!(harness.waiters(agent).is_empty());
    }
}

#[tokio::test(start_paused = true)]
async fn a_cycle_that_does_not_resolve_delivers_the_held_notice_late() {
    let mut harness = Harness::new(&[running(A, &[B]), running(B, &[A])]);
    // Telling A about B's later end fails until that notice is dropped; A stays registered.
    harness
        .fake
        .replies
        .lock()
        .unwrap()
        .extend(std::iter::repeat_n(Err(ErrorCode::AgentIo), 5));
    let _observer = harness.start();
    harness.finish(A, T1);
    harness.finish(B, T2);
    let started = tokio::time::Instant::now();
    for _ in 0..5 {
        assert_eq!(woken(&harness.input().await), (A, B));
    }

    // Nothing breaks the cycle now, so the notice about A is held for the whole bound.
    tokio::time::sleep(Duration::from_secs(280)).await; // virtual time
    assert!(harness.inputs.try_recv().is_err(), "the notice is held");
    let input = harness.input().await;

    assert_eq!(woken(&input), (B, A));
    assert!(started.elapsed() >= Duration::from_mins(5));
    assert!(started.elapsed() < Duration::from_secs(310));
}

#[tokio::test(start_paused = true)]
async fn input_that_waits_to_run_holds_the_notice_until_its_turn_ends() {
    // The target ended a turn, and the waiter's next input was admitted but has not started:
    // it waits in the queue, for instance because the target's session is still starting.
    let mut harness = Harness::new(&[record(WAITER, &json!({})), running(TARGET, &[WAITER])]);
    let observer = harness.start();
    harness.awaiting(TARGET, true);
    harness.finish(TARGET, T1);

    harness.assert_quiet().await;
    // Reading the target meanwhile does not give the registration up either.
    observer.observed(WAITER, TARGET, Observed::Terminal);
    harness.release().await;
    assert_eq!(harness.waiters(TARGET), [WAITER]);

    // The input starts as a turn of its own and ends: that end is the one told.
    harness.awaiting(TARGET, false);
    harness.change(TARGET, &json!({"lastStatus":"running"}));
    harness.finish(TARGET, T2);
    let input = harness.input().await;

    assert_eq!(input["agentId"], WAITER);
    assert!(
        text(&input).contains(&format!("finished at {T2}")),
        "{}",
        text(&input)
    );
    assert_eq!(
        harness.release().await,
        (TARGET.to_owned(), WAITER.to_owned())
    );
    assert!(harness.waiters(TARGET).is_empty());
    harness.assert_quiet().await;
}

#[tokio::test(start_paused = true)]
async fn a_held_notice_is_told_when_the_waiting_input_is_withdrawn() {
    let mut harness = Harness::new(&[record(WAITER, &json!({})), running(TARGET, &[WAITER])]);
    let _observer = harness.start();
    harness.awaiting(TARGET, true);
    harness.finish(TARGET, T1);
    harness.assert_quiet().await;

    // The user cancelled the queued input: no turn follows, so the end already seen is told.
    harness.awaiting(TARGET, false);
    let input = harness.input().await;

    assert!(
        text(&input).contains(&format!("finished at {T1}")),
        "{}",
        text(&input)
    );
    assert_eq!(
        harness.release().await,
        (TARGET.to_owned(), WAITER.to_owned())
    );
}

#[tokio::test(start_paused = true)]
async fn a_held_notice_spends_no_budget_and_counts_no_failure() {
    let mut harness = Harness::new(&[record(WAITER, &json!({})), running(TARGET, &[WAITER])]);
    let _observer = harness.start();
    harness.awaiting(TARGET, true);
    harness.finish(TARGET, T1);
    // Far more delivery attempts than the retry cap or the hourly budget allow.
    tokio::time::sleep(Duration::from_mins(10)).await; // virtual time
    assert!(harness.inputs.try_recv().is_err(), "no input is sent");

    harness.awaiting(TARGET, false);

    assert_eq!(harness.input().await["agentId"], WAITER);
}
