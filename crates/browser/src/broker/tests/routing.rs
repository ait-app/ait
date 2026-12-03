//! Behavioral counterparts of Paseo browser-tools/broker.test.ts.
use super::*;

const OTHER_TAB: &str = "22222222-2222-4222-8222-222222222222";

#[tokio::test]
async fn explicit_host_failure_preserves_code_message_and_retryability() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let run = spawn(
        &broker,
        json!({"command":"snapshot","args":{"browserId":TAB}}),
    );
    let call = request(&mut receive).await;
    let error =
        json!({"code":"browser_stale_ref","message":"Refresh the snapshot","retryable":true});
    assert!(broker.receive(
        call["requestId"].as_str().unwrap(),
        json!({"ok":false,"error":error}),
        &[lease.id()].into_iter().collect()
    ));
    let result = run.await.unwrap();
    assert_eq!(result["error"], error);
    assert_eq!(result["requestId"], call["requestId"]);
    assert!(broker.0.lock().unwrap().affinity.is_empty());
}

#[tokio::test]
async fn snapshot_for_unknown_tab_routes_to_the_only_host_and_forwards_context() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let runner = broker.clone();
    let run = tokio::spawn(async move {
        runner
            .execute(
                json!({"command":"snapshot","args":{"browserId":TAB}}),
                json!({"agentId":"agent","cwd":"/repo","workspaceId":"workspace"}),
                Duration::from_secs(5),
            )
            .await
    });
    let call = request(&mut receive).await;
    assert_eq!(call["agentId"], "agent");
    assert_eq!(call["cwd"], "/repo");
    assert_eq!(call["workspaceId"], "workspace");
    answer(
        &broker,
        &lease,
        &call,
        &json!({
            "command":"snapshot","browserId":TAB,"url":"about:blank","title":"",
            "format":"aria-yaml","snapshot":"- document","truncated":false,
            "stats":{"nodeCount":1,"refCount":0,"textLength":10}
        }),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    assert_eq!(broker.0.lock().unwrap().affinity[TAB].host, lease.id());
}

#[tokio::test]
async fn mismatched_reply_request_id_settles_only_its_matched_pending_request() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let first = spawn(&broker, json!({"command":"list_tabs"}));
    let first_call = request(&mut receive).await;
    let second = spawn(&broker, json!({"command":"list_tabs"}));
    let second_call = request(&mut receive).await;
    assert!(broker.receive(first_call["requestId"].as_str().unwrap(),
        json!({"requestId":second_call["requestId"],"ok":true,"result":{"command":"list_tabs","tabs":[]}}),
        &[lease.id()].into_iter().collect()));
    assert_eq!(
        first.await.unwrap()["error"]["code"],
        "browser_unknown_error"
    );
    assert!(!second.is_finished());
    answer(
        &broker,
        &lease,
        &second_call,
        &json!({"command":"list_tabs","tabs":[]}),
    );
    assert_eq!(second.await.unwrap()["ok"], true);
}

#[tokio::test]
async fn mismatched_reply_browser_id_does_not_steal_tab_affinity() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let run = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":TAB}}),
    );
    let call = request(&mut receive).await;
    answer(
        &broker,
        &lease,
        &call,
        &json!({"command":"reload","browserId":OTHER_TAB}),
    );
    assert_eq!(run.await.unwrap()["error"]["code"], "browser_unknown_error");
    assert!(broker.0.lock().unwrap().affinity.is_empty());
}

#[tokio::test]
async fn unknown_and_duplicate_callbacks_cannot_complete_another_call() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let call = request(&mut receive).await;
    let payload = json!({"ok":true,"result":{"command":"list_tabs","tabs":[]}});
    let owners = &[lease.id()].into_iter().collect();
    assert!(!broker.receive("unknown", payload.clone(), owners));
    assert_eq!(broker.0.lock().unwrap().pending.len(), 1);
    assert!(broker.receive(call["requestId"].as_str().unwrap(), payload.clone(), owners));
    assert!(!broker.receive(call["requestId"].as_str().unwrap(), payload, owners));
    assert_eq!(run.await.unwrap()["ok"], true);
}

#[tokio::test]
async fn callback_after_timeout_does_not_restore_tab_affinity() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let result = broker
        .execute(
            json!({"command":"new_tab"}),
            json!({}),
            Duration::from_millis(1),
        )
        .await;
    let call = request(&mut receive).await;
    assert_eq!(result["error"]["code"], "browser_timeout");
    // The window may still open the tab, so the agent must list tabs instead of retrying.
    assert_eq!(result["error"]["retryable"], false);
    assert!(
        result["error"]["message"]
            .as_str()
            .unwrap()
            .contains("browser_list_tabs")
    );
    assert!(!broker.receive(call["requestId"].as_str().unwrap(), json!({"ok":true,
        "result":{"command":"new_tab","browserId":TAB,"workspaceId":"workspace","url":"about:blank"}}),
        &[lease.id()].into_iter().collect()));
    assert!(broker.0.lock().unwrap().affinity.is_empty());
}

#[tokio::test]
async fn reconnect_reclaims_stranded_tab_only_after_successful_listing() {
    let broker = Broker::default();
    let (old, mut old_rx) = host(&broker, protocol::COMMANDS);
    let run = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":TAB}}),
    );
    let call = request(&mut old_rx).await;
    answer(
        &broker,
        &old,
        &call,
        &json!({"command":"reload","browserId":TAB}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    drop(old);
    let (new, mut new_rx) = host(&broker, protocol::COMMANDS);
    let stranded = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":TAB}}),
    )
    .await
    .unwrap();
    assert_eq!(stranded["error"]["code"], "browser_no_host");
    assert_eq!(stranded["error"]["retryable"], true);
    // Listing hosts does not reclaim the tab; only browser_list_tabs does.
    assert!(
        stranded["error"]["message"]
            .as_str()
            .unwrap()
            .contains("Call browser_list_tabs")
    );
    assert!(new_rx.try_recv().is_err());
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let call = request(&mut new_rx).await;
    answer(
        &broker,
        &new,
        &call,
        &json!({"command":"list_tabs",
        "tabs":[{"browserId":TAB,"url":"about:blank","title":""}]}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    assert!(!broker.0.lock().unwrap().stranded.contains_key(TAB));
    let run = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":TAB}}),
    );
    let call = request(&mut new_rx).await;
    answer(
        &broker,
        &new,
        &call,
        &json!({"command":"reload","browserId":TAB}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
}

#[tokio::test]
async fn unsupported_host_in_fanout_rejects_before_any_delivery() {
    let broker = Broker::default();
    let (_first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (_second, mut second_rx) = host(&broker, &["new_tab"]);
    let result = spawn(&broker, json!({"command":"list_tabs"}))
        .await
        .unwrap();
    assert_eq!(result["error"]["code"], "browser_unsupported");
    assert!(first_rx.try_recv().is_err());
    assert!(second_rx.try_recv().is_err());
    assert!(broker.0.lock().unwrap().pending.is_empty());
}

#[tokio::test]
async fn dropping_one_lease_settles_only_its_own_requests() {
    let broker = Broker::default();
    let (first, mut first_rx) = host(&broker, protocol::COMMANDS);
    let (second, mut second_rx) = host(&broker, protocol::COMMANDS);
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let _ = request(&mut first_rx).await;
    let call = request(&mut second_rx).await;
    drop(first);
    assert_eq!(broker.0.lock().unwrap().pending.len(), 1);
    answer(
        &broker,
        &second,
        &call,
        &json!({"command":"list_tabs","tabs":[]}),
    );
    let partial = run.await.unwrap();
    assert_eq!(partial["ok"], true);
    assert_eq!(
        partial["result"]["unavailableHosts"][0]["error"]["code"],
        "browser_no_host"
    );
    let followup = spawn(&broker, json!({"command":"list_tabs"}));
    let call = request(&mut second_rx).await;
    answer(
        &broker,
        &second,
        &call,
        &json!({"command":"list_tabs","tabs":[]}),
    );
    assert_eq!(followup.await.unwrap()["ok"], true);
}

#[tokio::test]
async fn agent_calls_skip_legacy_hosts_and_keep_other_workspaces_tab_routes() {
    let broker = Broker::default();
    let (outbound, mut legacy) = Outbound::new();
    let _legacy = broker
        .register(
            Register {
                host_kind: "legacy".into(),
                workspace_scoped: false,
                supported_commands: vec!["list_tabs".into()],
            },
            outbound,
        )
        .unwrap();
    assert!(broker.hosts().is_empty());
    let context = json!({"agentId":"agent","workspaceId":"first"});
    let no_host = broker
        .execute(
            json!({"command":"list_tabs"}),
            context.clone(),
            Duration::from_secs(1),
        )
        .await;
    assert_eq!(no_host["error"]["code"], "browser_no_host");
    let (owner, mut receiver) = host(&broker, protocol::COMMANDS);
    let command = json!({"command":"new_tab","args":{"url":"localhost:3000"}});
    let (created, ()) = tokio::join!(
        broker.execute(command, context, Duration::from_secs(1)),
        async {
            let req = request(&mut receiver).await;
            assert_eq!(req["command"]["args"]["url"], "http://localhost:3000");
            answer(
                &broker,
                &owner,
                &req,
                &json!({"command":"new_tab","browserId":TAB,"workspaceId":"first","url":"http://localhost:3000"}),
            );
        }
    );
    assert_eq!(
        created["result"]["browserHost"]["browserHostId"],
        owner.id()
    );
    let (_, ()) = tokio::join!(
        broker.execute(
            json!({"command":"list_tabs"}),
            json!({"agentId":"another","workspaceId":"second"}),
            Duration::from_secs(1)
        ),
        async {
            let req = request(&mut receiver).await;
            answer(
                &broker,
                &owner,
                &req,
                &json!({"command":"list_tabs","tabs":[]}),
            );
        }
    );
    assert_eq!(broker.0.lock().unwrap().affinity[TAB].host, owner.id());
    assert!(legacy.try_recv().is_err());
}

#[tokio::test]
async fn missing_host_keeps_the_connect_desktop_hint() {
    let broker = Broker::default();
    let result = spawn(
        &broker,
        json!({"command":"reload","args":{"browserId":TAB}}),
    )
    .await
    .unwrap();
    assert_eq!(result["error"]["code"], "browser_no_host");
    assert_eq!(
        result["error"]["message"],
        "Connect an updated Ait Desktop window to this Host, then list browser hosts again"
    );
}

#[tokio::test]
async fn closing_a_tab_drops_only_its_route() {
    let broker = Broker::default();
    let (lease, mut receive) = host(&broker, protocol::COMMANDS);
    let run = spawn(&broker, json!({"command":"list_tabs"}));
    let call = request(&mut receive).await;
    answer(
        &broker,
        &lease,
        &call,
        &json!({"command":"list_tabs","tabs":[
            {"browserId":TAB,"url":"about:blank","title":""},
            {"browserId":OTHER_TAB,"url":"about:blank","title":""}
        ]}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    let run = spawn(
        &broker,
        json!({"command":"close_tab","args":{"browserId":TAB}}),
    );
    let call = request(&mut receive).await;
    answer(
        &broker,
        &lease,
        &call,
        &json!({"command":"close_tab","browserId":TAB}),
    );
    assert_eq!(run.await.unwrap()["ok"], true);
    let state = broker.0.lock().unwrap();
    assert!(!state.affinity.contains_key(TAB));
    assert_eq!(state.affinity[OTHER_TAB].host, lease.id());
}
