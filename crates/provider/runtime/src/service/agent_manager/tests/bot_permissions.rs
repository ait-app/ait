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

#[test]
fn bot_messages_recovers_turn_output_after_epoch_replacement() {
    use crate::storage::timeline::Timeline;
    use provider_core::protocol::timeline::NativeItem;

    let timeline = Timeline::memory().unwrap();
    let (manager, _, _) = make_manager();
    let manager = manager.with_timeline(timeline.clone());
    let turn1_user = NativeItem {
        key: "native:opencode:msg_u1:user_message:0".into(),
        turn_id: Some("turn-1".into()),
        timestamp: "2026-12-20T02:00:00Z".into(),
        item: json!({"type":"user_message","text":"first"}),
    };
    let turn1_reply = NativeItem {
        key: "native:opencode:msg_a1:assistant_message:0".into(),
        turn_id: Some("turn-1".into()),
        timestamp: "2026-12-20T02:00:01Z".into(),
        item: json!({"type":"assistant_message","text":"first reply","messageId":"msg_a1"}),
    };
    timeline
        .append(
            "agent-1",
            "opencode",
            &[turn1_user.clone(), turn1_reply.clone()],
        )
        .unwrap();
    let (old_epoch, old_seq) = timeline.tip("agent-1").unwrap();
    let cursor = TimelineCursor {
        epoch: old_epoch.clone(),
        seq: old_seq,
        turn_id: Some("turn-2".into()),
    };
    // Simulate OpenCode submitting a provisional user message before native history reconciliation.
    timeline
        .append(
            "agent-1",
            "opencode",
            &[NativeItem {
                key: "native:opencode:submitted:turn-2:user_message:0".into(),
                turn_id: Some("turn-2".into()),
                timestamp: "2026-12-20T02:01:49Z".into(),
                item: json!({"type":"user_message","text":"second"}),
            }],
        )
        .unwrap();
    // Native reconciliation replaces the provisional key with the provider-assigned ID, rotating epoch.
    let new_epoch = timeline
        .reconcile(
            "agent-1",
            "opencode",
            &[
                turn1_user,
                turn1_reply,
                NativeItem {
                    key: "native:opencode:msg_u2:user_message:0".into(),
                    turn_id: Some("turn-2".into()),
                    timestamp: "2026-12-20T02:01:49Z".into(),
                    item: json!({"type":"user_message","text":"second"}),
                },
                NativeItem {
                    key: "native:opencode:msg_a2:assistant_message:0".into(),
                    turn_id: Some("turn-2".into()),
                    timestamp: "2026-12-20T02:01:50Z".into(),
                    item: json!({"type":"assistant_message","text":"second reply","messageId":"msg_a2"}),
                },
            ],
        )
        .unwrap();
    assert_ne!(new_epoch, old_epoch);
    assert_eq!(
        manager.bot_messages("agent-1", &cursor).unwrap(),
        vec![("msg_a2".to_owned(), "second reply".to_owned())]
    );
    let legacy_cursor = TimelineCursor {
        epoch: old_epoch,
        seq: old_seq,
        turn_id: None,
    };
    assert_eq!(
        manager.bot_messages("agent-1", &legacy_cursor),
        Err(ErrorCode::BotConflict)
    );
}
