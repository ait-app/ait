use super::*;

#[test]
fn process_resources_preserve_native_arguments_and_results() {
    for name in ["Read", "Edit", "Write"] {
        let input = json!({"file_path":"proc://collector/kill","content":null});
        let mut detail = claude(name, &input);
        assert_eq!(
            detail,
            json!({"type":"unknown","input":input,"output":null})
        );
        claude_result(&mut detail, &json!({"stopped":true}));
        assert_eq!(detail["output"], json!({"stopped":true}));
    }
}

#[test]
fn optional_tool_fields_keep_their_declared_types() {
    for content in [
        Value::Null,
        json!(true),
        json!({"text":"invalid"}),
        json!(5),
    ] {
        let detail = claude("Write", &json!({"file_path":"file.rs","content":content}));
        assert_eq!(detail, json!({"type":"write","filePath":"file.rs"}));
    }
    for content in ["", "file contents"] {
        let detail = claude("Write", &json!({"file_path":"file.rs","content":content}));
        assert_eq!(detail["content"], content);
    }
    let shell = claude("Bash", &json!({"command":"pwd","cwd":null}));
    assert_eq!(shell, json!({"type":"shell","command":"pwd"}));
    let read = claude(
        "Read",
        &json!({"file_path":"file.rs","offset":null,"limit":"2"}),
    );
    assert_eq!(read, json!({"type":"read","filePath":"file.rs"}));
    let read = claude("Read", &json!({"file_path":"file.rs","offset":1,"limit":2}));
    assert_eq!(read["offset"], 1);
    assert_eq!(read["limit"], 2);
}

#[test]
fn native_shell_file_web_and_delegation_tools_get_typed_details() {
    let shell = codex(
        &json!({"type":"commandExecution","command":"pwd","cwd":"/project","aggregatedOutput":"/project","exitCode":0}),
    );
    assert_eq!(
        shell,
        json!({"type":"shell","command":"pwd","cwd":"/project","output":"/project","exitCode":0})
    );
    let edit = codex(&json!({"type":"fileChange","changes":[{"path":"a.rs","diff":"-old\n+new"}]}));
    assert_eq!(
        edit,
        json!({"type":"edit","filePath":"a.rs","unifiedDiff":"-old\n+new"})
    );
    assert_eq!(
        codex(&json!({"type":"fileChange","changes":[]}))["type"],
        "unknown"
    );
    assert_eq!(
        codex(&json!({"type":"webSearch","action":{"query":"Rust"}}))["query"],
        "Rust"
    );
    assert_eq!(
        codex(&json!({"type":"webSearch","action":{"url":"https://example.com"}}))["type"],
        "fetch"
    );
    assert_eq!(
        codex(
            &json!({"type":"collabAgentToolCall","receiverThreadIds":["child"],"prompt":"Review"})
        )["childSessionId"],
        "child"
    );
}

#[test]
fn codex_web_search_lists_its_linked_results() {
    let detail = codex(
        &json!({"type":"webSearch","query":"rust serde","action":{"type":"search"},
        "results":[
            {"title":"Serde","url":"https://serde.rs","domain":"serde.rs","snippet":"A framework"},
            {"title":"Duplicate","url":"https://serde.rs"},
            {"title":"No link"},
            {"title":"Script","url":"javascript:alert(1)"},
            {"url":"http://docs.rs/serde"},
            {"title":"  ","url":"https://crates.io/crates/serde"}
        ]}),
    );
    assert_eq!(detail["query"], "rust serde");
    assert_eq!(
        detail["webResults"],
        json!([
            {"title":"Serde","url":"https://serde.rs"},
            {"title":"http://docs.rs/serde","url":"http://docs.rs/serde"},
            {"title":"https://crates.io/crates/serde","url":"https://crates.io/crates/serde"}
        ])
    );
}

#[test]
fn codex_web_search_without_a_query_still_lists_its_results() {
    let detail = codex(&json!({"type":"webSearch","action":{"type":"other"},
        "results":[{"title":"Hit","url":"https://example.com/a"}]}));
    assert_eq!(detail["type"], "search");
    assert_eq!(
        detail["webResults"],
        json!([{"title":"Hit","url":"https://example.com/a"}])
    );
}

#[test]
fn codex_web_search_without_linked_results_has_no_result_list() {
    for results in [json!(null), json!([]), json!([{"title":"No link"}])] {
        let detail = codex(&json!({"type":"webSearch","query":"q","results":results}));
        assert!(detail.get("webResults").is_none(), "{detail}");
    }
}

#[test]
fn codex_web_search_results_are_bounded() {
    let hits: Vec<_> = (0..WEB_RESULTS + 5)
        .map(|index| json!({"title":"t".repeat(WEB_RESULT_FIELD_BYTES * 2),"url":format!("https://e.com/{index}")}))
        .chain([json!({"title":"long","url":format!("https://e.com/{}", "x".repeat(WEB_RESULT_FIELD_BYTES))})])
        .collect();
    let detail = codex(&json!({"type":"webSearch","query":"q","results":hits}));
    let results = detail["webResults"].as_array().unwrap();
    assert_eq!(results.len(), WEB_RESULTS);
    assert!(
        results
            .iter()
            .all(|hit| hit["title"].as_str().unwrap().len() <= WEB_RESULT_FIELD_BYTES)
    );
}

#[test]
fn codex_mcp_tool_projects_arguments_and_result_without_native_envelope() {
    let native = json!({"id":"call","type":"mcpToolCall","server":"cua_repl","tool":"js",
        "status":"inProgress","arguments":{"code":"await tab.goto('https://example.com')"},
        "result":null,"pluginId":"unified-computer-use@openai-bundled","readOnlyHint":true});
    let running = codex_tools(&native, "running");
    assert_eq!(running.len(), 1);
    assert_eq!(running[0].0, "call");
    assert_eq!(running[0].1["name"], "cua_repl.js");
    assert_eq!(
        running[0].1["detail"],
        json!({"type":"unknown",
        "input":{"code":"await tab.goto('https://example.com')"},"output":null})
    );
    assert_eq!(codex_name(&json!({"type":"mcpToolCall","tool":"js"})), "js");
    assert_eq!(codex_name(&json!({"type":"mcpToolCall"})), "mcpToolCall");
    let failed = json!({"type":"mcpToolCall","error":{"message":"Access denied"}});
    assert_eq!(
        codex_error(&failed, true),
        json!({"message":"Access denied"})
    );
    assert_eq!(codex_error(&failed, false), Value::Null);
}

#[test]
fn a_failed_command_reports_its_exit_code() {
    let command = |exit: Value| {
        json!({"type":"commandExecution","id":"call","command":"rg missing",
            "status":"failed","exitCode":exit})
    };
    assert_eq!(
        codex_error(&command(json!(1)), true),
        "Command exited with code 1"
    );
    assert_eq!(codex_error(&command(json!(1)), false), Value::Null);
    // A command that could not start, was declined or carries no code did not fail by exiting.
    for exit in [json!(-1), json!(0), Value::Null] {
        assert_eq!(codex_error(&command(exit), true), "Native tool failed");
    }
    let other = json!({"type":"fileChange","id":"call","status":"failed","exitCode":1});
    assert_eq!(codex_error(&other, true), "Native tool failed");
    let rows = codex_tools(&command(json!(2)), "failed");
    assert_eq!(rows[0].1["error"], "Command exited with code 2");
    assert_eq!(rows[0].1["detail"]["exitCode"], 2);
}

#[test]
fn codex_sleep_items_become_duration_rows() {
    let native = json!({"type":"sleep","id":"nap","durationMs":30_000});
    let rows = codex_tools(&native, "running");
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].0, "nap");
    assert_eq!(
        rows[0].1,
        json!({"type":"tool_call","callId":"nap","name":"sleep","status":"running",
            "error":null,"detail":{"type":"plain_text","label":"30s","text":"Sleep for 30s"}})
    );
}

#[test]
fn claude_results_populate_typed_cards_and_unknown_tools_preserve_structured_results() {
    for (name, input, kind, field) in [
        ("Bash", json!({"command":"pwd"}), "shell", "output"),
        (
            "Read",
            json!({"file_path":"a.rs","offset":2}),
            "read",
            "content",
        ),
        ("Grep", json!({"pattern":"search"}), "search", "content"),
        (
            "WebFetch",
            json!({"url":"https://example.com","prompt":"Read"}),
            "fetch",
            "result",
        ),
        (
            "Agent",
            json!({"description":"Review","subagent_type":"reviewer"}),
            "sub_agent",
            "log",
        ),
    ] {
        let mut detail = claude(name, &input);
        assert_eq!(detail["type"], kind);
        claude_result(
            &mut detail,
            &json!([{"type":"text","text":"first"},{"type":"text","text":"second"}]),
        );
        assert_eq!(detail[field], "first\nsecond");
    }
    assert_eq!(
        claude(
            "Edit",
            &json!({"file_path":"a.rs","old_string":"old","new_string":"new"})
        )["oldString"],
        "old"
    );
    assert_eq!(
        claude("Write", &json!({"file_path":"a.rs","content":"new"}))["type"],
        "write"
    );
    assert_eq!(
        claude("ExitPlanMode", &json!({"plan":"Steps"}))["type"],
        "plan"
    );
    let mut unknown = claude("custom", &json!({"arg":1}));
    claude_result(&mut unknown, &json!({"result":true}));
    assert_eq!(unknown["output"], json!({"result":true}));
    let mut detail = claude("Read", &json!({"file_path":"a.rs"}));
    claude_result(&mut detail, &json!("界".repeat(PREVIEW_BYTES)));
    assert!(detail["content"].as_str().unwrap().len() <= PREVIEW_BYTES);
    assert!(
        detail["content"]
            .as_str()
            .unwrap()
            .contains("Output truncated")
    );
}

#[test]
fn claude_file_contents_edits_and_unknown_arguments_are_bounded_previews() {
    let large = "界".repeat(100 * 1024);
    for (name, input) in [
        ("Write", json!({"file_path":"a.rs","content":large})),
        (
            "Edit",
            json!({"file_path":"a.rs","old_string":large,"new_string":large}),
        ),
        ("Bash", json!({"command":large})),
        ("ExitPlanMode", json!({"plan":large})),
        ("mcp__server__tool", json!({"payload":large})),
    ] {
        let mut detail = claude(name, &input);
        claude_result(&mut detail, &json!({"payload":large}));
        let encoded = serde_json::to_vec(&detail).unwrap();
        assert!(
            encoded.len() < 192 * 1024,
            "{name}: {} bytes",
            encoded.len()
        );
        for field in ["content", "oldString", "newString", "command", "text"] {
            if let Some(text) = detail[field].as_str() {
                assert!(text.len() <= CLAUDE_FIELD_BYTES);
                assert!(text.ends_with(MARKER));
                assert!(!text.contains('\u{fffd}'));
            }
        }
    }
    assert_eq!(
        claude("Write", &json!({"file_path":"a.rs","content":"small"}))["content"],
        "small"
    );
}

#[test]
fn truncate_keeps_fitting_text_and_marks_shortened_text_at_a_char_boundary() {
    assert!(matches!(
        truncate("short", 5, MARKER),
        Cow::Borrowed("short")
    ));
    let shortened = truncate("界界界", 8, "~");
    assert_eq!(shortened, "界界~");
    assert!(shortened.len() <= 8);
}

#[test]
fn truncation_respects_the_byte_limit_and_utf8_boundaries() {
    assert!(matches!(
        truncate("short", 1024, MARKER),
        Cow::Borrowed("short")
    ));
    let text = "文".repeat(1000);

    let truncated = truncate(&text, 200, MARKER);

    assert!(truncated.len() <= 200);
    assert!(truncated.starts_with('文'));
    assert!(truncated.ends_with("remains in the native transcript.]"));
}

fn change(kind: &Value, path: &str, diff: &str) -> Value {
    codex(&json!({"type":"fileChange","changes":[{"path":path,"kind":kind,"diff":diff}]}))
}

#[test]
fn codex_added_file_is_a_write_with_its_whole_content() {
    assert_eq!(
        change(&json!({"type":"add"}), "n.md", "a\nb\n"),
        json!({"type":"write","filePath":"n.md","content":"a\nb\n"})
    );
}

#[test]
fn codex_deleted_file_is_an_edit_removing_every_line() {
    assert_eq!(
        change(&json!({"type":"delete"}), "o.md", "a\nb\n"),
        json!({"type":"edit","filePath":"o.md","unifiedDiff":"@@ -1,2 +0,0 @@\n-a\n-b\n"})
    );
    assert_eq!(
        change(&json!({"type":"delete"}), "o.md", "")["unifiedDiff"],
        ""
    );
}

#[test]
fn codex_moved_update_lists_the_new_path_without_the_moved_to_line() {
    let kind = json!({"type":"update","move_path":"/r/new.sql"});
    assert_eq!(
        change(&kind, "/r/old.sql", "\n\nMoved to: /r/new.sql"),
        json!({"type":"edit","filePath":"/r/new.sql","unifiedDiff":""})
    );
    assert_eq!(
        change(
            &kind,
            "/r/old.sql",
            "@@ -1 +1 @@\n-a\n+b\n\n\nMoved to: /r/new.sql"
        ),
        json!({"type":"edit","filePath":"/r/new.sql","unifiedDiff":"@@ -1 +1 @@\n-a\n+b\n"})
    );
}

#[test]
fn codex_plain_missing_or_unknown_kinds_keep_the_unified_diff() {
    for kind in [
        json!({"type":"update","move_path":null}),
        json!(null),
        json!({"type":"x"}),
    ] {
        assert_eq!(
            change(&kind, "a.rs", "-old\n+new"),
            json!({"type":"edit","filePath":"a.rs","unifiedDiff":"-old\n+new"})
        );
    }
}

#[test]
fn codex_add_or_delete_that_already_is_a_unified_diff_stays_an_edit() {
    for kind in ["add", "delete"] {
        let diff = "--- a\n+++ b\n@@ -1 +1 @@\n-x\n+y";
        assert_eq!(
            change(&json!({"type":kind}), "a.rs", diff),
            json!({"type":"edit","filePath":"a.rs","unifiedDiff":diff})
        );
    }
}

#[test]
fn codex_add_and_delete_larger_than_the_preview_budget_are_truncated() {
    let content = "line of file content\n".repeat(10_000);
    for (kind, field, key) in [
        ("add", "content", "write"),
        ("delete", "unifiedDiff", "edit"),
    ] {
        let detail = change(&json!({"type":kind}), "big.txt", &content);
        assert_eq!(detail["type"], key);
        let text = detail[field].as_str().unwrap_or_default();
        assert!(text.len() <= 128 * 1024, "{kind} kept {} bytes", text.len());
        assert!(text.ends_with(MARKER), "{kind} lacks the truncation marker");
    }
}

fn patch_result(kind: &str) -> Value {
    json!({"type":kind,"filePath":"a.rs","structuredPatch":[
        {"oldStart":1,"oldLines":2,"newStart":1,"newLines":2,"lines":[" keep","-old","+new"]},
        {"oldStart":9,"oldLines":1,"newStart":9,"newLines":1,"lines":["-x","+y"]}]})
}

#[test]
fn claude_patches_render_exact_unified_diffs_for_edits_and_overwrites() {
    let mut edit = claude(
        "Edit",
        &json!({"file_path":"a.rs","old_string":"o","new_string":"n"}),
    );
    claude_patch(&mut edit, &patch_result("update"));
    assert_eq!(
        edit["unifiedDiff"],
        "@@ -1,2 +1,2 @@\n keep\n-old\n+new\n@@ -9,1 +9,1 @@\n-x\n+y"
    );
    assert!(edit.get("oldString").is_none() && edit.get("newString").is_none());

    let mut write = claude("Write", &json!({"file_path":"a.rs","content":"abc"}));
    claude_patch(&mut write, &patch_result("update"));
    assert_eq!(write["type"], "edit");
    assert_eq!(write["filePath"], "a.rs");
    assert!(write["unifiedDiff"].is_string());
    assert!(write.get("content").is_none());
}

#[test]
fn claude_patches_never_invent_a_diff() {
    let input = json!({"file_path":"a.rs","content":"abc"});
    for result in [
        patch_result("create"),
        json!({"type":"update","filePath":"a.rs"}),
        json!({"type":"update","filePath":"a.rs","structuredPatch":[]}),
        json!({"type":"update","filePath":"a.rs","structuredPatch":[{"oldStart":1}]}),
        json!({"type":"update","filePath":"other.rs","structuredPatch":[
            {"oldStart":1,"oldLines":1,"newStart":1,"newLines":1,"lines":["-a","+b"]}]}),
        json!("error text"),
    ] {
        let mut detail = claude("Write", &input);
        claude_patch(&mut detail, &result);
        assert_eq!(detail, claude("Write", &input), "{result}");
    }
}

#[test]
fn claude_patches_are_bounded() {
    let line = format!("+{}", "x".repeat(1000));
    let lines = vec![line; 200];
    let result = json!({"type":"update","filePath":"a.rs","structuredPatch":[
        {"oldStart":1,"oldLines":0,"newStart":1,"newLines":200,"lines":lines}]});
    let mut detail = claude("Edit", &json!({"file_path":"a.rs"}));
    claude_patch(&mut detail, &result);
    let diff = detail["unifiedDiff"].as_str().unwrap();
    assert!(diff.len() <= CLAUDE_PATCH_BYTES);
    assert!(diff.ends_with(MARKER));
}

#[test]
fn claude_patches_are_bounded_after_json_escaping() {
    let lines = vec![format!("+{}", "\"\t\\\u{1}".repeat(300)); 200];
    let result = json!({"type":"update","filePath":"a.rs","structuredPatch":[
        {"oldStart":1,"oldLines":0,"newStart":1,"newLines":200,"lines":lines}]});
    let mut detail = claude("Edit", &json!({"file_path":"a.rs"}));
    claude_patch(&mut detail, &result);
    assert!(detail["unifiedDiff"].to_string().len() <= CLAUDE_PATCH_BYTES + 2);
}

#[test]
fn file_rows_replace_a_tool_row_and_suffix_extra_files() {
    use crate::acp_streaming::Stream;
    let mut stream = Stream::default();
    stream
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"t","title":"patch",
            "status":"in_progress"}),
        )
        .unwrap();
    replace_rows(&mut stream.events, 0, |id| {
        (id == "t").then(|| {
            vec![
                FileRow::new(json!({"type":"edit","filePath":"a"})),
                FileRow::new(json!({"type":"edit","filePath":"b"})),
            ]
        })
    });
    let rows: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            provider_core::ports::agent_session::AgentTurnEvent::Timeline(entry)
            | provider_core::ports::agent_session::AgentTurnEvent::Progress { entry, .. }
                if entry.item["type"] == "tool_call" =>
            {
                Some((
                    entry.key.clone(),
                    entry.item["callId"].clone(),
                    entry.item["detail"]["filePath"].clone(),
                ))
            }
            _ => None,
        })
        .collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].1, "t");
    assert_eq!(rows[1].1, "t:file:1");
    assert_eq!(rows[1].0, format!("{}:file:1", rows[0].0));
    assert_eq!((&rows[0].2, &rows[1].2), (&json!("a"), &json!("b")));
}

#[test]
fn file_rows_give_each_running_row_its_own_observation() {
    use crate::acp_streaming::Stream;
    use provider_core::ports::agent_session::AgentTurnEvent;
    let mut stream = Stream::default();
    stream
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"t","title":"patch",
            "status":"in_progress"}),
        )
        .unwrap();
    replace_rows(&mut stream.events, 0, |_| {
        Some(vec![
            FileRow::new(json!({"type":"edit","filePath":"a"})),
            FileRow::new(json!({"type":"edit","filePath":"b"})),
        ])
    });
    let observations: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Progress { observation, .. } => Some(observation.clone()),
            _ => None,
        })
        .collect();
    assert_eq!(observations.len(), 2);
    assert_ne!(observations[0], observations[1]);
}

#[test]
fn file_rows_mark_unapplied_settled_rows_failed_and_cap_the_count() {
    use crate::acp_streaming::Stream;
    use provider_core::ports::agent_session::AgentTurnEvent;
    let mut stream = Stream::default();
    stream
        .update(
            &json!({"sessionUpdate":"tool_call","toolCallId":"t","title":"patch",
            "status":"completed"}),
        )
        .unwrap();
    replace_rows(&mut stream.events, 0, |_| {
        let mut rows = vec![FileRow::failed(json!({"type":"edit","filePath":"b"}))];
        rows.extend((0..1000).map(|_| FileRow::new(json!({"type":"edit","filePath":"c"}))));
        Some(rows)
    });
    let statuses: Vec<_> = stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) => Some(entry.item["status"].clone()),
            _ => None,
        })
        .collect();
    assert_eq!(statuses.len(), 256);
    assert_eq!(statuses[0], "failed");
    assert_eq!(statuses[1], "completed");
}
