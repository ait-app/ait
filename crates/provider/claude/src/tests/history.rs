use std::io::Write;

use super::*;
use crate::history;

#[test]
fn native_paths_and_handles_are_scoped_to_canonical_working_directory() {
    let directory = tempfile::tempdir().unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(directory.path().join("config"));
    let cwd = directory.path().canonicalize().unwrap();
    let encoded: String = cwd
        .to_str()
        .unwrap()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    assert_eq!(
        history::project_dir(&client, cwd.to_str().unwrap()).unwrap(),
        directory.path().join("config/projects").join(encoded)
    );
    let mut handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: uuid::Uuid::new_v4().to_string(),
        native_handle: None,
        metadata: None,
    };
    assert!(
        history::read(&client, &handle, cwd.to_str().unwrap())
            .unwrap()
            .is_none()
    );
    handle.session_id = "../../secret".into();
    assert!(history::validate_handle(&handle).is_err());
    assert!(
        history::list(
            &client,
            &ListOptions {
                cwd: None,
                scan_limit: 0
            }
        )
        .is_err()
    );
    assert_eq!(
        history::list(
            &client,
            &ListOptions {
                cwd: None,
                scan_limit: 10
            }
        )
        .unwrap(),
        [] as [SessionDescriptor; 0]
    );
}

#[test]
fn long_native_project_names_match_sdk_hashing() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("a".repeat(110)).join("b".repeat(110));
    std::fs::create_dir_all(&path).unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let native = history::project_dir(&client, path.to_str().unwrap()).unwrap();
    assert!(native.file_name().unwrap().to_str().unwrap().len() > 200);
    assert!(native.file_name().unwrap().to_str().unwrap().len() <= 208);
}

#[test]
fn history_rejects_corruption_and_cwd_mismatch_without_importing_partial_records() {
    let root = tempfile::tempdir().unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let cwd = root.path().to_str().unwrap();
    let handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: uuid::Uuid::new_v4().to_string(),
        native_handle: None,
        metadata: None,
    };
    let directory = history::project_dir(&client, cwd).unwrap();
    std::fs::create_dir_all(&directory).unwrap();
    let path = directory.join(format!("{}.jsonl", handle.session_id));
    let mut record = json!({"type":"user","uuid":"prompt","sessionId":handle.session_id,"cwd":cwd,
        "timestamp":"2026-09-26T00:00:00Z","message":{"content":"Hello"}});
    std::fs::write(&path, format!("{record}\n")).unwrap();
    assert!(
        history::read(&client, &handle, cwd)
            .unwrap()
            .unwrap()
            .active
    );
    for invalid in ["{broken\n".to_owned(), record.to_string(), "{}\n".into()] {
        std::fs::write(&path, invalid).unwrap();
        assert!(history::read(&client, &handle, cwd).is_err());
        assert_eq!(
            history::list(
                &client,
                &ListOptions {
                    cwd: Some(cwd.into()),
                    scan_limit: 10
                }
            )
            .unwrap(),
            [] as [SessionDescriptor; 0]
        );
    }
    record["cwd"] = json!("/not/the/workspace");
    std::fs::write(&path, format!("{record}\n")).unwrap();
    assert!(history::read(&client, &handle, cwd).is_err());
    record["cwd"] = json!(cwd);
    let mut moved = record.clone();
    moved["uuid"] = json!("moved");
    moved["cwd"] = json!(root.path().join("nested"));
    std::fs::write(&path, format!("{record}\n{moved}\n")).unwrap();
    assert!(history::read(&client, &handle, cwd).is_ok());
}

/// A fork made in Claude Desktop starts as a copy of its parent's records, which keep the
/// parent's `sessionId`; records the fork adds may carry its own id (Claude Code 2.1.325).
#[tokio::test]
async fn forked_transcripts_keep_their_own_identity_when_listed_read_and_resumed() {
    let root = tempfile::tempdir().unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let cwd = root.path().to_str().unwrap();
    let directory = history::project_dir(&client, cwd).unwrap();
    std::fs::create_dir_all(&directory).unwrap();
    let [parent, fork, untouched] = [(); 3].map(|()| uuid::Uuid::new_v4().to_string());
    let prompt = |uuid: &str, session: &str, text: &str| {
        json!({"type":"user","uuid":uuid,"sessionId":session,"cwd":cwd,
            "timestamp":"2026-11-17T17:07:06Z","message":{"content":text}})
    };
    let copied = [
        json!({"type":"queue-operation","operation":"enqueue","sessionId":parent,
            "timestamp":"2026-11-17T17:07:05Z"}),
        prompt("shared", &parent, "Shared parent prompt"),
    ];
    let write = |id: &str, records: &[Value]| {
        let mut file = std::fs::File::create(directory.join(format!("{id}.jsonl"))).unwrap();
        for record in records {
            writeln!(file, "{record}").unwrap();
        }
    };
    write(
        &parent,
        &[
            copied[1].clone(),
            prompt("later", &parent, "Parent-only later turn"),
            json!({"type":"custom-title","customTitle":"Parent","sessionId":parent}),
        ],
    );
    write(
        &fork,
        &[
            copied[0].clone(),
            copied[1].clone(),
            prompt("own", &fork, "Fork-specific prompt"),
            json!({"type":"custom-title","customTitle":"Parent (fork)","sessionId":fork}),
        ],
    );
    // A fork nobody continued holds nothing but the parent's records.
    write(&untouched, &copied);

    let listed = history::list(
        &client,
        &ListOptions {
            cwd: Some(cwd.into()),
            scan_limit: 10,
        },
    )
    .unwrap();

    let mut ids: Vec<_> = listed
        .iter()
        .map(|session| session.provider_handle_id.clone())
        .collect();
    ids.sort_unstable();
    let mut expected = [parent.clone(), fork.clone(), untouched.clone()];
    expected.sort_unstable();
    assert_eq!(ids, expected);
    let descriptor = listed
        .iter()
        .find(|session| session.provider_handle_id == fork)
        .unwrap();
    assert_eq!(descriptor.title.as_deref(), Some("Parent (fork)"));
    assert_eq!(
        descriptor.first_prompt_preview.as_deref(),
        Some("Shared parent prompt")
    );
    assert_eq!(
        descriptor.last_prompt_preview.as_deref(),
        Some("Fork-specific prompt")
    );
    for (id, own_records) in [(&fork, 4), (&untouched, 2)] {
        let handle = AgentPersistenceHandle {
            provider: "claude".into(),
            session_id: id.clone(),
            native_handle: None,
            metadata: None,
        };
        let read = history::read(&client, &handle, cwd).unwrap().unwrap();
        assert_eq!(&read.descriptor.provider_handle_id, id);
        assert!(
            read.entries
                .iter()
                .all(|entry| entry.item["text"] != "Parent-only later turn")
        );
        let page = client.history_page(&handle, cwd, None).await.unwrap();
        assert_eq!(page.entries, read.entries);
        assert_eq!(
            history::windows::resume(&client, &handle, cwd)
                .unwrap()
                .unwrap()
                .len(),
            own_records
        );
    }
}

/// Another host that switches the model over the SDK control channel leaves a `/model` command
/// record marked `noCommandRan`, between a meta caveat and the command's output (Claude Code
/// 2.1.337). Ait sets the model at launch, so only imported sessions hold such records.
#[test]
fn model_switches_recorded_by_another_host_are_not_replayed_as_prompts() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let id = uuid::Uuid::new_v4().to_string();
    let command = "<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args>claude-sonnet-5-5</command-args>";
    let user = |uuid: &str, flag: Option<&str>, content: &str| {
        let mut record = json!({"type":"user","uuid":uuid,"sessionId":id,"cwd":"/tmp",
            "timestamp":"2026-12-07T00:00:00Z","message":{"content":content}});
        if let Some(flag) = flag {
            record[flag] = json!(true);
        }
        record
    };
    let records = [
        user("first", None, "First prompt"),
        json!({"type":"assistant","uuid":"reply","sessionId":id,"timestamp":"2026-12-07T00:00:01Z",
            "message":{"id":"api","stop_reason":"end_turn",
            "content":[{"type":"text","text":"First reply"}]}}),
        user(
            "caveat",
            Some("isMeta"),
            "<local-command-caveat>Caveat</local-command-caveat>",
        ),
        user("switch", Some("noCommandRan"), command),
        user(
            "stdout",
            None,
            "<local-command-stdout>Set model to `claude-sonnet-5-5`</local-command-stdout>",
        ),
    ];

    let switched = history::parse(&records, &id, &images).unwrap();

    let prompts = |history: &SessionHistory| -> Vec<String> {
        history
            .entries
            .iter()
            .filter(|entry| entry.item["type"] == "user_message")
            .map(|entry| entry.item["text"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(prompts(&switched), ["First prompt"]);
    assert_eq!(
        switched.descriptor.last_prompt_preview.as_deref(),
        Some("First prompt")
    );
    // The same command typed as a prompt carries no flag and stays the user's message.
    let mut typed = records.to_vec();
    typed[3] = user("typed", None, command);
    assert_eq!(
        prompts(&history::parse(&typed, &id, &images).unwrap()),
        ["First prompt", "/model claude-sonnet-5-5"]
    );
}

#[cfg(target_os = "macos")]
#[test]
fn macos_history_paths_normalize_combining_marks_like_the_sdk() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("cafe\u{301}");
    std::fs::create_dir(&path).unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let native = history::project_dir(&client, path.to_str().unwrap()).unwrap();
    assert!(
        native
            .file_name()
            .unwrap()
            .to_str()
            .unwrap()
            .ends_with("-caf-")
    );
}

#[test]
fn live_child_reads_ignore_only_an_unfinished_final_record() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("child.jsonl");
    std::fs::write(&path, "{\"type\":\"user\"}\n{\"partial\":").unwrap();
    assert!(history::read_records(&path).is_err());
    assert_eq!(
        history::read_active_records(&path).unwrap(),
        vec![json!({"type":"user"})]
    );
    std::fs::write(&path, "{broken}\n").unwrap();
    assert!(history::read_active_records(&path).is_err());
    std::fs::write(&path, "x".repeat(transport::MAX_FRAME)).unwrap();
    assert!(history::read_active_records(&path).is_err());
}

#[test]
fn transcript_records_echoing_large_prompt_images_remain_readable() {
    let root = tempfile::tempdir().unwrap();
    let path = root.path().join("images.jsonl");
    // A replayed user prompt carries its base64 images inline, far beyond the former 2 MiB cap.
    let image = "A".repeat(8 * 1024 * 1024);
    let record = json!({"type":"user","message":{"content":[
        {"type":"image","source":{"type":"base64","media_type":"image/png","data":image}}]}});
    std::fs::write(&path, format!("{record}\n")).unwrap();
    assert_eq!(history::read_records(&path).unwrap(), [record]);
}

#[test]
fn history_input_limits_reject_large_files_and_record_counts_but_allow_blank_lines() {
    let root = tempfile::tempdir().unwrap();
    assert!(history::read_records(root.path()).is_err());
    let path = root.path().join("bounded.jsonl");
    let file = std::fs::File::create(&path).unwrap();
    file.set_len(128 * 1024 * 1024 + 1).unwrap();
    assert!(history::read_records(&path).is_err());
    std::fs::write(&path, "{}\n".repeat(65537)).unwrap();
    assert!(history::read_records(&path).is_err());
    std::fs::write(&path, "{}\n".repeat(65536)).unwrap();
    assert_eq!(history::read_records(&path).unwrap().len(), 65536);
    // Long 1M-context sessions grow past the former 32 MiB cap and must still resume.
    let record = format!("{}\n", json!({"pad": "x".repeat(2 * 1024 * 1024 - 16)}));
    std::fs::write(&path, record.repeat(17)).unwrap();
    assert!(std::fs::metadata(&path).unwrap().len() > 32 * 1024 * 1024);
    assert_eq!(history::read_records(&path).unwrap().len(), 17);
    std::fs::write(&path, " \t\n{}\n\n").unwrap();
    assert_eq!(history::read_records(&path).unwrap(), [json!({})]);
}

#[test]
fn completed_history_ignores_sidechains_and_preserves_the_latest_explicit_title() {
    let root = tempfile::tempdir().unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let cwd = root.path().to_str().unwrap();
    let handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: uuid::Uuid::new_v4().to_string(),
        native_handle: None,
        metadata: None,
    };
    let directory = history::project_dir(&client, cwd).unwrap();
    std::fs::create_dir_all(&directory).unwrap();
    let records = [
        json!({"type":"user","uuid":"prompt","sessionId":handle.session_id,"cwd":cwd,"timestamp":"2026-09-26T00:00:00Z","message":{"content":"Hello"}}),
        json!({"isSidechain":true,"sessionId":"other","customTitle":"ignored"}),
        json!({"summary":"summary"}),
        json!({"customTitle":"User title"}),
        json!({"type":"result","subtype":"success","result":"Done"}),
    ];
    let mut file =
        std::fs::File::create(directory.join(format!("{}.jsonl", handle.session_id))).unwrap();
    for record in records {
        writeln!(file, "{record}").unwrap();
    }
    let result = history::read(&client, &handle, cwd).unwrap().unwrap();
    assert!(!result.active);
    assert_eq!(result.descriptor.title.as_deref(), Some("User title"));
    assert!(
        result
            .entries
            .iter()
            .any(|entry| entry.item["text"] == "Done")
    );
}

#[test]
fn history_replays_sessions_with_more_items_than_one_turn_may_hold() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let id = uuid::Uuid::new_v4().to_string();
    // Each exchange completes three items; a long session passes the per-turn cap of 4096.
    let records: Vec<_> = (0..2000)
        .flat_map(|turn| {
            [
                json!({"type":"user","uuid":format!("prompt-{turn}"),"sessionId":id,"cwd":"/tmp",
                    "timestamp":"2026-12-07T00:00:00Z","message":{"content":format!("Prompt {turn}")}}),
                json!({"type":"assistant","uuid":format!("reply-{turn}"),"sessionId":id,
                    "timestamp":"2026-12-07T00:00:01Z","message":{"id":format!("api-{turn}"),
                    "content":[{"type":"text","text":format!("Reply {turn}")}]}}),
            ]
        })
        .collect();
    let history = history::parse(&records, &id, &images).unwrap();
    assert_eq!(history.entries.len(), 4000);
    assert_eq!(history.entries.last().unwrap().item["text"], "Reply 1999");
}

#[test]
fn picture_only_prompts_are_kept_as_rows_and_skipped_in_previews() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let id = uuid::Uuid::new_v4().to_string();
    let picture = json!({"type":"image","source":{"type":"base64","media_type":"image/png",
        "data":"aGVsbG8="}});
    let records = [
        json!({"type":"user","uuid":"picture","sessionId":id,"cwd":"/tmp",
            "timestamp":"2026-12-07T00:00:00Z","message":{"content":[picture]}}),
        json!({"type":"user","uuid":"question","sessionId":id,"cwd":"/tmp",
            "timestamp":"2026-12-07T00:00:01Z","message":{"content":"What is this?"}}),
    ];
    let history = history::parse(&records, &id, &images).unwrap();
    assert_eq!(history.entries.len(), 2);
    assert_eq!(
        history.entries[0].item["imageSources"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        history.descriptor.first_prompt_preview.as_deref(),
        Some("What is this?")
    );
}

#[test]
fn history_replays_edit_patches_from_transcript_tool_results() {
    let root = tempfile::tempdir().unwrap();
    let images = provider_native::images::ImageStore::new(root.path().join("images"));
    let id = uuid::Uuid::new_v4().to_string();
    let records = [
        json!({"type":"assistant","uuid":"a","sessionId":id,"cwd":"/tmp","timestamp":"2026-12-07T00:00:00Z",
            "message":{"id":"api","content":[{"type":"tool_use","id":"w","name":"Write",
            "input":{"file_path":"/tmp/a.rs","content":"new"}}]}}),
        json!({"type":"user","uuid":"u","sessionId":id,"timestamp":"2026-12-07T00:00:01Z",
            "message":{"content":[{"type":"tool_result","tool_use_id":"w","content":"ok"}]},
            "toolUseResult":{"type":"update","filePath":"/tmp/a.rs","structuredPatch":[
                {"oldStart":1,"oldLines":1,"newStart":1,"newLines":1,"lines":["-old","+new"]}]}}),
    ];
    let history = history::parse(&records, &id, &images).unwrap();
    let detail = &history.entries.last().unwrap().item["detail"];
    assert_eq!(detail["type"], "edit");
    assert_eq!(detail["unifiedDiff"], "@@ -1,1 +1,1 @@\n-old\n+new");
}

#[tokio::test]
async fn timeline_reads_backwards_across_blocks_and_ignores_later_appends() {
    let root = tempfile::tempdir().unwrap();
    let mut client = ClaudeClient::new("unused".into());
    client.config_dir = Some(root.path().join("config"));
    let cwd = root.path().to_str().unwrap();
    let handle = AgentPersistenceHandle {
        provider: "claude".into(),
        session_id: uuid::Uuid::new_v4().to_string(),
        native_handle: None,
        metadata: None,
    };
    let dir = history::project_dir(&client, cwd).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join(format!("{}.jsonl", handle.session_id));
    let mut file = std::fs::File::create(&path).unwrap();
    for index in 0..135 {
        let line = json!({"type":"user","uuid":format!("id-{index}"),"sessionId":handle.session_id,
            "cwd":if index == 0 {cwd} else {"/other"},"timestamp":"2026-12-07T00:00:00Z",
            "padding":"x".repeat(if index == 64 {85000} else {500}),
            "message":{"content":format!("prompt {index}")}});
        writeln!(file, "{line}").unwrap();
    }
    let expected = client.history(&handle, cwd).await.unwrap();
    let tail = client.history_page(&handle, cwd, None).await.unwrap();
    let cursor = tail.older.unwrap();
    writeln!(file, "{{broken").unwrap();
    let mut head = client
        .history_page(&handle, cwd, Some(&cursor))
        .await
        .unwrap();
    assert!(head.older.is_none());
    head.entries.extend(tail.entries);
    assert_eq!(head.entries, expected);
    file.set_len(10).unwrap();
    assert!(
        client
            .history_page(&handle, cwd, Some(&cursor))
            .await
            .is_err()
    );
}
