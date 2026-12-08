use std::collections::BTreeMap;
use std::sync::Mutex;

use serde_json::{Value, json};

use super::*;
use crate::service::agent_manager::tests::stored_record;
use crate::service::agent_mcp::tests::Policy;

const CHILD: &str = "ait.agent.parent-id";

fn subject(internal: bool, labels: &BTreeMap<String, String>) -> McpSubject<'_> {
    McpSubject {
        agent_id: "agent-1",
        internal,
        owner: None,
        labels,
    }
}

#[test]
fn a_session_predicts_only_for_an_agent_a_person_started_while_the_host_shows_suggestions() {
    let config = |value: Value| Policy(Mutex::new(value));
    let own = BTreeMap::new();
    let child = BTreeMap::from([(CHILD.to_owned(), "parent-1".to_owned())]);
    assert!(launched(None, &subject(false, &own), "codex"));
    // A null policy is an unreadable configuration.
    assert!(launched(
        Some(&config(Value::Null)),
        &subject(false, &own),
        "codex"
    ));
    assert!(launched(
        Some(&config(json!({}))),
        &subject(false, &own),
        "codex"
    ));
    assert!(launched(
        Some(&config(json!({SETTING: true}))),
        &subject(false, &own),
        "codex"
    ));
    assert!(!launched(
        Some(&config(json!({SETTING: false}))),
        &subject(false, &own),
        "codex"
    ));
    assert!(!launched(
        Some(&config(
            json!({SETTING: true, "providers": {"codex": {SETTING: false}}})
        )),
        &subject(false, &own),
        "codex"
    ));
    assert!(launched(
        Some(&config(
            json!({SETTING: true, "providers": {"codex": {SETTING: false}}})
        )),
        &subject(false, &own),
        "claude"
    ));
    assert!(!launched(
        Some(&config(
            json!({SETTING: false, "providers": {"codex": {SETTING: true}}})
        )),
        &subject(false, &own),
        "codex"
    ));
    assert!(!launched(None, &subject(true, &own), "codex"));
    assert!(!launched(None, &subject(false, &child), "codex"));
}

#[test]
fn a_prediction_is_kept_only_after_a_completed_turn_a_person_started_on_their_own_agent() {
    let off = Policy(Mutex::new(json!({SETTING: false})));
    let own = stored_record();
    assert_eq!(
        after_turn(None, TurnOrigin::Direct, Some(&own)),
        Predictions::Kept
    );
    assert_eq!(Predictions::default(), Predictions::Dropped);
    assert_eq!(
        after_turn(None, TurnOrigin::Direct, None),
        Predictions::Dropped
    );
    assert_eq!(
        after_turn(None, TurnOrigin::Schedule, Some(&own)),
        Predictions::Dropped
    );
    assert_eq!(
        after_turn(Some(&off), TurnOrigin::Direct, Some(&own)),
        Predictions::Dropped
    );
    let provider_off = Policy(Mutex::new(
        json!({SETTING: true, "providers": {"codex": {SETTING: false}}}),
    ));
    assert_eq!(
        after_turn(Some(&provider_off), TurnOrigin::Direct, Some(&own)),
        Predictions::Dropped
    );
    let mut claude = stored_record();
    claude.provider = "claude".to_owned();
    assert_eq!(
        after_turn(Some(&provider_off), TurnOrigin::Direct, Some(&claude)),
        Predictions::Kept
    );
    let mut child = stored_record();
    child.labels.insert(CHILD.to_owned(), "parent-1".to_owned());
    assert_eq!(
        after_turn(None, TurnOrigin::Direct, Some(&child)),
        Predictions::Dropped
    );
    let mut internal = stored_record();
    internal.internal = true;
    assert_eq!(
        after_turn(None, TurnOrigin::Direct, Some(&internal)),
        Predictions::Dropped
    );
}

#[test]
fn only_a_bounded_printable_prediction_is_kept_and_it_is_trimmed() {
    assert_eq!(text("  run the tests\n"), Some("run the tests"));
    assert_eq!(text("first\nsecond"), Some("first\nsecond"));
    assert_eq!(text(" \n "), None);
    assert_eq!(text("bell\u{7}"), None);
    assert_eq!(
        text(&"好".repeat(MAX_CHARS)).map(str::len),
        Some(MAX_CHARS * 3)
    );
    assert_eq!(text(&"a".repeat(MAX_CHARS + 1)), None);
}

#[test]
fn the_suggestion_is_a_runtime_fact_that_only_an_agent_that_ran_can_hold() {
    let mut record = stored_record();
    keep(&mut record, "run the tests");
    assert!(record.runtime_info.is_none());
    clear(&mut record);

    record.runtime_info = Some(domain::agent_runtime::StoredAgentRuntimeInfo {
        provider: "codex".to_owned(),
        session_id: None,
        model: None,
        thinking_option_id: None,
        mode_id: None,
        extra: None,
    });
    clear(&mut record);
    keep(&mut record, "run the tests");
    let extra = |record: &PersistedAgentRuntimeRecord| {
        record
            .runtime_info
            .as_ref()
            .and_then(|info| info.extra.clone())
            .unwrap_or_default()
    };
    assert_eq!(extra(&record).get(FACT), Some(&json!("run the tests")));
    assert_eq!(kept(&record), Some("run the tests"));
    clear(&mut record);
    assert!(extra(&record).is_empty());
    assert_eq!(kept(&record), None);
}
