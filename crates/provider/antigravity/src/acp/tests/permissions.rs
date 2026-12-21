use super::*;

#[tokio::test]
async fn approval_request_and_denial_preserve_streamed_step_keys() {
    let (_directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("approval-steps", &spec.config)
        .await
        .unwrap();
    let mut events = Vec::new();
    let request = loop {
        let event = next(&mut session).await;
        assert!(!turn::terminal(&event));
        if let AgentTurnEvent::PermissionRequested(request) = event {
            break request;
        }
        events.push(event);
    };
    // Wait for the second step to start while the request is pending.
    assert!(
        matches!(next(&mut session).await, AgentTurnEvent::Progress { entry, .. }
        if entry.item["text"] == "awaiting approval")
    );
    session
        .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
        .await
        .unwrap();
    events.extend(finish(&mut session).await);
    session.close().await.unwrap();

    let replies: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "assistant_message" => {
                Some(entry)
            }
            _ => None,
        })
        .collect();
    let prefix = format!("native:antigravity:{}", session.id);
    assert_eq!(replies.len(), 3);
    assert_eq!(replies[0].key, format!("{prefix}:step-7"));
    assert_eq!(replies[1].key, format!("{prefix}:step-8"));
    assert_eq!(replies[2].item["text"], "permission denied");
}

#[tokio::test]
async fn native_approval_choices_are_preserved_and_forwarded() {
    for (choice, behavior) in [
        ("yes", "allow"),
        ("always", "allow"),
        ("no", "deny"),
        ("never", "deny"),
    ] {
        let (directory, client, spec) = fixture("");
        let mut session = open(&client, &spec, None).await.unwrap();
        session.start_turn("approval", &spec.config).await.unwrap();

        let request = permission(&mut session).await;
        let id = request["id"].as_str().unwrap();
        assert_eq!(request["provider"], PROVIDER);
        assert_eq!(
            request["actions"],
            json!([
                {"id":"yes","label":"Allow once","behavior":"allow"},
                {"id":"always","label":"Always allow this tool","behavior":"allow"},
                {"id":"no","label":"Refuse","behavior":"deny"},
                {"id":"never","label":"Never allow this tool","behavior":"deny"}
            ])
        );
        assert_eq!(session.pending_permissions(), vec![request.clone()]);
        assert!(
            logs(&directory)
                .iter()
                .all(|frame| frame["rpc"]["id"] != "permission")
        );
        let response = json!({"behavior":behavior,"selectedActionId":choice});
        assert!(
            session
                .prepare_permission_response(id, &response)
                .unwrap()
                .is_none()
        );
        session.respond_permission(id, &response).await.unwrap();

        let events = finish(&mut session).await;
        assert_eq!(
            events.last(),
            Some(&AgentTurnEvent::Completed(Some(
                if behavior == "allow" {
                    "tool allowed"
                } else {
                    "permission denied"
                }
                .to_owned()
            )))
        );
        assert_eq!(session.pending_permissions(), [] as [Value; 0]);
        assert_eq!(
            events
                .iter()
                .filter(|event| matches!(event,
                    AgentTurnEvent::PermissionResolved(resolved) if resolved == id
                ))
                .count(),
            1
        );
        assert_eq!(
            events.iter().any(|event| matches!(event,
                AgentTurnEvent::Timeline(entry) if entry.item["type"] == "notification"
            )),
            behavior == "deny"
        );
        let replies: Vec<_> = logs(&directory)
            .into_iter()
            .filter(|frame| frame["rpc"]["id"] == "permission")
            .collect();
        assert_eq!(replies.len(), 1);
        assert_eq!(
            replies[0]["rpc"]["result"]["outcome"],
            json!({"outcome":"selected","optionId":choice})
        );
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn normal_modes_wait_for_the_user_instead_of_denying() {
    for mode in ["default", "accept-edits", "auto", "plan"] {
        let (directory, client, mut spec) = fixture("");
        spec.config.mode_id = Some(mode.to_owned());
        let mut session = open(&client, &spec, None).await.unwrap();
        session.start_turn("approval", &spec.config).await.unwrap();
        let request = permission(&mut session).await;
        assert!(
            logs(&directory)
                .iter()
                .all(|frame| frame["rpc"]["id"] != "permission")
        );
        session
            .respond_permission(
                request["id"].as_str().unwrap(),
                &json!({
                    "behavior":"allow","selectedActionId":"yes"
                }),
            )
            .await
            .unwrap();
        assert_eq!(
            finish(&mut session).await.last(),
            Some(&AgentTurnEvent::Completed(Some("tool allowed".to_owned())))
        );
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn answering_one_approval_keeps_another_request_pending() {
    let (_directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("approval-two", &spec.config)
        .await
        .unwrap();
    let first = permission(&mut session).await;
    let second = permission(&mut session).await;
    assert_eq!(session.pending_permissions().len(), 2);

    session
        .respond_permission(first["id"].as_str().unwrap(), &json!({"behavior":"allow"}))
        .await
        .unwrap();
    assert_eq!(session.pending_permissions(), vec![second.clone()]);
    session
        .respond_permission(second["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
        .await
        .unwrap();

    let events = finish(&mut session).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some(
            "permission denied".to_owned()
        )))
    );
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event, AgentTurnEvent::PermissionResolved(_)))
            .count(),
        2
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn invalid_and_stale_permission_answers_do_not_change_the_pending_request() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("approval", &spec.config).await.unwrap();
    let request = permission(&mut session).await;
    let id = request["id"].as_str().unwrap();
    for response in [
        json!({"behavior":"allow","selectedActionId":"invented"}),
        json!({"behavior":"allow","selectedActionId":"no"}),
        json!({"behavior":"deny","selectedActionId":"always"}),
        json!({"behavior":"allow","updatedInput":{"command":"different"}}),
    ] {
        assert_eq!(
            session.prepare_permission_response(id, &response),
            Err(AgentSessionError::Rejected)
        );
        assert_eq!(
            session.respond_permission(id, &response).await,
            Err(AgentSessionError::Rejected)
        );
        assert_eq!(session.pending_permissions(), vec![request.clone()]);
    }
    assert_eq!(
        session
            .respond_permission("expired", &json!({"behavior":"allow"}))
            .await,
        Err(AgentSessionError::Rejected)
    );
    assert!(
        logs(&directory)
            .iter()
            .all(|frame| frame["rpc"]["id"] != "permission")
    );
    session
        .respond_permission(id, &json!({"behavior":"allow"}))
        .await
        .unwrap();
    finish(&mut session).await;
    assert_eq!(
        session.prepare_permission_response(id, &json!({"behavior":"allow"})),
        Err(AgentSessionError::Rejected)
    );
    assert_eq!(
        session
            .respond_permission(id, &json!({"behavior":"allow"}))
            .await,
        Err(AgentSessionError::Rejected)
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn cancelling_an_approval_withdraws_it_without_selecting_an_option() {
    let (directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    let turn = session.start_turn("approval", &spec.config).await.unwrap();
    let request = permission(&mut session).await;

    session.cancel_turn(&turn).await.unwrap();

    let events = finish(&mut session).await;
    assert_eq!(events.last(), Some(&AgentTurnEvent::Cancelled));
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    assert_eq!(
        events
            .iter()
            .filter(|event| matches!(event,
                AgentTurnEvent::PermissionResolved(id) if *id == request["id"]
            ))
            .count(),
        1
    );
    let frames = logs(&directory);
    let reply = frames
        .iter()
        .position(|frame| frame["rpc"]["id"] == "permission")
        .unwrap();
    let cancel = frames
        .iter()
        .position(|frame| frame["rpc"]["method"] == "session/cancel")
        .unwrap();
    assert!(reply < cancel);
    assert_eq!(
        frames[reply]["rpc"]["result"]["outcome"],
        json!({"outcome":"cancelled"})
    );
    session
        .start_turn("after approval cancellation", &spec.config)
        .await
        .unwrap();
    assert!(matches!(
        finish(&mut session).await.last(),
        Some(AgentTurnEvent::Completed(_))
    ));
    session.close().await.unwrap();
}

#[tokio::test]
async fn closing_a_session_with_an_approval_withdraws_the_card() {
    let (_directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session.start_turn("approval", &spec.config).await.unwrap();
    permission(&mut session).await;
    session.close().await.unwrap();
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
}

#[tokio::test]
async fn native_completion_or_failure_expires_unanswered_approvals() {
    for text in [
        "approval-finish",
        "approval-disconnect",
        "approval-duplicate",
    ] {
        let (_directory, client, spec) = fixture("");
        let mut session = open(&client, &spec, None).await.unwrap();
        session.start_turn(text, &spec.config).await.unwrap();
        let request = permission(&mut session).await;
        let events = finish(&mut session).await;
        assert_eq!(
            matches!(events.last(), Some(AgentTurnEvent::Completed(_))),
            text == "approval-finish"
        );
        assert_eq!(session.pending_permissions(), [] as [Value; 0]);
        assert_eq!(
            events
                .iter()
                .filter(|event| matches!(event,
                    AgentTurnEvent::PermissionResolved(id) if *id == request["id"]
                ))
                .count(),
            1
        );
        assert_eq!(
            session
                .respond_permission(
                    request["id"].as_str().unwrap(),
                    &json!({"behavior":"allow"})
                )
                .await,
            Err(AgentSessionError::Rejected)
        );
        session
            .start_turn("after expired approval", &spec.config)
            .await
            .unwrap();
        assert!(matches!(
            finish(&mut session).await.last(),
            Some(AgentTurnEvent::Completed(_))
        ));
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn a_refusal_can_explicitly_interrupt_the_active_prompt() {
    let (_directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("approval-interrupt", &spec.config)
        .await
        .unwrap();
    let request = permission(&mut session).await;
    session
        .respond_permission(
            request["id"].as_str().unwrap(),
            &json!({
                "behavior":"deny","selectedActionId":"no","interrupt":true
            }),
        )
        .await
        .unwrap();
    assert_eq!(
        finish(&mut session).await.last(),
        Some(&AgentTurnEvent::Cancelled)
    );
    assert_eq!(session.pending_permissions(), [] as [Value; 0]);
    session.close().await.unwrap();
}

#[tokio::test]
async fn an_approval_answer_racing_native_completion_does_not_fail_the_turn() {
    let (_directory, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    session
        .start_turn("approval-finish", &spec.config)
        .await
        .unwrap();
    let request = permission(&mut session).await;

    let response = session
        .respond_permission(
            request["id"].as_str().unwrap(),
            &json!({"behavior":"allow","selectedActionId":"yes"}),
        )
        .await;

    assert!(matches!(
        response,
        Ok(()) | Err(AgentSessionError::Rejected)
    ));
    assert!(matches!(
        finish(&mut session).await.last(),
        Some(AgentTurnEvent::Completed(_))
    ));
    assert!(session.failure_diagnostic().is_none());
    session.close().await.unwrap();
}

#[tokio::test]
async fn the_runtime_exposes_native_choices_and_resumes_after_allowing() {
    use provider::testing::{request, worker_at};

    let (directory, client, spec) = fixture("");
    let (worker, _registry) = worker_at(
        directory.path(),
        Path::new(&spec.cwd),
        model::creation::Creations::default(),
        Box::new(client),
    );
    let created = request(
        &worker,
        "agent.create.request",
        json!({
            "config":{"provider":PROVIDER,"cwd":spec.cwd},"initialPrompt":"approval"
        }),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();
    let waited = request(&worker, "agent.finish.wait.request", json!({"agentId":id})).await;
    assert_eq!(waited["status"], "permission");
    let snapshot = request(&worker, "agent.get.request", json!({"agentId":id})).await;
    let approval = &snapshot["agent"]["pendingPermissions"][0];
    assert_eq!(approval["actions"].as_array().unwrap().len(), 4);
    request(
        &worker,
        "agent.permission.resolve.request",
        json!({
            "agentId":id,"requestId":approval["id"],
            "response":{"behavior":"allow","selectedActionId":"always"}
        }),
    )
    .await;
    let waited = request(&worker, "agent.finish.wait.request", json!({"agentId":id})).await;
    assert_eq!(waited["status"], "idle");
    assert_eq!(waited["lastMessage"], "tool allowed");
    let snapshot = request(&worker, "agent.get.request", json!({"agentId":id})).await;
    assert_eq!(snapshot["agent"]["pendingPermissions"], json!([]));
    worker.shutdown().await.unwrap();
}
