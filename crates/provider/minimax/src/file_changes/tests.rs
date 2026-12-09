use super::*;

fn call(update: &Value, events: &mut VecDeque<AgentTurnEvent>, calls: &mut FileCalls) {
    let first = events.len();
    let mut stream = provider_native::acp_streaming::Stream::default();
    stream.update(update).unwrap();
    events.extend(stream.events);
    calls.enrich(update, events, first);
}

fn details(events: &VecDeque<AgentTurnEvent>) -> Vec<Value> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } => {
                Some(entry.item["detail"].clone())
            }
            _ => None,
        })
        .collect()
}

#[test]
fn large_diffs_keep_their_path_and_bound_each_field() {
    let mut events = VecDeque::new();
    let mut calls = FileCalls::default();
    let text = "x".repeat(100 * 1024);
    call(
        &json!({"sessionUpdate":"tool_call","toolCallId":"t","title":"edit","kind":"edit",
            "status":"completed","content":[{"type":"diff","path":"/w/big","oldText":null,
            "newText":text}]}),
        &mut events,
        &mut calls,
    );
    let detail = &details(&events)[0];
    assert_eq!(detail["type"], "write");
    assert_eq!(detail["filePath"], "/w/big");
    assert_eq!(detail["content"].as_str().unwrap().len(), FIELD_BYTES);
}

#[test]
fn raw_input_paths_cover_edits_without_locations_and_other_kinds_stay_unknown() {
    let mut events = VecDeque::new();
    let mut calls = FileCalls::default();
    call(
        &json!({"sessionUpdate":"tool_call","toolCallId":"m","title":"mv","kind":"move",
            "status":"in_progress","rawInput":{"file_path":"a.rs"}}),
        &mut events,
        &mut calls,
    );
    call(
        &json!({"sessionUpdate":"tool_call","toolCallId":"r","title":"read","kind":"read",
            "status":"in_progress","rawInput":{"path":"a.rs"}}),
        &mut events,
        &mut calls,
    );
    call(
        &json!({"sessionUpdate":"tool_call","toolCallId":"n","title":"edit","kind":"edit",
            "status":"in_progress"}),
        &mut events,
        &mut calls,
    );
    let details = details(&events);
    assert_eq!(details[0], json!({"type":"edit","filePath":"a.rs"}));
    assert_eq!(details[1]["type"], "unknown");
    assert_eq!(details[2]["type"], "unknown");
}

#[test]
fn settled_calls_are_forgotten() {
    let mut events = VecDeque::new();
    let mut calls = FileCalls::default();
    call(
        &json!({"sessionUpdate":"tool_call","toolCallId":"t","kind":"edit","title":"e",
            "status":"completed","locations":[{"path":"/w/a"}]}),
        &mut events,
        &mut calls,
    );
    assert!(calls.0.is_empty());
}

#[test]
fn running_diff_rows_have_distinct_observations_and_a_shorter_update_fails_the_rest() {
    let diff = |path: &str| json!({"type":"diff","path":path,"oldText":"a","newText":"b"});
    let mut events = VecDeque::new();
    let mut calls = FileCalls::default();
    call(
        &json!({"sessionUpdate":"tool_call","toolCallId":"t","kind":"edit","title":"e",
            "status":"in_progress","content":[diff("/w/a"), diff("/w/b")]}),
        &mut events,
        &mut calls,
    );
    let observations: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Progress { observation, .. } => Some(observation.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(observations.len(), 2);
    assert_ne!(observations[0], observations[1]);

    let mut settled = VecDeque::new();
    call(
        &json!({"sessionUpdate":"tool_call_update","toolCallId":"t","status":"completed",
            "content":[diff("/w/a")]}),
        &mut settled,
        &mut calls,
    );
    let statuses: Vec<_> = settled
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => Some(entry.item["status"].clone()),
            _ => None,
        })
        .collect();
    assert_eq!(statuses, ["completed", "failed"]);
    let paths: Vec<_> = settled
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => Some(entry.item["detail"]["filePath"].clone()),
            _ => None,
        })
        .collect();
    assert_eq!(paths, ["/w/a", "/w/b"]);
}
