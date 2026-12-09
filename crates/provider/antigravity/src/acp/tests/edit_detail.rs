use super::*;

/// Feed AGY tool updates and return every projected tool card detail, in event order.
fn project(updates: &[Value]) -> Vec<Value> {
    let mut projection =
        projection::Projection::new("turn", provider_native::images::ImageStore::default());
    for update in updates {
        projection.update(update).unwrap();
    }
    projection
        .stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. }
                if entry.item["type"] == "tool_call" =>
            {
                Some(entry.item.clone())
            }
            _ => None,
        })
        .collect()
}

fn edit_call(session_update: &str, status: &str, name: &str, input: &Value) -> Value {
    json!({
        "sessionUpdate": session_update, "toolCallId": "call-1", "name": name,
        "status": status, "kind": "edit", "rawInput": input,
    })
}

fn detail_of(name: &str, input: &Value) -> Value {
    let cards = project(&[edit_call("tool_call", "completed", name, input)]);
    cards.last().unwrap()["detail"].clone()
}

#[test]
fn single_target_and_replacement_become_old_and_new_strings() {
    let detail = detail_of(
        "edit_file",
        &json!({"Path":"/w/a.rs","Target":"let a = 1;","Replacement":"let a = 2;"}),
    );
    assert_eq!(
        detail,
        json!({
            "type":"edit","filePath":"/w/a.rs",
            "oldString":"let a = 1;","newString":"let a = 2;"
        })
    );
}

#[test]
fn one_element_edits_array_matches_the_single_form() {
    let detail = detail_of(
        "multi_replace_file_content",
        &json!({"Path":"/w/a.rs","Edits":[{"Target":"x","Replacement":"y"}]}),
    );
    assert_eq!(
        detail,
        json!({"type":"edit","filePath":"/w/a.rs","oldString":"x","newString":"y"})
    );
}

#[test]
fn multiple_edits_become_one_hunk_each_with_shared_lines_as_context() {
    let detail = detail_of(
        "edit_file",
        &json!({"Path":"/w/a.rs","Edits":[
            {"Target":"fn a() {\n}","Replacement":"fn a() {\n    one();\n    two();\n}"},
            {"Target":"let x = 1;","Replacement":"let x = 2;"},
            {"Target":"same\nold\nsame","Replacement":"same\nsame"},
            {"Target":"","Replacement":"added"},
        ]}),
    );
    assert_eq!(
        detail["unifiedDiff"],
        "@@ @@\n fn a() {\n+    one();\n+    two();\n }\n\
         @@ @@\n-let x = 1;\n+let x = 2;\n\
         @@ @@\n same\n-old\n same\n\
         @@ @@\n+added\n"
    );
    assert!(detail.get("oldString").is_none());
}

#[test]
fn identical_repeated_lines_do_not_overlap_prefix_and_suffix() {
    let detail = detail_of(
        "edit_file",
        &json!({"Path":"/w/a.rs","Edits":[
            {"Target":"a\na","Replacement":"a\na\na"},
            {"Target":"k","Replacement":"k"},
        ]}),
    );
    assert_eq!(detail["unifiedDiff"], "@@ @@\n a\n a\n+a\n@@ @@\n k\n");
}

#[test]
fn malformed_or_missing_arguments_keep_the_path_only_card() {
    let path_only = json!({"type":"edit","filePath":"/w/a.rs"});
    for input in [
        json!({"Path":"/w/a.rs","Edits":[]}),
        json!({"Path":"/w/a.rs","Edits":[{"Target":"x","Replacement":"y"},{"Target":"x"}]}),
        json!({"Path":"/w/a.rs","Edits":[{"Target":1,"Replacement":"y"}]}),
        json!({"Path":"/w/a.rs","Edits":"nope"}),
        json!({"Path":"/w/a.rs","Target":"x"}),
        json!({"Path":"/w/a.rs"}),
    ] {
        assert_eq!(detail_of("edit_file", &input), path_only, "{input}");
    }
}

#[test]
fn running_card_detail_survives_the_completed_update_and_native_input_is_kept() {
    let input = json!({"Path":"/w/a.rs","Target":"x","Replacement":"y"});
    let cards = project(&[
        edit_call("tool_call", "in_progress", "replace_file_content", &input),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed"}),
    ]);
    assert_eq!(cards.first().unwrap()["status"], "running");
    assert_eq!(cards.last().unwrap()["status"], "completed");
    for card in [cards.first().unwrap(), cards.last().unwrap()] {
        assert_eq!(card["detail"]["oldString"], "x");
        assert_eq!(card["detail"]["newString"], "y");
        assert_eq!(card["metadata"]["nativeInput"], input);
    }
}

fn marker_ended(text: &Value) -> bool {
    text.as_str()
        .is_some_and(|text| text.ends_with(provider_native::tool_detail::MARKER))
}

#[test]
fn oversized_write_arguments_keep_the_write_card_with_bounded_content() {
    let input = json!({"Path":"/w/big.txt","Content":"x".repeat(400 * 100)});
    let detail = detail_of("write_file", &input);
    assert_eq!(detail["type"], "write");
    assert_eq!(detail["filePath"], "/w/big.txt");
    assert!(marker_ended(&detail["content"]));
    assert!(detail["content"].as_str().unwrap().len() <= 32 * 1024);
}

#[test]
fn oversized_edit_arguments_keep_the_edit_card_with_bounded_text() {
    let single =
        json!({"Path":"/w/a.rs","Target":"a".repeat(40_000),"Replacement":"b".repeat(40_000)});
    let detail = detail_of("edit_file", &single);
    assert_eq!(detail["type"], "edit");
    assert_eq!(detail["filePath"], "/w/a.rs");
    assert!(marker_ended(&detail["oldString"]) && marker_ended(&detail["newString"]));

    let many = json!({"Path":"/w/a.rs","Edits":(0..100)
        .map(|i| json!({"Target":format!("{i}{}", "t".repeat(20_000)),"Replacement":"r"}))
        .collect::<Vec<_>>()});
    let detail = detail_of("edit_file", &many);
    assert_eq!(detail["type"], "edit");
    assert_eq!(detail["filePath"], "/w/a.rs");
    assert!(marker_ended(&detail["unifiedDiff"]));
    assert!(detail["unifiedDiff"].as_str().unwrap().len() <= 64 * 1024);
}

#[test]
fn one_kept_edit_still_marks_the_dropped_ones_as_truncated() {
    let detail = detail_of(
        "edit_file",
        &json!({"Path":"/w/a.rs","Edits":[
            {"Target":"a\n".repeat(15_000),"Replacement":"b\n".repeat(15_000)},
            {"Target":"c\n".repeat(1_500),"Replacement":"d\n".repeat(1_500)},
        ]}),
    );
    assert!(detail.get("oldString").is_none());
    assert!(marker_ended(&detail["unifiedDiff"]));
}

#[test]
fn empty_edits_are_bounded_by_the_edits_budget() {
    let edits = vec![json!({"Target":"","Replacement":""}); 50_000];
    let input = json!({"Path":"/w/a.rs","Edits":edits});
    let detail = detail_of("edit_file", &input);
    assert!(marker_ended(&detail["unifiedDiff"]));
    assert!(detail["unifiedDiff"].as_str().unwrap().len() <= 64 * 1024);
    // The running projection caches the bounded input: far fewer than 50,000 edits are kept.
    let mut projection =
        projection::Projection::new("turn", provider_native::images::ImageStore::default());
    projection
        .update(&edit_call("tool_call", "in_progress", "edit_file", &input))
        .unwrap();
    let cached = format!("{:?}", projection.inputs);
    let kept = cached.matches("Target").count();
    assert!(
        kept > 0 && kept <= (64 * 1024 + 6) / "@@ @@\n".len(),
        "kept {kept} edits"
    );
}

#[test]
fn one_oversized_edit_keeps_both_texts_with_a_marker() {
    let edit = json!({"Target":"a\n".repeat(20_000),"Replacement":"b\n".repeat(20_000)});
    let detail = detail_of(
        "multi_replace_file_content",
        &json!({"Path":"/w/a.rs","Edits":[edit]}),
    );
    assert!(marker_ended(&detail["oldString"]));
    assert!(marker_ended(&detail["newString"]));
}

#[test]
fn oversized_edit_followed_by_another_gives_a_marked_diff() {
    let edits = json!([
        {"Target":"a\n".repeat(20_000),"Replacement":"b\n".repeat(20_000)},
        {"Target":"x","Replacement":"y"},
    ]);
    let detail = detail_of(
        "multi_replace_file_content",
        &json!({"Path":"/w/a.rs","Edits":edits}),
    );
    assert!(marker_ended(&detail["unifiedDiff"]));
}

#[test]
fn completed_update_without_raw_input_keeps_the_oversized_call_detail() {
    let input = json!({"Path":"/w/big.txt","Content":"x".repeat(100_000)});
    let mut projection =
        projection::Projection::new("turn", provider_native::images::ImageStore::default());
    projection
        .update(&edit_call("tool_call", "in_progress", "write_file", &input))
        .unwrap();
    projection
        .update(
            &json!({"sessionUpdate":"tool_call_update","toolCallId":"call-1","status":"completed"}),
        )
        .unwrap();
    assert!(!projection.has_running_tools());
    let last = projection
        .stream
        .events
        .iter()
        .rev()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["status"] == "completed" => {
                Some(entry.item.clone())
            }
            _ => None,
        });
    let detail = &last.unwrap()["detail"];
    assert_eq!(detail["type"], "write");
    assert_eq!(detail["filePath"], "/w/big.txt");
    assert!(marker_ended(&detail["content"]));
}
