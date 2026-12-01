use super::*;
use domain::agent_runtime::observation::{ObservationHealth, ObservedAgent, ObservedStatus};
use provider_core::ports::controls::PermissionRequester;

fn child(id: &str) -> PersistedAgentRuntimeRecord {
    let mut record = stored_record();
    record.id = id.to_owned();
    record.persistence = None;
    record
        .labels
        .insert("paseo.parent-agent-id".into(), "agent-1".into());
    record.observation = Some(ObservedAgent {
        revision: 3,
        root_agent_id: "agent-1".to_owned(),
        root_session_id: "native-1".to_owned(),
        parent_agent_id: "agent-1".to_owned(),
        native_id: format!("native-{id}"),
        parent_native_id: "native-1".to_owned(),
        persistence: None,
        ready: true,
        status: ObservedStatus::Running,
        health: ObservationHealth::Current,
        observed_at: "2026-10-30T01:00:00Z".to_owned(),
        description: None,
        subtitle: None,
    });
    record
}

fn request(client: &FakeClient, id: &str, requester: PermissionRequester) {
    let value = json!({"id":id,"kind":"tool","name":"write_file"});
    let mut state = client.0.lock().unwrap();
    state.permission_requesters.insert(id.to_owned(), requester);
    state.pending_permissions.push(value.clone());
    state
        .events
        .push_back(AgentTurnEvent::PermissionRequested(value));
}

fn permissions(manager: &AgentManager, registry: &MemoryRegistry, id: &str) -> Value {
    let record = registry.get(id).unwrap().unwrap();
    let mut snapshot = json!({"capabilities":{}});
    manager.control_snapshot(&record, &mut snapshot);
    snapshot["pendingPermissions"].clone()
}

async fn setup() -> (AgentManager, MemoryRegistry, FakeClient) {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    registry.upsert(&child("child-1")).unwrap();
    (manager, registry, client)
}

#[tokio::test]
async fn simultaneous_child_approvals_are_shown_and_answered_through_the_original_writer() {
    let (mut manager, registry, client) = setup().await;
    registry.upsert(&child("child-2")).unwrap();
    let connection = manager.events().connect();
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let subscription = connection
        .subscribe(
            domain::session::protocol::EventsRequest {
                events: vec![
                    "agent_permission_request".into(),
                    "agent_permission_resolved".into(),
                ],
                notifications: false,
            },
            Arc::new(move |_, value| {
                captured.lock().unwrap().push(value);
                Ok(())
            }),
        )
        .unwrap();
    subscription.activate().unwrap();
    request(
        &client,
        "one",
        PermissionRequester::Child("native-child-1".into()),
    );
    request(
        &client,
        "two",
        PermissionRequester::Child("native-child-2".into()),
    );
    request(
        &client,
        "three",
        PermissionRequester::Child("native-child-1".into()),
    );
    request(&client, "root", PermissionRequester::Session);
    manager.poll().await.unwrap();
    assert_eq!(
        permissions(&manager, &registry, "agent-1")
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let approvals = permissions(&manager, &registry, "child-1");
    assert_eq!(approvals.as_array().unwrap().len(), 2);
    assert_eq!(approvals[0]["ownerAgentId"], "agent-1");
    assert_eq!(approvals[0]["requestingAgentId"], "child-1");
    assert!(registry.get("child-1").unwrap().unwrap().requires_attention);
    assert_eq!(
        manager
            .permission("agent-1", "one", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        manager
            .child_permission("agent-1", "child-2", "one", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    manager
        .child_permission("agent-1", "child-1", "one", &json!({"behavior":"allow"}))
        .await
        .unwrap();
    assert!(registry.get("child-1").unwrap().unwrap().requires_attention);
    manager
        .child_permission("agent-1", "child-1", "three", &json!({"behavior":"deny"}))
        .await
        .unwrap();
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert!(registry.get("child-2").unwrap().unwrap().requires_attention);
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert_eq!(
        manager
            .child_permission("agent-1", "child-1", "one", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    client.0.lock().unwrap().events.extend([
        AgentTurnEvent::PermissionResolved("one".into()),
        AgentTurnEvent::PermissionResolved("three".into()),
    ]);
    manager.poll().await.unwrap();
    let captured = events.lock().unwrap();
    assert_eq!(captured.len(), 6);
    assert_eq!(captured[0]["agentId"], "child-1");
    assert_eq!(captured[4]["agentId"], "child-1");
    assert_eq!(captured[4]["ownerAgentId"], "agent-1");
    drop(captured);
    let state = client.0.lock().unwrap();
    assert_eq!(state.permission_responses.len(), 2);
    assert_eq!(state.create_calls, 1);
    assert!(state.resume_purposes.is_empty());
    assert_eq!(manager.live.len(), 1);
}

#[tokio::test(start_paused = true)]
async fn unknown_attribution_drains_events_and_waits_for_verified_ready_identity() {
    let (mut manager, registry, client) = setup().await;
    let timeline = crate::storage::timeline::Timeline::memory().unwrap();
    manager.timeline = Some(timeline.clone());
    request(&client, "unknown", PermissionRequester::Unknown);
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Started("turn-2".into()));
    manager.poll().await.unwrap();
    assert!(client.0.lock().unwrap().events.is_empty());
    assert_eq!(manager.active_turn("agent-1"), Some("turn-2"));
    assert_eq!(permissions(&manager, &registry, "agent-1"), json!([]));
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert!(!registry.get("agent-1").unwrap().unwrap().requires_attention);
    assert_eq!(
        manager
            .permission("agent-1", "unknown", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    tokio::time::advance(std::time::Duration::from_secs(11)).await; // virtual time
    manager.poll().await.unwrap();
    let (_, entries) = timeline.read("agent-1").unwrap();
    assert_eq!(entries.len(), 1);
    assert!(
        entries[0].entry.item["message"]
            .as_str()
            .unwrap()
            .contains("Cannot verify which native child")
    );
    manager.poll().await.unwrap();
    assert_eq!(timeline.read("agent-1").unwrap().1.len(), 1);
    assert!(client.0.lock().unwrap().permission_responses.is_empty());
    client
        .0
        .lock()
        .unwrap()
        .permission_requesters
        .insert("unknown".into(), PermissionRequester::Session);
    manager.poll().await.unwrap();
    assert_eq!(permissions(&manager, &registry, "agent-1"), json!([]));
    let mut observed = child("child-1");
    observed.observation.as_mut().unwrap().ready = false;
    registry.upsert(&observed).unwrap();
    client.0.lock().unwrap().permission_requesters.insert(
        "unknown".into(),
        PermissionRequester::Child("native-child-1".into()),
    );
    manager.poll().await.unwrap();
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    observed.observation.as_mut().unwrap().ready = true;
    registry.upsert(&observed).unwrap();
    manager.poll().await.unwrap();
    assert_eq!(
        permissions(&manager, &registry, "child-1")[0]["id"],
        "unknown"
    );
    assert_eq!(permissions(&manager, &registry, "agent-1"), json!([]));
}

#[tokio::test]
async fn observation_loss_preserves_pending_approval_until_the_same_requester_recovers() {
    for cause in ["health", "requester"] {
        let (mut manager, registry, client) = setup().await;
        request(
            &client,
            "recoverable",
            PermissionRequester::Child("native-child-1".into()),
        );
        manager.poll().await.unwrap();
        let current = registry.get("child-1").unwrap().unwrap();
        assert_eq!(
            permissions(&manager, &registry, "child-1")[0]["id"],
            "recoverable"
        );

        if cause == "health" {
            let mut unavailable = current.clone();
            unavailable.observation.as_mut().unwrap().health = ObservationHealth::Unavailable;
            registry.upsert(&unavailable).unwrap();
        } else {
            client
                .0
                .lock()
                .unwrap()
                .permission_requesters
                .insert("recoverable".into(), PermissionRequester::Unknown);
        }
        manager.poll().await.unwrap();
        assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
        assert!(registry.get("child-1").unwrap().unwrap().requires_attention);
        {
            let native = client.0.lock().unwrap();
            assert_eq!(native.pending_permissions.len(), 1);
            assert!(native.permission_responses.is_empty());
        }
        assert_eq!(
            manager
                .child_permission(
                    "agent-1",
                    "child-1",
                    "recoverable",
                    &json!({"behavior":"allow"})
                )
                .await,
            Err(ErrorCode::InvalidMessage)
        );

        registry.upsert(&current).unwrap();
        client.0.lock().unwrap().permission_requesters.insert(
            "recoverable".into(),
            PermissionRequester::Child("native-child-1".into()),
        );
        manager.poll().await.unwrap();
        assert_eq!(
            permissions(&manager, &registry, "child-1")[0]["id"],
            "recoverable"
        );
        manager
            .child_permission(
                "agent-1",
                "child-1",
                "recoverable",
                &json!({"behavior":"deny"}),
            )
            .await
            .unwrap();
        assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
        assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
        assert_eq!(
            client.0.lock().unwrap().permission_responses,
            [("recoverable".into(), json!({"behavior":"deny"}))]
        );
    }
}

#[tokio::test]
async fn expired_requests_and_closed_writers_retract_child_approval_without_resuming() {
    let (mut manager, registry, client) = setup().await;
    request(
        &client,
        "expired",
        PermissionRequester::Child("native-child-1".into()),
    );
    manager.poll().await.unwrap();
    client.0.lock().unwrap().pending_permissions.clear();
    manager.poll().await.unwrap();
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert_eq!(
        manager
            .child_permission(
                "agent-1",
                "child-1",
                "expired",
                &json!({"behavior":"allow"})
            )
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    request(
        &client,
        "closed",
        PermissionRequester::Child("native-child-1".into()),
    );
    manager.poll().await.unwrap();
    manager.close("agent-1").await.unwrap();
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert_eq!(
        manager
            .child_permission("agent-1", "child-1", "closed", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    let state = client.0.lock().unwrap();
    assert!(state.permission_responses.is_empty());
    assert_eq!(state.create_calls, 1);
    assert!(state.resume_purposes.is_empty());
}

#[tokio::test]
async fn descendant_approval_requires_current_original_ancestry_on_every_response() {
    let (mut manager, registry, client) = setup().await;
    let mut grandchild = child("child-2");
    let source = grandchild.observation.as_mut().unwrap();
    source.parent_agent_id = "child-1".into();
    source.parent_native_id = "native-child-1".into();
    registry.upsert(&grandchild).unwrap();
    request(
        &client,
        "descendant",
        PermissionRequester::Child("native-child-2".into()),
    );
    manager.poll().await.unwrap();
    assert_eq!(
        permissions(&manager, &registry, "child-2")[0]["id"],
        "descendant"
    );
    for invalid in [
        "root", "session", "parent", "health", "ready", "status", "provider", "archived",
    ] {
        let mut changed = grandchild.clone();
        let source = changed.observation.as_mut().unwrap();
        match invalid {
            "root" => source.root_agent_id = "foreign-root".into(),
            "session" => source.root_session_id = "foreign-session".into(),
            "parent" => source.parent_native_id = "foreign-parent".into(),
            "health" => source.health = ObservationHealth::Unavailable,
            "ready" => source.ready = false,
            "status" => source.status = ObservedStatus::Completed,
            "provider" => changed.provider = "foreign-provider".into(),
            "archived" => changed.archived_at = Some("2026-12-01T00:00:00Z".into()),
            _ => unreachable!(),
        }
        registry.upsert(&changed).unwrap();
        assert_eq!(
            permissions(&manager, &registry, "child-2"),
            json!([]),
            "{invalid}"
        );
        assert_eq!(
            manager
                .child_permission(
                    "agent-1",
                    "child-2",
                    "descendant",
                    &json!({"behavior":"allow"})
                )
                .await,
            Err(ErrorCode::InvalidMessage),
            "{invalid}"
        );
    }
    registry.upsert(&grandchild).unwrap();
    manager
        .child_permission(
            "agent-1",
            "child-2",
            "descendant",
            &json!({"behavior":"deny"}),
        )
        .await
        .unwrap();
    assert_eq!(client.0.lock().unwrap().permission_responses.len(), 1);
    assert!(client.0.lock().unwrap().resume_purposes.is_empty());
}

#[tokio::test]
async fn rejected_child_response_stays_pending_and_provider_failure_expires_it() {
    let (mut manager, registry, client) = setup().await;
    request(
        &client,
        "pending",
        PermissionRequester::Child("native-child-1".into()),
    );
    manager.poll().await.unwrap();
    client.0.lock().unwrap().permission_result = Err(AgentSessionError::Rejected);
    assert_eq!(
        manager
            .child_permission(
                "agent-1",
                "child-1",
                "pending",
                &json!({"behavior":"allow"})
            )
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(
        permissions(&manager, &registry, "child-1")[0]["id"],
        "pending"
    );
    client.0.lock().unwrap().permission_result = Err(AgentSessionError::Failed);
    assert_eq!(
        manager
            .child_permission(
                "agent-1",
                "child-1",
                "pending",
                &json!({"behavior":"allow"})
            )
            .await,
        Err(ErrorCode::AgentIo)
    );
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert!(manager.live.is_empty());
}

#[tokio::test]
async fn delivered_response_is_not_repeated_after_a_projection_write_failure() {
    let (mut manager, registry, client) = setup().await;
    request(
        &client,
        "once",
        PermissionRequester::Child("native-child-1".into()),
    );
    manager.poll().await.unwrap();
    registry.0.lock().unwrap().fail_update = true;
    assert_eq!(
        manager
            .child_permission("agent-1", "child-1", "once", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::AgentIo)
    );
    assert_eq!(
        manager
            .child_permission("agent-1", "child-1", "once", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    registry.0.lock().unwrap().fail_update = false;
    manager.poll().await.unwrap();
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert_eq!(client.0.lock().unwrap().permission_responses.len(), 1);
}

#[tokio::test]
async fn native_cancel_retracts_child_approval_without_root_permission_attention() {
    let (mut manager, registry, client) = setup().await;
    request(
        &client,
        "cancel",
        PermissionRequester::Child("native-child-1".into()),
    );
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Completed(None));
    manager.poll().await.unwrap();
    assert!(!registry.get("agent-1").unwrap().unwrap().requires_attention);
    assert!(registry.get("child-1").unwrap().unwrap().requires_attention);
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Cancelled);
    manager.poll().await.unwrap();
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert_eq!(
        manager
            .child_permission("agent-1", "child-1", "cancel", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    assert!(client.0.lock().unwrap().permission_responses.is_empty());
}

#[tokio::test]
async fn recovery_clears_child_attention_from_a_previous_writer() {
    let (mut manager, registry, client) = setup().await;
    request(
        &client,
        "old",
        PermissionRequester::Child("native-child-1".into()),
    );
    manager.poll().await.unwrap();
    manager.live.remove("agent-1");
    manager.recover_permissions().unwrap();
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    assert_eq!(permissions(&manager, &registry, "child-1"), json!([]));
    assert_eq!(
        manager
            .child_permission("agent-1", "child-1", "old", &json!({"behavior":"allow"}))
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    assert!(client.0.lock().unwrap().resume_purposes.is_empty());
}

#[tokio::test]
async fn readonly_worker_forks_restore_child_approvals_and_reply_on_the_original_lane() {
    let fixture = provider_codex::testing::Fixture::new();
    let client = FakeClient::default();
    let (execution, registry) = crate::test_support::worker_with_client(
        &fixture,
        model::creation::Creations::default(),
        Box::new(client.clone()),
    );
    let created = execution
        .execute(
            "agent.create.request",
            json!({"config":{
                "provider":"codex","cwd":fixture.cwd,"title":"Approval owner"
            }}),
        )
        .await
        .unwrap();
    let owner = created["agentId"].as_str().unwrap();
    let root = registry.get(owner).unwrap().unwrap();
    let mut observed = child("child-1");
    observed.cwd.clone_from(&root.cwd);
    observed.workspace_id.clone_from(&root.workspace_id);
    observed.last_status = AgentRuntimeStatus::Running;
    let source = observed.observation.as_mut().unwrap();
    source.root_agent_id = owner.to_owned();
    source.parent_agent_id = owner.to_owned();
    observed
        .labels
        .insert("paseo.parent-agent-id".into(), owner.to_owned());
    registry.upsert(&observed).unwrap();
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":owner,"text":"wait"}),
        )
        .await
        .unwrap();
    request(
        &client,
        "forked",
        PermissionRequester::Child("native-child-1".into()),
    );
    let snapshot = wait_child_permission(&execution).await;
    assert_eq!(
        snapshot["agent"]["pendingPermissions"][0]["ownerAgentId"],
        owner
    );
    let listed = execution
        .execute(
            "agent.list.request",
            json!({"page":{"limit":200},"includeObserved":true}),
        )
        .await
        .unwrap();
    let child = listed["entries"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["agent"]["id"] == "child-1")
        .unwrap();
    assert_eq!(child["agent"]["pendingPermissions"][0]["id"], "forked");
    let root_snapshot = execution
        .execute("agent.get.request", json!({"agentId":owner}))
        .await
        .unwrap();
    assert_eq!(root_snapshot["agent"]["pendingPermissions"], json!([]));
    execution
        .execute(
            "agent.permission.resolve.request",
            json!({
                "agentId":owner,"requestingAgentId":"child-1","requestId":"forked",
                "response":{"behavior":"deny"}
            }),
        )
        .await
        .unwrap();
    let resolved = execution
        .execute("agent.get.request", json!({"agentId":"child-1"}))
        .await
        .unwrap();
    assert_eq!(resolved["agent"]["pendingPermissions"], json!([]));
    assert!(!registry.get("child-1").unwrap().unwrap().requires_attention);
    execution.shutdown().await.unwrap();
    let state = client.0.lock().unwrap();
    assert_eq!(state.create_calls, 1);
    assert!(state.resume_purposes.is_empty());
    assert_eq!(
        state.permission_responses,
        [("forked".into(), json!({"behavior":"deny"}))]
    );
}

async fn wait_child_permission(
    execution: &crate::service::agent_execution::AgentExecution,
) -> Value {
    tokio::time::timeout(std::time::Duration::from_secs(3), async {
        loop {
            let value = execution
                .execute("agent.get.request", json!({"agentId":"child-1"}))
                .await
                .unwrap();
            if value["agent"]["pendingPermissions"][0]["id"] == "forked" {
                break value;
            }
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap()
}
