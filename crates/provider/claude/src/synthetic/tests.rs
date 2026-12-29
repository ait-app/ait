use super::*;

#[test]
fn task_notifications_become_tool_rows() {
    let text = "<task-notification>\n<task-id>b7ktc4esc</task-id>\n<tool-use-id>toolu_1</tool-use-id>\n<output-file>/tmp/b7.output</output-file>\n<status>completed</status>\n<summary>Background command \"Wait for CI\" completed (exit code 0)</summary>\n</task-notification>";
    let notification = TaskNotification::parse(text).unwrap();
    assert_eq!(notification.task_id.as_deref(), Some("b7ktc4esc"));
    assert_eq!(notification.tool_use_id.as_deref(), Some("toolu_1"));
    let item = notification.tool_call("task_notification_x");
    assert_eq!(item["status"], "completed");
    assert_eq!(
        item["detail"]["label"],
        "Background command \"Wait for CI\" completed (exit code 0)"
    );
    assert_eq!(item["metadata"]["outputFile"], "/tmp/b7.output");

    let failed =
        TaskNotification::parse("<task-notification><status>failed</status></task-notification>")
            .unwrap()
            .tool_call("id");
    assert_eq!(failed["status"], "failed");
    assert_eq!(failed["detail"]["label"], "Background task failed");
    assert_eq!(TaskNotification::parse("plain prompt"), None);
}

#[test]
fn transcript_noise_is_hidden_and_commands_read_back() {
    for noise in [
        "[Request interrupted by user]",
        "[Request interrupted by user for tool use]",
        "No response requested.",
        "<local-command-stdout>Set model to opus</local-command-stdout>",
        "  ",
    ] {
        assert_eq!(user_text(noise), None, "{noise}");
    }
    assert_eq!(
        user_text("<command-message>review</command-message>\n<command-name>/review</command-name>\n<command-args>#12</command-args>").as_deref(),
        Some("/review #12")
    );
    assert_eq!(
        user_text("<command-name>clear</command-name>").as_deref(),
        Some("/clear")
    );
    assert_eq!(user_text(" hello ").as_deref(), Some(" hello "));
}

#[test]
fn records_claude_code_wrote_for_itself_are_injected() {
    let command = "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-sonnet-5-5</command-args>";
    for flag in ["isMeta", "isSynthetic", "noCommandRan"] {
        assert!(
            injected(&json!({"type":"user",flag:true,"message":{"content":command}})),
            "{flag}"
        );
        assert!(
            !injected(&json!({"type":"user",flag:false,"message":{"content":command}})),
            "{flag}"
        );
    }
    // A `/model` the user typed carries no flag and stays their prompt.
    assert!(!injected(
        &json!({"type":"user","message":{"content":command}})
    ));
}

#[test]
fn prompts_that_mention_transcript_markers_stay_user_text() {
    let quoted = "what does <command-name> do?";
    assert_eq!(user_text(quoted).as_deref(), Some(quoted));
    assert_eq!(
        TaskNotification::parse("explain <task-notification><status>failed</status>"),
        None
    );
    assert!(
        TaskNotification::parse("\n<task-notification><status>failed</status></task-notification>")
            .is_some()
    );
}

#[test]
fn queued_user_prompt_matches_only_user_mid_turn_steers() {
    let steer = json!({
        "type": "attachment",
        "uuid": "att-1",
        "isSidechain": false,
        "attachment": {
            "type": "queued_command",
            "commandMode": "prompt",
            "rowSource": "local",
            "source_uuid": "src-1",
            "prompt": "adjust the approach"
        }
    });
    assert_eq!(
        queued_user_prompt(&steer),
        Some(("src-1", &json!("adjust the approach")))
    );
    let fallback_uuid = json!({
        "type": "attachment",
        "uuid": "att-2",
        "attachment": {
            "type": "queued_command",
            "commandMode": "prompt",
            "prompt": [{"type": "text", "text": "part one"}]
        }
    });
    assert_eq!(
        queued_user_prompt(&fallback_uuid).map(|(id, _)| id),
        Some("att-2")
    );
    for ignored in [
        json!({"type":"attachment","uuid":"a","attachment":{"type":"queued_command","commandMode":"task-notification","source_uuid":"s","prompt":"<task-notification>"}}),
        json!({"type":"attachment","uuid":"a","attachment":{"type":"queued_command","commandMode":"prompt","origin":{"kind":"peer"},"isMeta":true,"source_uuid":"s","prompt":"<agent-message>"}}),
        json!({"type":"attachment","uuid":"a","isSidechain":true,"attachment":{"type":"queued_command","commandMode":"prompt","source_uuid":"s","prompt":"child"}}),
        json!({"type":"attachment","uuid":"a","parent_tool_use_id":"call-1","attachment":{"type":"queued_command","commandMode":"prompt","source_uuid":"s","prompt":"child"}}),
        json!({"type":"attachment","uuid":"a","attachment":{"type":"critical_system_reminder","content":"slow"}}),
    ] {
        assert_eq!(queued_user_prompt(&ignored), None, "{ignored}");
    }
}

#[test]
fn synthetic_closing_text_hides_only_non_error_placeholders() {
    let closing = json!({
        "type": "assistant",
        "isApiErrorMessage": false,
        "message": {"model": "<synthetic>"}
    });
    assert!(synthetic_closing_text(&closing, "No response requested."));
    assert!(!synthetic_closing_text(&closing, "Actual reply"));
    let api_error = json!({
        "type": "assistant",
        "isApiErrorMessage": true,
        "message": {"model": "<synthetic>"}
    });
    assert!(!synthetic_closing_text(
        &api_error,
        "No response requested."
    ));
    let real_model = json!({
        "type": "assistant",
        "isApiErrorMessage": false,
        "message": {"model": "claude-opus-5-6"}
    });
    assert!(!synthetic_closing_text(
        &real_model,
        "No response requested."
    ));
}
