use serde_json::{Value, json};

use super::*;

fn completed(event: &str, status: &str, entries: &Value, message: &Value) -> Value {
    json!({"threadId":"thread","turnId":"turn","run":{
        "id":"user-prompt-submit:0:/hooks.json","eventName":event,"status":status,
        "statusMessage":message,"entries":entries}})
}

#[test]
fn a_prompt_hook_that_blocks_or_stops_reports_its_own_reason() {
    let blocked = completed(
        "userPromptSubmit",
        "blocked",
        &json!([{"kind":"feedback","text":" refused by policy \n"},{"kind":"warning","text":""}]),
        &Value::Null,
    );
    let stopped = completed(
        "userPromptSubmit",
        "stopped",
        &json!([{"kind":"stop","text":"halted"}]),
        &json!("checking policy"),
    );

    assert_eq!(
        refusal(&blocked).as_deref(),
        Some(
            "A Codex UserPromptSubmit hook blocked this prompt before it reached the model: \
             refused by policy"
        )
    );
    assert_eq!(
        refusal(&stopped).as_deref(),
        Some(
            "A Codex UserPromptSubmit hook stopped this prompt before it reached the model: \
             halted\nchecking policy"
        )
    );
}

#[test]
fn a_refusal_without_text_or_with_unsafe_text_stays_displayable() {
    let silent = completed("userPromptSubmit", "blocked", &json!([]), &Value::Null);
    let noisy = completed(
        "userPromptSubmit",
        "blocked",
        &json!([{"kind":"feedback","text":format!(
            "a\u{1b}b see https://example.test/private/path {}", "é".repeat(4000))}]),
        &Value::Null,
    );

    assert_eq!(
        refusal(&silent).as_deref(),
        Some("A Codex UserPromptSubmit hook blocked this prompt before it reached the model.")
    );
    let message = refusal(&noisy).unwrap();
    assert!(message.contains(": ab see https://example.test "));
    assert!(message.ends_with(" [truncated]"));
    assert!(message.len() <= 4096);
    assert!(!message.chars().any(char::is_control));
}

#[test]
fn other_hook_outcomes_are_not_refusals() {
    for (event, status) in [
        ("userPromptSubmit", "completed"),
        ("userPromptSubmit", "failed"),
        ("userPromptSubmit", "running"),
        ("preToolUse", "blocked"),
        ("stop", "blocked"),
        ("preCompact", "stopped"),
    ] {
        let params = completed(
            event,
            status,
            &json!([{"kind":"context","text":"note"}]),
            &Value::Null,
        );
        assert_eq!(refusal(&params), None, "{event} {status}");
    }
    assert_eq!(refusal(&json!({"threadId":"thread"})), None);
}
