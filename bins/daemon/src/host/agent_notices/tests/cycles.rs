//! Notices between Agents that wait on each other, and for targets whose next turn has yet to
//! start.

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
async fn a_chain_of_waits_notifies_every_link() {
    // A waits on B, B waits on C. B ended its turn while it still waits on C: A is told.
    let mut harness = Harness::new(&[record(A, &json!({})), running(B, &[A]), running(C, &[B])]);
    let _observer = harness.start();

    harness.finish(C, T1);
    harness.finish(B, T2);
    let mut woken = [wake(&mut harness).await, wake(&mut harness).await];
    woken.sort();

    assert_eq!(
        woken,
        [(A.to_owned(), B.to_owned()), (B.to_owned(), C.to_owned())]
    );
    assert!(harness.waiters(B).is_empty());
    assert!(harness.waiters(C).is_empty());
    harness.assert_quiet().await;
}

#[tokio::test(start_paused = true)]
async fn waits_that_share_a_target_without_a_cycle_all_notify() {
    // A waits on B and on C, B waits on C.
    let mut harness = Harness::new(&[record(A, &json!({})), running(B, &[A]), running(C, &[A, B])]);
    let _observer = harness.start();

    harness.finish(B, T1);
    harness.finish(C, T2);
    let mut inputs = [harness.input().await, harness.input().await];
    inputs.sort_by_key(|input| input["agentId"].as_str().map(str::to_owned));

    assert_eq!(inputs[0]["agentId"], A);
    assert!(text(&inputs[0]).contains(&format!("({B}) finished at {T1}")));
    assert!(text(&inputs[0]).contains(&format!("({C}) finished at {T2}")));
    assert_eq!(woken(&inputs[1]), (B, C));
    harness.assert_quiet().await;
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
    // That broke the cycle: A's end is told down the chain that is left, while B's earlier
    // end is never told, because B runs again.
    assert_eq!(wake(&mut harness).await, (C.to_owned(), A.to_owned()));
    harness.assert_quiet().await;
    assert_eq!(harness.waiters(B), [A], "A still waits for B");

    harness.finish(B, T4);
    let input = harness.input().await;
    assert_eq!(woken(&input), (A, B));
    assert!(text(&input).contains(&format!("finished at {T4}")));
    harness.release().await;
    harness.finish(C, T5);
    harness.finish(A, T5);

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
