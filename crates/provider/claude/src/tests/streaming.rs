use super::*;
use crate::streaming;
use provider::testing::{
    append_timeline, memory_timeline, progress_timeline, retract_timeline, timeline_entries,
};
use provider_core::ports::agent_session::AgentTurnEvent;

#[test]
fn compaction_status_emits_one_loading_marker_for_each_boundary() {
    let mut stream = streaming::Stream::default();
    stream
        .record(&json!({"type":"system","subtype":"status","status":null}))
        .unwrap();
    stream
        .record(&json!({
            "type":"system", "subtype":"status", "status":"compacting",
            "uuid":"child", "parent_tool_use_id":"child-tool"
        }))
        .unwrap();
    assert!(stream.events.is_empty());

    let timeline = memory_timeline().unwrap();
    let mut identities = Vec::new();
    for (index, with_uuid) in [(0, true), (1, false)] {
        let mut status = json!({"type":"system","subtype":"status","status":"compacting"});
        if with_uuid {
            status["uuid"] = json!("status");
        }
        stream.record(&status).unwrap();
        stream.record(&status).unwrap();
        stream
            .record(&json!({
                "type":"system", "subtype":"status", "status":"compacting",
                "uuid":"duplicate"
            }))
            .unwrap();
        assert_eq!(stream.events.len(), 1);
        stream
            .record(&json!({
                "type":"system", "subtype":"compact_boundary",
                "uuid":format!("boundary-{index}")
            }))
            .unwrap();
        assert_eq!(stream.events.len(), 2);
        let mut operations = Vec::new();
        for expected in ["loading", "completed"] {
            let AgentTurnEvent::Timeline(entry) = stream.events.pop_front().unwrap() else {
                panic!("compaction must emit durable timeline markers");
            };
            assert_eq!(entry.item["type"], "compaction");
            assert_eq!(entry.item["status"], expected);
            assert!(entry.turn_id.is_none());
            operations.push(entry.item["compactionId"].as_str().unwrap().to_owned());
            append_timeline(&timeline, "agent", "claude", &[entry]).unwrap();
        }
        // Both rows of one compaction name it, so a client holding them on different timeline
        // pages can still pair them; without a native uuid the identity is generated.
        assert_eq!(operations[0], operations[1]);
        assert_eq!(operations[0] == "status", with_uuid);
        identities.push(operations.remove(0));
    }
    assert_ne!(identities[0], identities[1]);
    assert_eq!(timeline_entries(&timeline, "agent").unwrap().1.len(), 4);
}

#[test]
fn a_boundary_without_a_reported_start_stays_an_anonymous_completed_marker() {
    let mut stream = streaming::Stream::default();
    stream
        .record(&json!({"type":"system","subtype":"compact_boundary","uuid":"boundary"}))
        .unwrap();

    let Some(AgentTurnEvent::Timeline(entry)) = stream.events.pop_front() else {
        panic!("a boundary must emit a durable timeline marker");
    };
    assert_eq!(
        entry.item,
        json!({"type":"compaction","status":"completed"})
    );
}

#[test]
fn structured_outputs_and_result_only_commands_are_visible_without_duplicating_streamed_text() {
    let mut stream = streaming::Stream::default();
    let structured = json!({"uuid":"result","structured_output":{"answer":42}});
    assert!(
        stream
            .result_text(&structured, "turn")
            .unwrap()
            .unwrap()
            .contains("42")
    );
    assert!(matches!(
        stream.events.pop_front(),
        Some(AgentTurnEvent::Timeline(_))
    ));
    stream.result_text(&structured, "turn").unwrap();
    assert!(stream.events.is_empty());
    assert_eq!(
        stream
            .result_text(&json!({"uuid":"command","result":"Command output"}), "turn")
            .unwrap()
            .as_deref(),
        Some("Command output")
    );
    assert_eq!(stream.events.len(), 1);
    stream.events.clear();
    stream.last_message = Some("streamed".into());
    assert_eq!(
        stream
            .result_text(&json!({"uuid":"final","result":"streamed"}), "turn")
            .unwrap()
            .as_deref(),
        Some("streamed")
    );
    assert!(stream.events.is_empty());
}

#[test]
fn tool_images_render_once_and_replay_with_the_same_identity() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let records = [
        json!({"type":"assistant","uuid":"tool-msg","message":{"id":"api","content":[
            {"type":"tool_use","id":"call","name":"mcp__images__render","input":{}}]}}),
        json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call","content":[
            {"type":"image","source":{"type":"base64","media_type":"image/png","data":"aGVsbG8="}}]}]}}),
    ];
    let replay = || {
        let mut stream = streaming::Stream::new(images.clone());
        for record in &records {
            stream.record(record).unwrap();
        }
        stream.record(&records[1]).unwrap();
        stream
            .events
            .into_iter()
            .filter_map(|event| match event {
                AgentTurnEvent::Timeline(entry) => Some((entry.key, entry.item)),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let entries = replay();
    assert_eq!(entries, replay());
    assert_eq!(entries.len(), 2);
    assert_eq!(entries[1].0, "native:claude:tool:call:image:0");
    assert_eq!(entries[1].1["type"], "assistant_message");
    assert!(!entries[0].1.to_string().contains("aGVsbG8="));
}

fn partial(stream: &mut streaming::Stream, event: &Value) {
    stream
        .record(&json!({"type":"stream_event","event":event}))
        .unwrap();
}

#[test]
fn nonzero_stream_indexes_match_split_snapshots_and_history() {
    let mut stream = streaming::Stream::default();
    let snapshots = [
        json!({"type":"assistant","uuid":"reason","message":{"id":"message","content":[
            {"type":"thinking","thinking":"Reason"}]}}),
        json!({"type":"assistant","uuid":"answer","message":{"id":"message","content":[
            {"type":"text","text":"Hello"}]}}),
    ];
    partial(
        &mut stream,
        &json!({"type":"message_start","message":{"id":"message"}}),
    );
    for (index, kind, field, value, snapshot) in [
        (1, "thinking", "thinking", "Reason", &snapshots[0]),
        (2, "text", "text", "Hello", &snapshots[1]),
    ] {
        let start =
            json!({"type":"content_block_start","index":index,"content_block":{"type":kind}});
        partial(&mut stream, &start);
        partial(&mut stream, &start);
        partial(
            &mut stream,
            &json!({"type":"content_block_delta","index":index,
            "delta":{"type":format!("{field}_delta"),(field):value}}),
        );
        stream.record(snapshot).unwrap();
        partial(
            &mut stream,
            &json!({"type":"message_start","message":{"id":"message"}}),
        );
    }

    let timeline = memory_timeline().unwrap();
    let mut completed = Vec::new();
    while let Some(event) = stream.events.pop_front() {
        match event {
            AgentTurnEvent::Progress { observation, entry } => {
                progress_timeline(&timeline, "agent", "claude", &observation, &entry).unwrap();
            }
            AgentTurnEvent::Timeline(entry) => {
                completed.push((entry.key.clone(), entry.item.clone()));
                append_timeline(&timeline, "agent", "claude", &[entry]).unwrap();
            }
            _ => panic!("unexpected stream event"),
        }
    }
    assert_eq!(completed[0].0, "native:claude:message:0");
    assert_eq!(completed[1].0, "native:claude:message:1");
    let (_, entries) = timeline_entries(&timeline, "agent").unwrap();
    assert_eq!(
        entries
            .iter()
            .filter_map(|entry| entry.item["text"].as_str())
            .collect::<String>(),
        "ReasonHello"
    );

    let mut replay = streaming::Stream::default();
    for snapshot in &snapshots {
        replay.record(snapshot).unwrap();
    }
    let replayed: Vec<_> = replay
        .events
        .into_iter()
        .map(|event| match event {
            AgentTurnEvent::Timeline(entry) => (entry.key, entry.item),
            _ => panic!("history must only contain completed items"),
        })
        .collect();
    assert_eq!(completed, replayed);
}

#[test]
fn ambiguous_empty_or_unknown_blocks_wait_for_the_complete_snapshot() {
    for block in [
        json!({"type":"text"}),
        json!({"type":"unknown"}),
        json!({"type":"tool_use"}),
    ] {
        let mut stream = streaming::Stream::default();
        partial(
            &mut stream,
            &json!({"type":"message_start","message":{"id":"message"}}),
        );
        partial(
            &mut stream,
            &json!({"type":"content_block_start","index":0,"content_block":block}),
        );
        partial(
            &mut stream,
            &json!({"type":"content_block_start","index":1,"content_block":{"type":"text"}}),
        );
        partial(
            &mut stream,
            &json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}),
        );
        assert!(stream.events.is_empty());
        stream
            .record(
                &json!({"type":"assistant","uuid":"record","message":{"id":"message","content":[
            {"type":"text","text":"Hello"}]}}),
            )
            .unwrap();
        let Some(AgentTurnEvent::Timeline(entry)) = stream.events.pop_front() else {
            panic!("the completed snapshot must remain visible");
        };
        assert_eq!(entry.key, "native:claude:message:0");
        assert_eq!(entry.item["text"], "Hello");
    }
}

#[test]
fn ambiguous_block_present_in_snapshot_preserves_history_ordinals() {
    let mut stream = streaming::Stream::default();
    partial(
        &mut stream,
        &json!({"type":"message_start","message":{"id":"message"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_start","index":0,"content_block":{"type":"unknown"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_start","index":1,"content_block":{"type":"text"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello"}}),
    );
    stream
        .record(
            &json!({"type":"assistant","uuid":"record","message":{"id":"message","content":[
        {"type":"unknown"},{"type":"text","text":"Hello"}]}}),
        )
        .unwrap();
    let Some(AgentTurnEvent::Timeline(entry)) = stream.events.pop_front() else {
        panic!("the completed snapshot must remain visible");
    };
    assert_eq!(entry.key, "native:claude:message:1");
    assert_eq!(entry.item["text"], "Hello");
    assert!(stream.events.is_empty());
}

#[test]
fn late_stream_after_snapshot_does_not_duplicate_content() {
    let mut stream = streaming::Stream::default();
    stream
        .record(
            &json!({"type":"assistant","uuid":"first","message":{"id":"message","content":[
        {"type":"text","text":"First"}]}}),
        )
        .unwrap();
    partial(
        &mut stream,
        &json!({"type":"message_start","message":{"id":"message"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_start","index":0,"content_block":{"type":"text"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"First"}}),
    );
    stream
        .record(
            &json!({"type":"assistant","uuid":"second","message":{"id":"message","content":[
        {"type":"text","text":"Second"}]}}),
        )
        .unwrap();
    let items: Vec<_> = stream
        .events
        .into_iter()
        .map(|event| match event {
            AgentTurnEvent::Timeline(entry) => (entry.key, entry.item["text"].clone()),
            _ => panic!("late stream must not create progress"),
        })
        .collect();
    assert_eq!(
        items,
        [
            ("native:claude:message:0".into(), json!("First")),
            ("native:claude:message:1".into(), json!("Second"))
        ]
    );
}

#[test]
fn a_new_message_restores_streaming_after_ambiguous_blocks() {
    let mut stream = streaming::Stream::default();
    partial(
        &mut stream,
        &json!({"type":"message_start","message":{"id":"first"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_start","index":0,"content_block":{"type":"unknown"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_start","index":1,"content_block":{"type":"text"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"hidden"}}),
    );
    assert!(stream.events.is_empty());
    partial(
        &mut stream,
        &json!({"type":"message_start","message":{"id":"second"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_start","index":1,"content_block":{"type":"text"}}),
    );
    partial(
        &mut stream,
        &json!({"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"live"}}),
    );
    let Some(AgentTurnEvent::Progress { entry, .. }) = stream.events.pop_front() else {
        panic!("a new message must resume streaming");
    };
    assert_eq!(entry.key, "native:claude:second:0");
    assert_eq!(entry.item["text"], "live");
}

#[test]
fn text_and_reasoning_deltas_match_native_history_keys() {
    let mut stream = streaming::Stream::default();
    partial(
        &mut stream,
        &json!({"type":"message_start","message":{"id":"message"}}),
    );
    for (index, kind, field, text) in [
        (0, "thinking", "thinking", "Reason"),
        (1, "text", "text", "Hello"),
    ] {
        partial(
            &mut stream,
            &json!({"type":"content_block_start","index":index,"content_block":{"type":kind}}),
        );
        partial(
            &mut stream,
            &json!({"type":"content_block_delta","index":index,"delta":{"type":format!("{field}_delta"),(field):text}}),
        );
    }
    let record = json!({"type":"assistant","uuid":"record","message":{"id":"message","content":[
        {"type":"thinking","thinking":"Reason"},{"type":"text","text":"Hello"}]}});
    stream.record(&record).unwrap();
    stream.record(&record).unwrap();
    let timeline = memory_timeline().unwrap();
    for event in stream.events {
        match event {
            AgentTurnEvent::Progress { observation, entry } => {
                progress_timeline(&timeline, "agent", "claude", &observation, &entry).unwrap();
            }
            AgentTurnEvent::Timeline(entry) => {
                append_timeline(&timeline, "agent", "claude", &[entry]).unwrap();
            }
            _ => panic!("unexpected stream event"),
        }
    }
    let (_, entries) = timeline_entries(&timeline, "agent").unwrap();
    let content: String = entries
        .iter()
        .filter_map(|entry| entry.item["text"].as_str())
        .collect();
    assert_eq!(content, "ReasonHello");
    assert_eq!(entries.len(), 4);
}

#[test]
fn tools_finish_from_user_results_and_children_stay_out_of_parent_text() {
    let mut stream = streaming::Stream::default();
    stream
        .record(
            &json!({"type":"assistant","uuid":"tool-msg","message":{"id":"api","content":[
        {"type":"tool_use","id":"call","name":"Bash","input":{"command":"pwd"}}]}}),
        )
        .unwrap();
    stream
        .record(&json!({"type":"assistant","parent_tool_use_id":"call","message":{}}))
        .unwrap();
    stream.record(&json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"call","content":"denied","is_error":true}]}})).unwrap();
    assert!(stream.tools.is_empty());
    assert_eq!(stream.events.len(), 2);
    let AgentTurnEvent::Timeline(item) = stream.events.pop_back().unwrap() else {
        panic!()
    };
    assert_eq!(item.item["status"], "failed");
    assert_eq!(item.key, "native:claude:tool:call");
}

#[test]
fn injected_user_records_stay_hidden_but_still_finish_tools() {
    let mut stream = streaming::Stream::default();
    let handback = "Another Claude session sent a message:\n<agent-message from=\"a1\">\n[Subagent hand-back] report\n</agent-message>";
    for flag in ["isMeta", "isSynthetic"] {
        stream
            .record(&json!({"type":"user","uuid":flag,flag:true,"message":{"content":handback}}))
            .unwrap();
    }
    assert!(stream.events.is_empty());
    stream
        .record(
            &json!({"type":"assistant","uuid":"tool-msg","message":{"id":"api","content":[
        {"type":"tool_use","id":"call","name":"Bash","input":{"command":"pwd"}}]}}),
        )
        .unwrap();
    stream
        .record(
            &json!({"type":"user","uuid":"result","isSynthetic":true,"message":{"content":[
        {"type":"tool_result","tool_use_id":"call","content":"/tmp"},
        {"type":"text","text":"injected"}]}}),
        )
        .unwrap();
    assert!(stream.tools.is_empty());
    let AgentTurnEvent::Timeline(item) = stream.events.pop_back().unwrap() else {
        panic!()
    };
    assert_eq!(item.item["status"], "completed");
    assert!(stream.events.iter().all(|event| !matches!(event,
        AgentTurnEvent::Timeline(entry) if entry.item["type"] == "user_message")));
}

#[test]
fn subagent_handback_reports_show_as_the_final_message() {
    let mut stream = streaming::Stream::default();
    stream
        .record(
            &json!({"type":"assistant","uuid":"handback","message":{"id":"api","content":[
        {"type":"tool_use","id":"back","name":"SubagentHandback","input":{"message":"## Report\n- done"}},
        {"type":"tool_use","id":"empty","name":"SubagentHandback","input":{"message":"  "}}]}}),
        )
        .unwrap();
    stream
        .record(&json!({"type":"user","uuid":"ack","message":{"content":[
        {"type":"tool_result","tool_use_id":"back","content":"Delivered"},
        {"type":"tool_result","tool_use_id":"empty","content":"Delivered"}]}}))
        .unwrap();
    assert!(stream.tools.is_empty());
    let items: Vec<_> = stream
        .events
        .drain(..)
        .map(|event| match event {
            AgentTurnEvent::Timeline(entry) => entry.item,
            _ => panic!("handbacks must not stream tool rows"),
        })
        .collect();
    assert_eq!(
        items,
        [json!({"type":"assistant_message","messageId":"api:0","text":"## Report\n- done"})]
    );
    stream
        .result_text(&json!({"uuid":"r","result":"Delivered"}), "turn")
        .unwrap();
    assert!(stream.events.is_empty());
}

#[test]
fn background_subagent_completion_stays_hidden_after_the_next_turn_starts() {
    let mut stream = streaming::Stream::default();
    stream
        .record(
            &json!({"type":"assistant","uuid":"launch","message":{"id":"api","content":[
        {"type":"tool_use","id":"agent-call","name":"Agent","input":{"prompt":"explore"}}]}}),
        )
        .unwrap();
    stream.next_turn();
    stream.events.clear();
    stream
        .record(&json!({"type":"user","uuid":"done","message":{"content":
            "<task-notification><tool-use-id>agent-call</tool-use-id><status>completed</status><summary>Full child result</summary></task-notification>"}}))
        .unwrap();
    assert!(
        stream.events.is_empty(),
        "a subagent launched in an earlier turn must not leak its result into the parent"
    );
}

#[test]
fn malformed_and_excessive_output_fail_without_panicking() {
    let mut stream = streaming::Stream::default();
    assert!(
        stream
            .record(&json!({"type":"assistant","uuid":"bad","message":{}}))
            .is_err()
    );
    assert!(
        stream
            .record(
                &json!({"type":"stream_event","event":{"type":"content_block_delta","index":0}})
            )
            .is_err()
    );
    assert!(stream.record(&json!({"type":"assistant","uuid":"large","message":{"id":"large","content":[{"type":"text","text":"x".repeat(200*1024)}]}})).is_err());
    stream
        .record(&json!({"type":"system","subtype":"compact_boundary","uuid":"compact"}))
        .unwrap();
    assert!(matches!(
        stream.events.pop_back(),
        Some(AgentTurnEvent::Timeline(_))
    ));
}

#[test]
fn large_file_writes_and_edits_complete_without_failing_the_stream() {
    let mut stream = streaming::Stream::default();
    let content = "x".repeat(300 * 1024);
    stream
        .record(
            &json!({"type":"assistant","uuid":"tools","message":{"id":"api","content":[
            {"type":"tool_use","id":"write","name":"Write",
                "input":{"file_path":"/tmp/a.rs","content":content}},
            {"type":"tool_use","id":"edit","name":"Edit",
                "input":{"file_path":"/tmp/a.rs","old_string":content,"new_string":content}}]}}),
        )
        .unwrap();
    stream
        .record(
            &json!({"type":"user","uuid":"results","message":{"content":[
            {"type":"tool_result","tool_use_id":"write","content":"written"},
            {"type":"tool_result","tool_use_id":"edit","content":"edited"}]}}),
        )
        .unwrap();
    assert!(stream.tools.is_empty());
    let completed = stream
        .events
        .iter()
        .filter(|event| {
            matches!(event, AgentTurnEvent::Timeline(entry) if entry.item["status"] == "completed")
        })
        .count();
    assert_eq!(completed, 2);
}

#[test]
fn replies_claude_code_discards_and_retries_leave_the_timeline() {
    let mut stream = streaming::Stream::default();
    let timeline = memory_timeline().unwrap();
    let apply = |stream: &mut streaming::Stream| {
        let mut retracted = 0;
        while let Some(event) = stream.events.pop_front() {
            match event {
                AgentTurnEvent::Progress { observation, entry } => {
                    progress_timeline(&timeline, "agent", "claude", &observation, &entry).unwrap();
                }
                AgentTurnEvent::Timeline(entry) => {
                    append_timeline(&timeline, "agent", "claude", &[entry]).unwrap();
                }
                AgentTurnEvent::Retracted(keys) => {
                    retracted += 1;
                    retract_timeline(&timeline, "agent", &keys).unwrap();
                }
                other => panic!("unexpected event {other:?}"),
            }
        }
        retracted
    };
    let fabricated = "Waiting.\n\n[SYSTEM NOTIFICATION - NOT USER INPUT]\n<task-notification>";
    for event in [
        json!({"type":"message_start","message":{"id":"msg_dropped"}}),
        json!({"type":"content_block_start","index":0,"content_block":{"type":"text"}}),
        json!({"type":"content_block_delta","index":0,
            "delta":{"type":"text_delta","text":"Waiting."}}),
    ] {
        stream
            .record(&json!({"type":"stream_event","event":event}))
            .unwrap();
    }
    for (uuid, block) in [
        ("dropped-text", json!({"type":"text","text":fabricated})),
        (
            "dropped-tool",
            json!({"type":"tool_use","id":"toolu_dropped","name":"Bash","input":{"command":"true"}}),
        ),
    ] {
        stream
            .record(&json!({"type":"assistant","uuid":uuid,
                "message":{"id":"msg_dropped","stop_reason":"tool_use","content":[block]}}))
            .unwrap();
    }
    assert_eq!(apply(&mut stream), 0);
    assert_eq!(timeline_entries(&timeline, "agent").unwrap().1.len(), 3);

    stream
        .record(
            &json!({"type":"user","uuid":"retry-prompt","isSynthetic":true,
            "retracted_message_uuids":["dropped-text","dropped-tool"],
            "message":{"role":"user","content":
                "The previous response failed to produce a valid tool call. Please retry."}}),
        )
        .unwrap();
    stream
        .record(&json!({"type":"assistant","uuid":"retry-text",
            "supersedes":["dropped-text","dropped-tool"],
            "message":{"id":"msg_retry","content":[{"type":"text","text":"Still building."}]}}))
        .unwrap();
    assert_eq!(apply(&mut stream), 1);

    let entries = timeline_entries(&timeline, "agent").unwrap().1;
    assert_eq!(
        entries
            .iter()
            .map(|entry| entry.key.as_str())
            .collect::<Vec<_>>(),
        ["native:claude:msg_retry:0"]
    );
    assert!(stream.tools.is_empty());
    assert_eq!(stream.last_message.as_deref(), Some("Still building."));
}

#[test]
fn user_images_become_preview_sources_instead_of_placeholder_text() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let image = json!({"type":"image","source":{"type":"base64","media_type":"image/png",
        "data":"aGVsbG8="}});
    let records = [
        json!({"type":"user","uuid":"with-text","message":{"content":[
            {"type":"text","text":"What is this?"}, image]}}),
        json!({"type":"user","uuid":"image-only","message":{"content":[image]}}),
        json!({"type":"user","uuid":"unreadable","message":{"content":[
            {"type":"text","text":"Linked"},
            {"type":"image","source":{"type":"file","file_id":"file_1"}}]}}),
        json!({"type":"user","uuid":"injected","isMeta":true,"message":{"content":[
            {"type":"image","source":{"type":"base64","media_type":"image/png",
                "data":"d29ybGQ="}}]}}),
    ];
    let replay = || {
        let mut stream = streaming::Stream::new(images.clone());
        for record in &records {
            stream.record(record).unwrap();
        }
        stream
            .events
            .into_iter()
            .filter_map(|event| match event {
                AgentTurnEvent::Timeline(entry) => Some(entry.item),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let items = replay();
    assert_eq!(items, replay());
    assert_eq!(items.len(), 3);
    let source = items[0]["imageSources"][0].as_str().unwrap();
    assert_eq!(std::fs::read(source).unwrap(), b"hello");
    assert_eq!(items[0]["text"], "What is this?");
    assert_eq!(items[0]["imageSources"].as_array().unwrap().len(), 1);
    assert_eq!(items[1]["messageId"], "image-only");
    assert_eq!(items[1]["text"], "");
    assert_eq!(items[1]["imageSources"], json!([source]));
    assert_eq!(items[2]["text"], "Linked\n[Image attachment]");
    assert!(items[2].get("imageSources").is_none());
    assert!(!json!(items).to_string().contains("aGVsbG8="));
    // The hidden record's picture is never written.
    assert_eq!(
        std::fs::read_dir(root.path().join("images"))
            .unwrap()
            .count(),
        1
    );
}

fn tool_pair(name: &str, input: &Value, user: &Value) -> Value {
    let mut stream = streaming::Stream::default();
    stream
        .record(
            &json!({"type":"assistant","uuid":"tools","message":{"id":"api","content":[
            {"type":"tool_use","id":"call","name":name,"input":input}]}}),
        )
        .unwrap();
    stream.record(user).unwrap();
    stream
        .events
        .iter()
        .rev()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => Some(entry.item["detail"].clone()),
            _ => None,
        })
        .unwrap()
}

fn user_result(field: &str, result: Value) -> Value {
    let mut record = json!({"type":"user","uuid":"results","message":{"content":[
        {"type":"tool_result","tool_use_id":"call","content":"ok"}]}});
    if !result.is_null() {
        record[field] = result;
    }
    record
}

fn update_result(kind: &str) -> Value {
    json!({"type":kind,"filePath":"/tmp/a.rs","structuredPatch":[
        {"oldStart":3,"oldLines":2,"newStart":3,"newLines":3,"lines":[" a","-b","+c","+d"]}]})
}

#[test]
fn completed_edits_carry_the_exact_native_patch_from_live_and_transcript_records() {
    let input = json!({"file_path":"/tmp/a.rs","old_string":"b","new_string":"c\nd"});
    for field in ["tool_use_result", "toolUseResult"] {
        let detail = tool_pair("Edit", &input, &user_result(field, update_result("update")));
        assert_eq!(detail["type"], "edit");
        assert_eq!(detail["unifiedDiff"], "@@ -3,2 +3,3 @@\n a\n-b\n+c\n+d");
        assert!(detail.get("oldString").is_none());
    }
}

#[test]
fn overwriting_writes_become_edits_and_new_files_stay_writes() {
    let input = json!({"file_path":"/tmp/a.rs","content":"abc"});
    let update = tool_pair(
        "Write",
        &input,
        &user_result("tool_use_result", update_result("update")),
    );
    assert_eq!(update["type"], "edit");
    assert!(update["unifiedDiff"].is_string());
    let create = tool_pair(
        "Write",
        &input,
        &user_result("toolUseResult", update_result("create")),
    );
    assert_eq!(create["type"], "write");
    assert_eq!(create["content"], "abc");
}

#[test]
fn missing_native_results_keep_the_input_detail() {
    let input = json!({"file_path":"/tmp/a.rs","content":"abc"});
    let detail = tool_pair("Write", &input, &user_result("toolUseResult", Value::Null));
    assert_eq!(detail["type"], "write");
    let edit = json!({"file_path":"/tmp/a.rs","old_string":"a","new_string":"b"});
    let detail = tool_pair(
        "Edit",
        &edit,
        &user_result("toolUseResult", json!({"filePath":"/tmp/a.rs"})),
    );
    assert!(detail.get("unifiedDiff").is_none());
}

#[test]
fn oversized_edits_with_a_patch_stay_under_the_item_limit() {
    let big = "x".repeat(300 * 1024);
    let lines = vec![format!("+{}", "y".repeat(1000)); 300];
    let result = json!({"type":"update","filePath":"/tmp/a.rs","structuredPatch":[
        {"oldStart":1,"oldLines":1,"newStart":1,"newLines":300,"lines":lines}]});
    let detail = tool_pair(
        "Edit",
        &json!({"file_path":"/tmp/a.rs","old_string":big,"new_string":big}),
        &user_result("toolUseResult", result),
    );
    assert!(detail["unifiedDiff"].as_str().unwrap().len() <= 96 * 1024);
    assert!(detail.get("oldString").is_none());
}

#[test]
fn escape_heavy_edits_with_a_patch_still_record() {
    let heavy = "\"\t\\".repeat(11 * 1024);
    let lines = vec![format!("+{}", "\"\t\\\u{1}".repeat(300)); 300];
    let result = json!({"type":"update","filePath":"/tmp/a.rs","structuredPatch":[
        {"oldStart":1,"oldLines":1,"newStart":1,"newLines":300,"lines":lines}]});
    let detail = tool_pair(
        "Edit",
        &json!({"file_path":"/tmp/a.rs","old_string":heavy,"new_string":heavy}),
        &user_result("toolUseResult", result),
    );
    assert!(detail["unifiedDiff"].is_string());
}

#[test]
fn absorbed_mid_turn_steers_replay_with_source_uuid_and_hide_synthetic_closures() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let mut stream = streaming::Stream::replay(images);
    let steer_uuid = uuid::Uuid::new_v4().to_string();
    let image_steer_uuid = uuid::Uuid::new_v4().to_string();
    stream
        .record(&json!({
            "type": "attachment",
            "uuid": "att-steer",
            "isSidechain": false,
            "attachment": {
                "type": "queued_command",
                "commandMode": "prompt",
                "rowSource": "local",
                "source_uuid": steer_uuid,
                "prompt": "steer mid turn"
            }
        }))
        .unwrap();
    stream
        .record(&json!({
            "type": "attachment",
            "uuid": "att-blocks",
            "isSidechain": false,
            "attachment": {
                "type": "queued_command",
                "commandMode": "prompt",
                "rowSource": "local",
                "source_uuid": image_steer_uuid,
                "prompt": [
                    {"type": "text", "text": "with picture"},
                    {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": "aGVsbG8="}}
                ]
            }
        }))
        .unwrap();
    // Non-user queued_command attachments (task notifications and peer hand-backs) stay hidden.
    stream
        .record(&json!({
            "type": "attachment",
            "uuid": "att-peer",
            "isSidechain": false,
            "attachment": {
                "type": "queued_command",
                "commandMode": "prompt",
                "origin": {"kind": "peer"},
                "isMeta": true,
                "source_uuid": uuid::Uuid::new_v4().to_string(),
                "prompt": "<agent-message from=\"a1\">handback</agent-message>"
            }
        }))
        .unwrap();
    // Synthetic closing assistant placeholder stays hidden, while API errors remain visible.
    stream
        .record(&json!({
            "type": "assistant",
            "uuid": "closing-1",
            "isApiErrorMessage": false,
            "message": {
                "id": "msg-closing",
                "model": "<synthetic>",
                "stop_reason": "stop_sequence",
                "content": [{"type": "text", "text": "No response requested."}]
            }
        }))
        .unwrap();
    stream
        .record(&json!({
            "type": "assistant",
            "uuid": "api-err-1",
            "isApiErrorMessage": true,
            "message": {
                "id": "msg-err",
                "model": "<synthetic>",
                "stop_reason": "stop_sequence",
                "content": [{"type": "text", "text": "API Error: Connection lost"}]
            }
        }))
        .unwrap();

    let items: Vec<_> = stream
        .events
        .into_iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => Some((entry.key, entry.item)),
            _ => None,
        })
        .collect();
    assert_eq!(items.len(), 3);
    assert_eq!(items[0].0, format!("native:claude:{steer_uuid}"));
    assert_eq!(items[0].1["type"], "user_message");
    assert_eq!(items[0].1["messageId"], steer_uuid);
    assert_eq!(items[0].1["text"], "steer mid turn");
    assert_eq!(items[1].0, format!("native:claude:{image_steer_uuid}"));
    assert_eq!(items[1].1["text"], "with picture");
    assert_eq!(items[1].1["imageSources"].as_array().unwrap().len(), 1);
    assert_eq!(items[2].1["type"], "assistant_message");
    assert_eq!(items[2].1["text"], "API Error: Connection lost");
}
