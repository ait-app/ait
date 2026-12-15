use super::*;

async fn persisted(fixture: &Fixture) -> String {
    let (original, _) = worker(fixture);
    let agent = create(&original, fixture).await;
    let id = agent["agentId"].as_str().unwrap().to_owned();
    original
        .execute(
            "agent.message.send.request",
            json!({"agentId":id,"text":"stored"}),
        )
        .await
        .unwrap();
    original
        .execute("agent.finish.wait.request", json!({"agentId":id}))
        .await
        .unwrap();
    original.shutdown().await.unwrap();
    id
}

async fn cached(execution: &AgentExecution, id: &str, options: Value) -> Value {
    let mut params = json!({"agentId":id,"direction":"tail","limit":1,"allowCached":true});
    for (key, value) in options.as_object().unwrap() {
        params[key] = value.clone();
    }
    tokio::time::timeout(
        Duration::from_secs(5),
        execution.execute("agent.timeline.get.request", params),
    )
    .await
    .unwrap()
    .unwrap()
}

#[tokio::test]
async fn stored_tail_returns_before_native_history_and_older_pages_remain_available() {
    let fixture = Fixture::new();
    let id = persisted(&fixture).await;
    let gate = Gate::new(Operation::History);
    let execution = gated(&fixture, &gate);

    let tail = cached(&execution, &id, json!({})).await;
    assert_eq!(tail["historyNeedsRefresh"], true);
    assert_eq!(tail["entries"].as_array().unwrap().len(), 1);
    assert_eq!(tail["entries"][0]["item"]["text"], "Echo: stored");
    assert_eq!(tail["hasOlder"], true);
    assert_eq!(gate.calls.load(Ordering::SeqCst), 0);

    let hydration = {
        let execution = execution.clone();
        let id = id.clone();
        tokio::spawn(async move {
            execution
                .execute(
                    "agent.timeline.get.request",
                    json!({"agentId":id,"limit":1}),
                )
                .await
        })
    };
    entered(&gate).await;
    let older = cached(
        &execution,
        &id,
        json!({"direction":"before","cursor":tail["startCursor"]}),
    )
    .await;
    assert_eq!(older["entries"][0]["item"]["text"], "stored");
    assert_eq!(older["historyNeedsRefresh"], true);
    assert!(!hydration.is_finished());
    gate.release.add_permits(1);
    hydration.await.unwrap().unwrap();
    let fresh = cached(&execution, &id, json!({})).await;
    assert_eq!(fresh["historyNeedsRefresh"], false);
    assert_eq!(fresh["epoch"], tail["epoch"]);
    assert_eq!(gate.calls.load(Ordering::SeqCst), 1);
    assert!(
        !fixture
            .requests()
            .iter()
            .any(|request| request["method"] == "thread/resume")
    );
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn empty_history_still_waits_for_native_import_instead_of_reporting_a_cached_empty_tail() {
    let fixture = Fixture::new();
    let (original, _) = worker(&fixture);
    let agent = create(&original, &fixture).await;
    original.shutdown().await.unwrap();
    let gate = Gate::new(Operation::History);
    let execution = gated(&fixture, &gate);
    let first = {
        let execution = execution.clone();
        tokio::spawn(async move {
            execution
                .execute(
                    "agent.timeline.get.request",
                    json!({"agentId":agent["agentId"],"allowCached":true,"limit":40}),
                )
                .await
        })
    };
    entered(&gate).await;
    assert!(!first.is_finished());
    gate.release.add_permits(1);
    let response = first.await.unwrap().unwrap();
    assert_eq!(response["historyNeedsRefresh"], false);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn queued_input_uses_the_saved_timeline_without_reading_a_single_native_page() {
    let fixture = Fixture::new();
    let id = persisted(&fixture).await;
    fixture.mode("long-timeline");
    let (execution, registry) = worker(&fixture);
    let before = cached(&execution, &id, json!({"limit":10})).await;

    for text in ["continue", "next"] {
        let prompt = json!({"agentId":id,"text":text,"messageId":text});
        let sent = execution
            .execute("agent.message.send.request", prompt.clone())
            .await
            .unwrap();
        let error = registry.get(&id).unwrap().unwrap().last_error;
        assert_eq!(sent["accepted"], true, "{error:?}");
        let finished = execution
            .execute(
                "agent.finish.wait.request",
                json!({"agentId":id,"timeoutMs":5000}),
            )
            .await
            .unwrap();
        assert_eq!(finished["lastMessage"], format!("Echo: {text}"));
        let duplicate = execution
            .execute("agent.message.send.request", prompt)
            .await
            .unwrap();
        assert_eq!(duplicate["accepted"], true);
    }

    let after = cached(&execution, &id, json!({"limit":10})).await;
    assert_eq!(after["historyNeedsRefresh"], true);
    assert_eq!(after["epoch"], before["epoch"]);
    let entries = after["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 6);
    assert_eq!(&entries[..2], before["entries"].as_array().unwrap());
    assert_eq!(entries[5]["item"]["text"], "Echo: next");
    assert_eq!(registry.get(&id).unwrap().unwrap().last_error, None);
    let outline = execution
        .execute("agent.timeline.list_prompts.request", json!({"agentId":id}))
        .await
        .unwrap();
    assert_eq!(outline["prompts"][0]["preview"], "stored");
    assert_eq!(outline["prompts"][2]["preview"], "next");
    let requests = fixture.requests();
    let count = |method: &str| requests.iter().filter(|r| r["method"] == method).count();
    assert_eq!(count("thread/timeline/list"), 0);
    assert_eq!(count("thread/resume"), 1);
    assert_eq!(count("turn/start"), 3);

    // A strict read can still reconcile a later complete history and clear the refresh flag.
    fixture.mode("normal");
    execution
        .execute("agent.timeline.get.request", json!({"agentId":id}))
        .await
        .unwrap();
    let fresh = cached(&execution, &id, json!({})).await;
    assert_eq!(fresh["historyNeedsRefresh"], false);
    assert_eq!(fresh["entries"][0]["item"]["text"], "Echo: next");
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn scrolling_fetches_only_missing_windows_and_keeps_the_cursor_across_restart() {
    let fixture = Fixture::new();
    let (original, _) = worker(&fixture);
    let created = create(&original, &fixture).await;
    let id = created["agentId"].as_str().unwrap();
    original.shutdown().await.unwrap();
    fixture.mode("long-timeline");
    let (execution, _) = worker(&fixture);
    let resumed = execution
        .execute(
            "agent.resume.request",
            json!({"handle":created["agent"]["persistence"]}),
        )
        .await
        .unwrap();
    assert_eq!(resumed["timelineSize"], 0);
    let reads = || {
        fixture
            .requests()
            .into_iter()
            .filter(|r| r["method"] == "thread/timeline/list")
            .count()
    };
    assert_eq!(reads(), 0);
    let tail = cached(&execution, id, json!({"limit":40})).await;
    assert_eq!(tail["entries"][39]["item"]["messageId"], "reply-4599");
    assert_eq!(tail["historyNeedsRefresh"], false);
    let outline = execution
        .execute("agent.timeline.list_prompts.request", json!({"agentId":id}))
        .await
        .unwrap();
    assert_eq!(outline["epoch"], tail["epoch"]);
    assert_eq!(outline["prompts"], json!([]));
    assert_eq!(reads(), 1);
    let before =
        |page: &Value| json!({"direction":"before","cursor":page["startCursor"],"limit":100});
    let within = cached(&execution, id, before(&tail)).await;
    assert_eq!(within["entries"].as_array().unwrap().len(), 60);
    assert_eq!(within["hasOlder"], true);
    assert_eq!(reads(), 1);
    let (older, duplicate) = tokio::join!(
        cached(&execution, id, before(&within)),
        cached(&execution, id, before(&within))
    );
    assert_eq!(older["entries"], duplicate["entries"]);
    assert_eq!(older["entries"][0]["item"]["messageId"], "reply-4400");
    assert_eq!(older["epoch"], tail["epoch"]);
    assert_eq!(reads(), 2);
    execution.shutdown().await.unwrap();
    let (reopened, _) = worker(&fixture);
    let next = cached(&reopened, id, before(&older)).await;
    assert_eq!(next["entries"][0]["item"]["messageId"], "reply-4300");
    assert_eq!(next["epoch"], tail["epoch"]);
    assert_eq!(reads(), 3);
    let mut page = next;
    while page["hasOlder"] == true {
        page = cached(&reopened, id, before(&page)).await;
        assert_eq!(page["entries"].as_array().unwrap().len(), 100);
    }
    assert_eq!(page["entries"][0]["item"]["messageId"], "reply-0");
    assert_eq!(reads(), 46);
    assert_eq!(reopened.timeline().size(id).unwrap(), 4600);
    reopened.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_stalled_history_page_cannot_hold_the_native_writer() {
    let fixture = Fixture::new();
    let id = persisted(&fixture).await;
    let gate = Gate::new(Operation::Page);
    let execution = gated(&fixture, &gate);
    let hydration = {
        let execution = execution.clone();
        let id = id.clone();
        tokio::spawn(async move {
            execution
                .execute("agent.timeline.get.request", json!({"agentId":id}))
                .await
        })
    };
    entered(&gate).await;
    let sent = tokio::time::timeout(
        Duration::from_secs(5),
        execution.execute(
            "agent.message.send.request",
            json!({"agentId":id,"text":"still running","messageId":"running"}),
        ),
    )
    .await
    .unwrap()
    .unwrap();
    assert_eq!(sent["accepted"], true);
    execution
        .execute(
            "agent.finish.wait.request",
            json!({"agentId":id,"timeoutMs":5000}),
        )
        .await
        .unwrap();
    assert!(!hydration.is_finished());
    gate.release.add_permits(1);
    assert!(hydration.await.unwrap().is_err());
    let after = cached(&execution, &id, json!({})).await;
    assert_eq!(after["entries"][0]["item"]["text"], "Echo: still running");
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn failed_native_revalidation_retains_the_committed_tail() {
    let fixture = Fixture::new();
    let id = persisted(&fixture).await;
    fixture.mode("error");
    let gate = Gate::new(Operation::History);
    gate.release.add_permits(1);
    let execution = gated(&fixture, &gate);
    let tail = cached(&execution, &id, json!({})).await;

    assert_eq!(
        execution
            .execute("agent.timeline.get.request", json!({"agentId":id}))
            .await,
        Err(ErrorCode::AgentIo)
    );
    let retained = cached(&execution, &id, json!({})).await;
    assert_eq!(retained["entries"], tail["entries"]);
    assert_eq!(retained["historyNeedsRefresh"], true);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn cached_requests_validate_the_complete_request_before_native_work() {
    let fixture = Fixture::new();
    let id = persisted(&fixture).await;
    let gate = Gate::new(Operation::History);
    let execution = gated(&fixture, &gate);
    assert_eq!(
        execution
            .execute(
                "agent.timeline.get.request",
                json!({"agentId":id,"allowCached":true,"unknown":true}),
            )
            .await,
        Err(ErrorCode::InvalidMessage)
    );
    assert_eq!(gate.calls.load(Ordering::SeqCst), 0);
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn pending_native_replacement_requires_complete_history_before_read_or_input() {
    let fixture = Fixture::new();
    let id = persisted(&fixture).await;
    let (execution, registry) = worker(&fixture);
    let mut record = registry.get(&id).unwrap().unwrap();
    record
        .persistence
        .as_mut()
        .unwrap()
        .metadata
        .get_or_insert_with(Default::default)
        .insert("aitTimelineReplacement".to_owned(), json!(true));
    registry.upsert(&record).unwrap();
    let mut reader = execution.0.template.lock().unwrap().fork(None);
    assert!(
        !reader
            .can_read_cached_timeline(
                operation::Operation::Timeline,
                &json!({"agentId":id,"allowCached":true}),
            )
            .unwrap()
    );
    std::fs::write(
        fixture.cwd.join("timeline-error.json"),
        json!({"code":-32603,"message":"unavailable"}).to_string(),
    )
    .unwrap();
    assert!(reader.manager.prepare_input_timeline(&id).await.is_err());
    assert!(!reader.manager.history_loaded(&id));
    assert_eq!(
        registry.get(&id).unwrap().unwrap().persistence,
        record.persistence
    );
    execution.shutdown().await.unwrap();
}
