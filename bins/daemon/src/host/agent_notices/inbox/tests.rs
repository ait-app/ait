use std::time::{Duration, Instant};

use super::{BATCH, Inbox, Kind, Notice, PENDING, WINDOW};

const SECOND: Duration = Duration::from_secs(1);
const WAITER: &str = "waiter";

fn notice(target: &str, kind: Kind, second: u32) -> Notice {
    Notice {
        target: target.to_owned(),
        kind,
        at: format!("2026-12-04T10:{:02}:{:02}Z", second / 60, second % 60),
    }
}

fn finished(target: &str, second: u32) -> Notice {
    notice(target, Kind::Finished, second)
}

fn targets(notices: &[Notice]) -> Vec<&str> {
    notices
        .iter()
        .map(|notice| notice.target.as_str())
        .collect()
}

fn is_due(inbox: &mut Inbox, now: Instant) -> bool {
    inbox.due(now).iter().any(|waiter| waiter == WAITER)
}

/// Offers one notice and sends it as soon as the quiet window has passed.
fn deliver_one(inbox: &mut Inbox, offered: Notice, now: Instant) {
    inbox.offer(WAITER, offered, now);
    let batch = inbox.take(WAITER);
    inbox.delivered(WAITER, &batch, now);
}

#[test]
fn notices_coalesce_after_the_quiet_window() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("b", 2), start);
    inbox.offer(WAITER, finished("a", 1), start + SECOND);

    assert!(!is_due(&mut inbox, start + 3 * SECOND));
    assert!(is_due(&mut inbox, start + 4 * SECOND));
    assert_eq!(targets(&inbox.take(WAITER)), ["a", "b"]);
    assert!(!is_due(&mut inbox, start + 4 * SECOND));
}

#[test]
fn the_oldest_notice_forces_delivery_after_max_delay() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for step in 0..15 {
        let now = start + 2 * step * SECOND;
        inbox.offer(WAITER, finished(&format!("t{step}"), step), now);
        assert!(!is_due(&mut inbox, now + SECOND));
    }

    assert!(is_due(&mut inbox, start + 30 * SECOND));
}

#[test]
fn a_newer_notice_replaces_the_one_for_the_same_target() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    inbox.offer(WAITER, notice("a", Kind::Error, 2), start + 28 * SECOND);

    // The replacement keeps the older arrival, so MAX_DELAY still counts from it.
    assert!(is_due(&mut inbox, start + 30 * SECOND));
    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Error, 2)]);
    assert!(inbox.take(WAITER).is_empty());
}

#[test]
fn a_batch_holds_at_most_eight_and_the_rest_stay_pending() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for index in 0..10 {
        inbox.offer(
            WAITER,
            finished(&format!("t{index}"), index),
            start + index * Duration::from_millis(1),
        );
    }

    assert_eq!(inbox.take(WAITER).len(), BATCH);
    assert!(is_due(&mut inbox, start + 4 * SECOND));
    assert_eq!(targets(&inbox.take(WAITER)), ["t8", "t9"]);
}

#[test]
fn pending_is_capped_at_sixty_four_dropping_the_oldest() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for index in 0..64 {
        let dropped = inbox.offer(
            WAITER,
            finished(&format!("t{index}"), index),
            start + index * Duration::from_millis(1),
        );
        assert!(dropped.is_empty());
    }

    let dropped = inbox.offer(WAITER, finished("last", 64), start + SECOND);

    assert_eq!(targets(&dropped), ["t0"]);
    let mut remaining = 0;
    loop {
        let batch = inbox.take(WAITER);
        if batch.is_empty() {
            break;
        }
        remaining += batch.len();
    }
    assert_eq!(remaining, PENDING);
}

#[test]
fn a_failed_batch_over_the_cap_is_trimmed_by_the_next_offer() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for index in 0..8 {
        inbox.offer(WAITER, finished(&format!("old{index}"), index), start);
    }
    let batch = inbox.take(WAITER);
    for index in 0..64 {
        inbox.offer(
            WAITER,
            finished(&format!("t{index}"), index),
            start + SECOND,
        );
    }
    assert!(!inbox.failed(WAITER, batch));

    let dropped = inbox.offer(WAITER, finished("last", 64), start + 2 * SECOND);

    assert_eq!(dropped.len(), 9);
    assert_eq!(dropped[0].target, "old0");
}

#[test]
fn the_thirteenth_notice_turn_within_an_hour_waits_for_the_window() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for turn in 0..12 {
        deliver_one(&mut inbox, finished("a", turn), start + turn * 60 * SECOND);
    }
    inbox.offer(WAITER, finished("a", 13), start + 720 * SECOND);

    assert!(inbox.due(start + 800 * SECOND).is_empty());
    assert!(!is_due(&mut inbox, start + Duration::from_secs(3599)));
    assert!(is_due(&mut inbox, start + WINDOW));
    assert_eq!(inbox.take(WAITER), [finished("a", 13)]);
}

#[test]
fn two_agents_waking_each_other_stay_within_the_budget() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    let mut turns: [Vec<Instant>; 2] = [Vec::new(), Vec::new()];
    let names = ["a", "b"];
    for round in 0..100 {
        let side = round as usize % 2;
        let now = start + round * 10 * SECOND;
        inbox.offer(names[side], finished(names[1 - side], round), now);
        let later = now + 5 * SECOND;
        if inbox.due(later).iter().any(|name| name == names[side]) {
            let batch = inbox.take(names[side]);
            inbox.delivered(names[side], &batch, later);
            turns[side].push(later);
        }
    }

    // 100 rounds of 10 s fit inside one window, so the totals are the per-hour counts.
    assert_eq!(turns[0].len(), 12);
    assert_eq!(turns[1].len(), 12);
}

#[test]
fn a_failed_notice_turn_pauses_until_another_turn_ends() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    inbox.turn_ended(WAITER, true, true);
    inbox.offer(WAITER, finished("a", 1), start);

    assert!(!is_due(&mut inbox, later));
    inbox.turn_ended(WAITER, false, true);
    assert!(!is_due(&mut inbox, later));
    inbox.turn_ended(WAITER, true, false);
    assert!(is_due(&mut inbox, later));
}

#[test]
fn five_consecutive_failures_drop_the_entries() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    for _ in 0..4 {
        let batch = inbox.take(WAITER);
        assert!(!inbox.failed(WAITER, batch));
        assert!(is_due(&mut inbox, later));
    }

    let batch = inbox.take(WAITER);

    assert!(inbox.failed(WAITER, batch));
    assert!(!is_due(&mut inbox, later));
    assert!(inbox.take(WAITER).is_empty());
}

#[test]
fn a_delivery_resets_the_failure_count() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    for _ in 0..4 {
        let batch = inbox.take(WAITER);
        inbox.failed(WAITER, batch);
    }
    let batch = inbox.take(WAITER);
    inbox.delivered(WAITER, &batch, start);
    inbox.offer(WAITER, finished("a", 2), start);

    let batch = inbox.take(WAITER);

    assert!(!inbox.failed(WAITER, batch));
}

#[test]
fn a_failed_batch_does_not_overwrite_a_newer_notice() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    let batch = inbox.take(WAITER);
    inbox.offer(WAITER, notice("a", Kind::Archived, 2), start + 29 * SECOND);
    inbox.failed(WAITER, batch);

    assert!(is_due(&mut inbox, start + 30 * SECOND));
    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Archived, 2)]);
}

#[test]
fn a_permission_notice_is_delivered_once_per_attention() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    deliver_one(&mut inbox, notice("a", Kind::Permission, 1), start);

    inbox.offer(WAITER, notice("a", Kind::Permission, 1), start);
    assert!(!is_due(&mut inbox, later));

    inbox.offer(WAITER, notice("a", Kind::Permission, 2), start);
    assert!(is_due(&mut inbox, later));
}

#[test]
fn an_approval_read_at_the_same_time_is_not_delivered() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, notice("pending", Kind::Permission, 1), start);
    inbox.observed_permission(
        WAITER,
        "pending",
        &notice("pending", Kind::Permission, 1).at,
    );
    inbox.observed_permission(WAITER, "unseen", &notice("unseen", Kind::Permission, 2).at);
    inbox.offer(WAITER, notice("unseen", Kind::Permission, 2), start);

    assert!(!is_due(&mut inbox, later));
    assert!(inbox.take(WAITER).is_empty());
}

#[test]
fn an_approval_read_while_nothing_is_pending_does_not_hide_a_later_one() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.observed_permission(WAITER, "a", &notice("a", Kind::Permission, 1).at);

    inbox.offer(WAITER, notice("a", Kind::Permission, 2), start);

    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Permission, 2)]);
}

#[test]
fn reading_an_older_approval_keeps_the_pending_newer_one() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, notice("a", Kind::Permission, 2), start);

    inbox.observed_permission(WAITER, "a", &notice("a", Kind::Permission, 1).at);

    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Permission, 2)]);
}

#[test]
fn a_permission_observed_while_in_flight_is_not_retried() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, notice("a", Kind::Permission, 1), start);
    let batch = inbox.take(WAITER);
    inbox.observed_permission(WAITER, "a", &batch[0].at);
    inbox.failed(WAITER, batch);

    assert!(inbox.take(WAITER).is_empty());
}

#[test]
fn an_observed_terminal_state_drops_the_pending_notice() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    inbox.offer(WAITER, notice("b", Kind::Stopped, 2), start);

    inbox.observed_terminal(WAITER, "a");

    assert_eq!(targets(&inbox.take(WAITER)), ["b"]);
}

#[test]
fn a_terminal_read_or_notice_forgets_the_remembered_approval() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    let at = notice("a", Kind::Permission, 1).at;
    inbox.observed_permission(WAITER, "read", &at);
    inbox.observed_permission(WAITER, "told", &at);

    inbox.observed_terminal(WAITER, "read");
    deliver_one(&mut inbox, finished("told", 2), start);

    assert!(inbox.waiters[WAITER].known_permissions.is_empty());
}

#[test]
fn six_deferrals_drop_nothing_and_do_not_count_as_failures() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    for _ in 0..4 {
        let batch = inbox.take(WAITER);
        assert!(!inbox.failed(WAITER, batch));
    }
    for _ in 0..6 {
        let batch = inbox.take(WAITER);
        inbox.deferred(WAITER, batch);
        assert!(is_due(&mut inbox, later));
    }

    let batch = inbox.take(WAITER);

    assert_eq!(batch, [finished("a", 1)]);
    assert!(inbox.failed(WAITER, batch));
}

#[test]
fn a_deferred_batch_keeps_its_arrival_and_yields_to_a_newer_notice() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    let batch = inbox.take(WAITER);
    inbox.offer(WAITER, notice("a", Kind::Error, 2), start + 29 * SECOND);

    inbox.deferred(WAITER, batch);

    assert!(is_due(&mut inbox, start + 30 * SECOND));
    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Error, 2)]);
}

#[test]
fn a_budget_hold_is_reported_once_per_hold() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for turn in 0..12 {
        deliver_one(&mut inbox, finished("a", turn), start + turn * SECOND);
    }
    assert!(inbox.newly_held(start + 20 * SECOND).is_empty());
    inbox.offer(WAITER, finished("a", 20), start + 20 * SECOND);

    assert_eq!(inbox.newly_held(start + 21 * SECOND), [WAITER]);
    assert!(inbox.newly_held(start + 22 * SECOND).is_empty());

    // The oldest turn leaves the window, and its replacement exhausts the budget again.
    let freed = start + WINDOW;
    assert!(inbox.newly_held(freed).is_empty());
    let batch = inbox.take(WAITER);
    inbox.delivered(WAITER, &batch, freed);
    inbox.offer(WAITER, finished("a", 21), freed);
    assert_eq!(inbox.newly_held(freed), [WAITER]);
}

#[test]
fn reads_and_ordinary_turns_create_no_state() {
    let mut inbox = Inbox::default();

    inbox.observed_terminal(WAITER, "a");
    inbox.turn_ended(WAITER, true, false);
    inbox.turn_ended(WAITER, false, true);

    assert!(inbox.waiters.is_empty());
}

#[test]
fn an_empty_waiter_is_released_once_its_turns_leave_the_window() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    deliver_one(&mut inbox, finished("a", 1), start);
    inbox.offer("stale", finished("a", 1), start);
    inbox.take("stale");
    inbox.deferred("stale", Vec::new());

    inbox.due(start + SECOND);
    assert_eq!(inbox.waiters.len(), 1);
    inbox.due(start + WINDOW);
    assert!(inbox.waiters.is_empty());
}

#[test]
fn a_forgotten_waiter_has_nothing_pending() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);

    inbox.forget(WAITER);

    assert!(!is_due(&mut inbox, start + 60 * SECOND));
    assert!(inbox.take(WAITER).is_empty());
}

#[test]
fn waiters_names_each_waiter_with_state_until_it_is_forgotten() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    inbox.observed_permission("reader", "b", "2026-12-04T10:00:00Z");

    let mut waiters: Vec<&str> = inbox.waiters().collect();
    waiters.sort_unstable();
    assert_eq!(waiters, ["reader", WAITER]);

    inbox.forget(WAITER);
    assert_eq!(inbox.waiters().collect::<Vec<_>>(), ["reader"]);
}

#[test]
fn held_notices_go_back_while_the_rest_of_the_batch_stays_taken() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    inbox.offer(WAITER, finished("b", 2), start + SECOND);
    let batch = inbox.take(WAITER);

    inbox.held(WAITER, vec![batch[0].clone()]);

    // The other notice can still fail and come back; both keep their arrival order.
    assert!(!inbox.failed(WAITER, vec![batch[1].clone()]));
    assert_eq!(targets(&inbox.take(WAITER)), ["a", "b"]);
}

#[test]
fn holding_a_notice_counts_no_failure_and_spends_no_budget() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    for second in 4..40 {
        let now = start + second * SECOND;
        assert!(is_due(&mut inbox, now), "held notices stay due");
        let batch = inbox.take(WAITER);
        inbox.held(WAITER, batch);
        inbox.deferred(WAITER, Vec::new());
        assert!(inbox.newly_held(now).is_empty());
    }

    // Four failures after all that holding still leave the notice pending.
    for _ in 0..4 {
        let batch = inbox.take(WAITER);
        assert!(!inbox.failed(WAITER, batch));
    }
    assert_eq!(targets(&inbox.take(WAITER)), ["a"]);
}

#[test]
fn a_held_notice_yields_to_a_newer_one_about_its_target() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    let batch = inbox.take(WAITER);
    inbox.offer(WAITER, finished("a", 9), start + SECOND);

    inbox.held(WAITER, batch);

    assert_eq!(inbox.take(WAITER), [finished("a", 9)]);
}

#[test]
fn a_cycle_hold_lasts_from_its_start_until_it_is_released_or_the_notice_is_replaced() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    assert_eq!(inbox.hold(WAITER, "a", start), None, "nothing is taken");
    inbox.offer(WAITER, finished("a", 1), start);

    // The hold starts when the cycle is first seen, not when the notice arrived.
    let batch = inbox.take(WAITER);
    let first = start + 10 * SECOND;
    assert_eq!(inbox.hold(WAITER, "a", first), Some((first, true)));
    assert_eq!(inbox.hold(WAITER, "b", first), None);
    inbox.held(WAITER, batch);
    let batch = inbox.take(WAITER);
    assert_eq!(
        inbox.hold(WAITER, "a", first + SECOND),
        Some((first, false))
    );

    // A cycle that broke and formed again holds anew.
    inbox.release_hold(WAITER, "a");
    let again = first + 2 * SECOND;
    assert_eq!(inbox.hold(WAITER, "a", again), Some((again, true)));
    inbox.held(WAITER, batch);

    // So does a newer end of the target.
    inbox.offer(WAITER, finished("a", 5), again + SECOND);
    inbox.take(WAITER);
    let newer = again + 2 * SECOND;
    assert_eq!(inbox.hold(WAITER, "a", newer), Some((newer, true)));
}

#[test]
fn a_wait_of_the_target_is_reported_when_it_starts_and_anew_for_a_newer_notice() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    assert!(!inbox.awaiting(WAITER, "a", true), "nothing is taken");
    inbox.offer(WAITER, finished("a", 1), start);

    let batch = inbox.take(WAITER);
    assert!(inbox.awaiting(WAITER, "a", true));
    assert!(!inbox.awaiting(WAITER, "a", true), "it goes on");
    inbox.held(WAITER, batch);
    let batch = inbox.take(WAITER);
    assert!(!inbox.awaiting(WAITER, "a", true), "it survives the wait");
    assert!(!inbox.awaiting(WAITER, "a", false));
    assert!(inbox.awaiting(WAITER, "a", true), "it starts again");
    inbox.held(WAITER, batch);

    inbox.offer(WAITER, finished("a", 5), start + SECOND);
    inbox.take(WAITER);
    assert!(inbox.awaiting(WAITER, "a", true));
}

#[test]
fn an_unsettled_target_is_timed_from_when_it_was_first_seen_so() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    assert_eq!(inbox.unsettled(WAITER, "a", true, start), None);
    inbox.offer(WAITER, finished("a", 1), start);

    let batch = inbox.take(WAITER);
    let first = start + 10 * SECOND;
    assert_eq!(inbox.unsettled(WAITER, "a", true, first), Some(first));
    assert_eq!(inbox.unsettled(WAITER, "b", true, first), None);
    inbox.held(WAITER, batch);
    let batch = inbox.take(WAITER);
    assert_eq!(
        inbox.unsettled(WAITER, "a", true, first + SECOND),
        Some(first)
    );

    // A wait that became certain, or ended, and is unsettled again is timed anew.
    assert_eq!(inbox.unsettled(WAITER, "a", false, first + SECOND), None);
    let again = first + 2 * SECOND;
    assert_eq!(inbox.unsettled(WAITER, "a", true, again), Some(again));
    inbox.held(WAITER, batch);

    // So is a newer end of the target.
    inbox.offer(WAITER, finished("a", 5), again + SECOND);
    inbox.take(WAITER);
    let newer = again + 2 * SECOND;
    assert_eq!(inbox.unsettled(WAITER, "a", true, newer), Some(newer));
}

#[test]
fn a_waiter_is_about_to_be_woken_only_while_a_notice_waits_for_it() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    assert_eq!(inbox.pending_target(WAITER), None);
    inbox.offer(WAITER, finished("a", 1), start);
    assert_eq!(inbox.pending_target(WAITER), Some("a"));
    assert_eq!(inbox.pending_target("other"), None);

    let batch = inbox.take(WAITER);
    assert_eq!(inbox.pending_target(WAITER), None, "it is being delivered");
    inbox.delivered(WAITER, &batch, start);

    assert_eq!(inbox.pending_target(WAITER), None);
}

#[test]
fn a_notice_is_told_until_it_is_delivered_or_dropped() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, notice("a", Kind::Deleted, 1), start);
    inbox.offer("second", notice("a", Kind::Deleted, 1), start);
    inbox.offer(WAITER, finished("b", 1), start);
    assert!(inbox.tells("a", Kind::Deleted));
    assert!(!inbox.tells("b", Kind::Deleted), "another kind");
    assert!(!inbox.tells("c", Kind::Deleted));

    let batch = inbox.take(WAITER);
    assert!(inbox.tells("a", Kind::Deleted), "taken, not delivered yet");
    inbox.delivered(WAITER, &batch, start);
    assert!(inbox.tells("a", Kind::Deleted), "the second waiter waits");
    inbox.forget("second");

    assert!(!inbox.tells("a", Kind::Deleted));
}
