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

fn is_due(inbox: &Inbox, now: Instant) -> bool {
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

    assert!(!is_due(&inbox, start + 3 * SECOND));
    assert!(is_due(&inbox, start + 4 * SECOND));
    assert_eq!(targets(&inbox.take(WAITER)), ["a", "b"]);
    assert!(!is_due(&inbox, start + 4 * SECOND));
}

#[test]
fn the_oldest_notice_forces_delivery_after_max_delay() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    for step in 0..15 {
        let now = start + 2 * step * SECOND;
        inbox.offer(WAITER, finished(&format!("t{step}"), step), now);
        assert!(!is_due(&inbox, now + SECOND));
    }

    assert!(is_due(&inbox, start + 30 * SECOND));
}

#[test]
fn a_newer_notice_replaces_the_one_for_the_same_target() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    inbox.offer(WAITER, notice("a", Kind::Error, 2), start + 28 * SECOND);

    // The replacement keeps the older arrival, so MAX_DELAY still counts from it.
    assert!(is_due(&inbox, start + 30 * SECOND));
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
    assert!(is_due(&inbox, start + 4 * SECOND));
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
    assert!(!is_due(&inbox, start + Duration::from_secs(3599)));
    assert!(is_due(&inbox, start + WINDOW));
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

    assert!(!is_due(&inbox, later));
    inbox.turn_ended(WAITER, false, true);
    assert!(!is_due(&inbox, later));
    inbox.turn_ended(WAITER, true, false);
    assert!(is_due(&inbox, later));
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
        assert!(is_due(&inbox, later));
    }

    let batch = inbox.take(WAITER);

    assert!(inbox.failed(WAITER, batch));
    assert!(!is_due(&inbox, later));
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

    assert!(is_due(&inbox, start + 30 * SECOND));
    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Archived, 2)]);
}

#[test]
fn a_permission_notice_is_delivered_once_per_attention() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    deliver_one(&mut inbox, notice("a", Kind::Permission, 1), start);

    inbox.offer(WAITER, notice("a", Kind::Permission, 1), start);
    assert!(!is_due(&inbox, later));

    inbox.offer(WAITER, notice("a", Kind::Permission, 2), start);
    assert!(is_due(&inbox, later));
}

#[test]
fn an_observed_permission_is_not_delivered() {
    let start = Instant::now();
    let later = start + 60 * SECOND;
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, notice("pending", Kind::Permission, 1), start);
    inbox.observed(WAITER, "pending", false);
    inbox.offer(WAITER, notice("pending", Kind::Permission, 1), start);
    inbox.observed(WAITER, "unseen", false);
    inbox.offer(WAITER, notice("unseen", Kind::Permission, 2), start);

    assert!(!is_due(&inbox, later));
    inbox.offer(WAITER, notice("unseen", Kind::Permission, 3), start);
    assert_eq!(inbox.take(WAITER), [notice("unseen", Kind::Permission, 3)]);
}

#[test]
fn reading_a_delivered_permission_does_not_hide_the_next_one() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    deliver_one(&mut inbox, notice("a", Kind::Permission, 1), start);

    inbox.observed(WAITER, "a", false);
    inbox.offer(WAITER, notice("a", Kind::Permission, 2), start);

    assert_eq!(inbox.take(WAITER), [notice("a", Kind::Permission, 2)]);
}

#[test]
fn a_permission_observed_while_in_flight_is_not_retried() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, notice("a", Kind::Permission, 1), start);
    let batch = inbox.take(WAITER);
    inbox.observed(WAITER, "a", false);
    inbox.failed(WAITER, batch);

    assert!(inbox.take(WAITER).is_empty());
}

#[test]
fn an_observed_terminal_state_drops_the_pending_notice() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);
    inbox.offer(WAITER, notice("b", Kind::Stopped, 2), start);

    inbox.observed(WAITER, "a", true);

    assert_eq!(targets(&inbox.take(WAITER)), ["b"]);
}

#[test]
fn a_terminal_state_ends_the_observed_permission_mark() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.observed(WAITER, "a", false);
    inbox.observed(WAITER, "a", true);
    inbox.observed(WAITER, "b", false);
    inbox.offer(WAITER, finished("b", 1), start);
    inbox.offer(WAITER, notice("a", Kind::Permission, 2), start);
    assert_eq!(targets(&inbox.take(WAITER)), ["b", "a"]);

    inbox.offer(WAITER, notice("b", Kind::Permission, 3), start);
    assert_eq!(targets(&inbox.take(WAITER)), ["b"]);
}

#[test]
fn a_forgotten_waiter_has_nothing_pending() {
    let start = Instant::now();
    let mut inbox = Inbox::default();
    inbox.offer(WAITER, finished("a", 1), start);

    inbox.forget(WAITER);

    assert!(!is_due(&inbox, start + 60 * SECOND));
    assert!(inbox.take(WAITER).is_empty());
}
