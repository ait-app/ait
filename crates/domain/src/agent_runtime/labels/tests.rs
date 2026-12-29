use std::collections::BTreeMap;

use super::{
    MAX_WAITERS, add_waiter, normalize_rpc_input, remove_waiter, waiters, with_legacy_mirror,
};

#[test]
fn rpc_input_rewrites_every_legacy_key() {
    let mut labels = BTreeMap::from([
        ("paseo.parent-agent-id".to_owned(), "p".to_owned()),
        ("paseo.schedule-id".to_owned(), "s".to_owned()),
        ("paseo.schedule-run".to_owned(), "r".to_owned()),
        (
            "paseo.schedule-run-ended".to_owned(),
            "2026-12-04T00:00:00.000Z".to_owned(),
        ),
        ("paseo.open-agent-tab.c1".to_owned(), "true".to_owned()),
    ]);
    normalize_rpc_input(&mut labels);
    assert_eq!(labels["ait.agent.parent-id"], "p");
    assert_eq!(labels["ait.schedule-id"], "s");
    assert_eq!(labels["ait.schedule-run"], "r");
    assert_eq!(labels["ait.schedule-run-ended"], "2026-12-04T00:00:00.000Z");
    assert_eq!(labels["paseo.open-agent-tab.c1"], "true");
    assert!(
        !labels
            .keys()
            .any(|key| key.starts_with("paseo.parent") || key.starts_with("paseo.schedule"))
    );
}

#[test]
fn rpc_input_keeps_the_new_value_when_both_exist() {
    let mut labels = BTreeMap::from([
        ("paseo.parent-agent-id".to_owned(), "old".to_owned()),
        ("ait.agent.parent-id".to_owned(), "new".to_owned()),
    ]);
    normalize_rpc_input(&mut labels);
    assert_eq!(labels.len(), 1);
    assert_eq!(labels["ait.agent.parent-id"], "new");
}

#[test]
fn rpc_input_keeps_current_labels() {
    let mut labels = BTreeMap::from([("ait.agent.parent-id".to_owned(), "p".to_owned())]);
    let original = labels.clone();
    normalize_rpc_input(&mut labels);
    assert_eq!(labels, original);
}

#[test]
fn legacy_mirror_repeats_only_the_parent_label() {
    let labels = BTreeMap::from([
        ("ait.agent.parent-id".to_owned(), "p".to_owned()),
        ("ait.schedule-id".to_owned(), "s".to_owned()),
    ]);
    let mirrored = with_legacy_mirror(&labels);
    assert_eq!(mirrored["paseo.parent-agent-id"], "p");
    assert_eq!(mirrored.len(), labels.len() + 1);
    let orphan = BTreeMap::from([("team".to_owned(), "web".to_owned())]);
    assert_eq!(with_legacy_mirror(&orphan), orphan);
}

#[test]
fn waiters_are_deduplicated_capped_and_removed_when_empty() {
    let mut labels = BTreeMap::new();
    assert!(add_waiter(&mut labels, "a"));
    assert!(add_waiter(&mut labels, "a"));
    assert_eq!(labels["ait.agent.waiters"], r#"["a"]"#);
    for index in 1..MAX_WAITERS {
        assert!(add_waiter(&mut labels, &format!("w{index}")));
    }
    let full = labels.clone();
    assert!(!add_waiter(&mut labels, "overflow"));
    assert_eq!(labels, full);
    assert_eq!(waiters(&labels).len(), MAX_WAITERS);
    assert!(remove_waiter(&mut labels, "a"));
    assert!(!remove_waiter(&mut labels, "a"));
    for index in 1..MAX_WAITERS {
        remove_waiter(&mut labels, &format!("w{index}"));
    }
    assert!(!labels.contains_key("ait.agent.waiters"));
}

#[test]
fn malformed_waiters_read_as_empty_and_are_replaced() {
    let mut labels = BTreeMap::from([("ait.agent.waiters".to_owned(), "not json".to_owned())]);
    assert!(waiters(&labels).is_empty());
    assert!(!remove_waiter(&mut labels, "a"));
    assert_eq!(labels["ait.agent.waiters"], "not json");
    assert!(add_waiter(&mut labels, "a"));
    assert_eq!(waiters(&labels), ["a"]);
}
