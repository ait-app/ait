use std::sync::Mutex;

use serde_json::{Value, json};

use super::*;
use crate::service::agent_manager::tests::stored_record;
use crate::service::agent_mcp::tests::Policy;

#[test]
fn a_turn_is_background_when_a_schedule_started_it_or_something_else_started_its_agent() {
    assert!(!background(TurnOrigin::Direct, &stored_record()));
    assert!(background(TurnOrigin::Schedule, &stored_record()));
    for label in BACKGROUND_LABELS {
        let mut record = stored_record();
        record.labels.insert(label.to_owned(), "origin".to_owned());
        assert!(background(TurnOrigin::Direct, &record), "{label}");
    }
    let mut record = stored_record();
    record
        .labels
        .insert("paseo.schedule-id".to_owned(), "schedule-1".to_owned());
    assert!(!background(TurnOrigin::Direct, &record));
}

#[test]
fn only_a_complete_schedule_envelope_starts_a_scheduled_turn() {
    let occurrence = input_envelope::schedule("schedule-1", "run-1", Some("Nightly"), "check");
    assert_eq!(TurnOrigin::of(&occurrence), TurnOrigin::Schedule);
    assert_eq!(TurnOrigin::of("check"), TurnOrigin::Direct);
    assert_eq!(
        TurnOrigin::of(&format!("please read {occurrence}")),
        TurnOrigin::Direct
    );
    let wake = input_envelope::bot_wake("Agent finished");
    assert_eq!(TurnOrigin::of(&wake), TurnOrigin::Direct);
}

#[test]
fn notifications_stay_on_unless_the_configuration_turns_them_off() {
    let config = |value: Value| Policy(Mutex::new(value));
    assert!(!disabled(None));
    // A null policy is an unreadable configuration.
    assert!(!disabled(Some(&config(Value::Null))));
    assert!(!disabled(Some(&config(json!({})))));
    assert!(!disabled(Some(&config(json!({SETTING: true})))));
    assert!(disabled(Some(&config(json!({SETTING: false})))));
}
