use super::*;

#[test]
fn messages_follow_the_last_directive_until_its_tool_result_arrives() {
    let mut body = json!({"messages":[
        {"role":"user","content":"SAY earlier"},
        {"role":"assistant","content":[{"type":"text","text":"SAY ignored"}]},
        {"role":"user","content":[{"type":"text","text":"reminder\nCALL Bash {\"command\":\"ls -a\"}"}]},
    ]});
    let call = Answer::Call {
        tool: "Bash",
        arguments: r#"{"command":"ls -a"}"#,
    };
    assert_eq!(answer(message_entries(&body), true), call);
    // A title or summary request repeats the prompt but offers no tools.
    assert_eq!(
        answer(message_entries(&body), false),
        Answer::Say("earlier")
    );

    body["messages"].as_array_mut().unwrap().push(
        json!({"role":"user","content":[{"type":"tool_result","tool_use_id":"t","content":"."}]}),
    );
    assert_eq!(
        answer(message_entries(&body), true),
        Answer::Say(TOOL_FINISHED)
    );
}

#[test]
fn responses_follow_the_last_directive_until_its_tool_result_arrives() {
    let mut body = json!({"input":[
        {"type":"message","role":"developer","content":[{"type":"input_text","text":"SAY ignored"}]},
        {"type":"message","role":"user","content":[{"type":"input_text","text":"CALL run {}"}]},
    ]});
    assert_eq!(
        answer(response_entries(&body), true),
        Answer::Call {
            tool: "run",
            arguments: "{}"
        }
    );
    let input = body["input"].as_array_mut().unwrap();
    input.push(json!({"type":"function_call_output","call_id":"c","output":"done"}));
    assert_eq!(
        answer(response_entries(&body), true),
        Answer::Say(TOOL_FINISHED)
    );
    let input = body["input"].as_array_mut().unwrap();
    input.push(json!({"type":"message","role":"user",
        "content":[{"type":"input_text","text":"SAY next"}]}));
    assert_eq!(answer(response_entries(&body), true), Answer::Say("next"));
}
