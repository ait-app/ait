use super::*;
use serde_json::json;

type Captured = Arc<Mutex<Vec<(SessionEventKind, Value)>>>;

#[derive(Debug)]
struct Publisher {
    received: Mutex<Vec<(String, Value)>>,
    owns_notification: bool,
}

impl crate::hub::EventPublisher for Publisher {
    fn publish(&self, method: &str, payload: &Value) -> bool {
        self.received
            .lock()
            .unwrap()
            .push((method.to_owned(), payload.clone()));
        self.owns_notification
    }
}

#[test]
fn center_observes_before_focus_filter_and_claims_only_native_push() {
    let events = SessionEvents::default();
    let publisher = Arc::new(Publisher {
        received: Mutex::new(Vec::new()),
        owns_notification: true,
    });
    events.set_publisher(publisher.clone());
    let mut push = events.subscribe_attention();
    let connection = events.connect();
    let (subscription, local) = capture(&connection, true);
    subscription.activate().unwrap();
    let now = Utc::now().timestamp_millis();
    heartbeat(&connection, Some("agent"), true, now);
    let payload = json!({"agentId":"agent","reason":"finished","timestamp":"now"});
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(publisher.received.lock().unwrap()[0].1, payload);
    assert_eq!(local.lock().unwrap()[0].1["shouldNotify"], false);
    assert!(
        publisher.received.lock().unwrap()[0]
            .1
            .get("subscriptionId")
            .is_none()
    );
    drop(connection);
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(publisher.received.lock().unwrap().len(), 2);
    assert!(
        push.try_recv().is_err(),
        "center-owned native push never also uses legacy delivery"
    );
    events.set_publisher(Arc::new(Publisher {
        received: Mutex::new(Vec::new()),
        owns_notification: false,
    }));
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(push.try_recv().unwrap().1, payload);
}

#[test]
fn push_attention_survives_disconnect_but_respects_focus_and_foreground_tokens() {
    let events = SessionEvents::default();
    let mut push = events.subscribe_attention();
    let connection = events.connect();
    connection.set_push_token(Some("test-device".to_owned()));
    let now = Utc::now().timestamp_millis();
    heartbeat(&connection, Some("agent"), true, now);
    let payload = json!({"agentId":"agent","reason":"finished"});
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert!(push.try_recv().is_err());
    assert!(events.foreground_push_tokens().contains("test-device"));
    heartbeat(&connection, Some("agent"), false, now);
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(
        push.try_recv().unwrap(),
        (SessionEventKind::AgentAttention, payload.clone())
    );
    assert!(events.foreground_push_tokens().is_empty());
    assert!(connection.owns_push_token("test-device"));
    events.clear_push_token("test-device");
    assert!(!connection.owns_push_token("test-device"));
    drop(connection);
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(push.try_recv().unwrap().1, payload);
    events.publish_at(SessionEventKind::ServerInfo, &json!({}), now);
    assert!(push.try_recv().is_err());
}

#[test]
fn committed_attention_reaches_host_consumers_despite_focus_and_center_delivery() {
    let events = SessionEvents::default();
    events.set_publisher(Arc::new(Publisher {
        received: Mutex::new(Vec::new()),
        owns_notification: true,
    }));
    let mut push = events.subscribe_attention();
    let mut committed = events.subscribe_committed_attention();
    let connection = events.connect();
    let now = Utc::now().timestamp_millis();
    heartbeat(&connection, Some("agent"), true, now);
    let agent = json!({"agentId":"agent","reason":"finished","timestamp":"t1"});
    let terminal = json!({"terminalId":"terminal","workspaceId":"wks"});

    events.publish_at(SessionEventKind::AgentAttention, &agent, now);
    events.publish_at(SessionEventKind::TerminalAttention, &terminal, now);
    events.publish_at(SessionEventKind::ServerInfo, &json!({}), now);

    assert!(push.try_recv().is_err(), "focus and center suppress push");
    assert_eq!(
        committed.try_recv().unwrap(),
        (SessionEventKind::AgentAttention, agent)
    );
    assert_eq!(
        committed.try_recv().unwrap(),
        (SessionEventKind::TerminalAttention, terminal)
    );
    assert!(committed.try_recv().is_err(), "only attention is tapped");
}

#[test]
fn muted_attention_reaches_every_observer_without_notifying_or_pushing() {
    let events = SessionEvents::default();
    let mut push = events.subscribe_attention();
    let mut committed = events.subscribe_committed_attention();
    let connection = events.connect();
    let (subscription, local) = capture(&connection, true);
    subscription.activate().unwrap();
    let now = Utc::now().timestamp_millis();
    heartbeat(&connection, None, true, now);
    let mut payload = json!({"agentId":"agent","reason":"finished","timestamp":"t1"});

    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(local.lock().unwrap()[0].1["shouldNotify"], true);
    assert_eq!(push.try_recv().unwrap().1, payload);

    payload["muted"] = json!(true);
    events.publish_at(SessionEventKind::AgentAttention, &payload, now);
    assert_eq!(local.lock().unwrap()[1].1["shouldNotify"], false);
    assert_eq!(local.lock().unwrap()[1].1["muted"], true);
    assert!(push.try_recv().is_err(), "a muted attention raises no push");
    assert_eq!(committed.try_recv().unwrap().1["timestamp"], "t1");
    assert_eq!(
        committed.try_recv().unwrap().1,
        payload,
        "Host consumers still receive a muted attention"
    );
}

fn capture(connection: &SessionConnection, notifications: bool) -> (SessionSubscription, Captured) {
    let events = Arc::new(Mutex::new(Vec::new()));
    let captured = events.clone();
    let subscription = connection
        .subscribe(
            EventsRequest {
                events: vec![
                    "agent_attention_required".to_owned(),
                    "terminal_attention_required".to_owned(),
                    "status.server_info".to_owned(),
                ],
                notifications,
            },
            Arc::new(move |kind, payload| {
                captured.lock().unwrap().push((kind, payload));
                Ok(())
            }),
        )
        .unwrap();
    (subscription, events)
}

#[test]
fn fresh_foreground_heartbeat_keeps_idle_viewed_agents_suppressed() {
    let events = SessionEvents::default();
    let mut push = events.subscribe_attention();
    let connection = events.connect();
    connection.set_push_token(Some("device".to_owned()));
    let (subscription, received) = capture(&connection, true);
    subscription.activate().unwrap();
    let now = Utc::now().timestamp_millis();
    heartbeat(&connection, Some("agent"), true, now - PRESENCE_MS * 2);
    events.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"agent"}),
        now,
    );
    assert!(push.try_recv().is_err());
    assert!(events.foreground_push_tokens().contains("device"));
    heartbeat(&connection, None, true, now - PRESENCE_MS * 2);
    events.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"agent"}),
        now,
    );
    assert_eq!(received.lock().unwrap()[1].1["shouldNotify"], true);
}

#[test]
fn terminal_attention_uses_terminal_focus_and_elects_only_one_notification() {
    let service = SessionEvents::default();
    let connection = service.connect();
    let now = Utc::now().timestamp_millis();
    let (subscription, events) = capture(&connection, true);
    let (duplicate, duplicates) = capture(&connection, true);
    subscription.activate().unwrap();
    duplicate.activate().unwrap();
    heartbeat(&connection, Some("terminal"), true, now);
    service.publish_at(
        SessionEventKind::TerminalAttention,
        &json!({"terminalId":"terminal"}),
        now,
    );
    assert_eq!(events.lock().unwrap()[0].1["shouldNotify"], true);
    assert_eq!(duplicates.lock().unwrap()[0].1["shouldNotify"], false);
    connection.heartbeat(serde_json::from_value(json!({"deviceType":"web", "focusedAgentId":null,
        "focusedTerminalId":"terminal", "appVisible":true, "lastActivityAt":DateTime::from_timestamp_millis(now).unwrap().to_rfc3339()})).unwrap()).unwrap();
    service.publish_at(
        SessionEventKind::TerminalAttention,
        &json!({"terminalId":"terminal"}),
        now,
    );
    assert_eq!(events.lock().unwrap()[1].1["shouldNotify"], false);
    assert_eq!(
        SessionEventKind::TerminalAttention.method(),
        "terminal_attention_required"
    );
    service.publish_at(
        SessionEventKind::TerminalAttention,
        &json!({"terminalId":"other"}),
        now,
    );
    assert_eq!(events.lock().unwrap()[2].1["shouldNotify"], true);
}

fn heartbeat(connection: &SessionConnection, focused: Option<&str>, visible: bool, timestamp: i64) {
    connection
        .heartbeat(
            serde_json::from_value(json!({
                "deviceType":"web", "focusedAgentId":focused,"focusedTerminalId":null,"appVisible":visible,
                "lastActivityAt": DateTime::from_timestamp_millis(timestamp).unwrap().to_rfc3339(),
            }))
            .unwrap(),
        )
        .unwrap();
}

#[test]
fn paused_observers_deliver_after_activation_filter_topics_and_release() {
    let service = SessionEvents::default();
    let connection = service.connect();
    assert!(!connection.id().is_empty());
    let (subscription, events) = capture(&connection, false);
    let id = subscription.id().to_owned();
    service.publish(SessionEventKind::DaemonConfig, &json!({"config":{}}));
    service.publish(SessionEventKind::ServerInfo, &json!({"order":1}));
    service.publish(SessionEventKind::ServerInfo, &json!({"order":2}));
    assert!(events.lock().unwrap().is_empty());
    service.publish(SessionEventKind::ServerInfo, &Value::Null);
    subscription.activate().unwrap();
    subscription.activate().unwrap();
    assert_eq!(
        events.lock().unwrap()[0].1,
        json!({"order":1,"subscriptionId":id})
    );
    assert_eq!(events.lock().unwrap()[1].1["order"], 2);
    service.publish(SessionEventKind::ServerInfo, &json!({"order":3}));
    assert_eq!(events.lock().unwrap().len(), 3);
    drop(subscription);
    service.publish(SessionEventKind::ServerInfo, &json!({"order":4}));
    assert_eq!(events.lock().unwrap().len(), 3);
    assert_eq!(
        SessionEventKind::AgentAttention.method(),
        "agent_attention_required"
    );
    assert_eq!(
        SessionEventKind::DaemonConfig.method(),
        "status.daemon_config_changed"
    );
    assert_eq!(SessionEventKind::ServerInfo.method(), "status.server_info");
}

#[test]
fn workspace_and_activity_topics_deliver_their_own_payloads() {
    assert_eq!(
        SessionEventKind::WorkspaceSetupProgress.method(),
        "workspace.setup.progress"
    );
    assert_eq!(SessionEventKind::ActivityLog.method(), "activity.log");
    let service = SessionEvents::default();
    let connection = service.connect();
    let received = Arc::new(Mutex::new(Vec::new()));
    let capture = received.clone();
    let subscription = connection
        .subscribe(
            EventsRequest {
                events: [
                    "project.update",
                    "script_status_update",
                    "workspace.setup.progress",
                    "activity.log",
                ]
                .into_iter()
                .map(str::to_owned)
                .collect(),
                notifications: false,
            },
            Arc::new(move |kind, payload| {
                capture.lock().expect("events").push((kind, payload));
                Ok(())
            }),
        )
        .expect("subscribe");
    subscription.activate().expect("activate");
    for kind in [
        SessionEventKind::ProjectUpdate,
        SessionEventKind::ScriptStatus,
        SessionEventKind::WorkspaceSetupProgress,
        SessionEventKind::ActivityLog,
    ] {
        service.publish(kind, &json!({"marker": kind.method()}));
    }
    let received = received.lock().expect("events");
    assert_eq!(received.len(), 4);
    for (kind, payload) in received.iter() {
        assert_eq!(payload["marker"], kind.method());
        assert_eq!(payload["subscriptionId"], subscription.id());
    }
}

#[test]
fn notifications_select_one_present_client_and_one_subscription_without_hiding_state() {
    let service = SessionEvents::default();
    let first = service.connect();
    let second = service.connect();
    let now = Utc::now().timestamp_millis();
    heartbeat(&first, None, true, now - 100);
    heartbeat(&second, None, false, now);
    let (one, first_events) = capture(&first, true);
    let (two, second_events) = capture(&second, true);
    let (duplicate, duplicate_events) = capture(&second, true);
    for subscription in [&one, &two, &duplicate] {
        subscription.activate().unwrap();
    }
    service.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"a"}),
        now,
    );
    assert_eq!(first_events.lock().unwrap()[0].1["shouldNotify"], false);
    assert_eq!(second_events.lock().unwrap()[0].1["shouldNotify"], true);
    assert_eq!(duplicate_events.lock().unwrap()[0].1["shouldNotify"], false);
    heartbeat(&first, Some("a"), true, now);
    service.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"a"}),
        now,
    );
    assert_eq!(second_events.lock().unwrap()[1].1["shouldNotify"], false);
    drop(first);
    service.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"a"}),
        now,
    );
    assert_eq!(second_events.lock().unwrap()[2].1["shouldNotify"], true);
    assert_eq!(first_events.lock().unwrap().len(), 2);
    let last_heartbeat = second.presence.lock().unwrap().heartbeat_ms.unwrap();
    service.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"a"}),
        last_heartbeat + PRESENCE_MS + 1,
    );
    assert_eq!(second_events.lock().unwrap()[3].1["shouldNotify"], false);
}

#[test]
fn absent_heartbeat_and_disabled_notifications_never_notify_and_future_activity_is_clamped() {
    let service = SessionEvents::default();
    let connection = service.connect();
    let (subscription, events) = capture(&connection, true);
    subscription.activate().unwrap();
    service.publish(SessionEventKind::AgentAttention, &json!({"agentId":"a"}));
    assert_eq!(events.lock().unwrap()[0].1["shouldNotify"], false);
    let now = Utc::now().timestamp_millis();
    heartbeat(&connection, None, true, now + 86_400_000);
    assert!(
        connection.presence.lock().unwrap().activity_ms.unwrap() <= Utc::now().timestamp_millis()
    );
    let last_heartbeat = connection.presence.lock().unwrap().heartbeat_ms.unwrap();
    service.publish_at(
        SessionEventKind::AgentAttention,
        &json!({"agentId":"a"}),
        last_heartbeat + PRESENCE_MS + 1,
    );
    assert_eq!(events.lock().unwrap()[1].1["shouldNotify"], false);
    drop(subscription);
    let (subscription, events) = capture(&connection, false);
    subscription.activate().unwrap();
    service.publish(SessionEventKind::AgentAttention, &json!({"agentId":"a"}));
    assert_eq!(events.lock().unwrap()[0].1["shouldNotify"], false);
}

#[test]
fn heartbeat_requires_explicit_terminal_focus_even_when_unfocused() {
    let mut message = json!({
        "deviceType":"web", "focusedAgentId":null, "appVisible":true,
        "lastActivityAt":"2026-12-27T00:00:00Z"
    });
    assert!(serde_json::from_value::<Heartbeat>(message.clone()).is_err());
    message["focusedTerminalId"] = Value::Null;
    assert!(
        serde_json::from_value::<Heartbeat>(message)
            .unwrap()
            .focused_terminal_id
            .is_none()
    );
}

#[test]
fn invalid_heartbeats_and_unsupported_topics_do_not_mutate_presence_or_register() {
    let service = SessionEvents::default();
    let connection = service.connect();
    for patch in [
        json!({"lastActivityAt":"invalid"}),
        json!({"appVisibilityChangedAt":"invalid"}),
        json!({"focusedAgentId":"x".repeat(129)}),
        json!({"focusedTerminalId":"bad\n"}),
    ] {
        let mut value = json!({"deviceType":"mobile","focusedAgentId":null,"focusedTerminalId":null,"appVisible":true,"lastActivityAt":"2026-09-24T00:00:00Z"});
        value
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        let request = serde_json::from_value(value).unwrap();
        assert_eq!(connection.heartbeat(request), Err(SessionError::Invalid));
        assert!(connection.presence.lock().unwrap().activity_ms.is_none());
    }
    let sink: EventSink = Arc::new(|_, _| Ok(()));
    assert!(matches!(
        connection.subscribe(
            EventsRequest {
                events: vec!["hub.execution.agent.update".to_owned()],
                notifications: false
            },
            sink.clone()
        ),
        Err(SessionError::Unsupported)
    ));
    assert!(matches!(
        connection.subscribe(
            EventsRequest {
                events: vec!["status.server_info".to_owned(); 33],
                notifications: false
            },
            sink.clone()
        ),
        Err(SessionError::Invalid)
    ));
    let empty = connection
        .subscribe(
            EventsRequest {
                events: Vec::new(),
                notifications: false,
            },
            sink,
        )
        .unwrap();
    empty.activate().unwrap();
    assert_eq!(service.0.lock().unwrap().listeners.len(), 1);
}

#[test]
fn pending_count_and_byte_budgets_close_observers_and_sink_failure_does_not_fail_producer() {
    for oversized in [false, true] {
        let service = SessionEvents::default();
        let connection = service.connect();
        let (subscription, events) = capture(&connection, false);
        if oversized {
            service.publish(
                SessionEventKind::ServerInfo,
                &json!({"data":"x".repeat(MAX_PENDING_BYTES)}),
            );
        } else {
            for _ in 0..=MAX_PENDING_EVENTS {
                service.publish(SessionEventKind::ServerInfo, &json!({}));
            }
        }
        assert_eq!(subscription.activate(), Err(SessionError::Closed));
        assert!(events.lock().unwrap().is_empty());
        service.publish(SessionEventKind::ServerInfo, &json!({}));
    }
    let service = SessionEvents::default();
    let connection = service.connect();
    for paused in [true, false] {
        let subscription = connection
            .subscribe(
                EventsRequest {
                    events: vec!["status.server_info".to_owned()],
                    notifications: false,
                },
                Arc::new(|_, _| Err(SessionError::Closed)),
            )
            .unwrap();
        if !paused {
            subscription.activate().unwrap();
        }
        service.publish(SessionEventKind::ServerInfo, &json!({}));
        assert_eq!(subscription.activate(), Err(SessionError::Closed));
    }
}

#[test]
fn setup_detail_is_workspace_and_connection_scoped_and_released_on_drop() {
    let events = SessionEvents::default();
    let first = events.connect();
    let other = events.connect();
    let captured = Arc::new(Mutex::new(Vec::new()));
    let output = captured.clone();
    let subscription = first
        .subscribe_workspace_setup(
            "one".to_owned(),
            Arc::new(move |_, payload| {
                output.lock().unwrap().push(payload);
                Ok(())
            }),
        )
        .unwrap();
    events.publish(
        SessionEventKind::WorkspaceSetupProgress,
        &json!({"workspaceId":"two","revision":1}),
    );
    events.publish(
        SessionEventKind::WorkspaceSetupProgress,
        &json!({"workspaceId":"one","revision":2}),
    );
    assert!(captured.lock().unwrap().is_empty());
    subscription.activate().unwrap();
    assert_eq!(captured.lock().unwrap().len(), 1);
    assert_eq!(
        captured.lock().unwrap()[0]["subscriptionId"],
        subscription.id()
    );
    assert_eq!(other.events.0.lock().unwrap().listeners.len(), 1);
    drop(subscription);
    events.publish(
        SessionEventKind::WorkspaceSetupProgress,
        &json!({"workspaceId":"one","revision":3}),
    );
    assert_eq!(captured.lock().unwrap().len(), 1);
    assert!(
        first
            .subscribe_workspace_setup(String::new(), Arc::new(|_, _| Ok(())))
            .is_err()
    );
}

#[test]
fn a_deleted_agent_is_announced_with_its_last_record_once_someone_listens() {
    let events = SessionEvents::default();
    let record: Arc<PersistedAgentRuntimeRecord> = Arc::new(
        serde_json::from_value(json!({"id":"agent","provider":"codex","cwd":"/tmp",
            "createdAt":"then","updatedAt":"then","lastStatus":"idle",
            "labels":{"ait.agent.waiters":"[\"waiter\"]"}}))
        .unwrap(),
    );
    events.publish_agent_deleted(record.clone(), "ignored");
    let mut deleted = events.subscribe_agent_deleted();

    events.publish_agent_deleted(record.clone(), "now");

    assert_eq!(
        deleted.try_recv().unwrap(),
        AgentDeleted {
            record,
            at: "now".to_owned()
        }
    );
    assert!(deleted.try_recv().is_err());
}
