use super::*;

fn registration() -> AgentRegistration {
    AgentRegistration {
        internal: true,
        owner: Some(json!(domain::bot::AgentOwner {
            bot_id: domain::BotId::generate(),
            conversation_id: domain::ConversationId::generate(),
            workspace_id: "workspace-1".into(),
        })),
        ..AgentRegistration::default()
    }
}

#[tokio::test]
async fn bot_denies_every_native_request_without_publishing_approval_or_changing_config() {
    let (mut manager, registry, client) = make_manager();
    let connection = manager.events().connect();
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let subscription = connection
        .subscribe(
            domain::session::protocol::EventsRequest {
                events: vec!["agent_permission_request".into()],
                notifications: false,
            },
            Arc::new(move |_, value| {
                captured.lock().unwrap().push(value);
                Ok(())
            }),
        )
        .unwrap();
    subscription.activate().unwrap();
    manager
        .create("agent-1", &spec(), registration())
        .await
        .unwrap();
    let original = registry.get("agent-1").unwrap().unwrap().config;
    manager.send("agent-1", "permission").await.unwrap();
    let kinds = ["tool", "question", "plan", "mode", "other"];
    client.0.lock().unwrap().events.extend(
        kinds.map(|kind| AgentTurnEvent::PermissionRequested(json!({"id":kind,"kind":kind}))),
    );
    manager.poll().await.unwrap();
    let responses = client.0.lock().unwrap().permission_responses.clone();
    assert_eq!(
        responses,
        kinds.map(|kind| (kind.into(), json!({"behavior":"deny"})))
    );
    assert!(events.lock().unwrap().is_empty());
    let record = registry.get("agent-1").unwrap().unwrap();
    assert!(!record.requires_attention);
    assert_eq!(record.config, original);
    assert!(manager.active_turn("agent-1").is_some());
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn bot_rejects_manual_grants_before_calling_the_native_provider() {
    let (mut manager, _, client) = make_manager();
    manager
        .create("agent-1", &spec(), registration())
        .await
        .unwrap();
    for response in [
        json!({"behavior":"allow"}),
        json!({"behavior":"deny","selectedActionId":"allow_always"}),
        json!({"behavior":"deny","updatedInput":{"permissions":["write"]}}),
    ] {
        assert_eq!(
            manager.permission("agent-1", "approval", &response).await,
            Err(ErrorCode::InvalidMessage)
        );
    }
    assert_eq!(
        client.0.lock().unwrap().permission_responses,
        [] as [(String, Value); 0]
    );
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn bot_stops_when_denial_fails_or_a_request_has_no_identity() {
    for error in [
        None,
        Some(AgentSessionError::Rejected),
        Some(AgentSessionError::Failed),
    ] {
        let (mut manager, registry, client) = make_manager();
        manager
            .create("agent-1", &spec(), registration())
            .await
            .unwrap();
        manager.send("agent-1", "permission").await.unwrap();
        {
            let mut state = client.0.lock().unwrap();
            state.permission_result = error.map_or(Ok(()), Err);
            state
                .events
                .push_back(AgentTurnEvent::PermissionRequested(if error.is_some() {
                    json!({"id":"approval"})
                } else {
                    json!({"kind":"tool"})
                }));
        }
        manager.poll().await.unwrap();
        assert_eq!(
            registry.get("agent-1").unwrap().unwrap().last_status,
            AgentRuntimeStatus::Error
        );
        assert!(manager.active_turn("agent-1").is_none());
        assert_eq!(client.0.lock().unwrap().close_calls, 1);
        manager.close_all().await.unwrap();
    }
}

fn native_item(
    key: &str,
    turn_id: &str,
    item: Value,
) -> provider_core::protocol::timeline::NativeItem {
    provider_core::protocol::timeline::NativeItem {
        key: key.into(),
        turn_id: Some(turn_id.into()),
        timestamp: "2026-12-20T02:01:50Z".into(),
        item,
    }
}

async fn bot_manager_with_timeline()
-> (AgentManager, crate::storage::timeline::Timeline, FakeClient) {
    let timeline = crate::storage::timeline::Timeline::memory().unwrap();
    let (manager, _, client) = make_manager();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), registration())
        .await
        .unwrap();
    (manager, timeline, client)
}

async fn deliver_bot_input(manager: &mut AgentManager, client_id: &str, text: &str) {
    manager
        .deliver(
            "agent-1",
            &provider_core::protocol::prompt::AgentPrompt {
                text: text.into(),
                client_message_id: Some(client_id.into()),
                ..provider_core::protocol::prompt::AgentPrompt::default()
            },
            crate::protocol::agent_execution::ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
}

#[tokio::test]
async fn bot_messages_recovers_multiple_messages_when_client_and_native_turn_ids_differ() {
    let (mut manager, timeline, _) = bot_manager_with_timeline().await;
    let turn1 = [
        native_item(
            "native:codex:u1:user_message:0",
            "native-1",
            json!({"type":"user_message","text":"first"}),
        ),
        native_item(
            "native:codex:a1:assistant_message:0",
            "native-1",
            json!({"type":"assistant_message","text":"first reply","messageId":"msg_a1"}),
        ),
    ];
    timeline.append("agent-1", "codex", &turn1).unwrap();
    let (old_epoch, old_seq) = timeline.tip("agent-1").unwrap();
    let cursor = TimelineCursor {
        epoch: old_epoch.clone(),
        seq: old_seq,
        client_message_id: Some("client-1".into()),
    };

    deliver_bot_input(&mut manager, "client-1", "second").await;
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));

    timeline
        .append(
            "agent-1",
            "codex",
            &[native_item(
                "native:codex:submitted:client-1:user_message:0",
                "native-turn",
                json!({"type":"user_message","text":"second"}),
            )],
        )
        .unwrap();
    let new_epoch = timeline
        .reconcile(
            "agent-1",
            "codex",
            &[
                turn1[0].clone(),
                turn1[1].clone(),
                native_item(
                    "native:codex:u2:user_message:0",
                    "native-turn",
                    json!({"type":"user_message","text":"second"}),
                ),
                native_item(
                    "native:codex:a2_1:assistant_message:0",
                    "native-turn",
                    json!({"type":"assistant_message","text":"part one","messageId":"msg_a2_1"}),
                ),
                native_item(
                    "native:codex:a2_2:assistant_message:0",
                    "native-turn",
                    json!({"type":"assistant_message","text":"part two","messageId":"msg_a2_2"}),
                ),
            ],
        )
        .unwrap();
    assert_ne!(new_epoch, old_epoch);

    let output = manager.bot_messages("agent-1", &cursor).unwrap();
    assert!(output.replaced);
    assert_eq!(
        output.messages,
        vec![
            ("msg_a2_1".to_owned(), "part one".to_owned()),
            ("msg_a2_2".to_owned(), "part two".to_owned()),
        ]
    );
    let updated = output.cursor.expect("updated cursor for new epoch");
    assert_eq!(
        updated,
        TimelineCursor {
            epoch: new_epoch,
            seq: 2,
            client_message_id: Some("client-1".into()),
        }
    );
    let next = manager.bot_messages("agent-1", &updated).unwrap();
    assert_eq!(next.messages, output.messages);
    assert_eq!(next.cursor, None);
    assert!(!next.replaced);

    for bad in [Some("client-unmapped".into()), None] {
        let bad_cursor = TimelineCursor {
            epoch: old_epoch.clone(),
            seq: old_seq,
            client_message_id: bad,
        };
        assert_eq!(
            manager.bot_messages("agent-1", &bad_cursor),
            Err(ErrorCode::BotConflict)
        );
    }
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn bot_messages_returns_empty_while_confirmed_turn_is_active_without_rows() {
    use crate::protocol::agent_execution::ActiveTurnBehavior;
    use crate::storage::timeline::Timeline;
    use provider_core::protocol::prompt::AgentPrompt;

    let timeline = Timeline::memory().unwrap();
    let (manager, _, _) = make_manager();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), registration())
        .await
        .unwrap();

    let (old_epoch, old_seq) = timeline.tip("agent-1").unwrap();
    let cursor = TimelineCursor {
        epoch: old_epoch.clone(),
        seq: old_seq,
        client_message_id: Some("client-1".into()),
    };

    manager
        .deliver(
            "agent-1",
            &AgentPrompt {
                text: "second".into(),
                client_message_id: Some("client-1".into()),
                ..AgentPrompt::default()
            },
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();
    assert_eq!(manager.active_turn("agent-1"), Some("native-turn"));

    timeline
        .append(
            "agent-1",
            "codex",
            &[native_item(
                "native:codex:submitted:client-1:user_message:0",
                "native-turn",
                json!({"type":"user_message","text":"second"}),
            )],
        )
        .unwrap();
    let new_epoch = timeline
        .reconcile(
            "agent-1",
            "codex",
            &[native_item(
                "native:codex:other:assistant:0",
                "native-1",
                json!({"type":"assistant_message","text":"stale","messageId":"msg_stale"}),
            )],
        )
        .unwrap();
    assert_ne!(new_epoch, old_epoch);

    assert_eq!(
        manager.bot_messages("agent-1", &cursor).unwrap(),
        BotMessages {
            messages: Vec::new(),
            cursor: None,
            replaced: true,
        }
    );
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn bot_messages_conflicts_when_finished_turn_only_matches_host_plugin_rows() {
    let (mut manager, timeline, client) = bot_manager_with_timeline().await;
    let (old_epoch, old_seq) = timeline.tip("agent-1").unwrap();
    let cursor = TimelineCursor {
        epoch: old_epoch.clone(),
        seq: old_seq,
        client_message_id: Some("client-1".into()),
    };

    deliver_bot_input(&mut manager, "client-1", "second").await;
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    assert!(manager.active_turn("agent-1").is_none());

    timeline
        .append(
            "agent-1",
            "claude",
            &[native_item(
                "native:claude:provisional:0",
                "native-turn",
                json!({"type":"user_message","text":"second"}),
            )],
        )
        .unwrap();
    // Replaced epoch has Claude native messages without turn_id, plus a host turn-changes plugin
    // row stamped with native-turn. Only matching the host plugin row must still return BotConflict.
    let new_epoch = timeline
        .reconcile(
            "agent-1",
            "claude",
            &[
                provider_core::protocol::timeline::NativeItem {
                    key: "native:claude:msg-a".into(),
                    turn_id: None,
                    timestamp: "2026-12-20T02:01:50Z".into(),
                    item: json!({"type":"assistant_message","text":"A","messageId":"msg-a"}),
                },
                provider_core::protocol::timeline::NativeItem {
                    key: "native:claude:msg-b".into(),
                    turn_id: None,
                    timestamp: "2026-12-20T02:01:51Z".into(),
                    item: json!({"type":"assistant_message","text":"B","messageId":"msg-b"}),
                },
                native_item(
                    "host:turn-changes:native-turn",
                    "native-turn",
                    json!({"type":"plugin","pluginId":"turn-changes","id":"native-turn"}),
                ),
            ],
        )
        .unwrap();
    assert_ne!(new_epoch, old_epoch);

    assert_eq!(
        manager.bot_messages("agent-1", &cursor),
        Err(ErrorCode::BotConflict)
    );
    manager.close_all().await.unwrap();
}

#[tokio::test]
async fn bot_messages_conflicts_when_finished_turn_has_no_rows_in_replaced_epoch() {
    use crate::protocol::agent_execution::ActiveTurnBehavior;
    use crate::storage::timeline::Timeline;
    use provider_core::protocol::prompt::AgentPrompt;
    use provider_core::protocol::timeline::NativeItem;

    let timeline = Timeline::memory().unwrap();
    let (manager, _, client) = make_manager();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), registration())
        .await
        .unwrap();

    let (old_epoch, old_seq) = timeline.tip("agent-1").unwrap();
    let cursor = TimelineCursor {
        epoch: old_epoch.clone(),
        seq: old_seq,
        client_message_id: Some("client-1".into()),
    };

    manager
        .deliver(
            "agent-1",
            &AgentPrompt {
                text: "second".into(),
                client_message_id: Some("client-1".into()),
                ..AgentPrompt::default()
            },
            ActiveTurnBehavior::Queue,
        )
        .await
        .unwrap();

    // Finish the turn so it is no longer active.
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    assert!(manager.active_turn("agent-1").is_none());

    // Replace the epoch with rows belonging only to an unrelated turn.
    timeline
        .append(
            "agent-1",
            "codex",
            &[NativeItem {
                key: "native:codex:provisional:0".into(),
                turn_id: Some("native-turn".into()),
                timestamp: "2026-12-20T02:01:49Z".into(),
                item: json!({"type":"user_message","text":"second"}),
            }],
        )
        .unwrap();
    let new_epoch = timeline
        .reconcile(
            "agent-1",
            "codex",
            &[NativeItem {
                key: "native:codex:other:assistant:0".into(),
                turn_id: Some("other-turn".into()),
                timestamp: "2026-12-20T02:00:01Z".into(),
                item: json!({"type":"assistant_message","text":"other reply","messageId":"msg_other"}),
            }],
        )
        .unwrap();
    assert_ne!(new_epoch, old_epoch);

    // Since the turn is finished and has no confirmed rows in the new epoch, fail with BotConflict
    // rather than returning empty messages and risking a stale lastMessage fallback.
    assert_eq!(
        manager.bot_messages("agent-1", &cursor),
        Err(ErrorCode::BotConflict)
    );
    manager.close_all().await.unwrap();
}
