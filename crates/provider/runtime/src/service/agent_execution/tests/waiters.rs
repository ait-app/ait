//! Registering the calling Agent as a waiter on the Agent it creates, prompts or waits for.

use std::sync::Mutex;

use domain::agent_runtime::{AgentRuntimeStatus, PersistedAgentRuntimeRecord, labels};

use super::*;
use crate::service::agent_execution::waiters::{Delivery, Registration, notifiable};
use crate::service::agent_mcp::tests::Policy;

fn registered(registry: &FileBackedAgentRuntimeRegistry, target: &str) -> Vec<String> {
    labels::waiters(&registry.get(target).unwrap().unwrap().labels)
}

async fn create_with(execution: &AgentExecution, fixture: &Fixture, extra: Value) -> Value {
    let mut params = json!({"config":{"provider":"codex","cwd":fixture.cwd}});
    for (key, value) in extra.as_object().unwrap() {
        params[key] = value.clone();
    }
    execution
        .execute("agent.create.request", params)
        .await
        .unwrap()
}

fn agent_id(value: &Value) -> String {
    value["agentId"].as_str().unwrap().to_owned()
}

fn auto_archiving(execution: &AgentExecution, id: &str) -> bool {
    execution
        .0
        .template
        .lock()
        .unwrap()
        .owners
        .auto_archiving(id)
}

#[tokio::test]
async fn create_registers_the_caller_as_waiter() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let request = json!({"callerAgentId":caller,"notifyCaller":true,"initialPrompt":"hang",
        "idempotencyKey":"create-with-waiter"});
    let child = create_with(&execution, &fixture, request.clone()).await;
    assert_eq!(child["status"], "agent_created");
    assert_eq!(child["notifies"], true);
    assert_eq!(registered(&registry, &agent_id(&child)), [caller.as_str()]);
    let replayed = create_with(&execution, &fixture, request).await;
    assert_eq!(replayed["agentId"], child["agentId"]);
    assert_eq!(replayed["notifies"], true);
    let silent = create_with(
        &execution,
        &fixture,
        json!({"callerAgentId":caller,"notifyCaller":true}),
    )
    .await;
    assert_eq!(silent["notifies"], false);
    let record = registry.get(&agent_id(&silent)).unwrap().unwrap();
    assert!(!record.labels.contains_key(labels::WAITERS));
    let plain = create_with(&execution, &fixture, json!({"callerAgentId":caller})).await;
    assert!(plain.get("notifies").is_none());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn send_registers_before_admission_and_releases_on_rejection() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let other = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    let rejected = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"","waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(rejected["accepted"], false);
    assert_eq!(rejected["notifies"], false);
    assert!(registered(&registry, &target).is_empty());
    let accepted = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"hang","waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(accepted["accepted"], true);
    assert_eq!(accepted["notifies"], true);
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    let repeated = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"","activeTurnBehavior":"steer",
                "waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(repeated["accepted"], false);
    assert_eq!(repeated["notifies"], true);
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    let steered = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"","activeTurnBehavior":"steer",
                "waiterAgentId":other}),
        )
        .await
        .unwrap();
    assert_eq!(steered["accepted"], false);
    assert_eq!(steered["notifies"], false);
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    let unknown = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"more","activeTurnBehavior":"steer",
                "waiterAgentId":"missing-agent"}),
        )
        .await
        .unwrap();
    assert_eq!(unknown["notifies"], false);
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    let plain = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"again","activeTurnBehavior":"steer"}),
        )
        .await
        .unwrap();
    assert!(plain.get("notifies").is_none());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn wait_registers_and_returns_at_once_while_the_target_runs() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target =
        agent_id(&create_with(&execution, &fixture, json!({"initialPrompt":"hang"})).await);
    for _ in 0..2 {
        let waited = execution
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":target,"waiterAgentId":caller,"timeoutMs":60_000}),
            )
            .await
            .unwrap();
        assert_eq!(waited["status"], "waiting", "{waited}");
        assert_eq!(waited["notifies"], true);
        assert_eq!(waited["final"]["id"], target.as_str());
        assert!(waited["lastMessage"].is_null());
        assert!(waited["error"].is_null());
        assert_eq!(registered(&registry, &target), [caller.as_str()]);
    }
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn wait_registers_on_a_target_that_waits_for_approval() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"permit-command"}),
        )
        .await
        .unwrap();
    let permission = controls::pending(&execution, &target).await;
    let plain = execution
        .execute(
            "agent.finish.wait.request",
            json!({"agentId":target,"timeoutMs":60_000}),
        )
        .await
        .unwrap();
    assert_eq!(plain["status"], "permission", "{plain}");
    assert!(plain.get("notifies").is_none());
    let waited = execution
        .execute(
            "agent.finish.wait.request",
            json!({"agentId":target,"waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(waited["status"], "waiting", "{waited}");
    assert_eq!(waited["notifies"], true);
    assert_eq!(
        waited["final"]["pendingPermissions"][0]["id"],
        permission["id"]
    );
    assert!(waited["lastMessage"].is_null());
    assert!(waited["error"].is_null());
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    execution.shutdown().await.unwrap();
}

/// Restart the worker over `fixture`'s registry with a caller and an idle target that no lane
/// owns, so nothing republishes the target's observation while a test fences it.
async fn restarted_without_lanes(
    fixture: &Fixture,
) -> (
    AgentExecution,
    FileBackedAgentRuntimeRegistry,
    String,
    String,
) {
    let (execution, _) = worker(fixture);
    let caller = agent_id(&create(&execution, fixture).await);
    let target = agent_id(&create(&execution, fixture).await);
    execution.shutdown().await.unwrap();
    let (restarted, registry) = worker(fixture);
    (restarted, registry, caller, target)
}

/// Mark `target` busy the way a lane admitting a request for an Agent it owns does.
fn fence(execution: &AgentExecution, target: &str) {
    execution
        .0
        .template
        .lock()
        .unwrap()
        .owners
        .pending(&[target.to_owned()])
        .unwrap();
}

async fn wait_as(execution: &AgentExecution, target: &str, caller: &str) -> Value {
    execution
        .execute(
            "agent.finish.wait.request",
            json!({"agentId":target,"waiterAgentId":caller,"timeoutMs":1}),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn an_admission_fence_on_an_idle_target_keeps_the_waiter_blocking() {
    let fixture = Fixture::new();
    let (execution, registry, caller, target) = restarted_without_lanes(&fixture).await;
    let idle = execution
        .execute("agent.finish.wait.request", json!({"agentId":target}))
        .await
        .unwrap();
    assert_eq!(idle["status"], "idle");
    fence(&execution, &target);
    let waited = wait_as(&execution, &target, &caller).await;
    assert_eq!(waited["status"], "timeout", "{waited}");
    assert_eq!(waited["notifies"], false);
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_fence_placeholder_is_not_a_turn_in_progress() {
    let fixture = Fixture::new();
    let (execution, registry, caller, target) = restarted_without_lanes(&fixture).await;
    // Without an observation entry the fence inserts a `running` placeholder with no snapshot.
    fence(&execution, &target);
    let waited = wait_as(&execution, &target, &caller).await;
    assert_eq!(waited["status"], "timeout", "{waited}");
    assert_eq!(waited["notifies"], false);
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn release_waiter_removes_a_registration_once() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    let sent = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"hang","waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(sent["notifies"], true);
    assert_eq!(execution.release_waiter(&target, &caller).await, Ok(true));
    assert_eq!(execution.release_waiter(&target, &caller).await, Ok(false));
    assert!(registered(&registry, &target).is_empty());
    assert_eq!(
        execution.release_waiter("missing-agent", &caller).await,
        Ok(false)
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn wait_returns_the_snapshot_when_the_target_is_idle() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    let waited = execution
        .execute(
            "agent.finish.wait.request",
            json!({"agentId":target,"waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(waited["status"], "idle");
    assert_eq!(waited["notifies"], false);
    assert_eq!(waited["final"]["id"], target.as_str());
    assert!(registered(&registry, &target).is_empty());
    let missing = execution
        .execute(
            "agent.finish.wait.request",
            json!({"agentId":"does-not-exist","waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(missing["status"], "error");
    assert_eq!(missing["notifies"], false);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn scheduled_run_and_auto_archived_callers_keep_blocking() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let scheduled = agent_id(&create(&execution, &fixture).await);
    registry
        .update(&scheduled, &|record| {
            let mut next = record.clone();
            next.labels
                .insert(labels::SCHEDULE_RUN.to_owned(), "run-1".to_owned());
            next
        })
        .unwrap();
    let archiving = agent_id(&create_with(&execution, &fixture, json!({"autoArchive":true})).await);
    assert!(auto_archiving(&execution, &archiving));
    let target =
        agent_id(&create_with(&execution, &fixture, json!({"initialPrompt":"hang"})).await);
    for caller in [&scheduled, &archiving] {
        let waited = execution
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":target,"waiterAgentId":caller,"timeoutMs":1}),
            )
            .await
            .unwrap();
        assert_eq!(waited["status"], "timeout", "{waited}");
        assert_eq!(waited["notifies"], false);
    }
    let waiter = execution.clone();
    let (watched, caller) = (target.clone(), scheduled.clone());
    let waiting = tokio::spawn(async move {
        waiter
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":watched,"waiterAgentId":caller}),
            )
            .await
    });
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"final answer","activeTurnBehavior":"steer"}),
        )
        .await
        .unwrap();
    let finished = waiting.await.unwrap().unwrap();
    assert_eq!(finished["status"], "idle");
    assert_eq!(finished["notifies"], false);
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn an_armed_waiter_is_released_from_auto_archive_once_its_retirement_ran() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let armed = agent_id(
        &create_with(
            &execution,
            &fixture,
            json!({"autoArchive":true,"initialPrompt":"hang"}),
        )
        .await,
    );
    assert!(auto_archiving(&execution, &armed));
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":armed,"text":"final answer","activeTurnBehavior":"steer"}),
        )
        .await
        .unwrap();
    execution
        .execute("agent.finish.wait.request", json!({"agentId":armed}))
        .await
        .unwrap();
    assert!(registry.get(&armed).unwrap().unwrap().archived_at.is_some());
    assert!(!auto_archiving(&execution, &armed));
    execution.shutdown().await.unwrap();
}

#[test]
fn retirement_failures_keep_an_agent_armed_and_success_releases_it() {
    let owners = crate::service::agent_manager::ownership::Owners::default();
    owners.arm_auto_archive("agent-1");
    assert!(owners.auto_archiving("agent-1"));
    owners.finish_retirement("agent-1", false);
    assert!(owners.auto_archiving("agent-1"));
    owners.finish_retirement("agent-1", true);
    assert!(!owners.auto_archiving("agent-1"));
}

#[tokio::test]
async fn wait_without_a_waiter_is_unchanged() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let target = agent_id(&create(&execution, &fixture).await);
    let waited = execution
        .execute("agent.finish.wait.request", json!({"agentId":target}))
        .await
        .unwrap();
    let mut keys: Vec<_> = waited
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    keys.sort_unstable();
    assert_eq!(keys, ["error", "final", "lastMessage", "status"]);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn waiting_on_itself_is_invalid() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let target = agent_id(&create(&execution, &fixture).await);
    assert_eq!(
        execution
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":target,"waiterAgentId":target}),
            )
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn notifiable_rejects_callers_that_cannot_be_woken() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let id = agent_id(&create(&execution, &fixture).await);
    let waiter = registry.get(&id).unwrap().unwrap();
    assert!(notifiable(&waiter, "target", false, None));
    assert!(!notifiable(&waiter, &id, false, None));
    assert!(!notifiable(&waiter, "target", true, None));
    let changed = |change: &dyn Fn(&mut PersistedAgentRuntimeRecord)| {
        let mut record = waiter.clone();
        change(&mut record);
        record
    };
    let internal = changed(&|record| record.internal = true);
    assert!(!notifiable(&internal, "target", false, None));
    let archived = changed(&|record| record.archived_at = Some("2026-12-04T00:00:00Z".into()));
    assert!(!notifiable(&archived, "target", false, None));
    let running = changed(&|record| {
        record
            .labels
            .insert(labels::SCHEDULE_RUN.to_owned(), "run-1".to_owned());
    });
    assert!(!notifiable(&running, "target", false, None));
    let ended = changed(&|record| {
        record
            .labels
            .insert(labels::SCHEDULE_RUN.to_owned(), "run-1".to_owned());
        record
            .labels
            .insert(labels::SCHEDULE_RUN_ENDED.to_owned(), "true".to_owned());
    });
    assert!(notifiable(&ended, "target", false, None));
    let off = Policy(Mutex::new(json!({"agentWaitNotifications":false})));
    assert!(!notifiable(&waiter, "target", false, Some(&off)));
    let on = Policy(Mutex::new(json!({"agentWaitNotifications":true})));
    assert!(notifiable(&waiter, "target", false, Some(&on)));
    execution.shutdown().await.unwrap();
}

/// Mark `id` in `registry` with `change`, the way an observed child or a schedule run is
/// recorded.
fn mark(
    registry: &FileBackedAgentRuntimeRegistry,
    id: &str,
    change: &dyn Fn(&mut PersistedAgentRuntimeRecord),
) {
    registry
        .update(id, &|record| {
            let mut next = record.clone();
            change(&mut next);
            next
        })
        .unwrap();
}

#[tokio::test]
async fn targets_that_never_notify_refuse_registration() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let observed = agent_id(&create(&execution, &fixture).await);
    let scheduled = agent_id(&create(&execution, &fixture).await);
    let owner = caller.clone();
    mark(&registry, &observed, &|record| {
        // An observed native subagent has no native handle of its own and names its parent.
        record.persistence = None;
        record
            .labels
            .insert(labels::PARENT_AGENT_ID.to_owned(), owner.clone());
        record.observation = Some(
            serde_json::from_value(json!({"rootAgentId":owner,"rootSessionId":"native-root",
                "parentAgentId":owner,"nativeId":"native-child","parentNativeId":"native-root",
                "ready":true,"status":"running","health":"current",
                "observedAt":"2026-12-04T08:00:00.000Z"}))
            .unwrap(),
        );
    });
    mark(&registry, &scheduled, &|record| {
        record
            .labels
            .insert(labels::SCHEDULE_RUN.to_owned(), "run-1".to_owned());
    });

    for target in [&observed, &scheduled] {
        let state = execution.0.template.lock().unwrap().fork(None);
        assert_eq!(state.add_waiter(target, &caller), Ok(Registration::Refused));
        assert!(registered(&registry, target).is_empty(), "{target}");
    }
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_waiter_on_a_running_schedule_run_keeps_blocking() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target =
        agent_id(&create_with(&execution, &fixture, json!({"initialPrompt":"hang"})).await);
    mark(&registry, &target, &|record| {
        record
            .labels
            .insert(labels::SCHEDULE_RUN.to_owned(), "run-1".to_owned());
    });

    let waited = wait_as(&execution, &target, &caller).await;
    let sent = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"more","activeTurnBehavior":"steer",
                "waiterAgentId":caller}),
        )
        .await
        .unwrap();

    assert_eq!(waited["status"], "timeout", "{waited}");
    assert_eq!(waited["notifies"], false);
    assert_eq!(sent["notifies"], false, "{sent}");
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

/// End the hanging turn of `target` and wait until it settles.
async fn finish_turn(execution: &AgentExecution, target: &str) {
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"final answer","activeTurnBehavior":"steer"}),
        )
        .await
        .unwrap();
    execution
        .execute("agent.finish.wait.request", json!({"agentId":target}))
        .await
        .unwrap();
}

#[tokio::test]
async fn a_full_waiter_list_keeps_the_waiter_blocking() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target =
        agent_id(&create_with(&execution, &fixture, json!({"initialPrompt":"hang"})).await);
    mark(&registry, &target, &|record| {
        for index in 0..labels::MAX_WAITERS {
            assert!(labels::add_waiter(
                &mut record.labels,
                &format!("other-waiter-{index}")
            ));
        }
    });

    let waited = wait_as(&execution, &target, &caller).await;

    assert_eq!(waited["status"], "timeout", "{waited}");
    assert_eq!(waited["notifies"], false);
    assert!(!registered(&registry, &target).contains(&caller));
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn notifications_turned_off_keep_the_waiter_blocking() {
    let fixture = Fixture::new();
    let (execution, registry) = crate::testing::spawn(
        fixture.root.path(),
        &fixture.cwd,
        model::creation::Creations::default(),
        Box::new(fixture.client()),
        |manager| {
            manager.with_daemon_config(Arc::new(Policy(Mutex::new(
                json!({"agentWaitNotifications":false}),
            ))))
        },
    );
    let caller = agent_id(&create(&execution, &fixture).await);
    let target =
        agent_id(&create_with(&execution, &fixture, json!({"initialPrompt":"hang"})).await);

    let waited = wait_as(&execution, &target, &caller).await;

    assert_eq!(waited["status"], "timeout", "{waited}");
    assert_eq!(waited["notifies"], false);
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_terminal_read_keeps_the_registration_of_a_turn_in_progress() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    // The caller prompts the target, then a read of it that saw it idle reports late.
    let sent = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"hang","waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(sent["notifies"], true);

    let stale = execution.release_settled_waiter(&target, &caller).await;

    assert_eq!(stale, Ok(false));
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    finish_turn(&execution, &target).await;
    assert_eq!(
        execution.release_settled_waiter(&target, &caller).await,
        Ok(true)
    );
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn admission_reasserts_a_released_registration_and_drops_one_without_a_turn() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    let state = execution.0.template.lock().unwrap().fork(None);

    // A stale read released the registration between registering and admission.
    let reasserted = state.confirm_waiter(&target, &caller, Registration::Added, Delivery::Turn);
    assert_eq!(reasserted, Ok(true));
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    // An accepted input that started no turn keeps an earlier call's registration.
    let earlier = state.confirm_waiter(&target, &caller, Registration::Earlier, Delivery::Settled);
    assert_eq!(earlier, Ok(false));
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    // ... and drops the one it added itself.
    let added = state.confirm_waiter(&target, &caller, Registration::Added, Delivery::Settled);
    assert_eq!(added, Ok(false));
    assert!(registered(&registry, &target).is_empty());
    drop(state);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_replayed_input_whose_turn_ended_does_not_notify() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    let input = json!({"agentId":target,"text":"hang","messageId":"first",
        "waiterAgentId":caller});
    let first = execution
        .execute("agent.message.send.request", input.clone())
        .await
        .unwrap();
    assert_eq!(first["notifies"], true);
    finish_turn(&execution, &target).await;

    let replayed = execution
        .execute("agent.message.send.request", input.clone())
        .await
        .unwrap();
    assert_eq!(replayed["accepted"], true);
    assert_eq!(replayed["notifies"], false, "{replayed}");
    // The first call's registration belongs to the turn it started.
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    assert_eq!(execution.release_waiter(&target, &caller).await, Ok(true));
    let unregistered = execution
        .execute("agent.message.send.request", input)
        .await
        .unwrap();

    assert_eq!(unregistered["accepted"], true);
    assert_eq!(unregistered["notifies"], false, "{unregistered}");
    assert!(registered(&registry, &target).is_empty());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_terminal_read_keeps_the_registration_while_input_waits_to_run() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    // The reads use the durable stores directly. Join the dispatcher before staging the
    // input so it cannot claim the message between reserve_input and claim_input.
    execution.shutdown().await.unwrap();
    mark(&registry, &target, &|record| {
        record.last_status = AgentRuntimeStatus::Idle;
        assert!(labels::add_waiter(&mut record.labels, &caller));
    });
    let prompt = provider_core::protocol::prompt::AgentPrompt::text("next");
    let timeline = execution.timeline();
    timeline
        .reserve_input(&target, "next-1", &prompt, "queue")
        .unwrap();
    assert_eq!(execution.awaits_turn(&target).await, Ok(true));
    assert_eq!(
        execution.release_settled_waiter(&target, &caller).await,
        Ok(false)
    );

    // The input has left the queue, but the target still appears idle until its turn starts.
    timeline.claim_input(&target, "next-1").unwrap();
    assert_eq!(execution.awaits_turn(&target).await, Ok(true));
    assert_eq!(
        execution.release_settled_waiter(&target, &caller).await,
        Ok(false)
    );
    assert_eq!(registered(&registry, &target), [caller.as_str()]);

    // Once nothing waits any more, the read releases the waiter as before.
    timeline
        .finish_input(
            &target,
            "next-1",
            crate::storage::timeline::inbox::Receipt::Rejected,
        )
        .unwrap();
    assert_eq!(execution.awaits_turn(&target).await, Ok(false));
    assert_eq!(
        execution.release_settled_waiter(&target, &caller).await,
        Ok(true)
    );
    assert!(registered(&registry, &target).is_empty());
}

#[tokio::test]
async fn a_steer_that_runs_as_its_own_turn_keeps_the_waiter_registered_until_that_turn_ends() {
    let fixture = Fixture::new();
    // The provider ends the running turn as the steer arrives and refuses the steer, which
    // then waits in the queue and runs as the next turn.
    fixture.mode("steer-completed");
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let target = agent_id(&create(&execution, &fixture).await);
    execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"hang"}),
        )
        .await
        .unwrap();
    let mut attention = execution.0.events.subscribe_committed_attention();
    let steered = execution
        .execute(
            "agent.message.send.request",
            json!({"agentId":target,"text":"follow up","activeTurnBehavior":"steer",
                "waiterAgentId":caller}),
        )
        .await
        .unwrap();
    assert_eq!(steered["accepted"], true);
    assert_eq!(steered["notifies"], true);

    let settled = execution
        .execute("agent.finish.wait.request", json!({"agentId":target}))
        .await
        .unwrap();

    assert_eq!(settled["status"], "idle");
    let starts = fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == "turn/start")
        .count();
    assert_eq!(starts, 2, "the steer ran as a turn of its own");
    // Only the steer's own turn is announced as finished: when the first turn ended, a turn
    // was still to come, so the waiter is told once, about the reply to its steer.
    let (_, ended) = attention.try_recv().expect("the end of the steer's turn");
    assert_eq!(ended["agentId"], target.as_str());
    assert_eq!(ended["reason"], "finished");
    assert!(attention.try_recv().is_err(), "one end is announced");
    assert_eq!(registered(&registry, &target), [caller.as_str()]);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn deleting_an_agent_announces_it_with_the_waiters_it_had() {
    let fixture = Fixture::new();
    let (execution, registry) = worker(&fixture);
    let caller = agent_id(&create(&execution, &fixture).await);
    let request = json!({"callerAgentId":caller,"notifyCaller":true,"initialPrompt":"hang",
        "idempotencyKey":"deleted-with-waiter"});
    let child = agent_id(&create_with(&execution, &fixture, request).await);
    let events = execution.0.template.lock().unwrap().manager.events();
    let mut deleted = events.subscribe_agent_deleted();

    execution
        .execute("agent.delete.request", json!({"agentId":"missing"}))
        .await
        .unwrap_err();
    assert!(deleted.try_recv().is_err(), "a failed delete is not told");
    execution
        .execute("agent.delete.request", json!({"agentId":child}))
        .await
        .unwrap();

    let event = deleted.try_recv().unwrap();
    assert_eq!(event.record.id, child);
    assert_eq!(labels::waiters(&event.record.labels), [caller.as_str()]);
    assert!(!event.at.is_empty());
    assert!(deleted.try_recv().is_err());
    assert!(registry.get(&child).unwrap().is_none());
}
