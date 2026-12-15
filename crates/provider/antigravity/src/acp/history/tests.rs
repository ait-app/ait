use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord};
use provider_core::ports::agent_session::{AgentClient, AgentResumePurpose, AgentSessionSpec};
use provider_core::ports::environment::AgentEnvironment;
use tempfile::TempDir;

use super::*;
use crate::tests::logs;

const SESSION_A: &str = "11111111-2222-4333-8444-555555555551";
const SESSION_B: &str = "11111111-2222-4333-8444-555555555552";
const SESSION_SUMMARY: &str = "11111111-2222-4333-8444-555555555553";
const SESSION_OTHER: &str = "11111111-2222-4333-8444-555555555554";
const TINY_PNG_BASE64: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aKd0AAAAASUVORK5CYII=";

fn history_fixture(
    scenario: &str,
    history: &Value,
) -> (TempDir, AntigravityClient, AgentSessionSpec) {
    let (directory, mut client, spec) = crate::tests::fixture();
    let history_path = directory.path().join("history.json");
    std::fs::write(&history_path, serde_json::to_vec(history).unwrap()).unwrap();
    client.program = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/tests/fixtures/acp.py");
    client.environment = AgentEnvironment::try_from(BTreeMap::from([
        (
            "AGY_FIXTURE_LOG".to_owned(),
            directory
                .path()
                .join("requests.jsonl")
                .to_str()
                .unwrap()
                .to_owned(),
        ),
        ("AGY_ACP_SCENARIO".to_owned(), scenario.to_owned()),
        (
            "AGY_HISTORY_JSON".to_owned(),
            history_path.to_str().unwrap().to_owned(),
        ),
    ]))
    .unwrap();
    (directory, client, spec)
}

#[test]
fn summary_prefix_matches_summary_preamble() {
    assert!(crate::summary::PREAMBLE.starts_with(SUMMARY_TITLE_PREFIX));
}

#[tokio::test]
async fn list_sessions_filters_cwd_and_summary_sessions_and_sorts_newest_first() {
    let other_dir = TempDir::new().unwrap();
    let other_cwd = other_dir.path().canonicalize().unwrap();
    let (directory, client, spec) = history_fixture("", &json!({}));
    let workspace_cwd = Path::new(&spec.cwd).canonicalize().unwrap();
    let history = json!({
        "pages": [
            {
                "sessions": [
                    {
                        "sessionId": SESSION_SUMMARY,
                        "cwd": workspace_cwd.to_str().unwrap(),
                        "title": format!("{} Never execute...", SUMMARY_TITLE_PREFIX),
                        "updatedAt": "2026-12-07T15:59:00Z"
                    },
                    {
                        "sessionId": SESSION_A,
                        "cwd": workspace_cwd.to_str().unwrap(),
                        "title": "Older workspace session",
                        "updatedAt": "2026-12-07T10:00:00Z"
                    },
                    {
                        "sessionId": SESSION_OTHER,
                        "cwd": other_cwd.to_str().unwrap(),
                        "title": "Other workspace session",
                        "updatedAt": "2026-12-07T14:00:00Z"
                    }
                ],
                "nextCursor": "1"
            },
            {
                "sessions": [
                    {
                        "sessionId": SESSION_B,
                        "cwd": workspace_cwd.to_str().unwrap(),
                        "title": "Newer workspace session",
                        "updatedAt": "2026-12-07T15:00:00Z"
                    }
                ]
            }
        ]
    });
    std::fs::write(
        directory.path().join("history.json"),
        serde_json::to_vec(&history).unwrap(),
    )
    .unwrap();

    // Scoped to workspace cwd: filters out other cwd and summary session, newest first.
    let scoped = client
        .list_sessions(&ListOptions {
            cwd: Some(spec.cwd.clone()),
            scan_limit: 20,
        })
        .await
        .unwrap();
    assert_eq!(scoped.len(), 2);
    assert_eq!(scoped[0].provider_handle_id, SESSION_B);
    assert_eq!(scoped[0].title.as_deref(), Some("Newer workspace session"));
    assert_eq!(scoped[1].provider_handle_id, SESSION_A);
    assert_eq!(scoped[0].provider_id, PROVIDER);
    assert_eq!(scoped[0].provider_label, "Antigravity");

    // Host-wide listing includes other workspace but still excludes summary sessions.
    let all = client
        .list_sessions(&ListOptions {
            cwd: None,
            scan_limit: 2,
        })
        .await
        .unwrap();
    assert_eq!(all.len(), 2);
    assert_eq!(all[0].provider_handle_id, SESSION_B);
    assert_eq!(all[1].provider_handle_id, SESSION_OTHER);

    // Invalid scan_limit is rejected before launching a process.
    assert_eq!(
        client
            .list_sessions(&ListOptions {
                cwd: None,
                scan_limit: 0,
            })
            .await,
        Err(AgentSessionError::Rejected)
    );
    assert!(
        logs(&directory)
            .iter()
            .all(|entry| entry["rpc"]["method"] != "session/prompt")
    );
}

#[tokio::test]
async fn list_sessions_rejects_malformed_or_cyclic_pages() {
    let (_dir, client, spec) = history_fixture(
        "",
        &json!({
            "pages": [{
                "sessions": [{
                    "sessionId": SESSION_A,
                    "cwd": "/tmp",
                    "title": "Valid",
                    "updatedAt": "2026-12-07T10:00:00Z"
                }],
                "nextCursor": "0"
            }]
        }),
    );
    assert_eq!(
        client
            .list_sessions(&ListOptions {
                cwd: None,
                scan_limit: 10,
            })
            .await,
        Err(AgentSessionError::Failed)
    );

    let (_dir2, client2, _) = history_fixture(
        "",
        &json!({
            "pages": [{
                "sessions": [
                    {
                        "sessionId": SESSION_A,
                        "cwd": spec.cwd,
                        "title": "First",
                        "updatedAt": "2026-12-07T10:00:00Z"
                    },
                    {
                        "sessionId": SESSION_A,
                        "cwd": spec.cwd,
                        "title": "Duplicate",
                        "updatedAt": "2026-12-07T11:00:00Z"
                    }
                ]
            }]
        }),
    );
    assert_eq!(
        client2
            .list_sessions(&ListOptions {
                cwd: None,
                scan_limit: 10,
            })
            .await,
        Err(AgentSessionError::Failed)
    );
}

#[tokio::test]
async fn missing_acp_list_or_load_capability_degrades_cleanly() {
    let (_dir, client, spec) = history_fixture("missing-list", &json!({}));
    assert!(client.supports_session_import());
    assert_eq!(
        client
            .list_sessions(&ListOptions {
                cwd: Some(spec.cwd.clone()),
                scan_limit: 10,
            })
            .await,
        Err(AgentSessionError::Unavailable)
    );
    assert!(!client.supports_session_import());
    assert_eq!(
        client.settings(&spec.config)["capabilities"]["supportsSessionListing"],
        false
    );

    let (_dir2, client2, spec2) = history_fixture("missing-load", &json!({}));
    let handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: SESSION_A.to_owned(),
        native_handle: None,
        metadata: None,
    };
    assert_eq!(
        client2
            .inspect_session(&handle, &spec2.cwd)
            .await
            .unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(!client2.supports_session_import());
    assert_eq!(
        client2.settings(&spec2.config)["capabilities"]["supportsSessionListing"],
        true
    );
}

fn multiturn_history(workspace_cwd: &Path, other_cwd: &Path) -> Value {
    json!({
        "pages": [{
            "sessions": [
                {
                    "sessionId": SESSION_A,
                    "cwd": workspace_cwd.to_str().unwrap(),
                    "title": "Blog Analysis",
                    "updatedAt": "2026-12-07T15:30:00Z"
                },
                {
                    "sessionId": SESSION_OTHER,
                    "cwd": other_cwd.to_str().unwrap(),
                    "title": "Elsewhere",
                    "updatedAt": "2026-12-07T15:31:00Z"
                }
            ]
        }],
        "replays": {
            "11111111-2222-4333-8444-555555555551": [
                {"sessionUpdate": "available_commands_update", "availableCommands": []},
                {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "Read the file "}},
                {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "and check this image"}},
                {"sessionUpdate": "user_message_chunk", "content": {"type": "image", "mimeType": "image/png", "data": TINY_PNG_BASE64}},
                {"sessionUpdate": "agent_thought_chunk", "content": {"type": "text", "text": "Inspecting target file."}},
                {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call-read",
                    "name": "read_file",
                    "args": {"Path": "/tmp/example.rs"},
                    "status": "completed",
                    "kind": "read",
                    "title": "File example.rs",
                    "rawOutput": "fn main() {}"
                },
                {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call-shell",
                    "name": "run_command",
                    "rawInput": {"CommandLine": "echo ok"},
                    "rawOutput": {"output": "ok\n", "exit_code": 0},
                    "status": "completed",
                    "kind": "execute",
                    "title": "echo ok"
                },
                {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Done reading."}},
                {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "Now summarize"}},
                {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Summary ready."}}
            ]
        },
        "loadConfigs": {
            "11111111-2222-4333-8444-555555555551": {
                "configOptions": [
                    {
                        "id": "model", "category": "model", "type": "select",
                        "currentValue": "gemini-test",
                        "options": [{"value": "gemini-test", "name": "Gemini Test"}]
                    },
                    {
                        "id": "thought_level", "category": "thought_level", "type": "select",
                        "currentValue": "xhigh",
                        "options": [{"value": "xhigh", "name": "Extra High"}]
                    },
                    {
                        "id": "mode", "category": "mode", "type": "select",
                        "currentValue": "plan",
                        "options": [{"value": "plan", "name": "Plan"}]
                    }
                ]
            }
        }
    })
}

fn imported_record(
    cwd: &Path,
    inspected: &SessionHistory,
    handle: AgentPersistenceHandle,
) -> PersistedAgentRuntimeRecord {
    PersistedAgentRuntimeRecord {
        model_preset: None,
        config_revision: 0,
        id: "imported-agy-1".to_owned(),
        provider: PROVIDER.to_owned(),
        cwd: cwd.to_str().unwrap().to_owned(),
        workspace_id: None,
        created_at: inspected.created_at.clone(),
        updated_at: inspected.descriptor.last_activity_at.clone(),
        last_activity_at: None,
        last_user_message_at: None,
        title: None,
        title_origin: None,
        labels: BTreeMap::new(),
        last_status: AgentRuntimeStatus::Idle,
        last_mode_id: Some("default".to_owned()),
        config: Some(inspected.config.clone()),
        runtime_info: None,
        features: Vec::new(),
        persistence: Some(handle),
        last_error: None,
        requires_attention: false,
        attention_reason: None,
        attention_timestamp: None,
        muted_attention: None,
        shared_attention: None,
        internal: false,
        archived_at: None,
        owner: None,
        observation: None,
    }
}

fn assert_multiturn_entries(entries: &[NativeItem]) {
    let types: Vec<_> = entries
        .iter()
        .map(|entry| entry.item["type"].as_str().unwrap())
        .collect();
    assert_eq!(
        types,
        [
            "user_message",
            "reasoning",
            "tool_call",
            "tool_call",
            "assistant_message",
            "user_message",
            "assistant_message",
        ]
    );
    assert_eq!(
        entries[0].item["imageSources"].as_array().map(Vec::len),
        Some(1)
    );
    assert_eq!(entries[2].item["detail"]["type"], "read");
    assert_eq!(entries[2].item["detail"]["filePath"], "/tmp/example.rs");
    assert_eq!(entries[3].item["detail"]["type"], "shell");
    assert_eq!(entries[3].item["detail"]["exitCode"], 0);
    assert!(
        entries[..5]
            .iter()
            .all(|entry| entry.turn_id.as_deref() == Some("replay-1"))
    );
    assert!(
        entries[5..]
            .iter()
            .all(|entry| entry.turn_id.as_deref() == Some("replay-2"))
    );
    assert!(
        entries
            .iter()
            .all(|entry| entry.timestamp == "2026-12-07T15:30:00Z")
    );
}

#[tokio::test]
async fn inspect_session_replays_multiturn_tools_images_and_validates_cwd() {
    let other_dir = TempDir::new().unwrap();
    let (directory, client, spec) = history_fixture("", &json!({}));
    let workspace_cwd = Path::new(&spec.cwd).canonicalize().unwrap();
    let other_cwd = other_dir.path().canonicalize().unwrap();
    let history = multiturn_history(&workspace_cwd, &other_cwd);
    std::fs::write(
        directory.path().join("history.json"),
        serde_json::to_vec(&history).unwrap(),
    )
    .unwrap();

    let handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: SESSION_A.to_owned(),
        native_handle: None,
        metadata: None,
    };
    let inspected = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(inspected.descriptor.provider_handle_id, SESSION_A);
    assert_eq!(inspected.descriptor.cwd, workspace_cwd.to_str().unwrap());
    assert_eq!(
        inspected.descriptor.first_prompt_preview.as_deref(),
        Some("Read the file and check this image")
    );
    assert_eq!(
        inspected.descriptor.last_prompt_preview.as_deref(),
        Some("Now summarize")
    );
    assert_eq!(inspected.config.model.as_deref(), Some("gemini-test"));
    assert_eq!(
        inspected.config.thinking_option_id.as_deref(),
        Some("xhigh")
    );
    assert_eq!(inspected.config.mode_id.as_deref(), Some("plan"));
    assert_eq!(inspected.resume_metadata["transport"], "acp");
    assert_eq!(
        inspected.resume_metadata["cwd"],
        workspace_cwd.to_str().unwrap()
    );
    assert!(!inspected.active);
    assert!(inspected.parent_id.is_none());
    assert_multiturn_entries(&inspected.entries);

    // Wrong cwd is rejected even though AGY session/load itself would accept it.
    let other_handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: SESSION_OTHER.to_owned(),
        native_handle: None,
        metadata: None,
    };
    assert_eq!(
        client
            .inspect_session(&other_handle, &spec.cwd)
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    // Session close was sent cleanly after load.
    assert!(
        logs(&directory)
            .iter()
            .any(|frame| frame["rpc"]["method"] == "session/close")
    );
}

#[tokio::test]
async fn imported_session_integrates_with_agent_manager_and_resumes_over_acp() {
    use provider::service::agent_manager::AgentManager;
    use provider::storage::timeline::Timeline;

    let (directory, client, mut spec) = history_fixture("", &json!({}));
    let workspace_cwd = Path::new(&spec.cwd).canonicalize().unwrap();
    let history = json!({
        "pages": [{
            "sessions": [{
                "sessionId": SESSION_A,
                "cwd": workspace_cwd.to_str().unwrap(),
                "title": "Imported AGY chat",
                "updatedAt": "2026-12-07T15:40:00Z"
            }]
        }],
        "replays": {
            "11111111-2222-4333-8444-555555555551": [
                {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "hello from cli"}},
                {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "hi from agy"}}
            ]
        }
    });
    std::fs::write(
        directory.path().join("history.json"),
        serde_json::to_vec(&history).unwrap(),
    )
    .unwrap();

    let registry = Box::new(
        persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry::new(
            directory.path().join("agents.json"),
        ),
    );
    let timeline = Timeline::open(&directory.path().join("timeline.sqlite")).unwrap();
    let mut manager =
        provider::testing::Manager::new(AgentManager::new(registry).with_timeline(timeline));
    manager.register(Box::new(client.clone())).unwrap();

    let listed = manager
        .recent_sessions(json!({"providers": [PROVIDER], "cwd": spec.cwd}))
        .await
        .unwrap();
    assert_eq!(listed["entries"].as_array().unwrap().len(), 1);
    assert_eq!(listed["entries"][0]["providerHandleId"], SESSION_A);

    let handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: SESSION_A.to_owned(),
        native_handle: None,
        metadata: None,
    };
    let inspected = manager.inspect_native(&handle, &spec.cwd).await.unwrap();
    let record = imported_record(&workspace_cwd, &inspected, handle);
    let committed = manager.import_native(record, &inspected, false).unwrap();
    assert_eq!(committed.title.as_deref(), Some("Imported AGY chat"));
    assert_eq!(
        committed.runtime_info.as_ref().unwrap().mode_id.as_deref(),
        Some("default")
    );

    // Already-imported session is filtered out on subsequent recent_sessions queries.
    let listed_again = manager
        .recent_sessions(json!({"providers": [PROVIDER], "cwd": spec.cwd}))
        .await
        .unwrap();
    assert_eq!(listed_again["entries"].as_array().unwrap().len(), 0);
    assert_eq!(listed_again["filteredAlreadyImportedCount"], 1);

    // Imported persistence handle can immediately resume over ACP for a follow-up turn.
    let imported_handle = committed.persistence.unwrap();
    spec.cwd = workspace_cwd.to_str().unwrap().to_owned();
    spec.config = StoredAgentConfig {
        model: Some("gemini-test".to_owned()),
        thinking_option_id: Some("high".to_owned()),
        mode_id: Some("default".to_owned()),
        ..StoredAgentConfig::default()
    };
    let mut resumed = client
        .resume_session(&imported_handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    resumed.start_turn("continue", &spec.config).await.unwrap();
    let events = crate::tests::completed(resumed.as_mut()).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some("continue".to_owned())))
    );
    resumed.close().await.unwrap();
}

#[tokio::test]
async fn inspect_session_rejects_invalid_handles_and_mismatched_load_responses() {
    let other_dir = TempDir::new().unwrap();
    let (directory, client, spec) = history_fixture("", &json!({}));
    let workspace_cwd = Path::new(&spec.cwd).canonicalize().unwrap();

    for invalid in [
        AgentPersistenceHandle {
            provider: "claude".to_owned(),
            session_id: SESSION_A.to_owned(),
            native_handle: None,
            metadata: None,
        },
        AgentPersistenceHandle {
            provider: PROVIDER.to_owned(),
            session_id: "not-a-uuid".to_owned(),
            native_handle: None,
            metadata: None,
        },
        AgentPersistenceHandle {
            provider: PROVIDER.to_owned(),
            session_id: SESSION_A.to_owned(),
            native_handle: None,
            metadata: Some(BTreeMap::from([(
                "transport".to_owned(),
                json!("headless"),
            )])),
        },
        AgentPersistenceHandle {
            provider: PROVIDER.to_owned(),
            session_id: SESSION_A.to_owned(),
            native_handle: None,
            metadata: Some(BTreeMap::from([(
                "cwd".to_owned(),
                json!(other_dir.path().to_str().unwrap()),
            )])),
        },
    ] {
        assert_eq!(
            client
                .inspect_session(&invalid, &spec.cwd)
                .await
                .unwrap_err(),
            AgentSessionError::Rejected
        );
    }

    let wrong_id_history = json!({
        "pages": [{
            "sessions": [{
                "sessionId": SESSION_A,
                "cwd": workspace_cwd.to_str().unwrap(),
                "title": "Mismatch",
                "updatedAt": "2026-12-07T15:30:00Z"
            }]
        }],
        "wrongLoadSessionId": SESSION_B
    });
    std::fs::write(
        directory.path().join("history.json"),
        serde_json::to_vec(&wrong_id_history).unwrap(),
    )
    .unwrap();
    let valid_handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: SESSION_A.to_owned(),
        native_handle: None,
        metadata: None,
    };
    assert_eq!(
        client
            .inspect_session(&valid_handle, &spec.cwd)
            .await
            .unwrap_err(),
        AgentSessionError::Failed
    );

    let rpc_error_history = json!({
        "pages": [{
            "sessions": [{
                "sessionId": SESSION_A,
                "cwd": workspace_cwd.to_str().unwrap(),
                "title": "Error",
                "updatedAt": "2026-12-07T15:30:00Z"
            }]
        }],
        "loadError": {"code": -32000, "message": "session unreadable"}
    });
    std::fs::write(
        directory.path().join("history.json"),
        serde_json::to_vec(&rpc_error_history).unwrap(),
    )
    .unwrap();
    assert_eq!(
        client
            .inspect_session(&valid_handle, &spec.cwd)
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
}

#[test]
fn replay_keeps_a_daemon_exit_with_its_launch_across_user_messages() {
    let mut replay = Replay::new(SESSION_A, "2026-12-15T00:00:00Z", ImageStore::default());
    for update in [
        json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"start"}}),
        json!({"sessionUpdate":"tool_call","toolCallId":"server","name":"run_command",
            "status":"in_progress","args":{"CommandLine":"serve","IsDaemon":true}}),
        json!({"sessionUpdate":"user_message_chunk","content":{"type":"text","text":"next"}}),
        json!({"sessionUpdate":"tool_call_update","toolCallId":"server","status":"completed",
            "rawOutput":{"output":"stopped","exit_code":0}}),
    ] {
        replay.update(&update).unwrap();
    }
    let entries = replay.finish().unwrap();
    assert_eq!(entries.len(), 4);
    let launch = &entries[1];
    let exit = &entries[3];
    assert_eq!(launch.item["status"], "completed");
    assert!(launch.item["detail"].get("exitCode").is_none());
    assert_eq!(launch.turn_id, entries[0].turn_id);
    assert_eq!(exit.turn_id, launch.turn_id);
    assert_ne!(exit.turn_id, entries[2].turn_id);
    assert_eq!(exit.item["detail"]["exitCode"], 0);
    assert_eq!(exit.item["detail"]["command"], "serve");
}

#[tokio::test]
async fn inspect_session_handles_unfinished_tools_corrupt_images_and_fallback_config() {
    let (directory, client, spec) = history_fixture("", &json!({}));
    let workspace_cwd = Path::new(&spec.cwd).canonicalize().unwrap();
    let history = json!({
        "pages": [{
            "sessions": [{
                "sessionId": SESSION_A,
                "cwd": workspace_cwd.to_str().unwrap(),
                "title": "Partial session",
                "updatedAt": "2026-12-07T15:35:00Z"
            }]
        }],
        "replays": {
            "11111111-2222-4333-8444-555555555551": [
                {"sessionUpdate": "user_message_chunk", "content": {"type": "text", "text": "check"}},
                {"sessionUpdate": "user_message_chunk", "content": {"type": "image", "mimeType": "image/png", "data": "!!!not-base64!!!"}},
                {
                    "sessionUpdate": "tool_call",
                    "toolCallId": "call-stuck",
                    "name": "run_command",
                    "rawInput": {"CommandLine": "echo pending"},
                    "status": "in_progress",
                    "kind": "execute",
                    "title": "echo pending"
                }
            ]
        },
        "loadConfigs": {
            "11111111-2222-4333-8444-555555555551": {
                "models": {"currentModelId": "gemini-4-neon-high"},
                "modes": {"currentModeId": "full-access"}
            }
        }
    });
    std::fs::write(
        directory.path().join("history.json"),
        serde_json::to_vec(&history).unwrap(),
    )
    .unwrap();

    let handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: SESSION_A.to_owned(),
        native_handle: None,
        metadata: None,
    };
    let inspected = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(
        inspected.config.model.as_deref(),
        Some("gemini-4-neon-high")
    );
    // Never elevate imported sessions to unattended full-access automatically.
    assert_eq!(inspected.config.mode_id, None);
    assert_eq!(inspected.entries.len(), 2);
    assert!(
        inspected.entries[0].item["text"]
            .as_str()
            .unwrap()
            .contains(UNAVAILABLE_IMAGE)
    );
    assert_eq!(inspected.entries[1].item["type"], "tool_call");
    assert_eq!(inspected.entries[1].item["status"], "failed");
}

#[tokio::test]
#[ignore = "requires authenticated native AGY CLI"]
async fn native_agy_lists_and_inspects_real_conversation() {
    let program = std::env::var("AIT_AGY_TEST_BIN").unwrap_or_else(|_| "agy".to_owned());
    let client = AntigravityClient::new(program.into());
    let sessions = client
        .list_sessions(&ListOptions {
            cwd: None,
            scan_limit: 5,
        })
        .await
        .unwrap();
    assert!(
        !sessions.is_empty(),
        "expected at least one local AGY session"
    );
    let first = &sessions[0];
    let handle = AgentPersistenceHandle {
        provider: PROVIDER.to_owned(),
        session_id: first.provider_handle_id.clone(),
        native_handle: None,
        metadata: None,
    };
    let history = client.inspect_session(&handle, &first.cwd).await.unwrap();
    assert_eq!(
        history.descriptor.provider_handle_id,
        first.provider_handle_id
    );
    assert_eq!(history.resume_metadata["transport"], "acp");
}
