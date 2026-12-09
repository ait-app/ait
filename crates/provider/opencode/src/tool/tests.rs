use serde_json::{Value, json};

#[test]
fn native_tool_projections_match_the_shared_wire_contract_cases() {
    let cases: Vec<Value> = serde_json::from_str(include_str!(
        "../../tests/fixtures/opencode_tool_cards.json"
    ))
    .unwrap();
    for case in cases {
        assert_eq!(
            super::details(&case["snapshot"], None)[0],
            case["detail"],
            "{}",
            case["name"]
        );
        let mut stream = super::super::streaming::Stream::default();
        let mut update = case["snapshot"].clone();
        update["sessionUpdate"] = json!("tool_call");
        update["toolCallId"] = json!("tool");
        update["status"] = json!("completed");
        stream.update(&update).unwrap();
        let entry = stream
            .events
            .into_iter()
            .find_map(|event| {
                if let provider_core::ports::agent_session::AgentTurnEvent::Timeline(entry) = event
                {
                    Some(entry)
                } else {
                    None
                }
            })
            .unwrap();
        assert_eq!(entry.item["detail"], case["detail"], "{}", case["name"]);
    }
}

#[test]
fn text_cards_do_not_stringify_structured_tool_metadata() {
    let output = json!({"result":true});
    assert!(
        super::details(
            &json!({"kind":"execute","rawInput":{"command":"pwd"},"rawOutput":output}),
            None
        )[0]
        .get("output")
        .is_none()
    );
    assert_eq!(super::raw_output(&output), &output);
    assert_eq!(
        super::raw_output(&json!({"output":"text","metadata":{}})),
        "text"
    );
    assert_eq!(
        super::details(
            &json!({"kind":"read","rawInput":{"path":"file"},"content":[]}),
            None
        )[0],
        json!({"type":"read","filePath":"file"})
    );
}

#[test]
fn native_acp_shell_read_edit_and_other_tools_preserve_cards() {
    for (snapshot, expected) in [
        (
            json!({"kind":"execute","rawInput":{"command":"pwd","cwd":"/work"},"rawOutput":"/work"}),
            json!({"type":"shell","command":"pwd","cwd":"/work","output":"/work"}),
        ),
        (
            json!({"kind":"read","rawInput":{"path":"file","offset":3},"rawOutput":"text"}),
            json!({"type":"read","filePath":"file","offset":3,"content":"text"}),
        ),
        (
            json!({"kind":"edit","rawInput":{"filePath":"file","oldString":"old","newString":"new"}}),
            json!({"type":"edit","filePath":"file","oldString":"old","newString":"new"}),
        ),
        (
            json!({"kind":"other","rawInput":{"argument":"value"},"rawOutput":"result"}),
            json!({"type":"unknown","input":{"argument":"value"},"output":"result"}),
        ),
    ] {
        assert_eq!(super::details(&snapshot, None), [expected]);
    }
}

fn patch_snapshot(blocks: bool) -> Value {
    let mut snapshot = json!({"kind":"edit","title":"apply_patch",
        "rawInput":{"patchText":"*** Begin Patch"},
        "content":[
            {"type":"diff","path":"/work/src/a.txt","oldText":"x\ny\nz\n","newText":"x\nz\n"},
            {"type":"diff","path":"/work/src/new.txt","oldText":null,"newText":"1\n2\n"},
            {"type":"diff","path":"/work/src/old.txt","oldText":"gone\n","newText":""}],
        "rawOutput":{"output":"ok","metadata":{"files":[
            {"file":"src/a.txt","patch":"@@ -1,3 +1,2 @@\n x\n-y\n z\n","additions":0,
                "deletions":1,"status":"modified"},
            {"file":"src/new.txt","patch":"@@ -0,0 +1,2 @@\n+1\n+2\n","additions":2,
                "deletions":0,"status":"added"},
            {"file":"src/old.txt","patch":"@@ -1 +0,0 @@\n-gone\n","additions":0,
                "deletions":1,"status":"deleted"}]}}});
    if !blocks {
        snapshot["content"] = json!([]);
    }
    snapshot
}

#[test]
fn a_multi_file_patch_gives_one_detail_per_file_with_its_native_patch() {
    let details = super::details(&patch_snapshot(true), Some("/work"));
    assert_eq!(
        details,
        [
            json!({"type":"edit","filePath":"/work/src/a.txt",
                "unifiedDiff":"@@ -1,3 +1,2 @@\n x\n-y\n z\n",
                "oldString":"x\ny\nz\n","newString":"x\nz\n"}),
            json!({"type":"write","filePath":"/work/src/new.txt","content":"1\n2\n"}),
            json!({"type":"edit","filePath":"/work/src/old.txt",
                "unifiedDiff":"@@ -1 +0,0 @@\n-gone\n",
                "oldString":"gone\n","newString":""}),
        ]
    );
}

#[test]
fn a_replayed_patch_without_diff_blocks_keeps_every_file_and_its_position() {
    let details = super::details(&patch_snapshot(false), Some("/work"));
    let paths: Vec<_> = details.iter().map(|row| row["filePath"].clone()).collect();
    assert_eq!(
        paths,
        ["/work/src/a.txt", "/work/src/new.txt", "/work/src/old.txt"]
    );
    assert_eq!(details[0]["type"], "edit");
    assert_eq!(details[1]["type"], "write");
    assert_eq!(details[1]["content"], "1\n2\n");
    assert_eq!(details[2]["type"], "edit");
    let mut partial = patch_snapshot(true);
    partial["content"] = json!([partial["content"][1]]);
    let partial = super::details(&partial, Some("/work"));
    assert_eq!(partial.len(), 3);
    assert_eq!(partial[0]["filePath"], "/work/src/a.txt");
    assert_eq!(partial[1]["type"], "write");
}

#[test]
fn relative_input_paths_resolve_against_the_session_directory_unless_a_diff_is_absolute() {
    let snapshot =
        json!({"kind":"edit","rawInput":{"path":"src/a.txt","oldString":"a","newString":"b"}});
    assert_eq!(
        super::details(&snapshot, Some("/work"))[0]["filePath"],
        "/work/src/a.txt"
    );
    assert_eq!(super::details(&snapshot, None)[0]["filePath"], "src/a.txt");
    let located = json!({"kind":"edit","locations":[{"path":"/abs/a.txt"}],
        "rawInput":{"path":"src/a.txt","oldString":"a","newString":"b"}});
    assert_eq!(
        super::details(&located, Some("/work"))[0]["filePath"],
        "/abs/a.txt"
    );
}

#[test]
fn large_files_keep_their_type_and_path_and_prefer_the_native_patch() {
    let big = "line\n".repeat(40_000);
    let write = json!({"kind":"edit","rawInput":{"path":"/w/f","content":big}});
    let detail = &super::details(&write, None)[0];
    assert_eq!(detail["type"], "write");
    assert!(detail["content"].as_str().unwrap().contains("truncated"));
    let edit = json!({"kind":"edit",
        "content":[{"type":"diff","path":"/w/f","oldText":big,
            "newText":big.replace("line","LINE")}],
        "rawOutput":{"metadata":{"files":[{"file":"f","patch":"@@ -1 +1 @@\n-line\n+LINE\n"}]}}});
    let detail = &super::details(&edit, Some("/w"))[0];
    assert_eq!(detail["type"], "edit");
    assert_eq!(detail["unifiedDiff"], "@@ -1 +1 @@\n-line\n+LINE\n");
    assert!(detail.get("oldString").is_none() && detail.get("newString").is_none());
}

#[test]
fn entries_with_the_same_file_name_each_take_their_own_block() {
    let snapshot = |blocks: Value| {
        json!({"kind":"edit","content":blocks,"rawOutput":{"metadata":{"files":[
            {"file":"docs/README.md","patch":"@@ -1 +1 @@\n-a\n+b\n"},
            {"file":"README.md","patch":"@@ -1 +1 @@\n-c\n+d\n"}]}}})
    };
    let both = snapshot(json!([
        {"type":"diff","path":"/w/docs/README.md","oldText":"a\n","newText":"b\n"},
        {"type":"diff","path":"/w/README.md","oldText":"c\n","newText":"d\n"}]));
    let rows = super::details(&both, Some("/w"));
    assert_eq!(rows[0]["filePath"], "/w/docs/README.md");
    assert_eq!(rows[0]["oldString"], "a\n");
    assert_eq!(rows[1]["filePath"], "/w/README.md");
    assert_eq!(rows[1]["oldString"], "c\n");
    let dropped = snapshot(json!([
        {"type":"diff","path":"/w/docs/README.md","oldText":"a\n","newText":"b\n"}]));
    let rows = super::details(&dropped, Some("/w"));
    assert_eq!(rows[0]["oldString"], "a\n");
    assert_eq!(rows[1]["filePath"], "/w/README.md");
    assert!(rows[1].get("oldString").is_none());
}

#[test]
fn an_added_file_takes_its_content_from_the_patch_not_the_current_disk() {
    let patch =
        "--- /dev/null\n+++ b/new.txt\n@@ -0,0 +1,2 @@\n+1\n++2\n\\ No newline at end of file\n";
    let entry = json!({"file":"new.txt","status":"added","patch":patch});
    let later = json!({"kind":"edit","rawOutput":{"metadata":{"files":[entry]}},
        "content":[{"type":"diff","path":"/w/new.txt","oldText":null,"newText":"1\n+2\n3\n4\n"}]});
    let row = &super::details(&later, Some("/w"))[0];
    assert_eq!(row["type"], "write");
    assert_eq!(row["content"], "1\n+2");
    let missing = json!({"kind":"edit","rawOutput":{"metadata":{"files":[entry]}},"content":[]});
    let row = &super::details(&missing, Some("/w"))[0];
    assert_eq!(row["type"], "write");
    assert_eq!(row["filePath"], "/w/new.txt");
    assert_eq!(row["content"], "1\n+2");
}
