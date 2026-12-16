use super::*;
use crate::native_sessions::{UNSAVED, unsaved};

#[tokio::test]
async fn a_thread_without_a_turn_reads_as_empty_and_is_replaced_when_resumed() {
    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();
    assert!(unsaved(&handle));
    session.close().await.unwrap();

    let history = client.inspect_session(&handle, &spec.cwd).await.unwrap();
    assert_eq!(history.entries, Vec::new());
    assert!(!history.active);
    assert_eq!(history.descriptor.provider_handle_id, handle.session_id);
    assert_eq!(history.descriptor.cwd, spec.cwd);
    assert_eq!(history.resume_metadata.get(UNSAVED), Some(&json!(true)));
    assert_eq!(
        client.history(&handle, &spec.cwd).await.unwrap(),
        Vec::new()
    );
    let page = client.history_page(&handle, &spec.cwd, None).await.unwrap();
    assert_eq!((page.entries, page.older), (Vec::new(), None));
    let mut archived = client
        .resume_session(&handle, &spec, AgentResumePurpose::History)
        .await
        .unwrap();
    assert_eq!(archived.persistence(), Some(handle.clone()));
    archived.close().await.unwrap();

    let mut resumed = client
        .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    let replacement = resumed.persistence().unwrap();
    assert_ne!(replacement.session_id, handle.session_id);
    assert!(unsaved(&replacement));
    assert_eq!(
        resumed.runtime_info().await.unwrap().session_id,
        Some(replacement.session_id.clone())
    );
    assert!(resumed.failure_message().is_none());

    resumed.start_turn("first", &spec.config).await.unwrap();
    assert_eq!(
        terminal(resumed.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: first".to_owned()))
    );
    let saved = resumed.persistence().unwrap();
    assert_eq!(saved.session_id, replacement.session_id);
    assert_eq!(saved.metadata, None, "the first turn saves the thread");
    resumed.close().await.unwrap();
    let history = client.inspect_session(&saved, &spec.cwd).await.unwrap();
    assert_eq!(history.entries.len(), 2);
    assert!(!history.resume_metadata.contains_key(UNSAVED));
}

#[tokio::test]
async fn a_saved_thread_that_codex_lost_still_fails_to_read_and_resume() {
    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let mut handle = session.persistence().unwrap();
    session.close().await.unwrap();
    handle.metadata = None;

    assert_eq!(
        client.inspect_session(&handle, &spec.cwd).await.err(),
        Some(AgentSessionError::Rejected)
    );
    assert!(
        client
            .resume_session(&handle, &spec, AgentResumePurpose::Interactive)
            .await
            .is_err()
    );
    assert!(
        fixture
            .requests()
            .iter()
            .filter(|request| request["method"] == "thread/start")
            .count()
            == 1,
        "no replacement thread was started"
    );
}

#[tokio::test]
async fn an_agent_is_reloaded_and_prompted_before_its_first_turn() {
    use provider::testing::{request, worker_at};

    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let (execution, _) = worker_at(
        fixture.root.path(),
        &fixture.cwd,
        model::creation::Creations::default(),
        Box::new(fixture.client()),
    );
    let created = request(
        &execution,
        "agent.create.request",
        json!({"config":{"provider":"codex","cwd":fixture.cwd}}),
    )
    .await;
    let id = created["agentId"].as_str().unwrap();

    let refreshed = request(&execution, "agent.refresh.request", json!({"agentId":id})).await;
    assert_eq!(refreshed["status"], "agent_refreshed");
    assert_eq!(refreshed["timelineSize"], 0);

    let sent = request(
        &execution,
        "agent.message.send.request",
        json!({"agentId":id,"text":"first","messageId":"first"}),
    )
    .await;
    let finished = request(
        &execution,
        "agent.finish.wait.request",
        json!({"agentId":id,"timeoutMs":5000}),
    )
    .await;
    execution.shutdown().await.unwrap();

    assert_eq!(sent["accepted"], true);
    assert_eq!(finished["lastMessage"], "Echo: first");
}

#[test]
fn only_the_exact_rejections_of_the_requested_thread_mean_it_was_never_saved() {
    use crate::native_sessions::missing;

    assert!(missing("thread not loaded: a", "a"));
    assert!(missing("no rollout found for thread id a", "a"));
    assert!(!missing("thread not loaded: b", "a"));
    assert!(!missing("no rollout found for thread id a (archived)", "a"));
    assert!(!missing("thread not loaded: ", ""));
}
