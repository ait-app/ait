use std::{collections::BTreeMap, time::Duration};

use domain::agent_runtime::StoredAgentConfig;
use serde_json::{Value, json};
use tempfile::TempDir;

use super::client::OpenCodeClient;
use super::*;
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
    AgentTurnEvent,
};

#[cfg(unix)]
mod execution;

#[cfg(unix)]
mod ownership;

#[cfg(unix)]
mod compaction;

#[cfg(unix)]
mod termination;

#[cfg(unix)]
mod resume;

#[cfg(unix)]
mod mcp;

#[cfg(unix)]
#[tokio::test]
async fn native_protocol_updates_options_resolves_cancelled_permissions_and_rejects_unknown_calls()
{
    let (root, client, spec) = fixture("protocol-controls");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("fixture", &spec.config).await.unwrap();
    let mut requested = None;
    let mut resolved = None;
    let mut updated = false;
    loop {
        match event(session.as_mut()).await {
            AgentTurnEvent::PermissionRequested(request) => {
                requested = Some(request["id"].as_str().unwrap().to_owned());
            }
            AgentTurnEvent::PermissionResolved(id) => resolved = Some(id),
            AgentTurnEvent::RuntimeInfo(_) => updated = true,
            AgentTurnEvent::Completed(text) => {
                assert_eq!(text.as_deref(), Some("authoritative answer"));
                break;
            }
            AgentTurnEvent::Failed | AgentTurnEvent::Cancelled => panic!("fixture turn failed"),
            _ => {}
        }
    }
    assert!(updated);
    assert!(requested.is_some());
    assert_eq!(requested, resolved);
    let messages = requests(&root);
    assert!(messages.iter().any(
        |message| message["id"] == "unsupported-fixture" && message["error"]["code"] == -32601
    ));
    assert!(
        !messages
            .iter()
            .any(|message| message["id"] == "permission" && message.get("result").is_some())
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn bot_denies_acp_permissions_and_completes_without_interactive_approval() {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    let (root, client, spec) = fixture("permission");
    let registry = FileBackedAgentRuntimeRegistry::new(root.path().join("agents.json"));
    registry.initialize().unwrap();
    let mut manager = Manager::new(AgentManager::new(Box::new(registry.clone())));
    manager.register(Box::new(client)).unwrap();
    manager
        .create_internal(
            "bot-agent",
            &spec,
            json!(domain::bot::AgentOwner {
                bot_id: domain::BotId::generate(),
                conversation_id: domain::ConversationId::generate(),
                workspace_id: "workspace-1".into(),
            }),
        )
        .await
        .unwrap();
    manager.send("bot-agent", "execute").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            manager.poll().await.unwrap();
            let record = registry.get("bot-agent").unwrap().unwrap();
            assert_ne!(
                record.attention_reason,
                Some(domain::agent_runtime::AgentAttentionReason::Permission)
            );
            if manager.active_turn("bot-agent").is_none() {
                assert_eq!(
                    record.last_status,
                    domain::agent_runtime::AgentRuntimeStatus::Idle
                );
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let callback = requests(&root)
        .into_iter()
        .find(|request| request["id"] == "permission")
        .unwrap();
    assert_eq!(callback["result"]["outcome"]["optionId"], "reject");
    manager.close_all().await.unwrap();
}

#[cfg(unix)]
/// Create an offline ACP client and spec for `scenario`, owned by the returned isolated directory.
pub(super) fn fixture(scenario: &str) -> (TempDir, OpenCodeClient, AgentSessionSpec) {
    let root = tempfile::tempdir().unwrap();
    let cwd = root
        .path()
        .canonicalize()
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let binary =
        std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/opencode_acp.py");
    let mut client = OpenCodeClient::new(binary);
    client.environment = BTreeMap::from([
        ("AIT_ACP_FIXTURE_ROOT".into(), cwd.clone()),
        ("AIT_ACP_SCENARIO".into(), scenario.into()),
    ]);
    let spec = AgentSessionSpec {
        provider: "opencode".into(),
        cwd,
        config: StoredAgentConfig {
            model: Some("local/model".into()),
            mode_id: Some("build".into()),
            ..StoredAgentConfig::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    (root, client, spec)
}

/// Write confinement of an Agent whose sandboxed worktree is `root`; `root` must hold `.git`.
pub(super) fn confinement(
    root: &std::path::Path,
) -> Option<domain::workspace::sandbox::WriteConfinement> {
    let workspace = serde_json::from_value(json!({
        "workspaceId": "wks_00000000000000a1", "projectId": "prj_1", "kind": "worktree",
        "cwd": root, "worktreeRoot": root, "displayName": "sandbox",
        "createdAt": "2026-01-01T00:00:00Z", "updatedAt": "2026-01-01T00:00:00Z",
        "archivedAt": null, "sandbox": "worktree_writes"
    }))
    .unwrap();
    domain::workspace::sandbox::WriteConfinement::for_workspace(&workspace)
}

/// Read the fixture's captured ACP frames from `root`; missing or malformed test records panic.
pub(super) fn requests(root: &TempDir) -> Vec<Value> {
    std::fs::read_to_string(root.path().join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

#[cfg(unix)]
async fn poll_until_idle(manager: &mut provider::testing::Manager, id: &str) {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            manager.poll().await.unwrap();
            if manager.active_turn(id).is_none() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

/// Poll `session` for its next event, panicking on provider failure or a ten-second test timeout.
pub(super) async fn event(session: &mut dyn AgentSession) -> AgentTurnEvent {
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                return event;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap()
}

async fn completed(
    session: &mut dyn AgentSession,
) -> Vec<provider_core::protocol::timeline::NativeItem> {
    let mut items = Vec::new();
    loop {
        match event(session).await {
            AgentTurnEvent::Timeline(entry) => items.push(entry),
            AgentTurnEvent::History(entries) => items = entries,
            AgentTurnEvent::Completed(text) => {
                assert_eq!(text.as_deref(), Some("authoritative answer"));
                return items;
            }
            AgentTurnEvent::Cancelled | AgentTurnEvent::Failed => {
                panic!("unexpected terminal event")
            }
            _ => {}
        }
    }
}

async fn projected_turn(
    session: &mut dyn AgentSession,
    timeline: &provider::storage::timeline::Timeline,
) -> Vec<provider_core::protocol::timeline::NativeItem> {
    let mut streamed = false;
    let mut items = Vec::new();
    loop {
        match event(session).await {
            AgentTurnEvent::Progress { observation, entry } => {
                provider::testing::progress_timeline(
                    timeline,
                    "agent",
                    "opencode",
                    &observation,
                    &entry,
                )
                .unwrap();
                streamed = true;
            }
            AgentTurnEvent::Timeline(entry) => {
                provider::testing::append_timeline(
                    timeline,
                    "agent",
                    "opencode",
                    std::slice::from_ref(&entry),
                )
                .unwrap();
                items.push(entry);
            }
            AgentTurnEvent::History(entries) => {
                provider::testing::reconcile_timeline(timeline, "agent", "opencode", &entries)
                    .unwrap();
                items = entries;
            }
            AgentTurnEvent::Completed(_) => {
                assert!(streamed);
                return items;
            }
            AgentTurnEvent::Cancelled | AgentTurnEvent::Failed => panic!("turn failed"),
            _ => {}
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn acp_model_error_preserves_native_reason_input_history_and_resume_identity() {
    let (_root, client, spec) = fixture("model-error");
    let mut session = client.create_session(&spec).await.unwrap();
    let prompt = provider_core::protocol::prompt::AgentPrompt {
        text: "inspect".into(),
        client_message_id: Some("failed-input".into()),
        ..Default::default()
    };
    session.start_input(&prompt, &spec.config).await.unwrap();
    let mut history = None;
    loop {
        match event(session.as_mut()).await {
            AgentTurnEvent::History(entries) => history = Some(entries),
            AgentTurnEvent::Failed => break,
            AgentTurnEvent::RuntimeInfo(_) | AgentTurnEvent::Timeline(_) => {}
            unexpected => panic!("unexpected event: {unexpected:?}"),
        }
    }
    let history = history.unwrap();
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].item["clientMessageId"], "failed-input");
    assert_eq!(history[0].turn_id.as_deref(), Some("failed-input"));
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let message = session.failure_message().unwrap();
    assert!(message.contains("OpenCode's free tier can only be used from within OpenCode"));
    assert!(message.contains("RPC -32603"));
    assert!(message.contains("Check your account or permissions"));
    assert_replay(&history, &client.history(&handle, &spec.cwd).await.unwrap());
    let mut resumed = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    resumed.start_turn("retry", &spec.config).await.unwrap();
    let entries = completed(resumed.as_mut()).await;
    assert_eq!(entries.len(), 3);
    assert_eq!(entries[0].item["clientMessageId"], "failed-input");
    assert_eq!(resumed.failure_message(), None);
    assert_eq!(resumed.persistence().unwrap().session_id, handle.session_id);
    resumed.close().await.unwrap();
}

async fn recorded_turn(
    session: &mut dyn AgentSession,
    timeline: &provider::storage::timeline::Timeline,
    turn: &str,
) -> Vec<provider_core::protocol::timeline::NativeItem> {
    let mut history = Vec::new();
    let mut observed = false;
    loop {
        match event(session).await {
            AgentTurnEvent::Timeline(entry) => {
                assert!(!observed);
                assert_eq!(entry.item["type"], "user_message");
                assert_eq!(entry.turn_id.as_deref(), Some(turn));
                provider::testing::append_timeline(timeline, "agent", "opencode", &[entry])
                    .unwrap();
            }
            AgentTurnEvent::Progress { observation, entry } => {
                assert_eq!(entry.turn_id.as_deref(), Some(turn));
                provider::testing::progress_timeline(
                    timeline,
                    "agent",
                    "opencode",
                    &observation,
                    &entry,
                )
                .unwrap();
                observed = true;
            }
            AgentTurnEvent::History(entries) => {
                assert!(observed);
                provider::testing::reconcile_timeline(timeline, "agent", "opencode", &entries)
                    .unwrap();
                history = entries;
            }
            AgentTurnEvent::Completed(text) => {
                assert_eq!(text.as_deref(), Some("authoritative answer"));
                assert_ne!(
                    history,
                    [] as [provider_core::protocol::timeline::NativeItem; 0]
                );
                return history;
            }
            AgentTurnEvent::RuntimeInfo(_) | AgentTurnEvent::Usage(_) => {}
            unexpected => panic!("unexpected event: {unexpected:?}"),
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn acp_live_and_replayed_turns_keep_each_prompt_before_its_reply_without_duplicate_tools() {
    for scenario in ["wrapped-tool", "echo-user-tool"] {
        let (root, client, spec) = fixture(scenario);
        let mut session = client.create_session(&spec).await.unwrap();
        let timeline = provider::testing::memory_timeline().unwrap();
        for index in 0..2 {
            let prompt = provider_core::protocol::prompt::AgentPrompt {
                text: format!("inspect {index}"),
                client_message_id: Some(format!("client-{index}")),
                ..Default::default()
            };
            let turn = session.start_input(&prompt, &spec.config).await.unwrap();
            let history = recorded_turn(session.as_mut(), &timeline, &turn).await;
            let (_, rows) = provider::testing::timeline_entries(&timeline, "agent").unwrap();
            assert_eq!(rows.len(), (index + 1) * 3);
            for (group, entries) in rows.as_chunks::<3>().0.iter().enumerate() {
                assert_eq!(
                    entries
                        .iter()
                        .map(|row| row.item["type"].as_str().unwrap())
                        .collect::<Vec<_>>(),
                    ["user_message", "tool_call", "assistant_message"]
                );
                assert_eq!(
                    entries[0].item["clientMessageId"],
                    format!("client-{group}")
                );
                assert!(entries.iter().all(|row| row.turn_id == entries[0].turn_id));
                assert_eq!(entries[1].item["status"], "completed");
            }
            let handle = session.persistence().unwrap();
            assert_replay(&history, &client.history(&handle, &spec.cwd).await.unwrap());
        }
        assert_eq!(
            requests(&root)
                .iter()
                .filter(|request| request["method"] == "session/prompt")
                .map(|request| request["params"]["messageId"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["client-0", "client-1"]
        );
        session.close().await.unwrap();
    }
}

#[cfg(unix)]
#[tokio::test]
async fn interrupted_compaction_fails_the_live_marker_before_cancelled_turn_settlement() {
    let (_root, client, spec) = fixture("compaction-interrupted");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("/compact", &spec.config).await.unwrap();
    let mut statuses = Vec::new();
    loop {
        match event(session.as_mut()).await {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "compaction" => {
                statuses.push(entry.item["status"].as_str().unwrap().to_owned());
            }
            AgentTurnEvent::History(entries) => {
                assert_eq!(statuses, ["loading", "failed"]);
                assert!(
                    entries
                        .iter()
                        .any(|entry| entry.item["type"] == "compaction"
                            && entry.item["status"] == "failed")
                );
            }
            AgentTurnEvent::Cancelled => break,
            AgentTurnEvent::RuntimeInfo(_) | AgentTurnEvent::Timeline(_) => {}
            other => panic!("unexpected interrupted compaction event: {other:?}"),
        }
    }
    assert_eq!(statuses, ["loading", "failed"]);
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_native_command_without_a_user_row_keeps_history_and_does_not_repeat_the_last_answer() {
    let (_root, client, spec) = fixture("normal");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("initial", &spec.config).await.unwrap();
    let previous = completed(session.as_mut()).await;
    session.start_turn("/compact", &spec.config).await.unwrap();
    let mut replayed = false;
    let mut statuses = Vec::new();
    loop {
        match event(session.as_mut()).await {
            AgentTurnEvent::History(entries) => {
                let previous_entries: Vec<_> = entries
                    .iter()
                    .filter(|entry| entry.item["type"] != "compaction")
                    .cloned()
                    .collect();
                assert_replay(&previous, &previous_entries);
                assert!(
                    entries
                        .iter()
                        .any(|entry| entry.item["type"] == "compaction"
                            && entry.item["status"] == "completed")
                );
                replayed = true;
            }
            AgentTurnEvent::Completed(text) => {
                assert!(replayed);
                assert_eq!(text, None);
                assert_eq!(statuses, ["loading", "completed"]);
                break;
            }
            AgentTurnEvent::Timeline(entry) => {
                if entry.item["type"] == "compaction" {
                    assert!(
                        !replayed,
                        "compaction progress must arrive before history replay"
                    );
                    statuses.push(entry.item["status"].as_str().unwrap().to_owned());
                    continue;
                }
                assert_eq!(entry.item["type"], "user_message");
                assert_eq!(entry.item["text"], "/compact");
            }
            AgentTurnEvent::RuntimeInfo(_) => {}
            unexpected => panic!("unexpected event: {unexpected:?}"),
        }
    }
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_multiple_turns_replay_and_legacy_resume_keep_native_identity_and_client_ids() {
    let (root, client, spec) = fixture("normal");
    let mut session = client.create_session(&spec).await.unwrap();
    let mut all = Vec::new();
    for index in 0..2 {
        let prompt = provider_core::protocol::prompt::AgentPrompt {
            text: format!("hello {index}"),
            client_message_id: Some(format!("client-{index}")),
            ..Default::default()
        };
        session.start_input(&prompt, &spec.config).await.unwrap();
        assert_eq!(
            session
                .start_turn("overlap", &spec.config)
                .await
                .unwrap_err(),
            AgentSessionError::Rejected
        );
        all = completed(session.as_mut()).await;
    }
    let handle = session.persistence().unwrap();
    assert_eq!(handle.session_id, "ses_one");
    assert_eq!(handle.native_handle.as_ref().unwrap(), "ses_one");
    let saved = &handle.metadata.as_ref().unwrap()["opencode"];
    assert_eq!(saved["clients"]["user1"], "client-0");
    assert_eq!(saved["clients"]["user2"], "client-1");
    session.close().await.unwrap();
    let listed = client
        .list_sessions(&provider_core::ports::native_history::ListOptions {
            cwd: Some(spec.cwd.clone()),
            scan_limit: 10,
        })
        .await
        .unwrap();
    assert_eq!(listed[0].first_prompt_preview.as_deref(), Some("hello 0"));
    assert_eq!(listed[0].last_prompt_preview.as_deref(), Some("hello 1"));
    let before = std::fs::read(root.path().join("native-fixture.json")).unwrap();
    assert_replay(&all, &client.history(&handle, &spec.cwd).await.unwrap());
    let mut encoded = handle.clone();
    encoded.native_handle = Some(json!(saved.to_string()));
    assert_replay(&all, &client.history(&encoded, &spec.cwd).await.unwrap());
    assert_eq!(
        std::fs::read(root.path().join("native-fixture.json")).unwrap(),
        before
    );
    let mut legacy = handle.clone();
    legacy.native_handle =
        Some(json!({"config":spec.config,"model":"local/model","clients":saved["clients"]}));
    let mut resumed = client
        .resume_session(&legacy, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    resumed
        .start_turn("after restart", &spec.config)
        .await
        .unwrap();
    assert_eq!(completed(resumed.as_mut()).await.len(), 6);
    resumed.close().await.unwrap();
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/prompt")
            .count(),
        3
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_settlement_keeps_user_messages_before_live_replies_across_turns() {
    let (root, client, spec) = fixture("normal");
    let mut session = client.create_session(&spec).await.unwrap();
    let timeline = provider::testing::memory_timeline().unwrap();
    for index in 0..2 {
        let prompt = provider_core::protocol::prompt::AgentPrompt {
            text: format!("hello {index}"),
            client_message_id: Some(format!("client-{index}")),
            ..Default::default()
        };
        session.start_input(&prompt, &spec.config).await.unwrap();
        projected_turn(session.as_mut(), &timeline).await;
        let rows = provider::testing::timeline_entries(&timeline, "agent")
            .unwrap()
            .1;
        assert_eq!(rows.len(), (index + 1) * 2);
        for turn in 0..=index {
            assert_eq!(rows[turn * 2].item["type"], "user_message");
            assert_eq!(
                rows[turn * 2].item["clientMessageId"],
                format!("client-{turn}")
            );
            assert_eq!(rows[turn * 2 + 1].item["text"], "authoritative answer");
            assert!(rows[turn * 2].timestamp <= rows[turn * 2 + 1].timestamp);
        }
    }
    session.close().await.unwrap();
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/prompt")
            .count(),
        2
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_replays_more_than_the_control_queue_without_truncating_history() {
    let (root, client, spec) = fixture("normal");
    let history = (0..160).flat_map(|index| [
        json!({"id":format!("user{index}"),"type":"user","text":format!("user {index}")}),
        json!({"id":format!("answer{index}"),"type":"assistant","content":[{"type":"text","text":format!("answer {index}")}]}),
    ]).collect::<Vec<_>>();
    std::fs::write(
        root.path().join("native-fixture.json"),
        json!({"seq":160,"history":history}).to_string(),
    )
    .unwrap();
    let handle = domain::agent_runtime::AgentPersistenceHandle {
        provider: "opencode".into(),
        session_id: "ses_one".into(),
        native_handle: None,
        metadata: None,
    };
    let imported = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(imported.entries.len(), 320);
    assert_eq!(
        imported.descriptor.first_prompt_preview.as_deref(),
        Some("user 0")
    );
    assert_eq!(
        imported.descriptor.last_prompt_preview.as_deref(),
        Some("user 159")
    );
    assert_eq!(imported.entries.last().unwrap().item["text"], "answer 159");
    let mut page = client.history_page(&handle, &spec.cwd, None).await.unwrap();
    assert_eq!(page.entries.len(), 100);
    let mut all = page.entries;
    while let Some(cursor) = page.older {
        page = client
            .history_page(&handle, &spec.cwd, Some(&cursor))
            .await
            .unwrap();
        page.entries.append(&mut all);
        all = page.entries;
    }
    assert_replay(&imported.entries, &all);
    assert!(
        requests(&root)
            .iter()
            .all(|request| request["method"] != "session/prompt")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_missing_preview_replay_keeps_discovered_sessions_without_prompting() {
    let (root, client, spec) = fixture("preview-failed");
    std::fs::write(
        root.path().join("native-fixture.json"),
        r#"{"seq":0,"history":[]}"#,
    )
    .unwrap();
    let listed = client
        .list_sessions(&provider_core::ports::native_history::ListOptions {
            cwd: Some(spec.cwd),
            scan_limit: 10,
        })
        .await
        .unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!(listed[0].provider_handle_id, "ses_one");
    assert!(listed[0].first_prompt_preview.is_none());
    assert!(
        requests(&root)
            .iter()
            .all(|request| request["method"] != "session/prompt"
                && request["method"] != "session/new"
                && request["method"] != "session/set_config_option")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_forms_keep_multiselect_values_custom_fields_and_single_reply() {
    let (root, client, spec) = fixture("question");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("ask", &spec.config).await.unwrap();
    let request = loop {
        if let AgentTurnEvent::PermissionRequested(request) = event(session.as_mut()).await {
            break request;
        }
    };
    assert_eq!(request["kind"], "question");
    assert_eq!(
        request["input"]["questions"][0]["options"][0]["label"],
        "Rust, stable"
    );
    assert_eq!(session.pending_permissions().len(), 1);
    let id = request["id"].as_str().unwrap();
    assert_eq!(
        session
            .respond_permission(
                id,
                &json!({"behavior":"allow","updatedInput":{"answers":{"language":["invalid"]}}})
            )
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    assert_eq!(
        session
            .respond_permission(
                id,
                &json!({"behavior":"allow","updatedInput":{"content":{"language":["rust","rust"]}}})
            )
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    session.respond_permission(id, &json!({"behavior":"allow","updatedInput":{"answers":{"language":["Rust, stable","Go"],"language_custom":"C++"}}})).await.unwrap();
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert!(
        session
            .respond_permission(id, &json!({"behavior":"allow"}))
            .await
            .is_err()
    );
    completed(session.as_mut()).await;
    let replies = requests(&root)
        .into_iter()
        .filter(|message| message["id"] == "question" && message.get("method").is_none())
        .collect::<Vec<_>>();
    assert_eq!(replies.len(), 1);
    assert_eq!(
        replies[0]["result"],
        json!({"action":"accept","content":{"language":["rust","go"],"language_custom":"C++"}})
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_declining_a_form_continues_the_turn_without_interrupting_it() {
    let (root, client, spec) = fixture("question");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("ask", &spec.config).await.unwrap();
    loop {
        if let AgentTurnEvent::PermissionRequested(request) = event(session.as_mut()).await {
            session
                .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
                .await
                .unwrap();
            break;
        }
    }
    completed(session.as_mut()).await;
    assert!(
        !requests(&root)
            .iter()
            .any(|request| request["method"] == "session/cancel")
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_native_permission_options_and_rejection_allow_a_followup_turn() {
    let (root, client, spec) = fixture("permission");
    let mut session = client.create_session(&spec).await.unwrap();
    for behavior in ["deny", "allow"] {
        session.start_turn("shell", &spec.config).await.unwrap();
        loop {
            if let AgentTurnEvent::PermissionRequested(request) = event(session.as_mut()).await {
                session
                    .respond_permission(
                        request["id"].as_str().unwrap(),
                        &json!({"behavior":behavior}),
                    )
                    .await
                    .unwrap();
                break;
            }
        }
        completed(session.as_mut()).await;
    }
    let replies = requests(&root)
        .into_iter()
        .filter(|message| message["id"] == "permission" && message.get("method").is_none())
        .collect::<Vec<_>>();
    assert_eq!(replies[0]["result"]["outcome"]["optionId"], "reject");
    assert_eq!(replies[1]["result"]["outcome"]["optionId"], "once");
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_cancel_waits_for_settlement_and_clears_pending_questions() {
    let (_root, client, spec) = fixture("question");
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session.start_turn("ask", &spec.config).await.unwrap();
    let request = loop {
        if let AgentTurnEvent::PermissionRequested(request) = event(session.as_mut()).await {
            break request;
        }
    };
    session.cancel_turn(&turn).await.unwrap();
    assert_eq!(
        session
            .start_turn("too early", &spec.config)
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    loop {
        if matches!(event(session.as_mut()).await, AgentTurnEvent::Cancelled) {
            break;
        }
    }
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert!(
        session
            .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
            .await
            .is_err()
    );
    session.start_turn("next", &spec.config).await.unwrap();
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn native_replay_replaces_previously_invalid_wrapped_tool_projections() {
    let (root, client, spec) = fixture("wrapped-tool");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("inspect", &spec.config).await.unwrap();
    let items = completed(session.as_mut()).await;
    let tool = items
        .iter()
        .find(|entry| entry.item["type"] == "tool_call")
        .unwrap();
    assert_eq!(tool.item["detail"]["output"], "/work\n");
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let history = client.history(&handle, &spec.cwd).await.unwrap();
    assert_replay(&items, &history);

    let mut old = tool.clone();
    old.item["detail"]["output"] = json!({"metadata":{"exit":0},"output":"/work\n"});
    let timeline = provider::testing::memory_timeline().unwrap();
    let (old_epoch, _) =
        provider::testing::append_timeline(&timeline, "agent", "opencode", &[old]).unwrap();
    let epoch =
        provider::testing::reconcile_timeline(&timeline, "agent", "opencode", &history).unwrap();
    assert_ne!(epoch, old_epoch);
    let (_, repaired) = provider::testing::timeline_entries(&timeline, "agent").unwrap();
    assert!(
        repaired
            .iter()
            .any(|row| row.item["detail"]["output"] == "/work\n")
    );
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/prompt")
            .count(),
        1
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_one_megabyte_tool_output_stays_in_native_storage_with_bounded_timeline() {
    let (root, client, spec) = fixture("large-tool");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("read", &spec.config).await.unwrap();
    let items = completed(session.as_mut()).await;
    let tool = items
        .iter()
        .find(|entry| entry.item["type"] == "tool_call")
        .unwrap();
    assert!(serde_json::to_vec(tool).unwrap().len() < 768 * 1024);
    assert!(
        tool.item["detail"]["content"]
            .as_str()
            .unwrap()
            .contains("Output truncated")
    );
    let native: Value =
        serde_json::from_slice(&std::fs::read(root.path().join("native-fixture.json")).unwrap())
            .unwrap();
    assert_eq!(
        native["history"][1]["content"][0]["output"]
            .as_str()
            .unwrap()
            .len(),
        1_048_576
    );
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    assert_replay(&items, &client.history(&handle, &spec.cwd).await.unwrap());
}

#[cfg(unix)]
#[tokio::test]
async fn acp_discovery_never_prompts_and_deletes_its_native_query_session() {
    let (root, client, spec) = fixture("normal");
    let details = client.discover(&spec.cwd).await.unwrap();
    assert_eq!(details.models[0]["id"], "local/model");
    assert_eq!(
        client
            .list_sessions(&provider_core::ports::native_history::ListOptions {
                cwd: Some(spec.cwd),
                scan_limit: 10
            })
            .await
            .unwrap(),
        [] as [provider_core::ports::native_history::SessionDescriptor; 0]
    );
    assert!(!root.path().join("native-fixture.json").exists());
    assert!(
        client
            .summary_model(&[json!({"id":"local/mini","isSelectable":true})])
            .is_some()
    );
    assert!(
        !requests(&root)
            .iter()
            .any(|request| request["method"] == "session/prompt")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_discovery_omits_unavailable_default_thinking_options() {
    let (_root, client, spec) = fixture("no-thinking");

    let details = client.discover(&spec.cwd).await.unwrap();

    assert_eq!(details.models[0]["defaultThinkingOptionId"], "default");
    assert_eq!(details.models[1]["thinkingOptions"], json!([]));
    assert!(details.models[1].get("defaultThinkingOptionId").is_none());
}

#[cfg(unix)]
#[tokio::test]
async fn acp_exposes_native_session_capabilities_and_rejects_missing_model_before_prompting() {
    let (_root, client, spec) = fixture("no-history");
    assert!(client.is_available().await.unwrap());
    client.discover(&spec.cwd).await.unwrap();
    assert!(!client.supports_session_import());
    assert_eq!(
        client.settings(&spec.config)["capabilities"]["supportsSessionListing"],
        false
    );
    let (root, client, spec) = fixture("missing-model");
    assert!(matches!(
        client.create_session(&spec).await,
        Err(AgentSessionError::Rejected)
    ));
    assert!(
        !requests(&root)
            .iter()
            .any(|request| request["method"] == "session/prompt")
    );
    assert!(!root.path().join("native-fixture.json").exists());
    let (_root, client, spec) = fixture("normal");
    assert!(client.is_available().await.unwrap());
    assert_eq!(
        client.diagnostic().await.unwrap(),
        "OpenCode 2.0.25: ACP initialized."
    );
    let models = [
        json!({"id":"google/gemini-2.5-pro"}),
        json!({"id":"google/gemini-2.5-flash"}),
    ];
    assert_eq!(
        client.summary_model(&models).unwrap().model.as_deref(),
        Some("google/gemini-2.5-flash")
    );
    assert!(client.summary_model(&models[..1]).is_none());
    assert!(client.supports_session_import());
    assert_eq!(
        client.settings(&spec.config)["capabilities"]["supportsSessionListing"],
        true
    );
    let (_root, client, mut spec) = fixture("custom-mode");
    spec.config.mode_id = Some("review".into());
    let mut session = client.create_session(&spec).await.unwrap();
    let info = session.runtime_info().await.unwrap();
    let extra = info.extra.unwrap();
    assert_eq!(extra["availableModes"].as_array().unwrap().len(), 1);
    assert_eq!(extra["availableModes"][0]["id"], "review");
    assert_eq!(
        client.settings(&spec.config)["availableModes"],
        serde_json::json!([])
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_ambiguous_admission_is_never_resubmitted() {
    let (root, client, spec) = fixture("ambiguous");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("once", &spec.config).await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if session.poll_turn().is_err() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert!(session.start_turn("retry", &spec.config).await.is_err());
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|message| message["method"] == "session/prompt")
            .count(),
        1
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_malformed_initialization_and_timeouts_fail_closed() {
    for scenario in ["malformed", "hung"] {
        let (_root, mut client, spec) = fixture(scenario);
        client.startup_timeout = Duration::from_millis(150);
        assert!(client.create_session(&spec).await.is_err());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn acp_concurrent_immutable_executables_are_isolated() {
    let mut tasks = tokio::task::JoinSet::new();
    for _ in 0..32 {
        tasks.spawn(async {
            let (_root, client, spec) = fixture("normal");
            let mut session = client.create_session(&spec).await.unwrap();
            session
                .start_turn("concurrent", &spec.config)
                .await
                .unwrap();
            completed(session.as_mut()).await;
            session.close().await.unwrap();
        });
    }
    while let Some(result) = tasks.join_next().await {
        result.unwrap();
    }
}

#[test]
fn acp_configuration_rejects_unsupported_policy_before_launch() {
    for config in [
        StoredAgentConfig {
            mode_id: Some("bad\nmode".into()),
            ..Default::default()
        },
        StoredAgentConfig {
            model: Some("missing-provider".into()),
            ..Default::default()
        },
        StoredAgentConfig {
            mcp_servers: Some(BTreeMap::from([(
                "legacy".into(),
                json!({"type":"sse","url":"https://legacy.test/sse"}),
            )])),
            ..Default::default()
        },
        StoredAgentConfig {
            mcp_servers: Some(BTreeMap::from([(
                "relative".into(),
                json!({"type":"stdio","command":"server"}),
            )])),
            ..Default::default()
        },
    ] {
        assert_eq!(config::validate(&config), Err(AgentSessionError::Rejected));
    }
    for server in [
        json!({"type":"http","url":"http://127.0.0.1:7316/mcp/agents",
            "headers":{"Authorization":"Bearer token"}}),
        json!({"type":"stdio","command":"/usr/bin/server","args":["--stdio"]}),
    ] {
        let config = StoredAgentConfig {
            mcp_servers: Some(BTreeMap::from([("ait".into(), server)])),
            ..Default::default()
        };
        assert_eq!(config::validate(&config), Ok(()));
    }
}

#[cfg(unix)]
mod installed;

fn assert_replay(
    items: &[provider_core::protocol::timeline::NativeItem],
    replay: &[provider_core::protocol::timeline::NativeItem],
) {
    let timeline = provider::testing::memory_timeline().unwrap();
    let (epoch, _) =
        provider::testing::append_timeline(&timeline, "agent", "opencode", items).unwrap();
    let (_, before) = provider::testing::timeline_entries(&timeline, "agent").unwrap();
    assert_eq!(
        provider::testing::reconcile_timeline(&timeline, "agent", "opencode", replay).unwrap(),
        epoch
    );
    let (_, after) = provider::testing::timeline_entries(&timeline, "agent").unwrap();
    assert_eq!(before, after);
}

#[cfg(unix)]
#[tokio::test]
async fn acp_history_only_sessions_reject_writes_and_keep_native_storage_unchanged() {
    let (root, client, spec) = fixture("normal");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("initial", &spec.config).await.unwrap();
    completed(session.as_mut()).await;
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let original = std::fs::read(root.path().join("native-fixture.json")).unwrap();
    let mut historical = client
        .resume_session(&handle, &spec, AgentResumePurpose::History)
        .await
        .unwrap();
    assert!(!historical.accepts_images());
    assert_eq!(
        historical
            .start_turn("write", &spec.config)
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    historical.close().await.unwrap();
    assert_eq!(
        std::fs::read(root.path().join("native-fixture.json")).unwrap(),
        original
    );
}

#[cfg(unix)]
#[tokio::test]
async fn acp_rejected_configuration_keeps_the_session_available_for_a_valid_prompt() {
    let (root, client, spec) = fixture("no-thinking");
    let mut session = client.create_session(&spec).await.unwrap();
    let mut invalid_model = spec.config.clone();
    invalid_model.model = Some("local/missing".into());
    let mut invalid_replacement = spec.config.clone();
    invalid_replacement.mode_id = Some("missing".into());
    invalid_replacement.feature_values =
        Some(BTreeMap::from([("permission".into(), json!("deny"))]));
    for selected in [invalid_model, invalid_replacement] {
        assert_eq!(
            session.start_turn("rejected", &selected).await.unwrap_err(),
            AgentSessionError::Rejected
        );
        session.start_turn("valid", &spec.config).await.unwrap();
        completed(session.as_mut()).await;
    }
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/prompt")
            .count(),
        2
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_ignores_a_thought_level_removed_by_the_selected_model() {
    let (_root, client, mut spec) = fixture("no-thinking");
    spec.config.thinking_option_id = Some("high".into());
    let mut session = client.create_session(&spec).await.unwrap();
    let mut selected = spec.config.clone();
    selected.model = Some("local/second".into());

    session
        .start_turn("continue with this model", &selected)
        .await
        .unwrap();

    let runtime = session.runtime_info().await.unwrap();
    assert_eq!(runtime.model.as_deref(), Some("local/second"));
    assert_eq!(runtime.thinking_option_id, None);
    completed(session.as_mut()).await;
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_leaves_a_thought_level_the_selected_model_lacks_at_its_default() {
    let (_root, client, mut spec) = fixture("fewer-thinking");
    spec.config.model = Some("local/second".into());
    spec.config.thinking_option_id = Some("high".into());

    let mut session = client.create_session(&spec).await.unwrap();

    let runtime = session.runtime_info().await.unwrap();
    assert_eq!(runtime.model.as_deref(), Some("local/second"));
    assert_eq!(runtime.thinking_option_id.as_deref(), Some("default"));
    session.start_turn("hello", &spec.config).await.unwrap();
    completed(session.as_mut()).await;
    spec.config.model = Some("missing/model".into());
    assert_eq!(
        session.start_turn("hello", &spec.config).await,
        Err(AgentSessionError::Rejected)
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_image_rejection_is_visible_and_text_retry_recovers_the_session() {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    let (root, client, spec) = fixture("image-error");
    let registry = FileBackedAgentRuntimeRegistry::new(root.path().join("agents.json"));
    registry.initialize().unwrap();
    let timeline = provider::testing::memory_timeline().unwrap();
    let mut manager =
        Manager::new(AgentManager::new(Box::new(registry.clone())).with_timeline(timeline.clone()));
    manager.register(Box::new(client)).unwrap();
    manager.create("image-agent", &spec).await.unwrap();

    manager
        .send_input(
            "image-agent",
            &provider_core::protocol::prompt::AgentPrompt {
                text: "inspect this".into(),
                images: vec![provider_core::protocol::prompt::PromptImage {
                    data: "aGVsbG8=".into(),
                    mime_type: "image/png".into(),
                }],
                ..Default::default()
            },
        )
        .await
        .unwrap();
    poll_until_idle(&mut manager, "image-agent").await;

    let failure =
        "OpenCode (RPC -32603): The selected model does not support image input (token=[redacted])";
    let failed = registry.get("image-agent").unwrap().unwrap();
    assert_eq!(failed.last_error.as_deref(), Some(failure));
    assert_eq!(
        failed.last_status,
        domain::agent_runtime::AgentRuntimeStatus::Error
    );
    let (_, rows) = provider::testing::timeline_entries(&timeline, "image-agent").unwrap();
    assert!(rows.iter().any(|row| row.item["message"] == failure));
    assert!(!format!("{rows:?}").contains("private diagnostic"));
    assert!(!format!("{rows:?}").contains("secret-token-value"));

    manager
        .send("image-agent", "continue without an image")
        .await
        .unwrap();
    poll_until_idle(&mut manager, "image-agent").await;
    let recovered = registry.get("image-agent").unwrap().unwrap();
    assert_eq!(
        recovered.last_status,
        domain::agent_runtime::AgentRuntimeStatus::Idle
    );
    assert_eq!(recovered.last_error, None);
    assert!(
        requests(&root)
            .iter()
            .any(|request| request["method"] == "session/load")
    );
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|request| request["method"] == "session/prompt")
            .count(),
        2
    );
    manager.close_all().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_process_configuration_changes_use_native_load_when_resume_is_absent() {
    let (root, client, mut spec) = fixture("load-only");
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("initial", &spec.config).await.unwrap();
    completed(session.as_mut()).await;
    spec.config.feature_values = Some(BTreeMap::from([("permission".into(), json!("deny"))]));
    session.start_turn("next", &spec.config).await.unwrap();
    completed(session.as_mut()).await;
    let calls = requests(&root);
    assert!(
        !calls
            .iter()
            .any(|request| request["method"] == "session/resume")
    );
    assert_eq!(
        calls
            .iter()
            .filter(|request| request["method"] == "session/new")
            .count(),
        1
    );
    assert_eq!(session.persistence().unwrap().session_id, "ses_one");
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_dynamic_modes_effort_and_permission_overrides_do_not_create_a_new_session() {
    let (root, client, mut spec) = fixture("normal");
    let mut session = client.create_session(&spec).await.unwrap();
    spec.config.mode_id = Some("plan".into());
    spec.config.thinking_option_id = Some("high".into());
    spec.config.feature_values = Some(BTreeMap::from([("permission".into(), json!("deny"))]));
    session.start_turn("plan", &spec.config).await.unwrap();
    completed(session.as_mut()).await;
    let info = session.runtime_info().await.unwrap();
    assert_eq!(info.mode_id.as_deref(), Some("plan"));
    assert_eq!(info.thinking_option_id.as_deref(), Some("high"));
    assert_eq!(
        requests(&root)
            .iter()
            .filter(|message| message["method"] == "session/new")
            .count(),
        1
    );
    assert!(
        requests(&root)
            .iter()
            .any(|message| message["method"] == "session/resume")
    );
    session.close().await.unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_auxiliary_generation_cleans_up_on_success_and_future_cancellation() {
    let (root, client, spec) = fixture("normal");
    assert_eq!(
        client
            .generate_summary(&spec, "metadata", &json!({"type":"object"}))
            .await
            .unwrap(),
        "authoritative answer"
    );
    assert!(!root.path().join("native-fixture.json").exists());
    let (root, client, spec) = fixture("waiting");
    let task = tokio::spawn(async move {
        client
            .generate_summary(&spec, "metadata", &json!({"type":"object"}))
            .await
    });
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if root.path().join("requests.jsonl").exists()
                && requests(&root)
                    .iter()
                    .any(|request| request["method"] == "session/prompt")
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    task.abort();
    let _ = task.await;
    tokio::time::timeout(Duration::from_secs(5), async {
        while root.path().join("native-fixture.json").exists() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[cfg(unix)]
#[tokio::test]
async fn acp_refuses_unrecognized_config_families_before_creating_sessions() {
    for version in ["0.9.0", "3.0.0", "not-a-version"] {
        let (root, mut client, spec) = fixture("normal");
        client
            .environment
            .insert("AIT_ACP_VERSION".into(), version.into());
        assert!(client.create_session(&spec).await.is_err());
        assert!(!root.path().join("native-fixture.json").exists());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn acp_both_major_versions_keep_conversation_and_configuration_compatible() {
    for version in ["1.18.3", "1.18.4", "2.0.25", "2.0.26", "2.1.0"] {
        let (root, mut client, mut spec) = fixture("normal");
        client
            .environment
            .insert("AIT_ACP_VERSION".into(), version.into());
        let legacy = version.starts_with("1.");
        let native = if legacy {
            json!({"agent":{"build":{"description":"preserved"}},"permission":{"edit":"deny"}})
        } else {
            json!({"agents":{"build":{"description":"preserved"}},"permissions":[]})
        };
        client
            .environment
            .insert("OPENCODE_CONFIG_CONTENT".into(), native.to_string());
        spec.config.feature_values = Some(BTreeMap::from([("permission".into(), json!("ask"))]));
        spec.config.system_prompt = Some("native prompt".into());
        let mut session = client.create_session(&spec).await.unwrap();
        session.start_turn("hello", &spec.config).await.unwrap();
        completed(session.as_mut()).await;
        let handle = session.persistence().unwrap();
        session.close().await.unwrap();
        let mut resumed = client
            .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
            .await
            .unwrap();
        resumed.start_turn("follow up", &spec.config).await.unwrap();
        completed(resumed.as_mut()).await;
        resumed.close().await.unwrap();
        let launches = std::fs::read_to_string(root.path().join("launch.jsonl")).unwrap();
        let launch: Value = serde_json::from_str(launches.lines().next().unwrap()).unwrap();
        if legacy {
            assert_eq!(
                launch["config"]["permission"],
                json!({"*":"ask","edit":"deny"})
            );
            assert_eq!(
                launch["config"]["agent"]["build"]["prompt"],
                "native prompt"
            );
            assert_eq!(
                launch["config"]["agent"]["build"]["description"],
                "preserved"
            );
            assert!(launch["config"]["agents"].is_null());
            assert_eq!(launch["question"], "false");
        } else {
            assert_eq!(launch["config"]["permissions"][0]["effect"], "ask");
            assert_eq!(
                launch["config"]["agents"]["build"]["system"],
                "native prompt"
            );
            assert_eq!(
                launch["config"]["agents"]["build"]["description"],
                "preserved"
            );
            assert!(launch["config"]["agent"].is_null());
        }
    }
}

#[cfg(unix)]
#[tokio::test]
async fn acp_malformed_native_overlay_rejects_without_creating_a_session() {
    for (version, overlay) in [
        ("1.18.4", json!({"agent":[]})),
        ("1.18.4", json!({"agent":{"build":"invalid"}})),
        ("2.0.26", json!({"agents":[]})),
        ("2.0.26", json!({"permissions":{}})),
    ] {
        let (root, mut client, mut spec) = fixture("normal");
        client
            .environment
            .insert("AIT_ACP_VERSION".into(), version.into());
        client
            .environment
            .insert("OPENCODE_CONFIG_CONTENT".into(), overlay.to_string());
        spec.config.system_prompt = Some("configured prompt".into());
        spec.config.feature_values = Some(BTreeMap::from([("permission".into(), json!("ask"))]));
        assert!(matches!(
            client.create_session(&spec).await,
            Err(AgentSessionError::Rejected)
        ));
        assert!(!root.path().join("native-fixture.json").exists());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn acp_without_delete_discovers_without_creating_native_sessions() {
    let (root, mut client, spec) = fixture("no-delete");
    client
        .environment
        .insert("AIT_ACP_VERSION".into(), "1.18.4".into());
    let details = client.discover(&spec.cwd).await.unwrap();
    assert!(
        client
            .summary_model(&[json!({"id":"local/mini","isSelectable":true})])
            .is_none()
    );
    assert_eq!(details.models[0]["id"], "local/model");
    assert_eq!(
        details.models[0]["thinkingOptions"],
        json!([{"id":"high","label":"high"}])
    );
    assert_eq!(details.modes.len(), 3);
    assert_eq!(details.modes[2]["id"], "custom");
    assert!(!root.path().join("native-fixture.json").exists());
    assert_eq!(
        client
            .generate_summary(&spec, "metadata", &json!({"type":"object"}))
            .await
            .unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(
        !requests(&root)
            .iter()
            .any(|request| request["method"] == "session/new")
    );
    let (root, client, spec) = fixture("no-delete");
    assert_eq!(
        client.discover(&spec.cwd).await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert!(!root.path().join("native-fixture.json").exists());
    assert!(client.is_available().await.unwrap());
    let (_root, client, _spec) = fixture("malformed");
    assert!(
        client
            .diagnostic()
            .await
            .unwrap()
            .contains("ACP initialization")
    );
}

mod compatibility;

mod live;

mod startup;

#[cfg(unix)]
mod subagents;

#[tokio::test]
async fn uninstalled_adapter_still_imports_sessions() {
    let root = tempfile::tempdir().unwrap();
    let client = OpenCodeClient::new(root.path().join("missing-provider"));

    assert!(!client.is_available().await.unwrap());
    assert!(client.supports_session_import());
}
