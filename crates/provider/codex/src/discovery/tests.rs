use super::*;

mod command_actions;
mod file_changes;
mod sleep;
mod user_images;
mod voice_transcript;

#[test]
fn reasoning_history_falls_back_to_content_when_summary_is_empty() {
    for summary in [json!([]), json!([""]), Value::Null] {
        let native = json!({"id":"reasoning","type":"reasoning", "summary":summary,
            "content":["Preserved reasoning", "Second part"]});
        let entry = timeline_item(&native, "turn", "time").unwrap().unwrap();
        assert_eq!(entry.item["text"], "Preserved reasoning\nSecond part");
    }
}

#[test]
fn oversized_mcp_structured_result_has_a_durable_replayable_preview() {
    let native = json!({"id":"call","type":"mcpToolCall","server":"codex_apps",
        "tool":"github.fetch","status":"completed","arguments":{"url":"https://example.test/compare"},
        "result":{"content":[{"type":"text","text":"Success"}],
            "structuredContent":{"diff":"界\n\"\\".repeat(160 * 1024)},"isError":false}});
    let images = provider_native::images::ImageStore::default();
    let entries = timeline_items(&native, "turn", "time", &images).unwrap();
    let output = &entries[0].item["detail"]["output"];
    assert!(output.as_str().unwrap().contains("Output truncated"));
    assert_eq!(entries[0].item["status"], "completed");
    assert_eq!(entries[0].item["name"], "codex_apps.github.fetch");
    assert_eq!(entries[0].item["detail"]["input"], native["arguments"]);
    assert!(
        serde_json::to_vec(&entries[0]).unwrap().len()
            < provider::testing::MAX_TIMELINE_ENTRY_BYTES
    );
    assert!(native["result"]["structuredContent"]["diff"].is_string());

    let timeline = provider::testing::memory_timeline().unwrap();
    let (epoch, positions) =
        provider::testing::append_timeline(&timeline, "agent", "codex", &entries).unwrap();
    let replay = timeline_items(&native, "turn", "time", &images).unwrap();
    assert_eq!(entries, replay);
    assert_eq!(
        provider::testing::reconcile_timeline(&timeline, "agent", "codex", &replay).unwrap(),
        epoch
    );
    assert_eq!(
        provider::testing::timeline_rows(&timeline, "agent")
            .unwrap()
            .1[0]
            .0,
        positions[0]
    );
}

#[test]
fn oversized_mcp_arguments_and_errors_fit_running_and_failed_cards() {
    let mut native = json!({"id":"call","type":"mcpToolCall","server":"offline",
        "tool":"test","status":"inProgress","arguments":{"text":"界\n".repeat(128 * 1024)},
        "result":null});
    let timeline = provider::testing::memory_timeline().unwrap();
    let running = provider_native::tool_detail::codex_tools(&native, "running")
        .remove(0)
        .1;
    let mut entry = NativeItem {
        key: "native:turn:call".to_owned(),
        turn_id: Some("turn".to_owned()),
        timestamp: "time".to_owned(),
        item: running,
    };
    provider::testing::progress_timeline(&timeline, "agent", "codex", "started", &entry).unwrap();
    assert!(
        entry.item["detail"]["input"]
            .as_str()
            .unwrap()
            .contains("Output truncated")
    );

    native["status"] = json!("failed");
    native["error"] = json!({"message":"Access denied. ".repeat(64 * 1024)});
    native["result"] = json!({"content":"x".repeat(512 * 1024 - 64)});
    entry = timeline_items(
        &native,
        "turn",
        "time",
        &provider_native::images::ImageStore::default(),
    )
    .unwrap()
    .remove(0);
    assert_eq!(entry.item["status"], "failed");
    assert!(
        entry.item["error"]
            .as_str()
            .unwrap()
            .contains("Output truncated")
    );
    assert!(entry.item["detail"]["output"].is_object());
    assert!(
        serde_json::to_vec(&entry).unwrap().len() < provider::testing::MAX_TIMELINE_ENTRY_BYTES
    );
    provider::testing::append_timeline(&timeline, "agent", "codex", &[entry]).unwrap();
}

#[test]
fn generated_images_and_mcp_images_have_stable_sanitized_history() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let generation =
        json!({"id":"image","type":"imageGeneration","status":"completed","result":"aGVsbG8="});
    let first = timeline_items(&generation, "turn", "time", &images).unwrap();
    assert_eq!(
        first,
        timeline_items(&generation, "turn", "time", &images).unwrap()
    );
    assert_eq!(first[0].item["type"], "assistant_message");
    let mcp = json!({"id":"tool","type":"mcpToolCall","status":"completed","result":{"content":[
        {"type":"image","mimeType":"image/png","data":"aGVsbG8="},{"type":"text","text":"caption"}]}});
    let items = timeline_items(&mcp, "turn", "time", &images).unwrap();
    assert_eq!(items.len(), 2);
    assert!(!items[0].item.to_string().contains("aGVsbG8="));
    assert_eq!(items[1].key, "native:turn:tool:image:0");
    assert_eq!(items[1].item["text"], first[0].item["text"]);
}

#[test]
fn mcp_screenshot_metadata_does_not_exhaust_the_timeline() {
    let native = json!({"id":"call","type":"mcpToolCall","server":"cua_repl","tool":"js",
        "status":"completed","arguments":{"code":"await tab.screenshot()"},
        "result":{"content":[{"type":"text","text":"Done"}],"isError":false,
            "_meta":{"codex/toolSurface":{"screenshot":{"url":"x".repeat(320 * 1024)}}}}});
    let items = timeline_items(
        &native,
        "turn",
        "time",
        &provider_native::images::ImageStore::default(),
    )
    .unwrap();
    assert_eq!(items.len(), 1);
    assert!(items[0].item["detail"]["output"].get("_meta").is_none());
    assert_eq!(
        items[0].item["detail"]["output"]["content"][0]["text"],
        "Done"
    );

    let timeline = provider::testing::memory_timeline().unwrap();
    provider::testing::append_timeline(&timeline, "agent", "codex", &items).unwrap();
}

#[test]
fn completed_mcp_tool_uses_the_same_name_and_input_as_its_running_card() {
    let native = json!({"id":"call","type":"mcpToolCall","server":"cua_repl","tool":"js",
        "status":"completed","arguments":{"code":"await tab.goto('https://example.com')"},
        "result":{"content":[{"type":"text","text":"Done"}]}});
    let items = timeline_items(
        &native,
        "turn",
        "time",
        &provider_native::images::ImageStore::default(),
    )
    .unwrap();
    assert_eq!(items.len(), 1);
    assert_eq!(items[0].item["callId"], "call");
    assert_eq!(items[0].item["name"], "cua_repl.js");
    assert_eq!(
        items[0].item["detail"],
        json!({"type":"unknown",
        "input":{"code":"await tab.goto('https://example.com')"},
        "output":{"content":[{"type":"text","text":"Done"}]}})
    );
    let mut failed = native;
    failed["status"] = json!("failed");
    failed["error"] = json!({"message":"Access denied"});
    let failure = timeline_items(
        &failed,
        "turn",
        "time",
        &provider_native::images::ImageStore::default(),
    )
    .unwrap();
    assert_eq!(failure[0].item["status"], "failed");
    assert_eq!(failure[0].item["error"], json!({"message":"Access denied"}));
}

#[test]
fn native_items_keep_stable_source_identity_and_supported_display_shapes() {
    for (native, expected) in [
        (
            json!({"type":"userMessage","id":"u","content":[{"type":"text","text":"hello"}]}),
            "user_message",
        ),
        (
            json!({"type":"agentMessage","id":"a","text":"reply"}),
            "assistant_message",
        ),
        (
            json!({"type":"reasoning","id":"r","summary":["think"]}),
            "reasoning",
        ),
        (json!({"type":"contextCompaction","id":"c"}), "compaction"),
        (json!({"type":"plan","id":"p","text":"plan"}), "tool_call"),
        (
            json!({"type":"commandExecution","id":"t","command":"pwd","status":"completed"}),
            "tool_call",
        ),
    ] {
        let item = timeline_item(&native, "turn", "time").unwrap().unwrap();
        assert_eq!(item.item["type"], expected);
        assert!(item.key.starts_with("native:turn:"));
    }
    assert!(
        timeline_item(
            &json!({"type":"commandExecution","id":"t","status":"inProgress"}),
            "turn",
            "time"
        )
        .unwrap()
        .is_none()
    );
    assert!(
        timeline_item(
            &json!({"type":"agentMessage","text":"no identity"}),
            "turn",
            "time"
        )
        .is_err()
    );
    assert!(model(&json!({})).is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn native_discovery_and_read_only_history_use_real_stdio_without_model_calls() {
    use provider_core::ports::agent_session::{AgentClient, AgentTurnEvent};
    let fixture = crate::testing::Fixture::new();
    let client = fixture.client();
    let details = client
        .discover(fixture.cwd.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(details.models[0]["id"], "offline-model");
    assert!(fixture.requests().iter().any(|request| {
        request["method"] == "model/list" && request["params"]["includeHidden"] == false
    }));
    assert_eq!(
        details
            .modes
            .iter()
            .map(|mode| (mode["id"].as_str(), mode["icon"].as_str()))
            .collect::<Vec<_>>(),
        vec![
            (Some("auto"), Some("Shield")),
            (Some("full-access"), Some("ShieldOff")),
        ]
    );
    assert_eq!(details.features[0]["icon"], "zap");
    assert_eq!(details.features[0]["tooltip"], "Toggle fast mode");
    let mut session = client.create_session(&fixture.spec()).await.unwrap();
    let handle = session.persistence().unwrap();
    session
        .start_turn("history", &fixture.spec().config)
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            if matches!(
                session.poll_turn().unwrap(),
                Some(AgentTurnEvent::Completed(_))
            ) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    session.close().await.unwrap();
    let history = client
        .history(&handle, fixture.cwd.to_str().unwrap())
        .await
        .unwrap();
    assert_eq!(history.len(), 2);
    assert_eq!(history[0].item["text"], "history");
    assert!(
        fixture
            .requests()
            .iter()
            .any(|r| r["method"] == "thread/read" && r["params"]["includeTurns"] == true)
    );
}
