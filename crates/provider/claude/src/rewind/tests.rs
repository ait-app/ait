use super::*;

#[test]
fn fork_remaps_transcript_chain_and_preserves_provider_messages_without_editing_source() {
    let user = Uuid::new_v4().to_string();
    let progress = Uuid::new_v4().to_string();
    let assistant = Uuid::new_v4().to_string();
    let records = vec![
        json!({"type":"user","uuid":user,"parentUuid":null,"sessionId":"source","timestamp":"2026-09-26T00:00:00Z","message":{"content":"first"}}),
        json!({"type":"progress","uuid":progress,"parentUuid":user}),
        json!({"type":"assistant","uuid":assistant,"parentUuid":progress,"logicalParentUuid":user,"agentName":"private-child","message":{"id":"api-id","content":[{"type":"text","text":"reply"}]}}),
        json!({"type":"assistant","uuid":"child","isSidechain":true}),
    ];
    let original = records.clone();
    let output = fork_records(&records, "source", "fork").unwrap();
    assert_eq!(records, original);
    assert_eq!(output.len(), 2);
    assert_ne!(output[0]["uuid"], user);
    assert_eq!(output[1]["parentUuid"], output[0]["uuid"]);
    assert_eq!(output[1]["logicalParentUuid"], output[0]["uuid"]);
    assert_eq!(output[1]["message"]["id"], "api-id");
    assert_eq!(output[0]["forkedFrom"]["messageUuid"], user);
    assert!(output[1].get("agentName").is_none());
    assert!(
        fork_records(
            &[original[0].clone(), original[0].clone()],
            "source",
            "fork"
        )
        .is_err()
    );
}

#[test]
fn explicit_empty_branch_can_be_recovered_without_claiming_another_missing_session() {
    let root = tempfile::tempdir().unwrap();
    let spec = AgentSessionSpec {
        provider: "claude".into(),
        cwd: root.path().to_str().unwrap().into(),
        config: StoredAgentConfig::default(),
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    let id = Uuid::new_v4().to_string();
    let branch = fresh(&id, &spec);
    let mut handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: id,
        native_handle: None,
        metadata: Some(branch.resume_metadata),
    };
    assert_eq!(
        fresh_history(&handle, &spec.cwd).unwrap().unwrap().entries,
        [] as [provider_core::protocol::timeline::NativeItem; 0]
    );
    assert!(fresh_history(&handle, "/different/missing").is_err());
    handle.metadata = None;
    assert!(fresh_history(&handle, &spec.cwd).unwrap().is_none());
}

fn test_client(root: &tempfile::TempDir) -> (ClaudeClient, AgentSessionSpec) {
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let cwd = root.path().join("work");
    std::fs::create_dir_all(&cwd).unwrap();
    let spec = AgentSessionSpec {
        provider: "claude".into(),
        cwd: cwd.canonicalize().unwrap().to_str().unwrap().into(),
        config: StoredAgentConfig::default(),
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    (client, spec)
}

fn write_transcript(client: &ClaudeClient, cwd: &str, session_id: &str, records: &[Value]) {
    let dir = history::project_dir(client, cwd).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{session_id}.jsonl"));
    let mut file = std::fs::File::create(path).unwrap();
    for record in records {
        serde_json::to_writer(&mut file, record).unwrap();
        file.write_all(b"\n").unwrap();
    }
}

#[test]
fn anchors_validate_evict_and_walk_chained_submissions() {
    let mut anchors = Anchors::default();
    let base = Uuid::new_v4().to_string();
    let first = Uuid::new_v4().to_string();
    let second = Uuid::new_v4().to_string();
    anchors.record(first.clone(), Some(base.clone()));
    anchors.record(second.clone(), Some(first.clone()));
    let restored = Anchors::restore(anchors.saved().as_ref()).unwrap();
    assert_eq!(restored, anchors);
    let mut confirmed = restored.clone();
    confirmed.confirm(&first);
    assert!(confirmed.lookup(&first).is_none());
    assert!(confirmed.lookup(&second).is_some());

    let records = vec![json!({
        "type": "assistant",
        "uuid": base,
        "isSidechain": false,
        "message": {"id": "m1", "content": [{"type": "text", "text": "ok"}]}
    })];
    assert_eq!(restored.resolve_in_records(&records, &second).unwrap(), 1);
    assert!(
        restored
            .resolve_in_records(&records, &Uuid::new_v4().to_string())
            .is_err()
    );

    let mut empty = Anchors::default();
    let p1 = Uuid::new_v4().to_string();
    let p2 = Uuid::new_v4().to_string();
    empty.record(p1.clone(), None);
    empty.record(p2.clone(), Some(p1));
    assert!(empty.resolve_empty(&p2));
    assert!(!empty.resolve_empty(&Uuid::new_v4().to_string()));

    // Evicts oldest entries beyond MAX_ANCHORS.
    let mut full = Anchors::default();
    let oldest = Uuid::new_v4().to_string();
    full.record(oldest.clone(), None);
    for _ in 0..MAX_ANCHORS {
        full.record(Uuid::new_v4().to_string(), None);
    }
    assert_eq!(full.entries.len(), MAX_ANCHORS);
    assert!(full.lookup(&oldest).is_none());

    // Rejects malformed, duplicate, or self-referential anchor payloads.
    let dup = Uuid::new_v4().to_string();
    for invalid in [
        json!([["not-a-uuid", null]]),
        json!([[dup, dup]]),
        json!([[dup, null], [dup, null]]),
    ] {
        assert!(Anchors::restore(Some(&invalid)).is_err(), "{invalid}");
    }
}

#[test]
fn conversation_rewinds_absorbed_mid_turn_steer_and_preserves_preceding_tool_result() {
    let root = tempfile::tempdir().unwrap();
    let (client, spec) = test_client(&root);
    let sid = Uuid::new_v4().to_string();
    let u1 = Uuid::new_v4().to_string();
    let a1 = Uuid::new_v4().to_string();
    let tr1 = Uuid::new_v4().to_string();
    let att1 = Uuid::new_v4().to_string();
    let steer1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let att2 = Uuid::new_v4().to_string();
    let steer2 = Uuid::new_v4().to_string();
    let a3 = Uuid::new_v4().to_string();
    let records = vec![
        json!({"type":"user","uuid":u1,"parentUuid":null,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:00Z","message":{"role":"user","content":"start"}}),
        json!({"type":"assistant","uuid":a1,"parentUuid":u1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:01Z","message":{"id":"m1","model":"claude-opus-5-6","stop_reason":"tool_use","content":[{"type":"tool_use","id":"call-1","name":"Bash","input":{"command":"echo ok"}}]}}),
        json!({"type":"user","uuid":tr1,"parentUuid":a1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:02Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"call-1","content":"ok","is_error":false}]}}),
        json!({"type":"attachment","uuid":att1,"parentUuid":tr1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:03Z","attachment":{"type":"queued_command","commandMode":"prompt","rowSource":"local","source_uuid":steer1,"prompt":"first steer"}}),
        json!({"type":"assistant","uuid":a2,"parentUuid":att1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:04Z","message":{"id":"m2","model":"claude-opus-5-6","stop_reason":"tool_use","content":[{"type":"tool_use","id":"call-2","name":"Bash","input":{"command":"echo 2"}}]}}),
        json!({"type":"user","uuid":Uuid::new_v4().to_string(),"parentUuid":a2,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:05Z","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"call-2","content":"2","is_error":false}]}}),
        json!({"type":"attachment","uuid":att2,"parentUuid":a2,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:06Z","attachment":{"type":"queued_command","commandMode":"prompt","rowSource":"local","source_uuid":steer2,"prompt":"second steer"}}),
        json!({"type":"assistant","uuid":a3,"parentUuid":att2,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:07Z","message":{"id":"m3","model":"claude-opus-5-6","stop_reason":"end_turn","content":[{"type":"text","text":"done"}]}}),
    ];
    write_transcript(&client, &spec.cwd, &sid, &records);
    let handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: sid,
        native_handle: None,
        metadata: None,
    };

    // Rewind to the second absorbed steer: keeps first steer and both completed tools, closes tail.
    let fork1 = conversation(&client, &handle, &spec, &steer2).unwrap();
    assert!(!fork1.active);
    assert!(fork1.entries.iter().any(|e| e.item["type"] == "tool_call"
        && e.item["callId"] == "call-2"
        && e.item["status"] == "completed"));
    assert!(
        !fork1
            .entries
            .iter()
            .any(|e| e.item["text"] == "second steer" || e.item["text"] == "No response requested.")
    );
    let remapped_steer1 = fork1
        .entries
        .iter()
        .find(|e| e.item["type"] == "user_message" && e.item["text"] == "first steer")
        .unwrap()
        .item["messageId"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_ne!(remapped_steer1, steer1);

    // Rewinding again on the fork to the remapped first steer also succeeds.
    let fork1_handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: fork1.descriptor.provider_handle_id,
        native_handle: None,
        metadata: None,
    };
    let fork2 = conversation(&client, &fork1_handle, &spec, &remapped_steer1).unwrap();
    assert!(!fork2.active);
    assert!(fork2.entries.iter().any(|e| e.item["type"] == "tool_call"
        && e.item["callId"] == "call-1"
        && e.item["status"] == "completed"));
    assert!(
        !fork2
            .entries
            .iter()
            .any(|e| e.item["text"] == "first steer")
    );
}

#[test]
fn conversation_rewinds_unabsorbed_steer_after_interrupted_tool_and_unwritten_first_prompt() {
    let root = tempfile::tempdir().unwrap();
    let (client, spec) = test_client(&root);
    let sid = Uuid::new_v4().to_string();
    let u1 = Uuid::new_v4().to_string();
    let a1 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let steer = Uuid::new_v4().to_string();
    let records = vec![
        json!({"type":"user","uuid":u1,"parentUuid":null,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:00Z","message":{"role":"user","content":"run tests"}}),
        json!({"type":"assistant","uuid":a1,"parentUuid":u1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:01Z","message":{"id":"m1","model":"claude-opus-5-6","stop_reason":"tool_use","content":[{"type":"text","text":"Working"}]}}),
        json!({"type":"assistant","uuid":a2,"parentUuid":a1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:02Z","message":{"id":"m1","model":"claude-opus-5-6","stop_reason":"tool_use","content":[{"type":"tool_use","id":"call-open","name":"Bash","input":{"command":"sleep 100"}}]}}),
        json!({"type":"queue-operation","operation":"enqueue","sessionId":sid,"timestamp":"2026-12-28T00:00:03Z","content":"unabsorbed steer"}),
    ];
    write_transcript(&client, &spec.cwd, &sid, &records);

    let mut anchors = Anchors::default();
    anchors.record(u1.clone(), None);
    anchors.record(steer.clone(), Some(a2));
    let handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: sid,
        native_handle: None,
        metadata: Some(BTreeMap::from([(
            ANCHORS.to_owned(),
            anchors.saved().unwrap(),
        )])),
    };

    let fork = conversation(&client, &handle, &spec, &steer).unwrap();
    assert!(!fork.active);
    assert!(
        fork.entries
            .iter()
            .any(|e| e.item["type"] == "assistant_message" && e.item["text"] == "Working")
    );
    assert!(fork.entries.iter().any(|e| e.item["type"] == "tool_call"
        && e.item["callId"] == "call-open"
        && e.item["status"] == "failed"));
    assert!(
        !fork
            .entries
            .iter()
            .any(|e| e.item["text"] == "No response requested.")
    );

    // Unwritten first prompt with no JSONL file on disk resolves to a fresh empty branch.
    let missing_sid = Uuid::new_v4().to_string();
    let first_prompt = Uuid::new_v4().to_string();
    let mut first_anchors = Anchors::default();
    first_anchors.record(first_prompt.clone(), None);
    let missing_handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: missing_sid,
        native_handle: None,
        metadata: Some(BTreeMap::from([(
            ANCHORS.to_owned(),
            first_anchors.saved().unwrap(),
        )])),
    };
    let branch = conversation(&client, &missing_handle, &spec, &first_prompt).unwrap();
    assert!(!branch.active);
    assert_eq!(
        branch.entries,
        [] as [provider_core::protocol::timeline::NativeItem; 0]
    );
    assert!(branch.resume_metadata.contains_key(FRESH));
    assert!(conversation(&client, &missing_handle, &spec, &Uuid::new_v4().to_string()).is_err());
}

#[test]
fn non_native_file_checkpoint_resolution_handles_noop_subsequent_snapshot_and_unsnapshotted_tools()
{
    let u_next = Uuid::new_v4().to_string();
    let no_tools_tail = vec![
        json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"c1","name":"Bash","input":{}}]}}),
        json!({"type":"queue-operation","operation":"enqueue","content":"steer"}),
    ];
    assert!(matches!(
        resolve_non_native_checkpoint(&no_tools_tail, 1),
        Ok(FileCheckpoint::NoChangesAfterTarget)
    ));

    let snapshot_before_tools = vec![
        json!({"type":"assistant","uuid":"a1","message":{"content":[{"type":"tool_use","id":"c1","name":"Bash","input":{}}]}}),
        json!({"type":"user","uuid":u_next,"isSidechain":false,"message":{"content":"continue"}}),
        json!({"type":"file-history-snapshot","messageId":u_next,"snapshot":{"messageId":u_next}}),
        json!({"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"c2","name":"Edit","input":{}}]}}),
    ];
    assert!(matches!(
        resolve_non_native_checkpoint(&snapshot_before_tools, 1),
        Ok(FileCheckpoint::Native(ref id)) if id == &u_next
    ));

    let tools_before_snapshot = vec![
        json!({"type":"attachment","uuid":"att1","attachment":{"type":"queued_command"}}),
        json!({"type":"assistant","uuid":"a2","message":{"content":[{"type":"tool_use","id":"c2","name":"Edit","input":{}}]}}),
        json!({"type":"user","uuid":u_next,"isSidechain":false,"message":{"content":"later"}}),
        json!({"type":"file-history-snapshot","messageId":u_next,"snapshot":{"messageId":u_next}}),
    ];
    assert_eq!(
        resolve_non_native_checkpoint(&tools_before_snapshot, 1).err(),
        Some(AgentSessionError::Rejected)
    );
}

#[test]
fn conversation_rewinds_after_synthetic_api_error_with_tool_use_stop_reason() {
    let root = tempfile::tempdir().unwrap();
    let (client, spec) = test_client(&root);
    let sid = Uuid::new_v4().to_string();
    let u1 = Uuid::new_v4().to_string();
    let err = Uuid::new_v4().to_string();
    let u2 = Uuid::new_v4().to_string();
    let a2 = Uuid::new_v4().to_string();
    let records = vec![
        json!({"type":"user","uuid":u1,"parentUuid":null,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:00Z","message":{"role":"user","content":"first"}}),
        json!({"type":"assistant","uuid":err,"parentUuid":u1,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:01Z","isApiErrorMessage":true,"message":{"id":"m-err","model":"<synthetic>","stop_reason":"tool_use","content":[{"type":"text","text":"API Error: Connection lost mid-response."}]}}),
        json!({"type":"user","uuid":u2,"parentUuid":err,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:02Z","message":{"role":"user","content":"retry"}}),
        json!({"type":"assistant","uuid":a2,"parentUuid":u2,"isSidechain":false,"sessionId":sid,"cwd":spec.cwd,"timestamp":"2026-12-28T00:00:03Z","message":{"id":"m2","model":"claude-opus-5-6","stop_reason":"end_turn","content":[{"type":"text","text":"ok"}]}}),
    ];
    write_transcript(&client, &spec.cwd, &sid, &records);
    let handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: sid,
        native_handle: None,
        metadata: None,
    };

    let fork = conversation(&client, &handle, &spec, &u2).unwrap();
    assert!(!fork.active);
    assert!(
        fork.entries
            .iter()
            .any(|e| e.item["text"] == "API Error: Connection lost mid-response.")
    );
    assert!(!fork.entries.iter().any(|e| e.item["text"] == "retry"));
}
