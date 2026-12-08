use super::*;
use crate::testing::Fixture;

/// A session of the fake in `mode`, opened to predict prompts or not.
async fn open_session(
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

/// Run one turn of `text` to its end and let the session dispatch any due sample.
async fn turn(
    session: &mut dyn AgentSession,
    spec: &AgentSessionSpec,
    text: &str,
) -> AgentTurnEvent {
    let turn_id = session.start_turn(text, &spec.config).await.unwrap();
    assert!(!turn_id.is_empty());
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
async fn a_session_opened_to_predict_samples_the_completed_turn_and_reports_the_suggestion() {
    let fixture = Fixture::new();
    let (mut session, spec) = open_session(&fixture, "prediction", true).await;
    let turn_id = session.start_turn("hello", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: hello".into()))
    );
    session.service_realtime().await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::PromptSuggestion("run the tests".into())
    );
    let thread = session.persistence().unwrap().session_id;
    let samples = requests(&fixture, "thread/sample");
    assert_eq!(samples.len(), 1);
    let params = &samples[0]["params"];
    assert_eq!(params["threadId"], thread);
    assert_eq!(params["expectedTurnId"], turn_id);
    assert_eq!(params["effort"], "low");
    assert_eq!(params["threadSource"], "composer_predictions");
    assert_eq!(params["turnTrigger"], "composer_predictions");
    assert_eq!(
        params["responsesapiClientMetadata"],
        json!({"generation_trigger": "composer_prediction"})
    );
    assert!(params["prompt"].as_str().unwrap().contains("NO_PREDICTION"));
    assert!(requests(&fixture, "thread/fork").is_empty());
    assert!(session.pending_permissions().is_empty());

    // The next turn still runs normally on the session's own thread.
    assert_eq!(
        turn(session.as_mut(), &spec, "next").await,
        AgentTurnEvent::Completed(Some("Echo: next".into()))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn starting_the_next_turn_cancels_an_in_flight_sample_and_drops_its_late_reply() {
    let fixture = Fixture::new();
    let (mut session, spec) = open_session(&fixture, "prediction-held", true).await;
    turn(session.as_mut(), &spec, "hello").await;

    // Starting the next turn cancels the pending sample and discards the reply emitted after it.
    session.start_turn("next", &spec.config).await.unwrap();
    assert_eq!(
        terminal(session.as_mut()).await.unwrap(),
        AgentTurnEvent::Completed(Some("Echo: next".into()))
    );
    let samples = requests(&fixture, "thread/sample");
    assert_eq!(samples.len(), 1);
    let cancels = requests(&fixture, "thread/sample/cancel");
    assert_eq!(cancels.len(), 1);
    assert_eq!(cancels[0]["params"], json!({"requestId": samples[0]["id"]}));
    session.close().await.unwrap();
}

#[tokio::test]
async fn unsupported_method_refusal_disables_sampling_for_that_process() {
    let fixture = Fixture::new();
    let (mut session, spec) = open_session(&fixture, "prediction-unsupported", true).await;
    assert_eq!(
        turn(session.as_mut(), &spec, "first").await,
        AgentTurnEvent::Completed(Some("Echo: first".into()))
    );
    // Starting and finishing a second turn observes the refusal (even if buffered behind
    // `turn/start`) and ensures the process is not asked again.
    assert_eq!(
        turn(session.as_mut(), &spec, "second").await,
        AgentTurnEvent::Completed(Some("Echo: second".into()))
    );
    // Flush one more foreground round-trip so any erroneous second sample would have been logged.
    session.runtime_info().await.unwrap();
    assert_eq!(requests(&fixture, "thread/sample").len(), 1);
    session.close().await.unwrap();
}

#[tokio::test]
async fn no_prediction_sentinel_and_disabled_or_failed_turns_emit_no_suggestion() {
    let fixture = Fixture::new();
    let (mut session, spec) = open_session(&fixture, "prediction-empty", true).await;
    turn(session.as_mut(), &spec, "done").await;
    assert_eq!(
        turn(session.as_mut(), &spec, "after").await,
        AgentTurnEvent::Completed(Some("Echo: after".into()))
    );
    assert!(!requests(&fixture, "thread/sample").is_empty());
    session.close().await.unwrap();

    for (mode, predicting, text) in [("prediction", false, "hello"), ("prediction", true, "fail")] {
        let fixture = Fixture::new();
        let (mut session, spec) = open_session(&fixture, mode, predicting).await;
        turn(session.as_mut(), &spec, text).await;
        assert!(
            requests(&fixture, "thread/sample").is_empty(),
            "mode={mode}, predicting={predicting}, text={text}"
        );
        session.close().await.unwrap();
    }
}
