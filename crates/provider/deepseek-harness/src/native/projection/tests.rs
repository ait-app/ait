use super::*;

#[test]
fn native_todo_writes_replay_with_stable_keys_and_reset_with_the_native_turn() {
    // @deepseek-ai/dsh-tool-todo appends todo/write independently of tool receipts.
    let events = [
        json!({"type":"turn/start","data":{"turn":1}}),
        json!({"type":"todo/write","data":{"todos":[{"content":"Build","status":"in_progress"}]}}),
        json!({"type":"todo/write","data":{"todos":[{"content":"Build","status":"completed"}]}}),
        json!({"type":"turn/start","data":{"turn":2}}),
        json!({"type":"todo/write","data":{"todos":[]}}),
    ];
    let replay = || {
        let mut stream = Stream::default();
        let mut tools = BTreeMap::new();
        for (index, event) in events.iter().enumerate() {
            let mut event = event.clone();
            event["seq"] = json!(index + 1);
            event["time"] =
                json!(1_700_000_000_000_i64 + i64::try_from(index).expect("fixture index"));
            apply(&mut stream, &mut tools, &event, "session").unwrap();
        }
        stream
            .events
            .into_iter()
            .map(|event| match event {
                AgentTurnEvent::Timeline(entry) => entry,
                other => panic!("unexpected event: {other:?}"),
            })
            .collect::<Vec<_>>()
    };
    let first = replay();
    assert_eq!(first, replay());
    assert_eq!(first.len(), 4);
    assert_eq!(first[0].key, "native:dsh:v2:session:event:2:0");
    assert_eq!(first[0].item["items"][0]["status"], "in_progress");
    assert_eq!(first[1].item["items"][0]["completed"], true);
    assert_eq!(first[2].item, json!({"type":"todo","items":[]}));
    assert_eq!(first[2].turn_id.as_deref(), Some("dsh:session:2"));
    assert_eq!(first[3].item, json!({"type":"todo","items":[]}));
}

#[test]
fn unfinished_native_compaction_fails_at_turn_end_and_malformed_owner_is_rejected() {
    let mut stream = Stream::default();
    let mut tools = BTreeMap::new();
    for (seq, kind) in [(1, "compaction/start"), (2, "turn/end")] {
        apply(
            &mut stream,
            &mut tools,
            &json!({
                "seq":seq, "time":1_700_000_000_000_i64, "type":kind,
                "data":{"turn":1,"compactionId":"open"}
            }),
            "session",
        )
        .unwrap();
    }
    let statuses: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => entry.item["status"].as_str(),
            _ => None,
        })
        .collect();
    assert_eq!(statuses, ["loading", "failed"]);
    assert!(
        apply(
            &mut stream,
            &mut tools,
            &json!({
                "seq":3, "time":1_700_000_000_000_i64, "type":"compaction/start",
                "data":{"turn":"invalid","compactionId":"malformed"}
            }),
            "session"
        )
        .is_err()
    );
}

#[test]
fn older_compaction_journals_pair_by_opening_sequence_without_reusing_a_turn_identity() {
    let mut stream = Stream::default();
    let mut tools = BTreeMap::new();
    for (seq, kind) in [
        (1, "compaction/start"),
        (2, "compaction/end"),
        (3, "compaction/start"),
        (4, "compaction/end"),
    ] {
        apply(
            &mut stream,
            &mut tools,
            &json!({"seq":seq,"time":1_700_000_000_000_i64,
                "type":kind,"data":{"turn":1}}),
            "session",
        )
        .unwrap();
    }
    let ids: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => entry.item["compactionId"].as_str(),
            _ => None,
        })
        .collect();
    assert_eq!(
        ids,
        [
            "dsh:session:1",
            "dsh:session:1",
            "dsh:session:3",
            "dsh:session:3"
        ]
    );
}

#[test]
fn native_compaction_brackets_preserve_identity_time_trigger_and_failure() {
    for (turn, terminal) in [(json!(1), "completed"), (Value::Null, "failed")] {
        let mut stream = Stream::default();
        let mut tools = BTreeMap::new();
        let mut data = json!({"turn":turn,"compactionId":"compact"});
        for (seq, kind) in [(1, "compaction/start"), (2, "compaction/end")] {
            if seq == 2 && terminal == "failed" {
                data["error"] = json!("private native error");
            }
            apply(
                &mut stream,
                &mut tools,
                &json!({"seq":seq,"time":1_700_000_000_000_i64,
                    "type":kind,"data":data}),
                "session",
            )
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
        assert_eq!(entries[0].key, "native:dsh:v2:session:event:1:0");
        assert_eq!(entries[1].key, "native:dsh:v2:session:event:2:0");
        assert_eq!(entries[0].item["status"], "loading");
        assert_eq!(entries[1].item["status"], terminal);
        assert_eq!(
            entries[1].item["trigger"],
            if turn.is_null() { "manual" } else { "auto" }
        );
        assert!(!entries[1].item.to_string().contains("private native error"));
    }
}

fn tool_stream() -> (Stream, BTreeMap<String, Value>) {
    let mut stream = Stream::default();
    let mut tools = BTreeMap::new();
    apply(
        &mut stream,
        &mut tools,
        &json!({"seq":1,"time":1_700_000_000_000_i64,
        "type":"tool/call","data":{"callId":"call-1","name":"write","arguments":"{}","turn":1}}),
        "session",
    )
    .unwrap();
    stream.events.clear();
    (stream, tools)
}

#[test]
fn native_and_legacy_tool_results_keep_identity_output_and_error_status() {
    for failed in [false, true] {
        for legacy in [false, true] {
            let (mut stream, mut tools) = tool_stream();
            let content = json!([{"type":"text","text":"native result"}]);
            let result = json!({"toolCallId":"call-1","isError":failed,"content":content});
            let message = if legacy {
                json!({"content":[result]})
            } else {
                result
            };
            apply(
                &mut stream,
                &mut tools,
                &json!({"seq":2,"time":1_700_000_000_001_i64,
                "type":"tool/result","data":{"turn":1,"message":message}}),
                "session",
            )
            .unwrap();
            let entry = stream
                .events
                .iter()
                .find_map(|event| match event {
                    AgentTurnEvent::Timeline(entry) if entry.item["type"] == "tool_call" => {
                        Some(entry)
                    }
                    _ => None,
                })
                .unwrap();
            assert_eq!(entry.key, "native:dsh:v2:session:tool:1:call-1");
            assert_eq!(
                entry.item["status"],
                if failed { "failed" } else { "completed" }
            );
            assert_eq!(entry.item["detail"]["output"], content);
        }
    }
}

#[test]
fn malformed_tool_results_cannot_complete_an_unrelated_call() {
    for message in [
        json!({"toolCallId":"unknown","content":[]}),
        json!({"toolCallId":null,"content":[]}),
        json!({"toolCallId":"call-1","content":null}),
        json!({"content":[{"type":"text","text":"missing identity"}]}),
    ] {
        let (mut stream, mut tools) = tool_stream();
        assert!(
            apply(
                &mut stream,
                &mut tools,
                &json!({"seq":2,"time":1_700_000_000_001_i64,
            "type":"tool/result","data":{"message":message}}),
                "session"
            )
            .is_err()
        );
    }
}

fn file_events(events: &[Value]) -> Vec<NativeItem> {
    stream_events(events)
        .into_iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }
                if entry.item["type"] == "tool_call" =>
            {
                Some(entry)
            }
            _ => None,
        })
        .collect()
}

fn stream_events(events: &[Value]) -> Vec<AgentTurnEvent> {
    let mut stream = Stream::default();
    let mut tools = BTreeMap::new();
    for (index, event) in events.iter().enumerate() {
        let mut event = event.clone();
        event["seq"] = json!(index + 1);
        event["time"] = json!(1_700_000_000_000_i64 + i64::try_from(index).unwrap());
        apply(&mut stream, &mut tools, &event, "session").unwrap();
    }
    stream.events.into_iter().collect()
}

fn call(id: &str, name: &str, arguments: &Value) -> Value {
    json!({"type":"tool/call","data":{"turn":1,"callId":id,"name":name,
        "arguments":arguments.to_string()}})
}

fn result(id: &str, meta: &Value) -> Value {
    json!({"type":"tool/result","data":{"turn":1,"meta":meta,"message":{
        "toolCallId":id,"isError":false,"content":[{"type":"text","text":"done"}]}}})
}

#[test]
fn file_tools_project_typed_details_while_running_and_when_completed() {
    let input = json!({"file_path":"src/lib.rs","old_string":"a","new_string":"b"});
    let meta = json!({"path":"/repo/src/lib.rs","diffs":[
        {"path":"/repo/src/lib.rs","oldText":"a","newText":"b"}]});
    let items = file_events(&[call("e1", "edit", &input), result("e1", &meta)]);
    assert_eq!(items.len(), 2);
    assert_eq!(items[0].item["status"], "running");
    assert_eq!(items[0].item["detail"]["filePath"], "src/lib.rs");
    assert_eq!(items[0].item["detail"]["oldString"], "a");
    assert_eq!(items[1].item["status"], "completed");
    assert_eq!(items[1].item["detail"]["filePath"], "/repo/src/lib.rs");
    assert_eq!(
        items[1].item["detail"]["unifiedDiff"],
        "@@ -1,1 +1,1 @@\n-a\n+b"
    );
    assert_eq!(items[1].key, items[0].key);
}

#[test]
fn oversized_write_keeps_its_path_and_a_bounded_content_preview() {
    let input = json!({"file_path":"/repo/big.txt","content":"x".repeat(40 * 1024)});
    let items = file_events(&[call("w1", "write", &input)]);
    let detail = &items[0].item["detail"];
    assert_eq!(detail["type"], "write");
    assert_eq!(detail["filePath"], "/repo/big.txt");
    assert_eq!(detail["content"].as_str().unwrap().len(), 32 * 1024);
}

#[test]
fn apply_patch_rows_use_file_suffixed_identities_and_replace_running_rows() {
    let patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Update File: b.txt\n@@\n-y\n+z\n\
*** End Patch";
    let meta = json!({"stopped":false,"diffs":[{"path":"/r/b.txt","oldText":"y","newText":"z"}]});
    let items = file_events(&[
        call("p1", "apply_patch", &json!({"input":patch})),
        result("p1", &meta),
    ]);
    let ids: Vec<_> = items
        .iter()
        .map(|e| e.item["callId"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["p1", "p1:file:1", "p1", "p1:file:1"]);
    assert_eq!(items[3].key, format!("{}:file:1", items[2].key));
    assert_eq!(items[2].item["detail"]["filePath"], "/r/a.txt");
    assert_eq!(items[3].item["detail"]["filePath"], "/r/b.txt");
    assert_eq!(items[3].item["status"], "completed");
}

#[test]
fn unrecognized_tools_stay_unknown() {
    let items = file_events(&[call("t1", "bash", &json!({"command":"ls"}))]);
    assert_eq!(items[0].item["detail"]["type"], "unknown");
}

#[test]
fn running_patch_rows_have_distinct_observations() {
    let patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Delete File: b.txt\n*** End Patch";
    let observations: Vec<_> = stream_events(&[call("p1", "apply_patch", &json!({"input":patch}))])
        .into_iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Progress { observation, .. } => Some(observation),
            _ => None,
        })
        .collect();
    assert_eq!(observations.len(), 2);
    assert_ne!(observations[0], observations[1]);
}

#[test]
fn a_stopped_patch_settles_every_running_row() {
    let patch = "*** Begin Patch\n*** Add File: a.txt\n+x\n*** Delete File: b.txt\n\
*** Delete File: c.txt\n*** End Patch";
    let stopped = json!({"type":"tool/result","data":{"turn":1,"meta":{"stopped":true},"message":{
        "toolCallId":"p1","isError":false,"content":[{"type":"text","text":
        "Patch stopped after 1 of 3 operations.\nCompleted:\nA a.txt\n\
Not executed:\n- operation 2"}]}}});
    let items = file_events(&[call("p1", "apply_patch", &json!({"input":patch})), stopped]);
    let last: BTreeMap<_, _> = items
        .iter()
        .map(|item| {
            (
                item.item["callId"].as_str().unwrap(),
                item.item["status"].clone(),
            )
        })
        .collect();
    assert_eq!(last["p1"], "completed");
    assert_eq!(last["p1:file:1"], "failed");
    assert_eq!(last["p1:file:2"], "failed");
}
