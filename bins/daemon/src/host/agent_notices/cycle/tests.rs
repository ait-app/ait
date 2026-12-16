use serde_json::{Value, json};

use super::*;

const T1: &str = "2026-12-04T08:00:01.000Z";
const T2: &str = "2026-12-04T08:00:02.000Z";
const T3: &str = "2026-12-04T08:00:03.000Z";

/// An idle Agent `id` that `waiters` wait on and whose last turn finished at `ended`.
fn agent(id: &str, waiters: &[&str], ended: &str) -> Arc<PersistedAgentRuntimeRecord> {
    with(id, waiters, ended, &json!({}))
}

fn with(
    id: &str,
    waiters: &[&str],
    ended: &str,
    fields: &Value,
) -> Arc<PersistedAgentRuntimeRecord> {
    let mut record = json!({"id":id,"provider":"codex","cwd":"/tmp","createdAt":T1,
        "updatedAt":ended,"lastActivityAt":ended,"lastStatus":"idle","requiresAttention":true,
        "attentionReason":"finished","attentionTimestamp":ended,
        "labels":{labels::WAITERS: serde_json::to_string(waiters).unwrap()}});
    for (key, value) in fields.as_object().unwrap() {
        record[key] = value.clone();
    }
    Arc::new(serde_json::from_value(record).unwrap())
}

#[test]
fn a_one_way_wait_is_never_held() {
    let records = [agent("a", &[], T1), agent("b", &["a"], T2)];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("b", T2, "a"), None);
}

#[test]
fn a_chain_is_no_cycle() {
    // a waits on b, b waits on c: no cycle holds b's end, the delivery decides whether b
    // still waits.
    let records = [
        agent("a", &[], T1),
        agent("b", &["a"], T2),
        agent("c", &["b"], T3),
    ];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("b", T2, "a"), None);
    assert_eq!(waits.held_by("c", T3, "b"), None);
}

#[test]
fn waits_that_share_a_target_without_a_cycle_are_never_held() {
    // a waits on b and on c, b waits on c.
    let records = [
        agent("a", &[], T1),
        agent("b", &["a"], T2),
        agent("c", &["a", "b"], T3),
    ];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("b", T2, "a"), None);
    assert_eq!(waits.held_by("c", T3, "a"), None);
    assert_eq!(waits.held_by("c", T3, "b"), None);
}

#[test]
fn around_a_mutual_wait_only_the_later_end_is_told() {
    let records = [agent("a", &["b"], T1), agent("b", &["a"], T2)];
    let waits = Waits::of(&records);

    // b ended last: a is told. a ended while it waited on b: b is not told yet.
    assert_eq!(waits.held_by("b", T2, "a"), None);
    assert_eq!(waits.held_by("a", T1, "b"), Some("b"));
}

#[test]
fn around_a_triangle_only_the_latest_end_is_told() {
    // a waits on b, b waits on c, c waits on a.
    let records = [
        agent("a", &["c"], T1),
        agent("b", &["a"], T2),
        agent("c", &["b"], T3),
    ];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("c", T3, "b"), None);
    assert_eq!(waits.held_by("b", T2, "a"), Some("c"));
    assert_eq!(waits.held_by("a", T1, "c"), Some("b"));
}

#[test]
fn a_member_still_in_a_turn_ends_later_than_everyone() {
    // b ended last so far, but a is running: its end will be the news.
    let records = [
        with("a", &["b"], T1, &json!({"lastStatus":"running"})),
        agent("b", &["a"], T2),
        agent("c", &["b"], T3),
    ];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("c", T3, "b"), None, "c is on no cycle");
    assert_eq!(waits.held_by("b", T2, "a"), Some("a"));
}

#[test]
fn equal_end_times_are_ordered_by_id() {
    let records = [agent("a", &["b"], T1), agent("b", &["a"], T1)];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("b", T1, "a"), None);
    assert_eq!(waits.held_by("a", T1, "b"), Some("b"));
}

#[test]
fn archived_and_unknown_agents_close_no_cycle() {
    let records = [
        with("a", &["b"], T1, &json!({"archivedAt":T3})),
        agent("b", &["a", "gone"], T2),
    ];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("a", T1, "b"), None);
    assert_eq!(waits.held_by("b", T2, "a"), None);
    assert_eq!(waits.held_by("b", T2, "gone"), None);
}

#[test]
fn an_approval_is_not_the_end_of_a_turn() {
    // a's attention is an approval of T3, but its last turn ended at T1.
    let fields = json!({"attentionReason":"permission","attentionTimestamp":T3});
    let records = [with("a", &["b"], T1, &fields), agent("b", &["a"], T2)];
    let waits = Waits::of(&records);

    assert_eq!(waits.held_by("b", T2, "a"), None);
}

#[test]
fn an_agent_waits_on_the_unarchived_agents_it_is_registered_on_and_beyond() {
    // a waits on b and on d, b waits on c; d is archived and "gone" names no Agent.
    let records = [
        agent("a", &[], T1),
        agent("b", &["a", "gone"], T2),
        with("c", &["b"], T3, &json!({"lastStatus":"running"})),
        with("d", &["a"], T1, &json!({"archivedAt":T3})),
    ];
    let waits = Waits::of(&records);
    let awaited = |agent| -> Vec<&str> { waits.awaited_by(agent).map(|(id, _)| id).collect() };

    assert_eq!(awaited("a"), ["b"]);
    assert_eq!(awaited("b"), ["c"]);
    assert!(awaited("c").is_empty());
    assert!(awaited("gone").is_empty());
    assert!(waits.waits_on("a", "b"));
    assert!(waits.waits_on("a", "c"), "through b");
    assert!(!waits.waits_on("a", "d"));
    assert!(!waits.waits_on("b", "a"));
    assert!(!waits.waits_on("a", "a"), "only around a cycle");
}
