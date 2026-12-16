use super::*;

/// Let the grace period of an answered stop pass without waiting for it.
async fn outlast_stop_grace() {
    tokio::time::pause();
    tokio::time::advance(STOP_GRACE).await; // virtual time
    tokio::time::resume();
}

fn requests_of(fixture: &Fixture, method: &str) -> Vec<Value> {
    fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == method)
        .collect()
}

#[tokio::test]
async fn a_later_stop_retires_the_app_server_of_a_turn_that_never_settles() {
    let fixture = Fixture::new();
    fixture.mode("interrupt-ignored");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();
    let turn = session.start_turn("hang", &spec.config).await.unwrap();

    session.cancel_turn(&turn).await.unwrap();
    // Inside the grace period another stop only repeats the interruption.
    session.cancel_turn(&turn).await.unwrap();
    assert_eq!(requests_of(&fixture, "turn/interrupt").len(), 2);
    assert_eq!(
        session.start_turn("refused", &spec.config).await,
        Err(AgentSessionError::Failed),
        "the unsettled turn still owns the session"
    );

    outlast_stop_grace().await;
    session.cancel_turn(&turn).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Cancelled
    );
    assert_eq!(session.poll_turn().unwrap(), None);
    assert_eq!(requests_of(&fixture, "turn/interrupt").len(), 2);
    assert_eq!(
        session.cancel_turn(&turn).await,
        Err(AgentSessionError::Failed),
        "the settled turn cannot be stopped again"
    );
    assert_eq!(
        session.runtime_info().await.unwrap().session_id.as_deref(),
        Some(handle.session_id.as_str())
    );

    session.start_turn("again", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: again".to_owned()))
    );
    assert_eq!(session.persistence().unwrap().session_id, handle.session_id);
    session.close().await.unwrap();

    let turns = requests_of(&fixture, "turn/start");
    assert_eq!(turns.len(), 2);
    assert_ne!(turns[0]["pid"], turns[1]["pid"], "a new app-server ran");
    let resumes = requests_of(&fixture, "thread/resume");
    assert_eq!(resumes.len(), 1);
    assert_eq!(resumes[0]["pid"], turns[1]["pid"]);
    assert_eq!(resumes[0]["params"]["threadId"], handle.session_id);
}

#[tokio::test]
async fn retiring_a_turn_resolves_the_approvals_it_left_open() {
    let fixture = Fixture::new();
    fixture.mode("interrupt-ignored");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session
        .start_turn("permit-command", &spec.config)
        .await
        .unwrap();
    let AgentTurnEvent::PermissionRequested(request) = terminal(session.as_mut()).await.unwrap()
    else {
        panic!("expected a native approval");
    };

    session.cancel_turn(&turn).await.unwrap();
    outlast_stop_grace().await;
    session.cancel_turn(&turn).await.unwrap();

    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::PermissionResolved(request["id"].as_str().unwrap().to_owned())
    );
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Cancelled
    );
    assert!(session.pending_permissions().is_empty());
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_stop_that_loses_its_app_server_settles_the_turn_and_resumes_for_later_work() {
    let fixture = Fixture::new();
    fixture.mode("interrupt-exit");
    let client = fixture.client();
    let spec = fixture.spec();
    let mut session = client.create_session(&spec).await.unwrap();
    let handle = session.persistence().unwrap();
    let turn = session.start_turn("hang", &spec.config).await.unwrap();

    session.cancel_turn(&turn).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Cancelled
    );
    assert!(session.failure_message().is_none());

    // Work that starts no turn also brings the app-server back.
    let mut command = provider_core::protocol::prompt::AgentPrompt::text("/compact");
    command.client_message_id = Some("compact".to_owned());
    session.out_of_band(&command).await.unwrap();
    session.close().await.unwrap();

    let resumes = requests_of(&fixture, "thread/resume");
    assert_eq!(resumes.len(), 1);
    assert_eq!(resumes[0]["params"]["threadId"], handle.session_id);
    let compactions = requests_of(&fixture, "thread/compact/start");
    assert_eq!(compactions.len(), 1);
    assert_eq!(compactions[0]["pid"], resumes[0]["pid"]);
}
