use pi_ai::{ToolCall, ToolResultMessage};

use super::*;

fn result(id: &str, text: &str) -> Message {
    Message::ToolResult(ToolResultMessage {
        tool_call_id: id.into(),
        tool_name: "read_file".into(),
        content: vec![ContentBlock::text(text)],
        details: Some(serde_json::json!({"internal":"duplicated data"})),
        ..ToolResultMessage::default()
    })
}

#[test]
fn shrinks_oldest_tool_output_only_on_the_wire_and_keeps_identifiers() {
    let body = "中".repeat(1500);
    let older = result("old", &format!("start{body}end"));
    let newest = result("last", "current observation");
    let context = Context {
        messages: vec![older.clone(), newest.clone()],
        ..Context::default()
    };
    let mut outgoing = Cow::Borrowed(&context);
    let used = fit_tools(&mut outgoing, 5000);
    assert!(used > 1500 && matches!(outgoing, Cow::Borrowed(_)));
    assert!(fit_tools(&mut outgoing, 500) <= 500);
    assert_eq!(context.messages[0], older);
    assert_eq!(outgoing.messages[1], newest);
    let Message::ToolResult(result) = &outgoing.messages[0] else {
        panic!("missing tool result")
    };
    assert_eq!(result.tool_call_id, "old");
    let excerpt = result.content[0].as_text().expect("text");
    assert!(excerpt.starts_with("start") && excerpt.ends_with("end"));
    assert!(excerpt.contains("Content omitted"));
}

#[test]
fn transcript_keeps_decisions_and_tool_outcomes_without_private_fields() {
    let mut assistant = AssistantMessage::default();
    assistant.content.push(ContentBlock::text("decision"));
    assistant.content.push(ContentBlock::Thinking {
        thinking: "private thought".into(),
        thinking_signature: None,
        redacted: false,
    });
    assistant.content.push(ContentBlock::ToolCall(ToolCall {
        name: "read_file".into(),
        arguments: serde_json::Map::from_iter([("path".into(), "src/lib.rs".into())]),
        ..ToolCall::default()
    }));
    let mut tool = result("old", &"文".repeat(4000));
    if let Message::ToolResult(r) = &mut tool {
        r.is_error = true;
    }
    let text = transcript(Some("the task"), &[Message::Assistant(assistant), tool]);
    assert!(text.contains("the task") && text.contains("decision"));
    assert!(text.contains("src/lib.rs") && text.contains("Tool read_file failed"));
    assert!(text.contains("Content omitted") && text.len() < 2500);
    assert!(!text.contains("private thought") && !text.contains("duplicated data"));
}
