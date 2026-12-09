use super::*;
use provider_core::ports::{agent_session::AgentTurnEvent, controls::SubagentEvent};
use provider_native::images::ImageStore;

#[test]
fn legacy_task_completion_flushes_the_child_without_an_extension_status() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    let message =
        |update| json!({"method":"session/update","params":{"sessionId":"root","update":update}});
    live.consume(&message(
        json!({"sessionUpdate":"tool_call","toolCallId":"task","title":"task",
        "status":"pending","rawInput":{"subagent_type":"explore","description":"Inspect"}}),
    ))
    .unwrap();
    live.consume(&message(
        json!({"sessionUpdate":"agent_message_chunk","messageId":"answer",
        "content":{"type":"text","text":"Legacy child"},"_meta":{"opencode/child-session":{
            "id":"child","parentID":"root","depth":1}}}),
    ))
    .unwrap();
    let (handled, events) = live.consume(&message(json!({"sessionUpdate":"tool_call_update","toolCallId":"task",
        "status":"completed","rawOutput":{"metadata":{"sessionId":"child","parentSessionId":"root"}}}))).unwrap();
    assert!(!handled);
    assert_eq!(live.list()[0].descriptor["status"], "completed");
    assert!(events.iter().any(|event| matches!(event, AgentTurnEvent::Subagent(SubagentEvent::Timeline { entry, .. }) if entry.item["text"] == "Legacy child")));
}

fn notification(id: &str, parent: &str, depth: u64, event: Value) -> Value {
    let mut params = json!({"rootSessionId":"root","childSessionId":id,"parentSessionId":parent,"depth":depth,"title":"Explore"});
    let Value::Object(event) = event else {
        panic!("expected fixture event object");
    };
    params.as_object_mut().unwrap().extend(event);
    json!({"method":"opencode/session/child_update","params":params})
}

#[test]
fn unknown_child_frames_and_statuses_leave_observed_children_unchanged() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    live.consume(&notification(
        "child",
        "root",
        1,
        json!({"type":"status","status":"created"}),
    ))
    .unwrap();
    let children = live.list();

    for event in [
        json!({"type":"future_event"}),
        json!({"type":"status","status":"future_status"}),
    ] {
        for (child, parent, depth) in [("child", "root", 1), ("unknown", "missing", 2)] {
            let (handled, events) = live
                .consume(&notification(child, parent, depth, event.clone()))
                .unwrap();
            assert!(handled);
            assert!(events.is_empty());
            assert_eq!(live.list(), children);
        }
    }
    assert!(live.running());
}

#[test]
fn live_children_buffer_early_descendants_and_reject_conflicting_or_foreign_ownership() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    let created = json!({"type":"status","status":"created"});
    assert!(
        live.consume(&notification("nested", "child", 2, created.clone()))
            .unwrap()
            .1
            .is_empty()
    );
    let (_, events) = live
        .consume(&notification("child", "root", 1, created.clone()))
        .unwrap();
    assert_eq!(live.list().len(), 2);
    assert_eq!(events.len(), 2);
    assert!(
        live.consume(&notification("child", "nested", 3, created.clone()))
            .is_err()
    );
    assert!(
        live.consume(&notification("root", "child", 2, created.clone()))
            .is_err()
    );
    let mut foreign = notification("foreign", "root", 1, created);
    foreign["params"]["rootSessionId"] = json!("elsewhere");
    assert!(live.consume(&foreign).unwrap().1.is_empty());
    assert_eq!(live.list().len(), 2);
    live.stopped();
    assert!(
        live.list()
            .iter()
            .all(|child| child.descriptor["status"] == "canceled")
    );
}

#[test]
fn durably_settled_children_keep_their_outcome_when_the_process_stops() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    let created = json!({"type":"status","status":"created"});
    live.consume(&notification("done", "root", 1, created.clone()))
        .unwrap();
    live.consume(&notification("pending", "root", 1, created))
        .unwrap();
    let mut listed = live.list();
    listed[0].descriptor["status"] = json!("completed");

    live.settle(&listed);
    assert!(live.running());
    live.stopped();

    let children = live.list();
    assert_eq!(children[0].descriptor["status"], "completed");
    assert_eq!(children[1].descriptor["status"], "canceled");
}

#[test]
fn legacy_updates_keep_native_tool_ids_and_terminal_events_flush_child_text() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    let legacy = json!({"method":"session/update","params":{"sessionId":"root","update":{
        "sessionUpdate":"tool_call","toolCallId":"child:read","title":"Explore: read","status":"completed",
        "rawInput":{"path":"file"},"_meta":{"opencode/child-session":{"id":"child","parentID":"root","depth":1,"title":"Explore"}}}}});
    let (handled, events) = live.consume(&legacy).unwrap();
    assert!(handled);
    assert!(events.iter().any(|event| matches!(event, AgentTurnEvent::Subagent(SubagentEvent::Timeline { entry, .. }) if entry.item["callId"] == "read" && entry.item["name"] == "read")));
    live.consume(&notification("child", "root", 1, json!({"type":"update","update":{
        "sessionUpdate":"agent_message_chunk","messageId":"answer","content":{"type":"text","text":"Child answer"}}}))).unwrap();
    let (_, events) = live
        .consume(&notification(
            "child",
            "root",
            1,
            json!({"type":"status","status":"interrupted"}),
        ))
        .unwrap();
    assert!(events.iter().any(|event| matches!(event, AgentTurnEvent::Subagent(SubagentEvent::Timeline { entry, .. }) if entry.item["text"] == "Child answer")));
    assert_eq!(live.list()[0].descriptor["status"], "canceled");
    live.consume(&notification(
        "child",
        "root",
        1,
        json!({"type":"status","status":"running"}),
    ))
    .unwrap();
    live.consume(&notification(
        "child",
        "root",
        1,
        json!({"type":"status","status":"failed","error":{"message":"private"}}),
    ))
    .unwrap();
    assert_eq!(live.list()[0].descriptor["status"], "failed");
    assert!(!format!("{:?}", live.list()).contains("private"));
}

#[test]
fn child_file_changes_resolve_paths_against_the_session_directory() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    let edit = json!({"type":"update","update":{
        "sessionUpdate":"tool_call","toolCallId":"edit","title":"edit","kind":"edit",
        "status":"completed","rawInput":{"path":"src/a.txt","oldString":"old","newString":"new"}
    }});

    let (handled, events) = live
        .consume(&notification("child", "root", 1, edit))
        .unwrap();

    assert!(handled);
    assert!(events.iter().any(|event| matches!(
        event,
        AgentTurnEvent::Subagent(SubagentEvent::Timeline { entry, .. })
            if entry.item["detail"]["type"] == "edit"
                && entry.item["detail"]["filePath"] == "/work/src/a.txt"
    )));
}

#[test]
fn task_links_require_structured_native_results_and_preserve_background_state() {
    let mut links = Links::default();
    links
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"task","name":"subagent",
        "rawInput":{"agent":"explore","description":"Review","prompt":"x".repeat(100_000)},"status":"pending"}),
        )
        .unwrap();
    assert!(
        links
            .update(
                &json!({"sessionUpdate":"tool_call_update","toolCallId":"task",
        "status":"completed","rawOutput":{"metadata":{"sessionID":"child","status":"running"}}})
            )
            .unwrap()
            .is_some()
    );
    let children = links.descriptors("parent", "/work").unwrap();
    assert_eq!(children[0].id, "child");
    assert_eq!(children[0].descriptor["status"], "running");
    assert_eq!(children[0].descriptor["subtitle"], "explore");
    assert!(links.descriptors("child", "/work").is_err());
    let mut unrelated = Links::default();
    unrelated
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"read","name":"read",
        "status":"completed","rawOutput":{"metadata":{"sessionID":"forged"}}}),
        )
        .unwrap();
    assert!(unrelated.children.is_empty());
}

#[test]
fn delivered_early_frames_release_their_buffer_budget() {
    let mut live = live::Live::new("root".into(), "/work".into(), ImageStore::default());
    let created = json!({"type":"status","status":"created"});
    // A descendant whose parent never arrives keeps the queue non-empty throughout.
    live.consume(&notification("orphan", "missing", 2, created.clone()))
        .unwrap();
    let text = "x".repeat(16 * 1024);
    for index in 0..64 {
        let child = format!("child-{index}");
        let nested = format!("nested-{index}");
        live.consume(&notification(&nested, &child, 2, created.clone()))
            .unwrap();
        live.consume(&notification(&nested, &child, 2, json!({"type":"update","update":{
            "sessionUpdate":"agent_message_chunk","messageId":"m","content":{"type":"text","text":text}}})))
            .unwrap();
        // Delivering the parent releases both buffered frames and their bytes.
        live.consume(&notification(&child, "root", 1, created.clone()))
            .unwrap();
    }
    assert_eq!(live.list().len(), 128);
}
