use super::*;

#[test]
fn compatible_native_todo_tools_publish_confirmed_snapshots_without_overriding_native_plans() {
    let replay = |status: &str, native: bool| {
        let mut stream = Stream::for_turn(ImageStore::default(), "turn".into());
        stream
            .update(
                &json!({"sessionUpdate":"tool_call","toolCallId":"todo-tool",
            "title":"update_plan","status":"pending","rawInput":{"plan":[
                {"step":"1. Build","status":"in_progress"}]}}),
            )
            .unwrap();
        if native {
            stream
                .update(&json!({"sessionUpdate":"plan","entries":[]}))
                .unwrap();
        }
        stream
            .update(
                &json!({"sessionUpdate":"tool_call_update","toolCallId":"todo-tool",
            "status":status}),
            )
            .unwrap();
        stream
            .events
            .into_iter()
            .filter_map(|event| match event {
                AgentTurnEvent::Timeline(entry) => Some(entry),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let completed = replay("completed", false);
    assert_eq!(completed.len(), 2);
    assert_eq!(completed[0].item["type"], "tool_call");
    assert_eq!(completed[1].item["items"][0]["text"], "1. Build");
    assert_eq!(completed[1].key, replay("completed", false)[1].key);
    assert_eq!(replay("failed", false).len(), 1);
    let native = replay("completed", true);
    assert_eq!(native.len(), 2);
    assert_eq!(native[0].item, json!({"type":"todo","items":[]}));
    assert_eq!(native[1].item["type"], "tool_call");
}

#[test]
fn acp_plan_snapshots_are_provider_independent_and_replay_in_native_order() {
    let updates = [
        json!({"sessionUpdate":"user_message_chunk","messageId":"input","content":{"type":"text","text":"Work"}}),
        json!({"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"Starting"}}),
        json!({"sessionUpdate":"plan","entries":[{"content":"Build","status":"in_progress"}]}),
        json!({"sessionUpdate":"plan","entries":[]}),
        json!({"sessionUpdate":"plan","entries":[{"content":"Build","status":"in_progress"}]}),
    ];
    let replay = || {
        let mut stream = Stream::default();
        for update in &updates {
            stream.update(update).unwrap();
        }
        stream
            .events
            .into_iter()
            .filter_map(|event| match event {
                AgentTurnEvent::Timeline(entry) => Some(entry),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let first = replay();
    let second = replay();
    assert_eq!(
        first.iter().map(|entry| &entry.key).collect::<Vec<_>>(),
        second.iter().map(|entry| &entry.key).collect::<Vec<_>>()
    );
    assert_eq!(first.len(), 5);
    assert_eq!(first[1].item["text"], "Starting");
    assert_eq!(first[2].item, first[4].item);
    assert_ne!(first[2].key, first[4].key);
    assert_eq!(first[3].item, json!({"type":"todo","items":[]}));
    assert!(
        first
            .iter()
            .all(|entry| entry.turn_id.as_deref() == Some("input"))
    );
}

#[test]
fn plan_identity_is_scoped_to_each_native_turn_in_live_and_history_streams() {
    let mut history = Stream::default();
    for id in ["first", "second"] {
        history
            .update(&json!({"sessionUpdate":"user_message_chunk","messageId":id,
            "content":{"type":"text","text":"Work"}}))
            .unwrap();
        history
            .update(&json!({"sessionUpdate":"plan","entries":[
            {"content":"Build","status":"pending"}]}))
            .unwrap();
        history
            .update(&json!({"sessionUpdate":"plan","entries":[]}))
            .unwrap();
    }
    let history_keys = history
        .events
        .into_iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "todo" => Some(entry.key),
            _ => None,
        })
        .collect::<Vec<_>>();
    let mut live_keys = Vec::new();
    for id in ["first", "second"] {
        let mut live = Stream::for_turn(ImageStore::default(), id.into());
        live.update(&json!({"sessionUpdate":"plan","entries":[
            {"content":"Build","status":"pending"}]}))
            .unwrap();
        live.update(&json!({"sessionUpdate":"plan","entries":[]}))
            .unwrap();
        live_keys.extend(live.events.into_iter().filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => Some(entry.key),
            _ => None,
        }));
    }
    assert_eq!(history_keys, live_keys);
    assert_ne!(history_keys[0], history_keys[2]);
}

#[test]
fn native_usage_keeps_positive_counts_and_compaction_reductions_without_claiming_zero() {
    let mut stream = Stream::default();
    for used in [629_883, 12_000, 0] {
        stream
            .update(&json!({"sessionUpdate":"usage_update", "used":used,
                "size":1_000_000, "cost":{"currency":"USD", "amount":0.02}}))
            .unwrap();
        let Some(AgentTurnEvent::Usage(usage)) = stream.events.pop_front() else {
            panic!("usage snapshot");
        };
        assert_eq!(usage.context_window_used_tokens, (used > 0).then_some(used));
        assert_eq!(usage.context_window_max_tokens, Some(1_000_000));
        assert_eq!(usage.total_cost_usd, Some(0.02));
    }
}

#[test]
fn native_compaction_markers_are_visible_and_pair_by_identity() {
    for terminal in ["completed", "failed"] {
        let mut stream = Stream::default();
        stream
            .update(&json!({"sessionUpdate":"session_info_update",
            "_meta":{"opencode/compaction":{"messageId":"future","status":"future"}}}))
            .unwrap();
        assert!(stream.events.is_empty());
        for status in ["started", "started", terminal, terminal] {
            stream
                .update(&json!({"sessionUpdate":"session_info_update",
                "_meta":{"opencode/compaction":{"messageId":"compact","status":status,
                    "reason":"manual"}}}))
                .unwrap();
        }
        let entries: Vec<_> = stream
            .events
            .into_iter()
            .map(|event| {
                let AgentTurnEvent::Timeline(entry) = event else {
                    panic!("compaction marker")
                };
                entry
            })
            .collect();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].item["status"], "loading");
        assert_eq!(entries[1].item["status"], terminal);
        assert_eq!(entries[0].item["trigger"], "manual");
        assert_eq!(
            entries[0].item["compactionId"],
            entries[1].item["compactionId"]
        );
        assert_ne!(entries[0].key, entries[1].key);
    }
}

#[test]
fn compaction_terminal_history_and_native_interruption_do_not_leave_loading_markers() {
    let mut stream = Stream::default();
    for (id, status) in [("history", "completed"), ("open", "started")] {
        stream
            .update(&json!({"sessionUpdate":"session_info_update",
            "_meta":{"opencode/compaction":{"messageId":id,"status":status,
                "reason":"auto"}}}))
            .unwrap();
    }
    stream.finish_compactions();
    let statuses: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => entry.item["status"].as_str(),
            _ => None,
        })
        .collect();
    assert_eq!(statuses, ["completed", "loading", "failed"]);
}

#[test]
fn wrapped_native_output_is_unwrapped_before_utf8_bounding() {
    let output = "文".repeat(100_000);
    let mut stream = Stream::default();
    for update in [
        json!({"sessionUpdate":"tool_call","toolCallId":"shell","kind":"execute","title":"pwd","status":"pending","rawInput":{"command":"pwd"}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"shell","status":"completed","rawOutput":{"metadata":{"exit":0},"output":output}}),
    ] {
        stream.update(&update).unwrap();
    }
    for event in stream.events {
        let (AgentTurnEvent::Progress { entry, .. } | AgentTurnEvent::Timeline(entry)) = event
        else {
            continue;
        };
        if entry.item["status"] == "running" {
            assert!(entry.item["detail"].get("output").is_none());
        } else {
            let text = entry.item["detail"]["output"].as_str().unwrap();
            assert!(text.starts_with("文文"));
            assert!(text.contains("Output truncated"));
            assert!(!text.contains("metadata"));
        }
        assert!(serde_json::to_vec(&entry).unwrap().len() < 768 * 1024);
    }
}

#[test]
fn native_content_text_is_bounded_without_turning_it_into_json_or_hiding_failures() {
    for (status, text) in [
        ("completed", "文".repeat(100_000)),
        ("failed", "Permission denied".into()),
    ] {
        let mut stream = Stream::default();
        stream.update(&json!({"sessionUpdate":"tool_call","toolCallId":"shell","kind":"execute","title":"pwd","status":"pending","rawInput":{"command":"pwd"}})).unwrap();
        stream.update(&json!({"sessionUpdate":"tool_call_update","toolCallId":"shell","status":status,
            "rawOutput":{"metadata":{}},"content":[{"type":"content","content":{"type":"text","text":text}}]})).unwrap();
        let entry = stream
            .events
            .into_iter()
            .find_map(|event| {
                if let AgentTurnEvent::Timeline(entry) = event {
                    Some(entry)
                } else {
                    None
                }
            })
            .unwrap();
        let output = entry.item["detail"]["output"].as_str().unwrap();
        assert!(text.starts_with(output.split('\n').next().unwrap()));
        assert!(serde_json::to_vec(&entry).unwrap().len() < 768 * 1024);
        if status == "failed" {
            assert_eq!(entry.item["error"], text);
        }
    }
}

#[test]
fn long_utf8_text_is_split_deterministically_without_losing_the_terminal_message() {
    let text = "文".repeat(100_000);
    let mut stream = Stream::default();
    stream.update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":text}})).unwrap();
    stream.flush();
    assert_eq!(stream.last_message.as_deref(), Some(text.as_str()));
    let items = stream
        .events
        .into_iter()
        .filter_map(|event| {
            if let AgentTurnEvent::Timeline(entry) = event {
                Some(entry)
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    assert_eq!(items.len(), 4);
    assert_eq!(
        items
            .iter()
            .map(|entry| entry.item["text"].as_str().unwrap())
            .collect::<String>(),
        text
    );
    for item in &items {
        assert!(serde_json::to_vec(item).unwrap().len() < 768 * 1024);
    }
    let mut chunked = Stream::default();
    for chunk in ["文".repeat(30_000), "文".repeat(70_000)] {
        chunked.update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":chunk}})).unwrap();
    }
    chunked.flush();
    let replay = chunked
        .events
        .into_iter()
        .filter_map(|event| {
            if let AgentTurnEvent::Timeline(entry) = event {
                Some(entry)
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    assert_eq!(
        items
            .iter()
            .map(|entry| (&entry.key, &entry.item))
            .collect::<Vec<_>>(),
        replay
            .iter()
            .map(|entry| (&entry.key, &entry.item))
            .collect::<Vec<_>>()
    );
}

#[test]
fn image_uri_replay_preserves_native_links_without_reading_project_files() {
    let mut stream = Stream::default();
    stream.update(&json!({"sessionUpdate":"user_message_chunk","messageId":"user","content":{"type":"image","mimeType":"image/png","uri":"file:///work/image.png"}})).unwrap();
    stream.flush();
    let item = stream
        .events
        .into_iter()
        .find_map(|event| {
            if let AgentTurnEvent::Timeline(entry) = event {
                Some(entry)
            } else {
                None
            }
        })
        .unwrap();
    assert!(
        item.item["text"]
            .as_str()
            .unwrap()
            .contains("/work/image.png")
    );
}

#[test]
fn acp_tools_keep_native_order_between_commentary_and_final_text() {
    let mut stream = Stream::default();
    for update in [
        json!({"sessionUpdate":"agent_message_chunk","messageId":"before","content":{"type":"text","text":"Before"}}),
        json!({"sessionUpdate":"tool_call","toolCallId":"tool","title":"read","kind":"read","status":"pending","rawInput":{"path":"file"}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"tool","status":"completed","rawOutput":"Output"}),
        json!({"sessionUpdate":"agent_message_chunk","messageId":"after","content":{"type":"text","text":"After"}}),
    ] {
        stream.update(&update).unwrap();
    }
    stream.flush();
    assert!(stream.events.iter().any(|event| matches!(event, AgentTurnEvent::Progress { entry, .. } if entry.item["type"] == "tool_call" && entry.item["status"] == "completed")));
    let items = stream
        .events
        .into_iter()
        .filter_map(|event| {
            if let AgentTurnEvent::Timeline(entry) = event {
                Some(entry)
            } else {
                None
            }
        })
        .collect::<Vec<_>>();
    assert_eq!(
        items
            .iter()
            .map(|entry| entry.item["type"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["assistant_message", "tool_call", "assistant_message"]
    );
    assert_eq!(stream.last_message.as_deref(), Some("After"));
}

#[test]
fn a_user_turn_without_assistant_text_does_not_reuse_a_previous_answer() {
    let mut stream = Stream::default();
    stream.update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"old","content":{"type":"text","text":"Previous answer"}})).unwrap();
    stream.update(&json!({"sessionUpdate":"user_message_chunk","messageId":"new","content":{"type":"text","text":"Next input"}})).unwrap();
    stream.flush();
    assert!(stream.last_message.is_none());
}

#[test]
fn json_escaped_text_segments_fit_the_persisted_timeline_budget() {
    let mut stream = Stream::default();
    stream.update(&json!({"sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"\0".repeat(160_000)}})).unwrap();
    stream.flush();
    let timeline = provider::testing::memory_timeline().unwrap();
    let mut count = 0;
    for event in stream.events {
        if let AgentTurnEvent::Timeline(entry) = event {
            provider::testing::append_timeline(&timeline, "escaped-text", "opencode", &[entry])
                .unwrap();
            count += 1;
        }
    }
    assert_eq!(count, 2);
}

fn tool_rows(stream: Stream) -> Vec<(String, Value)> {
    stream
        .events
        .into_iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "tool_call" => {
                Some((entry.key, entry.item))
            }
            _ => None,
        })
        .collect()
}

#[test]
fn a_patch_over_the_preview_budget_lists_every_file_with_stable_ids() {
    let big = "line\n".repeat(20_000);
    let mut stream = Stream::default().with_cwd("/work");
    for update in [
        json!({"sessionUpdate":"tool_call","toolCallId":"p","kind":"edit",
            "title":"apply_patch","status":"in_progress","rawInput":{"patchText":"x"}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"p","status":"completed",
            "content":[
                {"type":"diff","path":"/work/a","oldText":big,"newText":big.replace("line","LINE")},
                {"type":"diff","path":"/work/b","oldText":null,"newText":"1\n"}],
            "rawOutput":{"metadata":{"files":[
                {"file":"a","patch":"@@ -1 +1 @@\n-line\n+LINE\n","status":"modified"},
                {"file":"b","patch":"@@ -0,0 +1 @@\n+1\n","status":"added"}]}}}),
    ] {
        stream.update(&update).unwrap();
    }
    let observed: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Progress { entry, .. } => Some(entry.key.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(observed.len(), 3);
    let rows = tool_rows(stream);
    let keys: Vec<_> = rows.iter().map(|(key, _)| key.as_str()).collect();
    assert_eq!(
        keys,
        [
            "native:opencode:acp-v1:tool:p",
            "native:opencode:acp-v1:tool:p:file:1"
        ]
    );
    assert_eq!(observed[0], keys[0]);
    assert_eq!(rows[0].1["callId"], "p");
    assert_eq!(rows[0].1["detail"]["type"], "edit");
    assert!(rows[0].1["detail"]["unifiedDiff"].is_string());
    assert_eq!(rows[1].1["callId"], "p:file:1");
    assert_eq!(rows[1].1["detail"]["type"], "write");
}

#[test]
fn a_replayed_patch_without_diff_blocks_keeps_every_file_and_id() {
    let mut stream = Stream::default().with_cwd("/work");
    stream
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"p","kind":"edit",
            "title":"apply_patch","status":"completed","locations":[{"path":"/work/a"}],
            "rawInput":{"patchText":"x"},
            "rawOutput":{"metadata":{"files":[
                {"file":"a","patch":"@@ -1 +1 @@\n-1\n+2\n","status":"modified"},
                {"file":"b","patch":"@@ -0,0 +1 @@\n+1\n","status":"added"}]}}}),
        )
        .unwrap();
    let rows = tool_rows(stream);
    let ids: Vec<_> = rows
        .iter()
        .map(|(_, item)| item["callId"].clone())
        .collect();
    assert_eq!(ids, ["p", "p:file:1"]);
    assert_eq!(rows[0].1["detail"]["filePath"], "/work/a");
    assert_eq!(rows[1].1["detail"]["filePath"], "/work/b");
    assert_eq!(rows[1].1["detail"]["type"], "write");
    assert_eq!(rows[1].1["detail"]["content"], "1\n");
}

#[test]
fn escaped_control_bytes_in_file_rows_fit_the_persisted_timeline_budget() {
    let dense = "\u{1}".repeat(200_000);
    let mut stream = Stream::default().with_cwd("/w");
    for update in [
        json!({"sessionUpdate":"tool_call","toolCallId":"w","kind":"edit","title":"write",
            "status":"completed","rawInput":{"path":"/w/f","content":dense}}),
        json!({"sessionUpdate":"tool_call","toolCallId":"e","kind":"edit","title":"edit",
            "status":"completed",
            "content":[{"type":"diff","path":"/w/f",
                "oldText":"\u{1}".repeat(20_000),"newText":"\u{2}".repeat(20_000)}],
            "rawOutput":{"metadata":{"files":[{"file":"f","patch":dense}]}}}),
    ] {
        stream.update(&update).unwrap();
    }
    let timeline = provider::testing::memory_timeline().unwrap();
    let mut count = 0;
    for event in stream.events {
        if let AgentTurnEvent::Timeline(entry) = event {
            provider::testing::append_timeline(&timeline, "escaped-file", "opencode", &[entry])
                .unwrap();
            count += 1;
        }
    }
    assert_eq!(count, 2);
}

#[test]
fn a_write_over_the_preview_budget_keeps_its_path_across_running_and_completed_updates() {
    let content = "x".repeat(100_000);
    let mut stream = Stream::default();
    for update in [
        json!({"sessionUpdate":"tool_call","toolCallId":"w","kind":"edit","title":"write",
            "status":"pending","rawInput":{"path":"/w/f","content":content}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"w","status":"completed"}),
    ] {
        stream.update(&update).unwrap();
    }
    let rows = tool_rows(stream);
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].1["detail"]["type"], "write");
    assert_eq!(rows[0].1["detail"]["filePath"], "/w/f");
}
