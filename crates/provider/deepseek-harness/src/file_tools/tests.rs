use super::*;

fn rows(name: &str, input: &Value, meta: Option<&Value>, output: &str) -> Vec<Value> {
    details(name, input, meta, output)
        .unwrap()
        .into_iter()
        .map(|row| row.detail)
        .collect()
}

#[test]
fn write_and_edit_arguments_become_typed_rows() {
    assert_eq!(
        rows(
            "write",
            &json!({"file_path":"a.rs","content":"x\ny"}),
            None,
            ""
        ),
        [json!({"type":"write","filePath":"a.rs","content":"x\ny"})]
    );
    assert_eq!(
        rows(
            "edit",
            &json!({"file_path":"a.rs","old_string":"a","new_string":"b","replace_all":true}),
            None,
            ""
        ),
        [json!({"type":"edit","filePath":"a.rs","oldString":"a","newString":"b"})]
    );
}

#[test]
fn other_tools_and_pathless_arguments_stay_unknown() {
    assert!(details("bash", &json!({"command":"ls"}), None, "").is_none());
    assert!(details("write", &json!({"content":"x"}), None, "").is_none());
    assert!(details("edit", &json!("not json"), None, "").is_none());
    let view = json!({"command":"view","path":"/a"});
    assert!(details("str_replace_editor", &view, None, "").is_none());
}

#[test]
fn str_replace_editor_commands_map_to_write_and_edit() {
    let create = json!({"command":"create","path":"/a","file_text":"hi"});
    assert_eq!(
        rows("str_replace_editor", &create, None, ""),
        [json!({"type":"write","filePath":"/a","content":"hi"})]
    );
    let replace = json!({"command":"str_replace","path":"/a","old_str":"x"});
    assert_eq!(
        rows("str_replace_editor", &replace, None, ""),
        [json!({"type":"edit","filePath":"/a","oldString":"x","newString":""})]
    );
    let insert = json!({"command":"insert","path":"/a","insert_line":3,"new_str":"l1\nl2"});
    assert_eq!(
        rows("str_replace_editor", &insert, None, ""),
        [json!({"type":"edit","filePath":"/a","oldString":"","newString":"l1\nl2"})]
    );
}

#[test]
fn large_fields_are_bounded_without_losing_the_path() {
    let content = "x".repeat(40 * 1024);
    let row = &rows(
        "write",
        &json!({"file_path":"/big","content":content}),
        None,
        "",
    )[0];
    assert_eq!(row["filePath"], "/big");
    let kept = row["content"].as_str().unwrap();
    assert_eq!(kept.len(), FIELD_BYTES);
    assert!(kept.ends_with(MARKER));
}

#[test]
fn result_meta_supplies_the_absolute_path_and_exact_replace_all_hunks() {
    let meta = json!({"path":"/repo/src/lib.rs","diffs":[
        {"path":"/repo/src/lib.rs","oldText":"c1\nfoo\nc2","newText":"c1\nbar\nc2"},
        {"path":"/repo/src/lib.rs","oldText":"d1\nfoo","newText":"d1\nbar"},
    ]});
    let input = json!({"file_path":"src/lib.rs","old_string":"foo","new_string":"bar"});
    let row = &rows("edit", &input, Some(&meta), "")[0];
    assert_eq!(row["filePath"], "/repo/src/lib.rs");
    assert!(row.get("oldString").is_none());
    assert_eq!(
        row["unifiedDiff"],
        "@@ -1,3 +1,3 @@\n c1\n-foo\n+bar\n c2\n@@ -1,2 +1,2 @@\n d1\n-foo\n+bar"
    );
    let written = json!({"path":"/repo/src/lib.rs","operation":"update","diffs":[]});
    let row = &rows(
        "write",
        &json!({"file_path":"src/lib.rs","content":"z"}),
        Some(&written),
        "",
    )[0];
    assert_eq!(
        row,
        &json!({"type":"write","filePath":"/repo/src/lib.rs","content":"z"})
    );
}

const PATCH: &str = "*** Begin Patch\n*** Add File: new.txt\n+one\n+two\n\
*** Update File: src/a.rs\n*** Move to: src/b.rs\n@@ fn main\n keep\n-old\n+new1\n+new2\n\
*** Delete File: gone.txt\n*** End Patch";

#[test]
fn apply_patch_yields_one_row_per_file_operation() {
    let rows = rows("apply_patch", &json!({"input":PATCH}), None, "");
    assert_eq!(
        rows,
        [
            json!({"type":"write","filePath":"new.txt","content":"one\ntwo"}),
            json!({"type":"edit","filePath":"src/b.rs",
                "unifiedDiff":"@@ -1,2 +1,3 @@\n keep\n-old\n+new1\n+new2"}),
            json!({"type":"edit","filePath":"gone.txt"}),
        ]
    );
}

#[test]
fn apply_patch_result_meta_gives_absolute_paths_and_deleted_lines() {
    let meta = json!({"stopped":false,"diffs":[
        {"path":"/repo/src/b.rs","oldText":"keep\nold","newText":"keep\nnew1\nnew2"},
        {"path":"/repo/gone.txt","oldText":"a\nb","newText":""},
    ]});
    let rows = rows("apply_patch", &json!({"input":PATCH}), Some(&meta), "");
    assert_eq!(rows[0]["filePath"], "/repo/new.txt");
    assert_eq!(rows[1]["filePath"], "/repo/src/b.rs");
    assert_eq!(rows[2]["filePath"], "/repo/gone.txt");
    assert_eq!(rows[2]["unifiedDiff"], "@@ -1,2 +0,0 @@\n-a\n-b");
}

#[test]
fn a_deleted_file_ending_in_a_newline_counts_each_real_line_once() {
    for (old, expected) in [
        ("a\nb\n", "@@ -1,2 +0,0 @@\n-a\n-b"),
        ("\n", "@@ -1,1 +0,0 @@\n-"),
    ] {
        let meta = json!({"stopped":false,"diffs":[
            {"path":"/repo/gone.txt","oldText":old,"newText":""},
        ]});
        let rows = rows("apply_patch", &json!({"input":PATCH}), Some(&meta), "");
        assert_eq!(rows[2]["unifiedDiff"], expected);
    }
}

#[test]
fn edit_hunks_keep_a_changed_trailing_blank_line() {
    let meta = json!({"path":"/repo/a.txt","diffs":[
        {"path":"/repo/a.txt","oldText":"x\ny\n","newText":"x\ny"},
    ]});
    let input = json!({"file_path":"a.txt","old_string":"y\n\n","new_string":"y\n"});
    let row = &rows("edit", &input, Some(&meta), "")[0];
    let diff = row["unifiedDiff"].as_str().unwrap();
    assert_eq!(diff.lines().filter(|line| line.starts_with('-')).count(), 1);
}

#[test]
fn a_stopped_patch_fails_the_operations_it_did_not_complete() {
    let output = "Patch stopped after 1 of 3 operations.\nCompleted:\nA new.txt\n\
Failed:\n- operation 2 (update src/a.rs, patch line 4): no match\n\
Not executed:\n- operation 3 (delete gone.txt)";
    let meta = json!({"stopped":true});
    let rows = details("apply_patch", &json!({"input":PATCH}), Some(&meta), output).unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(
        rows[0].detail,
        json!({"type":"write","filePath":"new.txt","content":"one\ntwo"})
    );
    assert_eq!(
        rows.iter().map(|row| row.failed).collect::<Vec<_>>(),
        [false, true, true]
    );
}

#[test]
fn acp_tool_updates_enrich_from_the_unbounded_raw_input() {
    use provider_native::acp_streaming::Stream;
    let input = json!({"file_path":"/r/big.txt","content":"x".repeat(100 * 1024)});
    let mut stream = Stream::default();
    stream
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"t","title":"write",
            "status":"in_progress","rawInput":input}),
        )
        .unwrap();
    assert_eq!(stream.events.len(), 1);
    enrich(
        &mut stream.events,
        0,
        |_| Some(("write".to_owned(), input.clone())),
        None,
        "",
    );
    let Some(AgentTurnEvent::Progress { entry, .. }) = stream.events.front() else {
        panic!("running progress")
    };
    assert_eq!(entry.item["detail"]["type"], "write");
    assert_eq!(entry.item["detail"]["filePath"], "/r/big.txt");
}
