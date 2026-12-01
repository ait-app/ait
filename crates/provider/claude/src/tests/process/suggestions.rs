use super::*;

/// Run one turn of `prompt` and return its events through the terminal one.
async fn turn(
    session: &mut dyn AgentSession,
    spec: &AgentSessionSpec,
    prompt: &str,
) -> Vec<AgentTurnEvent> {
    session.start_turn(prompt, &spec.config).await.unwrap();
    let mut events = Vec::new();
    loop {
        let event = next(session).await.unwrap();
        let terminal = matches!(event, AgentTurnEvent::Completed(_));
        events.push(event);
        if terminal {
            return events;
        }
    }
}

fn predictions(events: &[AgentTurnEvent]) -> Vec<&str> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::PromptSuggestion(text) => Some(text.as_str()),
            _ => None,
        })
        .collect()
}

#[tokio::test]
async fn a_session_launched_to_predict_reports_the_prediction_after_its_turn() {
    let (_root, client, mut spec) = fixture();
    spec.prompt_suggestions = true;
    let mut session = client.create_session(&spec).await.unwrap();
    let events = turn(session.as_mut(), &spec, "predict").await;
    assert!(predictions(&events).is_empty());
    assert_eq!(
        next(session.as_mut()).await.unwrap(),
        AgentTurnEvent::PromptSuggestion("run the tests".to_owned())
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_session_not_launched_to_predict_asks_claude_for_no_prediction() {
    let (_root, client, spec) = fixture();
    let mut session = client.create_session(&spec).await.unwrap();
    turn(session.as_mut(), &spec, "predict").await;
    // Anything the first turn left behind is read before the second one completes.
    let events = turn(session.as_mut(), &spec, "after").await;
    assert!(predictions(&events).is_empty());
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_prediction_that_arrives_while_a_turn_runs_is_dropped() {
    let (_root, client, mut spec) = fixture();
    spec.prompt_suggestions = true;
    let mut session = client.create_session(&spec).await.unwrap();
    let mut events = turn(session.as_mut(), &spec, "predict-early").await;
    events.extend(turn(session.as_mut(), &spec, "after").await);
    assert!(predictions(&events).is_empty());
    session.close().await.unwrap();
}

/// What the last Claude process started in `root` was asked: the initialize option, the variable.
fn asked(root: &std::path::Path) -> Value {
    serde_json::from_slice(&std::fs::read(root.join("claude-predicts.json")).unwrap()).unwrap()
}

#[tokio::test]
async fn only_the_session_process_asks_claude_to_predict() {
    let (root, client, mut spec) = fixture();
    spec.prompt_suggestions = true;
    let mut session = client.create_session(&spec).await.unwrap();
    assert_eq!(asked(root.path()), serde_json::json!([true, true]));
    session.close().await.unwrap();

    // A probe only initializes to learn the models of the session it is run for.
    client.probe(&spec).await.unwrap();
    assert_eq!(asked(root.path()), serde_json::json!([false, false]));
}
