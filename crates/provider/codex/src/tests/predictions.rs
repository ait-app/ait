use super::*;
use crate::testing::Fixture;
use provider_core::ports::agent_session::PROMPT_PREDICTION;

/// A session of the fake in `mode`, opened to predict prompts or not.
async fn session(
    fixture: &Fixture,
    mode: &str,
    predicting: bool,
) -> (Box<dyn AgentSession>, AgentSessionSpec) {
    fixture.mode(mode);
    let mut spec = fixture.spec();
    spec.prompt_suggestions = predicting;
    let session = fixture.client().create_session(&spec).await.unwrap();
    (session, spec)
}

/// Run one turn of `text` to its end and let the session make the requests due after it.
async fn turn(
    session: &mut dyn AgentSession,
    spec: &AgentSessionSpec,
    text: &str,
) -> AgentTurnEvent {
    session.start_turn(text, &spec.config).await.unwrap();
    let terminal = terminal(session).await.unwrap();
    session.service_realtime().await.unwrap();
    terminal
}

fn requests(fixture: &Fixture, method: &str) -> Vec<Value> {
    fixture
        .requests()
        .into_iter()
        .filter(|request| request["method"] == method)
        .collect()
}

#[tokio::test]
async fn a_session_opened_to_predict_reports_what_its_fork_predicts_after_a_completed_turn() {
    let fixture = Fixture::new();
    let (mut session, spec) = session(&fixture, "prediction", true).await;
    assert_eq!(
        turn(session.as_mut(), &spec, "hello").await,
        AgentTurnEvent::Completed(Some("Echo: hello".into()))
    );
    // The fork's thread, items, usage and command request never reach the session's stream.
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::PromptSuggestion("run the tests".into())
    );
    let thread = session.persistence().unwrap().session_id;
    let forks = requests(&fixture, "thread/fork");
    assert_eq!(forks.len(), 1);
    assert_eq!(
        forks[0]["params"],
        json!({"threadId":thread,"ephemeral":true,"excludeTurns":true,
            "experimentalPredictionMode":true,"experimentalDisablePredictionMcp":true})
    );
    let started = requests(&fixture, "turn/start");
    let asked = &started.last().unwrap()["params"];
    assert_ne!(asked["threadId"], json!(thread));
    // The fork keeps the parent's tools; its turn can neither write nor run anything unasked.
    assert_eq!(asked["approvalPolicy"], "untrusted");
    assert_eq!(asked["sandboxPolicy"], json!({"type":"readOnly"}));
    assert!(
        asked["input"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with(PROMPT_PREDICTION)
    );
    assert!(fixture.requests().iter().any(|reply| {
        reply["id"] == "fork-approval" && reply["result"] == json!({"decision":"decline"})
    }));
    assert!(session.pending_permissions().is_empty());

    // The next turn still belongs to the session's own thread.
    assert_eq!(
        turn(session.as_mut(), &spec, "next").await,
        AgentTurnEvent::Completed(Some("Echo: next".into()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn a_prediction_that_ends_after_the_next_turn_started_is_dropped() {
    let fixture = Fixture::new();
    let (mut session, spec) = session(&fixture, "prediction-held", true).await;
    turn(session.as_mut(), &spec, "hello").await;
    assert_eq!(requests(&fixture, "thread/fork").len(), 1);
    // The fork answers right after the next turn starts, which makes its answer stale.
    session.start_turn("next", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: next".into()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn no_fork_follows_a_session_not_opened_to_predict_a_failed_turn_or_an_older_codex() {
    for (mode, predicting, text) in [
        ("prediction", false, "hello"),
        ("prediction", true, "fail"),
        ("normal", true, "hello"),
    ] {
        let fixture = Fixture::new();
        let (mut session, spec) = session(&fixture, mode, predicting).await;
        turn(session.as_mut(), &spec, text).await;
        assert!(
            requests(&fixture, "thread/fork").is_empty(),
            "{mode} {predicting} {text}"
        );
        session.close().await.unwrap();
    }
}
