use super::*;
use crate::service::bot_execution::Action;
use domain::bot::{AgentOwner, ExecutionConfig};
use domain::{BotId, ConversationId};

mod pictures;
mod profile;

#[tokio::test]
async fn bot_input_after_restart_does_not_read_the_display_history() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let (owner, id) = create_permission_bot(&execution, "codex", None).await;
    execution.shutdown().await.unwrap();
    fixture.mode("long-timeline");
    let (restarted, _) = worker(&fixture);
    assert_bot_reply(&restarted, &owner, &id, "continue", "Echo: continue").await;
    restarted.shutdown().await.unwrap();
    assert_eq!(
        fixture
            .requests()
            .iter()
            .filter(|request| request["method"] == "thread/timeline/list")
            .count(),
        0
    );
}

#[tokio::test]
async fn codex_bot_denies_commands_files_questions_and_computer_use() {
    for prompt in [
        "permit-command",
        "permit-file",
        "permit-question",
        "permit-cua",
        "permit-cua-app",
    ] {
        let fixture = Fixture::new();
        let (execution, registry) = worker(&fixture);
        let (owner, id) = create_permission_bot(&execution, "codex", Some("auto-review")).await;
        assert_eq!(
            registry
                .get(&id)
                .unwrap()
                .unwrap()
                .config
                .unwrap()
                .mode_id
                .as_deref(),
            Some("read-only")
        );
        assert_bot_reply(&execution, &owner, &id, prompt, "Echo: denied").await;
        assert_bot_reply(&execution, &owner, &id, "next", "Echo: next").await;
        for request in fixture
            .requests()
            .iter()
            .filter(|request| request["method"] == "turn/start")
        {
            assert_eq!(request["params"]["approvalsReviewer"], "user");
        }
        execution.shutdown().await.unwrap();
    }
}

async fn create_permission_bot(
    execution: &AgentExecution,
    provider: &str,
    mode: Option<&str>,
) -> (AgentOwner, String) {
    let owner = AgentOwner {
        bot_id: BotId::generate(),
        conversation_id: ConversationId::generate(),
        workspace_id: "wks_0123456789abcdef".into(),
    };
    let id = uuid::Uuid::new_v4().to_string();
    execution
        .bot(
            &owner,
            Action::Create {
                agent_id: id.clone(),
                config: ExecutionConfig {
                    provider: provider.into(),
                    model: None,
                    mode_id: mode.map(str::to_owned),
                    thinking: None,
                },
                instructions: "Bot test".into(),
                isolated_review: false,
            },
        )
        .await
        .unwrap();
    (owner, id)
}

async fn assert_bot_reply(
    execution: &AgentExecution,
    owner: &AgentOwner,
    id: &str,
    prompt: &str,
    reply: &str,
) {
    execution
        .bot(
            owner,
            Action::Send {
                agent_id: id.into(),
                message_id: uuid::Uuid::new_v4().to_string(),
                text: prompt.into(),
                images: Vec::new(),
                output_schema: None,
            },
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let status = execution
                .bot(
                    owner,
                    Action::Status {
                        agent_id: id.into(),
                    },
                )
                .await
                .unwrap();
            assert_ne!(status["status"], "permission", "{status}");
            assert_ne!(status["status"], "error", "{status}");
            if status["status"] == "idle" {
                assert_eq!(status["lastMessage"], reply);
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn bot_session_is_hidden_from_birth_owner_checked_and_idempotent() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let owner = AgentOwner {
        bot_id: BotId::generate(),
        conversation_id: ConversationId::generate(),
        workspace_id: "wks_0123456789abcdef".into(),
    };
    let id = uuid::Uuid::new_v4().to_string();
    let create = Action::Create {
        agent_id: id.clone(),
        config: ExecutionConfig {
            provider: "codex".into(),
            model: None,
            mode_id: None,
            thinking: None,
        },
        instructions: "Bot test".into(),
        isolated_review: false,
    };
    execution.bot(&owner, create.clone()).await.unwrap();
    let record = registry.get(&id).unwrap().unwrap();
    assert!(record.internal);
    assert_eq!(record.owner, Some(json!(owner)));
    assert_eq!(
        execution.bot(&owner, create).await.unwrap()["created"],
        false
    );
    assert_public_operations_hide(&execution, &fixture, &record).await;
    assert_eq!(registry.get(&id).unwrap().unwrap(), record);
    let mut intruder = owner.clone();
    intruder.bot_id = BotId::generate();
    assert_eq!(
        execution
            .bot(
                &intruder,
                Action::Send {
                    agent_id: id.clone(),
                    message_id: "message-1".into(),
                    text: "intrusion".into(),
                    images: Vec::new(),
                    output_schema: None,
                }
            )
            .await,
        Err(model::ErrorCode::InvalidMessage)
    );
    assert_execution_and_close(&execution, &fixture, &owner, &id, &registry).await;
    execution.shutdown().await.unwrap();
}

async fn assert_public_operations_hide(
    execution: &AgentExecution,
    fixture: &Fixture,
    record: &domain::agent_runtime::PersistedAgentRuntimeRecord,
) {
    let inspected = execution
        .execute("agent.get.request", json!({"agentId":record.id}))
        .await
        .unwrap();
    assert_eq!(inspected["agent"]["id"], record.id);
    assert_eq!(inspected["agent"]["title"], "Bot session");
    assert_eq!(inspected["agent"]["requiresAttention"], false);
    for flag in crate::rpc::agent_runtime::READ_ONLY_SESSION_FLAGS {
        assert_eq!(inspected["agent"]["capabilities"][flag], false, "{flag}");
    }
    let by_prefix = execution
        .execute("agent.get.request", json!({"agentId":&record.id[..12]}))
        .await
        .unwrap();
    assert!(by_prefix["agent"].is_null());
    assert_eq!(
        execution
            .execute(
                "agent.message.send.request",
                json!({"agentId":record.id,"messageId":"intrusion","text":"intrusion"})
            )
            .await,
        Err(ErrorCode::AgentNotFound)
    );
    assert_eq!(
        execution
            .execute("agent.cancel.request", json!({"agentId":record.id}))
            .await,
        Err(ErrorCode::AgentNotFound)
    );
    let public_only = execution
        .execute(
            "agent.get.request",
            json!({"agentId":record.id,"publicOnly":true}),
        )
        .await
        .unwrap();
    assert!(public_only["agent"].is_null());
    assert_eq!(
        execution
            .execute(
                "agent.attention.clear.request",
                json!({"agentId":[record.id]})
            )
            .await,
        Err(ErrorCode::AgentNotFound)
    );
    assert_eq!(
        execution
            .execute(
                "agent.create.request",
                json!({"callerAgentId":record.id,"config":{"provider":"codex","cwd":fixture.cwd}})
            )
            .await,
        Err(ErrorCode::AgentNotFound)
    );
    let listed = execution
        .execute("agent.list.request", json!({}))
        .await
        .unwrap();
    assert!(!listed.to_string().contains(&record.id));
    assert_eq!(
        execution
            .execute(
                "agent.create.request",
                json!({"agentId":record.id,"config":{"provider":"codex","cwd":fixture.cwd}})
            )
            .await,
        Err(ErrorCode::AgentNotFound)
    );
    assert_eq!(
        execution
            .execute("agent.resume.request", json!({"handle":record.persistence}))
            .await,
        Err(ErrorCode::AgentNotFound)
    );
}

async fn assert_execution_and_close(
    execution: &AgentExecution,
    fixture: &Fixture,
    owner: &AgentOwner,
    id: &str,
    registry: &FileBackedAgentRuntimeRegistry,
) {
    let send = Action::Send {
        agent_id: id.to_owned(),
        message_id: "message-1".into(),
        text: "hello".into(),
        images: Vec::new(),
        output_schema: None,
    };
    execution.bot(owner, send.clone()).await.unwrap();
    execution.bot(owner, send).await.unwrap();
    let result = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let value = execution
                .bot(
                    owner,
                    Action::Status {
                        agent_id: id.to_owned(),
                    },
                )
                .await
                .unwrap();
            if value["status"] == "idle" {
                break value;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(result["lastMessage"], "Echo: hello");
    assert_eq!(
        fixture
            .requests()
            .iter()
            .filter(|request| request["method"] == "turn/start")
            .count(),
        1
    );
    assert_release_and_resume(execution, owner, id, registry).await;
    execution
        .bot(
            owner,
            Action::Close {
                agent_id: id.to_owned(),
            },
        )
        .await
        .unwrap();
    assert!(registry.get(id).unwrap().unwrap().archived_at.is_some());
    assert_eq!(
        execution
            .execute(
                "agent.create.request",
                json!({"agentId":id,"config":{"provider":"codex","cwd":fixture.cwd}})
            )
            .await,
        Err(ErrorCode::AgentNotFound)
    );
    assert!(
        execution
            .execute(
                "agent.resume.request",
                json!({"handle":registry.get(id).unwrap().unwrap().persistence})
            )
            .await
            .is_err()
    );
}

async fn assert_release_and_resume(
    execution: &AgentExecution,
    owner: &AgentOwner,
    id: &str,
    registry: &FileBackedAgentRuntimeRegistry,
) {
    execution
        .bot(
            owner,
            Action::Release {
                agent_id: id.into(),
            },
        )
        .await
        .unwrap();
    assert!(registry.get(id).unwrap().unwrap().archived_at.is_none());
    // An existing Bot created before its read-only profile is reconfigured on resume.
    registry
        .update(id, &|record| {
            let mut record = record.clone();
            record.config.as_mut().unwrap().mode_id = Some("auto-review".into());
            record
        })
        .unwrap();
    execution
        .bot(
            owner,
            Action::Create {
                agent_id: id.into(),
                config: ExecutionConfig {
                    provider: "codex".into(),
                    model: None,
                    mode_id: None,
                    thinking: None,
                },
                instructions: "Updated workspace memory".into(),
                isolated_review: false,
            },
        )
        .await
        .unwrap();
    assert_eq!(
        registry
            .get(id)
            .unwrap()
            .unwrap()
            .config
            .unwrap()
            .system_prompt
            .as_deref(),
        Some("Updated workspace memory")
    );
    assert_eq!(
        registry
            .get(id)
            .unwrap()
            .unwrap()
            .config
            .unwrap()
            .mode_id
            .as_deref(),
        Some("read-only")
    );
    execution
        .bot(
            owner,
            Action::Send {
                agent_id: id.into(),
                message_id: "message-2".into(),
                text: "resumed".into(),
                images: Vec::new(),
                output_schema: None,
            },
        )
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let status = execution
                .bot(
                    owner,
                    Action::Status {
                        agent_id: id.into(),
                    },
                )
                .await
                .unwrap();
            if status["status"] == "idle" {
                assert_eq!(status["lastMessage"], "Echo: resumed");
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
}
