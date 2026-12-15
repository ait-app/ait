use std::collections::BTreeMap;
use std::sync::Mutex;

use serde_json::{Value, json};

use super::*;
use crate::service::agent_mcp::tests::Policy;

fn subject(internal: bool, labels: &BTreeMap<String, String>) -> McpSubject<'_> {
    McpSubject {
        agent_id: "agent-1",
        internal,
        owner: None,
        labels,
    }
}

/// The instructions a visible Agent's session is launched with on a Host configured as `value`.
fn configured(value: Value) -> Option<HostInstructions> {
    launched(
        Some(&Policy(Mutex::new(value))),
        &subject(false, &BTreeMap::new()),
        true,
    )
}

fn config(system_prompt: Option<&str>) -> StoredAgentConfig {
    StoredAgentConfig {
        system_prompt: system_prompt.map(str::to_owned),
        ..StoredAgentConfig::default()
    }
}

#[test]
fn a_session_takes_the_trimmed_text_the_host_holds() {
    assert_eq!(
        configured(json!({SETTING: "  be brief\n"})),
        Some(HostInstructions("be brief".to_owned()))
    );
    for absent in [
        json!({}),
        json!({SETTING: ""}),
        json!({SETTING: " \n\t"}),
        json!({SETTING: false}),
        // A null policy is an unreadable configuration.
        Value::Null,
    ] {
        assert_eq!(configured(absent.clone()), None, "{absent}");
    }
    assert_eq!(
        launched(None, &subject(false, &BTreeMap::new()), true),
        None
    );
}

#[test]
fn text_no_adapter_accepts_is_left_out() {
    assert!(configured(json!({SETTING: "x".repeat(MAX_BYTES)})).is_some());
    assert_eq!(
        configured(json!({SETTING: "x".repeat(MAX_BYTES + 1)})),
        None
    );
    assert_eq!(configured(json!({SETTING: "be\0brief"})), None);
}

#[test]
fn only_a_visible_agent_on_an_adapter_with_a_system_prompt_takes_the_text() {
    let policy = Policy(Mutex::new(json!({SETTING: "be brief"})));
    let own = BTreeMap::new();
    let guest = BTreeMap::from([(
        crate::service::agent_mcp::GUEST_SHARE_LABEL.to_owned(),
        "share-1".to_owned(),
    )]);
    assert!(launched(Some(&policy), &subject(false, &own), true).is_some());
    // The Host's rules bind an Agent that a guest of a shared Workspace started as well.
    assert!(launched(Some(&policy), &subject(false, &guest), true).is_some());
    assert_eq!(launched(Some(&policy), &subject(false, &own), false), None);
    assert_eq!(launched(Some(&policy), &subject(true, &own), true), None);
}

#[test]
fn the_text_follows_the_agents_own_prompt_and_stands_alone_without_one() {
    let host = HostInstructions("be brief".to_owned());
    for (own, expected) in [
        (None, "be brief"),
        (Some(""), "be brief"),
        (Some(" \n"), "be brief"),
        (Some("review only"), "review only\n\nbe brief"),
    ] {
        let mut effective = config(own);
        assert!(host.apply(&mut effective), "{own:?}");
        assert_eq!(
            effective.system_prompt.as_deref(),
            Some(expected),
            "{own:?}"
        );
    }
}

#[test]
fn every_effective_configuration_of_one_durable_configuration_is_the_same() {
    let host = HostInstructions("be brief".to_owned());
    let durable = config(Some("review only"));
    let effective = |durable: &StoredAgentConfig| {
        let mut effective = durable.clone();
        host.apply(&mut effective);
        effective
    };
    assert_eq!(effective(&durable), effective(&durable));
    assert_eq!(durable, config(Some("review only")));
}

#[test]
fn the_agents_own_prompt_is_kept_whole_when_both_do_not_fit() {
    let host = HostInstructions("be brief".to_owned());
    let room = MAX_BYTES - SEPARATOR.len() - "be brief".len();
    let mut fits = config(Some(&"x".repeat(room)));
    assert!(host.apply(&mut fits));
    assert_eq!(fits.system_prompt.as_ref().unwrap().len(), MAX_BYTES);

    let own = "x".repeat(room + 1);
    let mut full = config(Some(&own));
    assert!(!host.apply(&mut full));
    assert_eq!(full, config(Some(&own)));
}
