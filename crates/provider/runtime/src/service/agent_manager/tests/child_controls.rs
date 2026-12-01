use super::*;
use domain::agent_runtime::observation::{ObservationHealth, ObservedAgent, ObservedStatus};
use provider_core::ports::controls::{ChildControlFailure, ChildControlOutcome, ChildGuideOutcome};

fn child() -> PersistedAgentRuntimeRecord {
    let mut record = stored_record();
    record.id = "child-1".to_owned();
    record.persistence = None;
    record.observation = Some(ObservedAgent {
        revision: 3,
        root_agent_id: "agent-1".to_owned(),
        root_session_id: "native-1".to_owned(),
        parent_agent_id: "agent-1".to_owned(),
        native_id: "native-1/job".to_owned(),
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

fn descendant(id: &str, parent: &PersistedAgentRuntimeRecord) -> PersistedAgentRuntimeRecord {
    let mut record = child();
    record.id = id.to_owned();
    let source = record.observation.as_mut().unwrap();
    let ancestor = parent.observation.as_ref().unwrap();
    source.parent_agent_id.clone_from(&parent.id);
    source.parent_native_id.clone_from(&ancestor.native_id);
    source.native_id = format!("{}/job", ancestor.native_id);
    record
}

#[tokio::test]
async fn child_control_snapshot_uses_live_capabilities_and_retracts_them_with_the_writer() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let record = registry.get("agent-1").unwrap().unwrap();
    let mut snapshot = serde_json::to_value(crate::rpc::agent_runtime::snapshot(&record)).unwrap();
    manager.control_snapshot(&record, &mut snapshot);
    assert_eq!(snapshot["capabilities"]["supportsChildGuide"], false);
    assert_eq!(snapshot["capabilities"]["supportsChildStop"], false);

    for supported in [true, false, true] {
        client.0.lock().unwrap().control_settings = Some(json!({
            "availableModes":[],"features":[],
            "capabilities":{"supportsChildGuide":supported,"supportsChildStop":supported,
                "supportsDescendantControls":true}
        }));
        manager.control_snapshot(&record, &mut snapshot);
        assert_eq!(snapshot["capabilities"]["supportsChildGuide"], supported);
        assert_eq!(snapshot["capabilities"]["supportsChildStop"], supported);
        // Catalog or live settings cannot bypass the separate descendant-control declaration.
        assert!(snapshot["capabilities"]["supportsDescendantControls"].is_null());
    }
    for hidden in [true, false] {
        let mut unavailable = record.clone();
        if hidden {
            unavailable.internal = true;
        } else {
            unavailable.archived_at = Some("2026-11-01T00:00:00Z".to_owned());
        }
        manager.control_snapshot(&unavailable, &mut snapshot);
        assert_eq!(snapshot["capabilities"]["supportsChildGuide"], false);
        assert_eq!(snapshot["capabilities"]["supportsChildStop"], false);
    }
    manager.live.remove("agent-1");
    manager.control_snapshot(&record, &mut snapshot);
    assert_eq!(snapshot["capabilities"]["supportsChildGuide"], false);
    assert_eq!(snapshot["capabilities"]["supportsChildStop"], false);
}

#[tokio::test]
async fn descendant_controls_are_advertised_only_by_the_live_owner() {
    let (mut manager, registry, client) = make_manager();
    let mut snapshot = json!({"capabilities":{"supportsDescendantControls":true}});
    manager.control_snapshot(&stored_record(), &mut snapshot);
    assert!(snapshot["capabilities"]["supportsDescendantControls"].is_null());

    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let record = registry.get("agent-1").unwrap().unwrap();
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Supported;
    manager.control_snapshot(&record, &mut snapshot);
    assert!(snapshot["capabilities"]["supportsDescendantControls"].is_null());

    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Descendants;
    manager.control_snapshot(&record, &mut snapshot);
    assert_eq!(snapshot["capabilities"]["supportsDescendantControls"], true);

    manager.control_snapshot(&child(), &mut snapshot);
    assert!(snapshot["capabilities"]["supportsDescendantControls"].is_null());
    for hidden in [true, false] {
        let mut unavailable = record.clone();
        if hidden {
            unavailable.internal = true;
        } else {
            unavailable.archived_at = Some("2026-11-01T00:00:00Z".to_owned());
        }
        manager.control_snapshot(&unavailable, &mut snapshot);
        assert!(snapshot["capabilities"]["supportsDescendantControls"].is_null());
    }
    manager.live.get_mut("agent-1").unwrap().registered = false;
    manager.control_snapshot(&record, &mut snapshot);
    assert!(snapshot["capabilities"]["supportsDescendantControls"].is_null());
}

#[tokio::test]
async fn descendant_controls_use_original_owner_receipts_without_creating_writers() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let mut first = child();
    // Completed intermediate tasks can still own running native descendants.
    first.observation.as_mut().unwrap().status = ObservedStatus::Completed;
    let second = descendant("child-2", &first);
    let third = descendant("child-3", &second);
    for record in [&first, &second, &third] {
        registry.upsert(record).unwrap();
    }
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Descendants;

    let guided = manager
        .guide_child("agent-1", "child-2", "continue", Some(3))
        .unwrap();
    let stopped = manager.stop_child("agent-1", "child-3", Some(3)).unwrap();
    assert_eq!(
        client.0.lock().unwrap().child_control_requests,
        [
            ("native-1/job/job".to_owned(), Some("continue".to_owned())),
            ("native-1/job/job/job".to_owned(), None),
        ]
    );
    let outcome = ChildControlOutcome::Guide(Ok(ChildGuideOutcome::Accepted));
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::ChildControl {
            token: guided.receipt.token.clone(),
            outcome: outcome.clone(),
        });
    manager.poll().await.unwrap();
    assert_eq!(
        manager.take_completed_child_controls(),
        [("agent-1".to_owned(), guided.receipt.token, outcome)]
    );
    manager.forget_child_control("agent-1", &stopped.receipt.token);
    assert!(manager.live["agent-1"].child_controls.is_empty());
    assert_eq!(manager.live.len(), 1);
    let state = client.0.lock().unwrap();
    assert_eq!(state.create_calls, 1);
    assert_eq!(state.resume_purposes.len(), 0);
    assert_eq!(registry.get("child-3").unwrap().unwrap(), third);
}

#[tokio::test]
async fn descendant_controls_require_adapter_opt_in_and_the_original_owner() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let first = child();
    let second = descendant("child-2", &first);
    registry.upsert(&first).unwrap();
    registry.upsert(&second).unwrap();
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Supported;

    assert!(matches!(
        manager.guide_child("agent-1", "child-2", "go", None),
        Err(AgentManagerError::SessionRejected)
    ));
    assert!(matches!(
        manager.stop_child("agent-1", "child-2", None),
        Err(AgentManagerError::SessionRejected)
    ));
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Descendants;
    assert!(matches!(
        manager.guide_child("child-1", "child-2", "go", None),
        Err(AgentManagerError::Busy)
    ));
    assert!(matches!(
        manager.stop_child("child-1", "child-2", None),
        Err(AgentManagerError::Busy)
    ));
    assert_eq!(client.0.lock().unwrap().child_control_requests.len(), 0);
    assert_eq!(client.0.lock().unwrap().create_calls, 1);
    assert_eq!(client.0.lock().unwrap().resume_purposes.len(), 0);
}

#[tokio::test]
async fn descendant_controls_reject_invalid_ancestry_before_native_write() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Descendants;
    for case in [
        "missing-parent",
        "wrong-native-parent",
        "other-root",
        "old-root-session",
        "stale-parent",
        "unready-parent",
        "other-provider",
        "managed-parent",
        "archived-parent",
        "internal-parent",
        "cycle",
        "duplicate-native-id",
    ] {
        let first = child();
        let mut second = descendant("child-2", &first);
        let mut third = descendant("child-3", &second);
        let source = second.observation.as_mut().unwrap();
        match case {
            "missing-parent" => source.parent_agent_id = "missing".to_owned(),
            "wrong-native-parent" => source.parent_native_id = "different".to_owned(),
            "other-root" => source.root_agent_id = "other".to_owned(),
            "old-root-session" => source.root_session_id = "old".to_owned(),
            "stale-parent" => source.health = ObservationHealth::Stale,
            "unready-parent" => source.ready = false,
            "other-provider" => second.provider = "other".to_owned(),
            "managed-parent" => second.observation = None,
            "archived-parent" => second.archived_at = Some("2026-11-01T00:00:00Z".to_owned()),
            "internal-parent" => second.internal = true,
            "cycle" => {
                source.parent_agent_id.clone_from(&third.id);
                source
                    .parent_native_id
                    .clone_from(&third.observation.as_ref().unwrap().native_id);
            }
            "duplicate-native-id" => {
                source
                    .native_id
                    .clone_from(&first.observation.as_ref().unwrap().native_id);
                third
                    .observation
                    .as_mut()
                    .unwrap()
                    .parent_native_id
                    .clone_from(&source.native_id);
            }
            _ => unreachable!(),
        }
        for record in [&first, &second, &third] {
            registry.upsert(record).unwrap();
        }
        assert!(
            matches!(
                manager.guide_child("agent-1", "child-3", "go", None),
                Err(AgentManagerError::Busy)
            ),
            "guide: {case}"
        );
        assert!(
            matches!(
                manager.stop_child("agent-1", "child-3", None),
                Err(AgentManagerError::Busy)
            ),
            "stop: {case}"
        );
    }
    assert_eq!(client.0.lock().unwrap().child_control_requests.len(), 0);
}

#[tokio::test]
async fn child_control_rejects_wrong_owner_stale_or_invalid_requests_before_native_write() {
    let (mut manager, registry, client) = make_manager();
    registry.upsert(&stored_record()).unwrap();
    registry.upsert(&child()).unwrap();
    assert!(matches!(
        manager.guide_child("agent-1", "child-1", "go", None),
        Err(AgentManagerError::Busy)
    ));
    registry.remove("agent-1").unwrap();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Supported;
    for mutate in 0..7 {
        let mut invalid = child();
        let observed = invalid.observation.as_mut().unwrap();
        match mutate {
            0 => observed.parent_agent_id = "other".to_owned(),
            1 => observed.root_agent_id = "other".to_owned(),
            2 => observed.root_session_id = "old".to_owned(),
            3 => observed.parent_native_id = "old".to_owned(),
            4 => observed.health = ObservationHealth::Stale,
            5 => observed.ready = false,
            6 => observed.status = ObservedStatus::Completed,
            _ => unreachable!(),
        }
        registry.upsert(&invalid).unwrap();
        assert!(
            matches!(
                manager.guide_child("agent-1", "child-1", "go", None),
                Err(AgentManagerError::Busy)
            ),
            "case {mutate}"
        );
    }
    registry.upsert(&child()).unwrap();
    let parent = registry.get("agent-1").unwrap().unwrap();
    for mutate in 0..2 {
        let mut invalid = parent.clone();
        if mutate == 0 {
            invalid.internal = true;
        } else {
            invalid.archived_at = Some("2026-11-01T00:00:00Z".to_owned());
        }
        registry.upsert(&invalid).unwrap();
        assert!(matches!(
            manager.stop_child("agent-1", "child-1", None),
            Err(AgentManagerError::Busy)
        ));
    }
    registry.upsert(&parent).unwrap();
    assert!(matches!(
        manager.guide_child("agent-1", "child-1", "go", Some(4)),
        Err(AgentManagerError::Busy)
    ));
    assert!(matches!(
        manager.guide_child("agent-1", "child-1", "  ", None),
        Err(AgentManagerError::InvalidRequest)
    ));
    assert!(matches!(
        manager.guide_child("agent-1", "child-1", &"x".repeat(65_537), None),
        Err(AgentManagerError::InvalidRequest)
    ));
    assert_eq!(client.0.lock().unwrap().child_control_requests.len(), 0);
}

#[tokio::test]
async fn child_control_dispatches_verified_native_id_and_correlates_later_outcomes() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    registry.upsert(&child()).unwrap();
    assert!(matches!(
        manager.guide_child("agent-1", "child-1", "go", None),
        Err(AgentManagerError::SessionRejected)
    ));
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Supported;
    let receipt = manager
        .guide_child("agent-1", "child-1", "  guide\n", Some(3))
        .unwrap();
    assert_eq!(receipt.receipt.token, "receipt-1");
    assert_eq!(
        client.0.lock().unwrap().child_control_requests,
        [("native-1/job".to_owned(), Some("  guide\n".to_owned()))]
    );
    assert_eq!(manager.take_completed_child_controls().len(), 0);
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::ChildControl {
            token: "receipt-1".to_owned(),
            outcome: ChildControlOutcome::Guide(Ok(ChildGuideOutcome::Accepted)),
        });
    manager.poll().await.unwrap();
    assert_eq!(
        manager.take_completed_child_controls(),
        [(
            "agent-1".to_owned(),
            "receipt-1".to_owned(),
            ChildControlOutcome::Guide(Ok(ChildGuideOutcome::Accepted))
        )]
    );
    let receipt = manager.stop_child("agent-1", "child-1", Some(3)).unwrap();
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::ChildControl {
            token: receipt.receipt.token,
            outcome: ChildControlOutcome::Stop(Err(ChildControlFailure::Uncertain)),
        });
    manager.poll().await.unwrap();
    assert!(matches!(
        manager.take_completed_child_controls().as_slice(),
        [(
            _,
            _,
            ChildControlOutcome::Stop(Err(ChildControlFailure::Uncertain))
        )]
    ));
}

#[tokio::test]
async fn child_control_pending_budget_is_bounded_per_parent() {
    let (mut manager, registry, client) = make_manager();
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    registry.upsert(&child()).unwrap();
    client.0.lock().unwrap().child_control_supported = ChildControlSupport::Supported;
    for _ in 0..8 {
        manager.stop_child("agent-1", "child-1", None).unwrap();
    }
    assert!(matches!(
        manager.stop_child("agent-1", "child-1", None),
        Err(AgentManagerError::Busy)
    ));
    assert_eq!(client.0.lock().unwrap().child_control_requests.len(), 8);
}
