use provider_core::protocol::prompt::AgentPrompt;

use super::*;
use crate::protocol::agent_execution::ActiveTurnBehavior;
use crate::storage::timeline::Timeline;
use crate::storage::timeline::inbox::Receipt;

fn notice() -> AgentPrompt {
    AgentPrompt {
        client_message_id: Some("notice-1".into()),
        ..AgentPrompt::text("notice")
    }
}

#[tokio::test]
async fn idle_delivery_is_refused_while_a_turn_runs() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager.send("agent-1", "running").await.unwrap();
    let turn = manager.active_turn("agent-1").unwrap().to_owned();

    let result = manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await;
    manager.poll().await.unwrap();

    assert_eq!(result, Err(ErrorCode::CatalogBusy));
    assert_eq!(manager.active_turn("agent-1"), Some(turn.as_str()));
    assert_eq!(
        timeline
            .input_delivery_state("agent-1", "notice-1")
            .unwrap(),
        None
    );
    let state = client.0.lock().unwrap();
    assert_eq!(state.cancel_turn_calls, 0);
    assert_eq!(state.start_calls, 1);
    assert!(state.steer_calls.is_empty());
}

#[tokio::test]
async fn idle_delivery_is_refused_by_a_turn_the_provider_started_but_the_host_has_not_seen() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    client
        .0
        .lock()
        .unwrap()
        .events
        .push_back(AgentTurnEvent::Started("continuation".to_owned()));

    let result = manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await;

    assert_eq!(result, Err(ErrorCode::CatalogBusy));
    assert_eq!(manager.active_turn("agent-1"), Some("continuation"));
    assert_eq!(
        timeline
            .input_delivery_state("agent-1", "notice-1")
            .unwrap(),
        None
    );
    let state = client.0.lock().unwrap();
    assert_eq!(state.cancel_turn_calls, 0);
    assert_eq!(state.start_calls, 0);
}

#[tokio::test]
async fn idle_delivery_is_refused_while_input_is_queued() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    let queued = AgentPrompt::text("queued");
    timeline
        .reserve_input("agent-1", "queued-1", &queued, "interrupt")
        .unwrap();

    let result = manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await;

    assert_eq!(result, Err(ErrorCode::CatalogBusy));
    assert!(manager.active_turn("agent-1").is_none());
    assert_eq!(
        timeline
            .input_delivery_state("agent-1", "notice-1")
            .unwrap(),
        None
    );
    assert_eq!(client.0.lock().unwrap().start_calls, 0);
}

#[tokio::test]
async fn an_accepted_idle_delivery_retried_while_its_turn_runs_is_accepted_again() {
    let (manager, _, client) = make_manager();
    let mut manager = manager.with_timeline(Timeline::memory().unwrap());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();
    manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await
        .unwrap();

    let retry = manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await;

    assert_eq!(retry, Ok(()));
    assert!(manager.active_turn("agent-1").is_some());
    let state = client.0.lock().unwrap();
    assert_eq!(state.start_calls, 1);
    assert_eq!(state.cancel_turn_calls, 0);
}

#[tokio::test]
async fn idle_delivery_starts_a_turn_on_an_idle_agent() {
    let (manager, _, client) = make_manager();
    let timeline = Timeline::memory().unwrap();
    let mut manager = manager.with_timeline(timeline.clone());
    manager
        .create("agent-1", &spec(), AgentRegistration::default())
        .await
        .unwrap();

    manager
        .deliver("agent-1", &notice(), ActiveTurnBehavior::Idle)
        .await
        .unwrap();

    assert!(manager.active_turn("agent-1").is_some());
    assert_eq!(client.0.lock().unwrap().start_calls, 1);
    assert_eq!(
        timeline
            .input_receipt("agent-1", "notice-1", &notice(), "idle")
            .unwrap(),
        Some(Receipt::Accepted)
    );
}

#[tokio::test]
async fn quota_resume_is_bound_to_the_failed_turn_and_never_interrupts_new_work() {
    use provider_core::ports::diagnostics::{Category, Diagnostic};

    for manual in [true, false] {
        let (manager, registry, client) = make_manager();
        let timeline = Timeline::memory().unwrap();
        let mut manager = manager.with_timeline(timeline.clone());
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await
            .unwrap();
        manager.send("agent-1", "work").await.unwrap();
        {
            let mut state = client.0.lock().unwrap();
            let mut diagnostic = Diagnostic::new(Category::Quota, "result");
            diagnostic.subscription_limit = true;
            state.failure_diagnostic = Some(diagnostic);
            state.events.push_back(AgentTurnEvent::Failed);
        }
        manager.poll().await.unwrap();
        let record = registry.get("agent-1").unwrap().unwrap();
        let fact = &record
            .runtime_info
            .as_ref()
            .unwrap()
            .extra
            .as_ref()
            .unwrap()["quotaFailure"];
        let id = uuid::Uuid::parse_str(fact["id"].as_str().unwrap()).unwrap();
        assert!(fact["resetsAt"].is_null());
        assert!(quota_resume::current(&record, &id.to_string()));
        let behavior = ActiveTurnBehavior::ResumeQuota(id);
        if manual {
            manager.send("agent-1", "manually continued").await.unwrap();
            client
                .0
                .lock()
                .unwrap()
                .events
                .push_back(AgentTurnEvent::Completed(None));
            manager.poll().await.unwrap();
            assert_eq!(
                manager.deliver("agent-1", &notice(), behavior).await,
                Err(ErrorCode::CatalogBusy)
            );
            assert_eq!(
                timeline
                    .input_delivery_state("agent-1", "notice-1")
                    .unwrap(),
                None
            );
        } else {
            manager
                .deliver("agent-1", &notice(), behavior)
                .await
                .unwrap();
            assert!(manager.active_turn("agent-1").is_some());
        }
        assert!(!quota_resume::current(
            &registry.get("agent-1").unwrap().unwrap(),
            &id.to_string()
        ));
        assert_eq!(client.0.lock().unwrap().start_calls, 2);
    }
}

#[tokio::test]
async fn quota_resume_ignores_transient_throttling_and_unconfirmed_billing_failures() {
    use provider_core::ports::diagnostics::{Category, Diagnostic};
    for category in [Category::RateLimit, Category::Quota, Category::ContextLimit] {
        let (mut manager, registry, client) = make_manager();
        manager
            .create("agent-1", &spec(), AgentRegistration::default())
            .await
            .unwrap();
        manager.send("agent-1", "work").await.unwrap();
        {
            let mut state = client.0.lock().unwrap();
            state.failure_diagnostic = Some(Diagnostic::new(category, "result"));
            state.events.push_back(AgentTurnEvent::Failed);
        }
        manager.poll().await.unwrap();
        let record = registry.get("agent-1").unwrap().unwrap();
        assert_eq!(record.last_status, AgentRuntimeStatus::Error);
        assert!(
            record
                .runtime_info
                .unwrap()
                .extra
                .is_none_or(|extra| !extra.contains_key("quotaFailure"))
        );
    }
}
