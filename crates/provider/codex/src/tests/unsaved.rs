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

#[tokio::test]
async fn first_permission_switch_rebuilds_unsaved_thread_and_updates_its_identity() {
    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let original = session.persistence().unwrap();
    assert!(unsaved(&original));
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(original.session_id.clone())
    );

    spec.config.mode_id = Some("full-access".to_owned());
    session.start_turn("first", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: first".to_owned()))
    );
    assert!(session.failure_message().is_none());
    let replacement = session.persistence().unwrap();
    assert_ne!(replacement.session_id, original.session_id);
    assert_eq!(replacement.metadata, None);
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(replacement.session_id.clone())
    );
    assert_eq!(
        session.runtime_info().await.unwrap().mode_id.as_deref(),
        Some("full-access")
    );
    session.close().await.unwrap();

    let requests = fixture.requests();
    let starts: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "thread/start")
        .collect();
    assert_eq!(starts.len(), 2, "one replacement thread was started");
    assert!(starts[1]["params"].get("threadId").is_none());
    assert_eq!(starts[1]["params"]["approvalPolicy"], "never");
    assert_eq!(starts[1]["params"]["sandbox"], "danger-full-access");
    let turn = requests
        .iter()
        .find(|request| request["method"] == "turn/start")
        .unwrap();
    assert_eq!(turn["params"]["threadId"], replacement.session_id);
    assert_eq!(
        turn["params"]["sandboxPolicy"],
        json!({"type":"dangerFullAccess"})
    );
    let history = client
        .inspect_session(&replacement, &spec.cwd)
        .await
        .unwrap();
    assert_eq!(history.entries.len(), 2);
    assert!(!history.resume_metadata.contains_key(UNSAVED));
}

#[tokio::test]
async fn saved_thread_resumes_unchanged_on_permission_switch() {
    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let original = session.persistence().unwrap().session_id;
    session.start_turn("first", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    let saved = session.persistence().unwrap();
    assert_eq!(saved.metadata, None);
    assert_eq!(saved.session_id, original);

    spec.config.mode_id = Some("full-access".to_owned());
    session.start_turn("second", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: second".to_owned()))
    );
    assert_eq!(session.persistence().unwrap(), saved);
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(original.clone())
    );
    session.close().await.unwrap();

    let requests = fixture.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|request| request["method"] == "thread/start")
            .count(),
        1,
        "the saved thread was not replaced"
    );
    let resumes: Vec<_> = requests
        .iter()
        .filter(|request| request["method"] == "thread/resume")
        .collect();
    assert_eq!(resumes.len(), 1);
    assert_eq!(resumes[0]["params"]["threadId"], original);
    assert_eq!(resumes[0]["params"]["approvalPolicy"], "never");
    assert_eq!(resumes[0]["params"]["sandbox"], "danger-full-access");
    let history = client.inspect_session(&saved, &spec.cwd).await.unwrap();
    assert_eq!(history.entries.len(), 4);
}

#[tokio::test]
async fn saved_thread_lost_before_permission_switch_fails_without_replacement() {
    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    session.start_turn("first", &spec.config).await.unwrap();
    assert!(matches!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(_)
    ));
    let saved = session.persistence().unwrap();
    assert_eq!(saved.metadata, None);
    std::fs::remove_file(
        fixture
            .cwd
            .join(format!("native-history-{}.json", saved.session_id)),
    )
    .unwrap();

    spec.config.mode_id = Some("full-access".to_owned());
    assert_eq!(
        session
            .start_turn("second", &spec.config)
            .await
            .unwrap_err(),
        AgentSessionError::Rejected
    );
    assert_eq!(session.persistence(), Some(saved.clone()));
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(saved.session_id)
    );
    let requests = fixture.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|request| request["method"] == "thread/start")
            .count(),
        1,
        "a saved thread must never be replaced"
    );
    assert_eq!(
        requests
            .iter()
            .filter(|request| request["method"] == "turn/start")
            .count(),
        1
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn unrelated_resume_failure_on_relaunch_is_not_treated_as_unsaved() {
    let fixture = Fixture::new();
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let original = session.persistence().unwrap();
    assert!(unsaved(&original));
    fixture.mode("realtime-writer-busy");

    spec.config.mode_id = Some("full-access".to_owned());
    assert_eq!(
        session.start_turn("first", &spec.config).await.unwrap_err(),
        AgentSessionError::Busy
    );
    assert_eq!(session.persistence(), Some(original.clone()));
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(original.session_id)
    );
    let requests = fixture.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|request| request["method"] == "thread/start")
            .count(),
        1,
        "an unrelated resume error must not start a replacement"
    );
    assert!(
        !requests
            .iter()
            .any(|request| request["method"] == "turn/start")
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn failed_rebuild_keeps_the_unsaved_identity_and_can_retry() {
    let fixture = Fixture::new();
    fixture.mode("unsaved-threads");
    let client = fixture.client();
    let mut spec = fixture.spec();
    spec.config.mode_id = Some("auto".to_owned());
    let mut session = client.create_session(&spec).await.unwrap();
    let original = session.persistence().unwrap();
    std::fs::write(fixture.cwd.join("reject-thread-start"), "reject").unwrap();

    spec.config.mode_id = Some("full-access".to_owned());
    assert_eq!(
        session.start_turn("first", &spec.config).await.unwrap_err(),
        AgentSessionError::Rejected
    );
    assert_eq!(session.persistence(), Some(original.clone()));
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(original.session_id.clone())
    );
    let requests = fixture.requests();
    assert_eq!(
        requests
            .iter()
            .filter(|request| request["method"] == "thread/start")
            .count(),
        2,
        "the original start and the rejected replacement"
    );
    assert!(
        !requests
            .iter()
            .any(|request| request["method"] == "turn/start")
    );

    std::fs::remove_file(fixture.cwd.join("reject-thread-start")).unwrap();
    session.start_turn("first", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: first".to_owned()))
    );
    let replacement = session.persistence().unwrap();
    assert_ne!(replacement.session_id, original.session_id);
    assert_eq!(replacement.metadata, None);
    assert_eq!(
        session.runtime_info().await.unwrap().session_id,
        Some(replacement.session_id)
    );
    session.close().await.unwrap();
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
