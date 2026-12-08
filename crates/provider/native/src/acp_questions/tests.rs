use serde_json::{Value, json};

use super::{answer, choices};
use crate::acp_permissions::{self, Pending};
use provider_core::ports::agent_session::AgentSessionError;

/// A form of one single choice, one multiple choice and one text, folded by a test adapter.
fn folded() -> Pending {
    let message = json!({"jsonrpc":"2.0","id":7,"method":"elicitation/create","params":{
        "mode":"form","sessionId":"session","message":"Setup","requestedSchema":{
            "type":"object","properties":{
                "store":{"type":"string","title":"Store?","oneOf":[
                    {"const":"pg","title":"Postgres"},{"const":"lite","title":"SQLite"}]},
                "store_text":{"type":"string","title":"Other"},
                "tools":{"type":"array","title":"Tools?","items":{"anyOf":[
                    {"const":"rust","title":"Rust"},{"const":"nix","title":"Nix"}]}},
                "tools_text":{"type":"string","title":"Other"},
                "name":{"type":"string","title":"Name?"}}}}});
    let mut pending = acp_permissions::form(&message, "test").unwrap();
    pending.request["input"]["questions"] = json!([
        {"id":"store","header":"Store","otherKey":"store_text"},
        {"id":"tools","header":"Tools","otherKey":"tools_text"},
        {"id":"name","header":"Name"}]);
    pending
}

fn allow(answers: &Value) -> Value {
    json!({"behavior":"allow","updatedInput":{"answers":answers}})
}

#[test]
fn choices_are_the_items_of_a_multiple_choice() {
    let pending = folded();
    let properties = &pending.schema.as_ref().unwrap()["properties"];

    assert_eq!(choices(&properties["store"])["enum"], json!(["pg", "lite"]));
    assert_eq!(
        choices(&properties["tools"])["enum"],
        json!(["rust", "nix"])
    );
    assert_eq!(choices(&properties["name"]).get("enum"), None);
}

#[test]
fn answers_return_listed_values_and_free_text_under_native_keys() {
    let pending = folded();

    let native = answer(
        &pending,
        &allow(&json!({"Store":"SQLite","tools":["Rust","Bazel","Nix","Buck"],"Name":"ait"})),
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        native,
        json!({"behavior":"allow","updatedInput":{"content":{
            "store":"lite","tools":["rust","nix"],"tools_text":"Bazel, Buck","name":"ait"}}})
    );
    assert_eq!(
        acp_permissions::resolve(&pending, &native).unwrap()["result"]["action"],
        "accept"
    );
}

#[test]
fn free_text_replaces_a_single_choice_and_blank_answers_are_left_out() {
    let pending = folded();

    let native = answer(
        &pending,
        &allow(&json!({"Store":"Redis","Tools":[" "],"Name":""})),
    )
    .unwrap()
    .unwrap();

    assert_eq!(
        native["updatedInput"]["content"],
        json!({"store_text":"Redis"})
    );
}

#[test]
fn answers_that_need_no_conversion_pass_through() {
    let pending = folded();
    let permission = acp_permissions::capture(
        &json!({"id":1,"params":{"toolCall":{"toolCallId":"call","title":"Write"},
            "options":[{"optionId":"yes","name":"Allow","kind":"allow_once"}]}}),
        "test",
    )
    .unwrap();

    assert_eq!(answer(&pending, &json!({"behavior":"deny"})), Ok(None));
    assert_eq!(
        answer(
            &pending,
            &json!({"behavior":"deny","updatedInput":{"answers":{"Store":"SQLite"}}})
        ),
        Ok(None)
    );
    assert_eq!(
        answer(
            &pending,
            &json!({"behavior":"allow","updatedInput":{
                "answers":{"Store":"SQLite"},"content":{"store":"lite"}}})
        ),
        Ok(None)
    );
    assert_eq!(
        answer(&permission, &allow(&json!({"Store":"SQLite"}))),
        Ok(None)
    );
}

#[test]
fn answers_that_fit_no_question_are_rejected() {
    let mut pending = folded();

    for answers in [
        json!({"Unknown":"SQLite"}),
        json!({"Store":["SQLite"]}),
        json!({"Store":7}),
        json!({"Tools":["Rust",7]}),
        json!({"Name":["ait"]}),
    ] {
        assert_eq!(
            answer(&pending, &allow(&answers)),
            Err(AgentSessionError::Rejected),
            "{answers}"
        );
    }
    pending.request["input"]["questions"][0]
        .as_object_mut()
        .unwrap()
        .remove("otherKey");
    assert_eq!(
        answer(&pending, &allow(&json!({"Store":"Redis"}))),
        Err(AgentSessionError::Rejected)
    );
}

#[test]
fn retained_requests_without_question_identities_fail() {
    let mut pending = folded();
    pending.request["input"]["questions"] = json!([{"header":"Store"}]);
    assert_eq!(
        answer(&pending, &allow(&json!({"Store":"SQLite"}))),
        Err(AgentSessionError::Failed)
    );

    pending.request["input"] = json!({});
    assert_eq!(
        answer(&pending, &allow(&json!({"Store":"SQLite"}))),
        Err(AgentSessionError::Failed)
    );
}
