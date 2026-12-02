use serde_json::{Value, json};

use super::{capture, resolve};
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::acp_permissions;

/// `elicitation/create` with the field names and key order of AGY 1.5.22.
fn form(properties: &Value) -> Value {
    json!({"jsonrpc":"2.0","id":41,"method":"elicitation/create","params":{
        "sessionId":"session","toolCallId":"ask","mode":"form",
        "message":"The agent has 3 questions.",
        "requestedSchema":{"type":"object","properties":properties}}})
}

fn options(listed: &[(&str, &str)]) -> Vec<Value> {
    listed
        .iter()
        .map(|(id, text)| json!({"const":id,"title":text}))
        .collect()
}

fn other(question: &str) -> Value {
    json!({"type":"string","title":"Other",
        "description":format!("Optional free-form answer to: {question}")})
}

/// One single choice, one multiple choice and one question without choices.
fn asked() -> Value {
    form(&json!({
        "q1":{"type":"string","title":"Which database?",
            "oneOf":options(&[("opt-pg", "Postgres"), ("opt-lite", "SQLite")])},
        "q1_other":other("Which database?"),
        "q2":{"type":"array","title":"Which tools?",
            "items":{"anyOf":options(&[("opt-rust", "Rust"), ("opt-nix", "Nix")])}},
        "q2_other":other("Which tools?"),
        "q3_other":{"type":"string","title":"What should it be called?"},
    }))
}

fn allow(answers: &Value) -> Value {
    json!({"behavior":"allow","updatedInput":{"answers":answers}})
}

#[test]
fn native_questions_fold_into_one_host_question_each() {
    let pending = capture(&asked()).unwrap();

    assert_eq!(pending.request["kind"], "question");
    assert_eq!(pending.request["provider"], "antigravity");
    assert_eq!(pending.request["title"], "The agent has 3 questions.");
    assert_eq!(pending.request["metadata"]["toolCallId"], "ask");
    assert_eq!(pending.rpc_id, 41);
    assert_eq!(
        pending.request["input"]["questions"],
        json!([
            {"id":"q1","header":"Q1","question":"Which database?",
                "options":[{"label":"Postgres"},{"label":"SQLite"}],"multiSelect":false,
                "allowOther":true,"allowEmpty":false,"otherKey":"q1_other"},
            {"id":"q2","header":"Q2","question":"Which tools?",
                "options":[{"label":"Rust"},{"label":"Nix"}],"multiSelect":true,
                "allowOther":true,"allowEmpty":false,"answerFormat":"array",
                "otherKey":"q2_other"},
            {"id":"q3_other","header":"Q3","question":"What should it be called?",
                "options":[],"multiSelect":false,"allowOther":true,"allowEmpty":false},
        ])
    );
}

#[test]
fn questions_keep_their_native_order_past_nine() {
    let properties = (1..=11)
        .map(|number| {
            (
                format!("q{number}_other"),
                json!({"type":"string","title":format!("Question {number}?")}),
            )
        })
        .collect::<serde_json::Map<_, _>>();

    let pending = capture(&form(&Value::Object(properties))).unwrap();

    let questions = pending.request["input"]["questions"].as_array().unwrap();
    assert_eq!(
        questions
            .iter()
            .map(|question| question["question"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>(),
        (1..=11)
            .map(|number| format!("Question {number}?"))
            .collect::<Vec<_>>()
    );
    assert_eq!(questions[10]["header"], "Q11");
}

#[test]
fn answers_return_option_identities_and_free_text_under_native_keys() {
    let pending = capture(&asked()).unwrap();

    let reply = resolve(
        &pending,
        &allow(&json!({"Q1":"SQLite","Q2":["Rust","Bazel","Nix"],"Q3":"ait"})),
    )
    .unwrap();

    assert_eq!(
        reply,
        json!({"jsonrpc":"2.0","id":41,"result":{"action":"accept","content":{
            "q1":"opt-lite","q2":["opt-rust","opt-nix"],"q2_other":"Bazel","q3_other":"ait"}}})
    );
}

#[test]
fn free_text_answers_a_choice_question_through_its_other_field() {
    let pending = capture(&asked()).unwrap();

    let reply = resolve(
        &pending,
        &allow(&json!({"Q1":"Redis","Q2":["Bazel"],"Q3":"ait"})),
    )
    .unwrap();

    assert_eq!(
        reply["result"]["content"],
        json!({"q1_other":"Redis","q2_other":"Bazel","q3_other":"ait"})
    );
}

#[test]
fn a_dismissed_form_is_declined_without_content() {
    let pending = capture(&asked()).unwrap();

    let reply = resolve(&pending, &json!({"behavior":"deny"})).unwrap();

    assert_eq!(reply["result"], json!({"action":"decline"}));
}

#[test]
fn answers_that_fit_no_native_question_are_rejected() {
    let pending = capture(&asked()).unwrap();

    for answers in [
        json!({"Q4":"ait"}),
        json!({"Q1":["SQLite"]}),
        json!({"Q2":"Rust","Q1":7}),
    ] {
        assert_eq!(
            resolve(&pending, &allow(&answers)),
            Err(AgentSessionError::Rejected),
            "{answers}"
        );
    }
    let choice_only = capture(&form(&json!({
        "q1":{"type":"string","title":"Which?","oneOf":options(&[("a", "A")])}})))
    .unwrap();
    assert_eq!(
        choice_only.request["input"]["questions"][0]["allowOther"],
        false
    );
    assert_eq!(
        resolve(&choice_only, &allow(&json!({"Q1":"B"}))),
        Err(AgentSessionError::Rejected)
    );
    assert_eq!(
        resolve(&choice_only, &allow(&json!({"Q1":"A"}))).unwrap()["result"]["content"],
        json!({"q1":"a"})
    );
}

#[test]
fn other_forms_keep_the_shared_projection_and_coercion() {
    for properties in [
        json!({"ok":{"type":"boolean","title":"Proceed?"}}),
        json!({"q1":{"type":"boolean","title":"Proceed?"}}),
        json!({"q1_other":{"type":"string","enum":["a"]}}),
        json!({"q2_other":{"type":"string","title":"Skipped the first?"}}),
        json!({"q1_other":{"type":"string"},"note":{"type":"string"}}),
    ] {
        let message = form(&properties);
        let shared = acp_permissions::form(&message, "antigravity").unwrap();

        let pending = capture(&message).unwrap();

        assert_eq!(
            pending.request["input"]["questions"], shared.request["input"]["questions"],
            "{properties}"
        );
    }
    let pending = capture(&form(&json!({"q1":{"type":"boolean","title":"Proceed?"}}))).unwrap();
    assert_eq!(
        resolve(&pending, &allow(&json!({"q1":"true"}))).unwrap()["result"]["content"],
        json!({"q1":true})
    );
}

#[test]
fn forms_the_question_ui_cannot_show_are_rejected_and_tool_permissions_pass_through() {
    let mut url = asked();
    url["params"]["mode"] = json!("url");
    assert_eq!(capture(&url).unwrap_err(), AgentSessionError::Rejected);
    let mut nested = asked();
    nested["params"]["requestedSchema"]["properties"]["q1"] = json!({"type":"object"});
    assert_eq!(capture(&nested).unwrap_err(), AgentSessionError::Rejected);
    let mut anonymous = asked();
    anonymous.as_object_mut().unwrap().remove("id");
    assert_eq!(capture(&anonymous).unwrap_err(), AgentSessionError::Failed);

    let permission = acp_permissions::capture(
        &json!({"id":"permission","params":{"toolCall":{"toolCallId":"file","title":"Write"},
            "options":[{"optionId":"yes","name":"Allow once","kind":"allow_once"}]}}),
        "antigravity",
    )
    .unwrap();
    assert_eq!(
        resolve(&permission, &json!({"behavior":"allow"})).unwrap()["result"],
        json!({"outcome":{"outcome":"selected","optionId":"yes"}})
    );
}
