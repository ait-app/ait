use std::collections::BTreeMap;

use super::migrate;

#[test]
fn migrate_rewrites_every_legacy_key() {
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
    assert!(migrate(&mut labels));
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
fn migrate_keeps_the_new_value_when_both_exist() {
    let mut labels = BTreeMap::from([
        ("paseo.parent-agent-id".to_owned(), "old".to_owned()),
        ("ait.agent.parent-id".to_owned(), "new".to_owned()),
    ]);
    assert!(migrate(&mut labels));
    assert_eq!(labels.len(), 1);
    assert_eq!(labels["ait.agent.parent-id"], "new");
}

#[test]
fn migrate_reports_no_change_for_current_labels() {
    let mut labels = BTreeMap::from([("ait.agent.parent-id".to_owned(), "p".to_owned())]);
    assert!(!migrate(&mut labels));
}
