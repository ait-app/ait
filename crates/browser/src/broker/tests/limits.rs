//! Bounded variants of Paseo broker admission, fanout and cancellation scenarios.
use super::*;

#[test]
fn host_capacity_is_reusable_after_a_registration_is_released() {
    let broker = Broker::default();
    let mut registrations: Vec<_> = (0..128).map(|_| host(&broker, &["list_tabs"])).collect();
    let (outbound, _receive) = Outbound::new();
    assert_eq!(
        broker
            .register(
                Register {
                    host_kind: "desktop".into(),
                    workspace_scoped: true,
                    supported_commands: vec!["list_tabs".into()]
                },
                outbound
            )
            .unwrap_err(),
        ErrorCode::ResourceExhausted
    );
    registrations.pop();
    let (_lease, _receive) = host(&broker, &["list_tabs"]);
    assert_eq!(broker.0.lock().unwrap().hosts.len(), 128);
}

#[tokio::test]
async fn pending_capacity_rejects_without_delivery_and_is_reusable_after_cancel() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, &["list_tabs"]);
    let mut tasks = Vec::new();
    for _ in 0..128 {
        let runner = broker.clone();
        tasks.push(tokio::spawn(async move {
            runner
                .execute(
                    json!({"command":"list_tabs"}),
                    json!({}),
                    Duration::from_secs(30),
                )
                .await
        }));
        let _ = request(&mut receive).await;
    }
    assert_eq!(broker.0.lock().unwrap().pending.len(), 128);
    let rejected = spawn(&broker, json!({"command":"list_tabs"}))
        .await
        .unwrap();
    assert_eq!(rejected["error"]["code"], "browser_unknown_error");
    assert_eq!(rejected["error"]["retryable"], true);
    assert!(receive.try_recv().is_err());
    let canceled = tasks.pop().unwrap();
    canceled.abort();
    assert!(canceled.await.unwrap_err().is_cancelled());
    let replacement = spawn(&broker, json!({"command":"list_tabs"}));
    let call = request(&mut receive).await;
    answer(
        &broker,
        &lease,
        &call,
        &json!({"command":"list_tabs","tabs":[]}),
    );
    assert_eq!(replacement.await.unwrap()["ok"], true);
    drop(lease);
    for task in tasks {
        assert_eq!(task.await.unwrap()["error"]["code"], "browser_no_host");
    }
    assert!(broker.0.lock().unwrap().pending.is_empty());
}

#[tokio::test]
async fn list_fanout_refuses_aggregate_over_tab_limit_without_learning_affinity() {
    let broker = Broker::default();
    let (first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (second, mut second_rx) = host(&broker, protocol::COMMANDS);
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let first_call = request(&mut first_rx).await;
    let second_call = request(&mut second_rx).await;
    let tabs: Vec<_> = (0..4096)
        .map(|index| {
            json!({
                "browserId":format!("1700000000000-{index:x}"), "title":"", "url":"about:blank"
            })
        })
        .collect();
    answer(
        &broker,
        &first,
        &first_call,
        &json!({"command":"list_tabs","tabs":tabs}),
    );
    answer(
        &broker,
        &second,
        &second_call,
        &json!({"command":"list_tabs",
        "tabs":[{"browserId":TAB,"title":"","url":"about:blank"}]}),
    );
    let result = run.await.unwrap();
    assert_eq!(result["error"]["code"], "browser_unknown_error");
    assert!(broker.0.lock().unwrap().affinity.is_empty());
    assert!(broker.0.lock().unwrap().pending.is_empty());
}

#[tokio::test]
async fn listing_prunes_vanished_tabs_so_full_affinity_can_learn_new_ones() {
    let broker = Broker::default();
    let (first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (second, mut second_rx) = host(&broker, protocol::COMMANDS);
    {
        let mut state = broker.0.lock().unwrap();
        for index in 0..4095 {
            state.affinity.insert(
                format!("1700000000000-{index:x}"),
                TabOwner {
                    host: first.id().to_owned(),
                    workspace: None,
                    learned: index,
                },
            );
        }
        state.affinity.insert(
            "1800000000000-1".into(),
            TabOwner {
                host: second.id().to_owned(),
                workspace: None,
                learned: 4095,
            },
        );
        state.learned = 4095;
    }
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let first_call = request(&mut first_rx).await;
    let second_call = request(&mut second_rx).await;
    answer(
        &broker,
        &first,
        &first_call,
        &json!({"command":"list_tabs",
        "tabs":[{"browserId":TAB,"title":"","url":"about:blank"}]}),
    );
    answer(
        &broker,
        &second,
        &second_call,
        &json!({"command":"list_tabs",
        "tabs":[{"browserId":"1800000000000-1","title":"","url":"about:blank"}]}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    let state = broker.0.lock().unwrap();
    assert_eq!(state.affinity.len(), 2);
    assert_eq!(
        state.affinity.get(TAB).map(|owner| owner.host.as_str()),
        Some(first.id())
    );
    assert_eq!(
        state
            .affinity
            .get("1800000000000-1")
            .map(|owner| owner.host.as_str()),
        Some(second.id())
    );
}

#[tokio::test]
async fn cancelling_fanout_clears_every_child_and_ignores_late_callbacks() {
    let broker = Broker::default();
    let (first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (second, mut second_rx) = host(&broker, protocol::COMMANDS);
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let first_call = request(&mut first_rx).await;
    let second_call = request(&mut second_rx).await;
    assert_eq!(broker.0.lock().unwrap().pending.len(), 2);
    run.abort();
    assert!(run.await.unwrap_err().is_cancelled());
    assert!(broker.0.lock().unwrap().pending.is_empty());
    for (lease, call) in [(&first, first_call), (&second, second_call)] {
        assert!(!broker.receive(
            call["requestId"].as_str().unwrap(),
            json!({"ok":true,"result":{"command":"list_tabs","tabs":[]}}),
            &[lease.id()].into_iter().collect()
        ));
    }
}

#[tokio::test]
async fn invalid_context_or_timeout_is_rejected_without_contacting_a_host() {
    let broker = Broker::default();
    let (_lease, mut receive) = host(&broker, protocol::COMMANDS);
    for context in [
        json!(null),
        json!([]),
        json!({"agentId":""}),
        json!({"cwd":7}),
        json!({"subscriptionId":"other"}),
        json!({"workspaceId":false}),
    ] {
        let result = broker
            .execute(
                json!({"command":"list_tabs"}),
                context,
                Duration::from_secs(1),
            )
            .await;
        assert_eq!(result["error"]["code"], "browser_unknown_error");
        assert_eq!(result["error"]["retryable"], false);
    }
    for timeout in [Duration::ZERO, Duration::from_millis(120_001)] {
        assert_eq!(
            broker
                .execute(json!({"command":"list_tabs"}), json!({}), timeout)
                .await["ok"],
            false
        );
    }
    assert!(receive.try_recv().is_err());
    assert!(broker.0.lock().unwrap().pending.is_empty());
}

#[tokio::test]
async fn disappearing_selected_host_never_receives_a_stale_request() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, &["list_tabs"]);
    let command = protocol::command(json!({"command":"list_tabs"})).unwrap();
    let selected = broker.select(&command, None, false).unwrap();
    drop(lease);
    let result = broker
        .send(
            &selected[0],
            "request",
            &command,
            &json!({}),
            Duration::from_secs(1),
            true,
        )
        .await;
    assert_eq!(result["error"]["code"], "browser_no_host");
    assert!(receive.try_recv().is_err());
    assert!(broker.0.lock().unwrap().pending.is_empty());
}

#[tokio::test]
async fn full_affinity_evicts_the_oldest_stale_route_to_learn_a_new_tab() {
    let broker = Broker::default();
    let (first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (second, mut second_rx) = host(&broker, protocol::COMMANDS);
    {
        // Routes of tabs a user closed in another workspace; no listing here prunes them.
        let mut state = broker.0.lock().unwrap();
        for index in 0..MAX_ROUTES as u64 {
            state.affinity.insert(
                format!("1700000000000-{index:x}"),
                TabOwner {
                    host: first.id().to_owned(),
                    workspace: Some("elsewhere".into()),
                    learned: index,
                },
            );
        }
        state.learned = MAX_ROUTES as u64;
    }
    // Confirming the oldest route makes it the newest, so the next oldest is evicted instead.
    let run = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":"1700000000000-0"}}),
    );
    let call = request(&mut first_rx).await;
    answer(
        &broker,
        &first,
        &call,
        &json!({"command":"reload","browserId":"1700000000000-0"}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    let run = spawn(
        &broker,
        json!({"command":"new_tab","args":{"browserHostId":second.id()}}),
    );
    let call = request(&mut second_rx).await;
    answer(
        &broker,
        &second,
        &call,
        &json!({"command":"new_tab","browserId":TAB,"workspaceId":"w","url":"about:blank"}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    {
        let state = broker.0.lock().unwrap();
        assert_eq!(state.affinity.len(), MAX_ROUTES);
        assert_eq!(state.affinity[TAB].host, second.id());
        assert!(state.affinity.contains_key("1700000000000-0"));
        assert!(!state.affinity.contains_key("1700000000000-1"));
    }
    // The new tab routes to its own window although two windows are connected.
    let run = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":TAB}}),
    );
    let call = request(&mut second_rx).await;
    answer(
        &broker,
        &second,
        &call,
        &json!({"command":"reload","browserId":TAB}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    assert!(first_rx.try_recv().is_err());
}

#[tokio::test]
async fn full_affinity_listing_keeps_its_own_tabs_while_evicting_others() {
    let broker = Broker::default();
    let (first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (second, mut second_rx) = host(&broker, protocol::COMMANDS);
    {
        let mut state = broker.0.lock().unwrap();
        for index in 1..MAX_ROUTES as u64 {
            state.affinity.insert(
                format!("1700000000000-{index:x}"),
                TabOwner {
                    host: second.id().to_owned(),
                    workspace: None,
                    learned: index,
                },
            );
        }
        // The first window's only known tab is the oldest route.
        state.affinity.insert(
            TAB.into(),
            TabOwner {
                host: first.id().to_owned(),
                workspace: None,
                learned: 0,
            },
        );
        state.learned = MAX_ROUTES as u64;
    }
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let first_call = request(&mut first_rx).await;
    let second_call = request(&mut second_rx).await;
    answer(
        &broker,
        &first,
        &first_call,
        &json!({"command":"list_tabs","tabs":[
            {"browserId":TAB,"url":"about:blank","title":""},
            {"browserId":"1800000000000-1","url":"about:blank","title":""}
        ]}),
    );
    assert!(broker.receive(
        second_call["requestId"].as_str().unwrap(),
        json!({"ok":false,"error":{"code":"browser_denied","message":"No"}}),
        &[second.id()].into_iter().collect()
    ));
    assert_eq!(run.await.unwrap()["ok"], true);
    let state = broker.0.lock().unwrap();
    assert_eq!(state.affinity.len(), MAX_ROUTES);
    assert_eq!(state.affinity[TAB].host, first.id());
    assert_eq!(state.affinity["1800000000000-1"].host, first.id());
    assert!(!state.affinity.contains_key("1700000000000-1"));
}
