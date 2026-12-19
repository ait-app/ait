//! Active prompt steering, including native replies racing the original prompt.

use super::*;

async fn running(scenario: &str, text: &str) -> (tempfile::TempDir, Box<dyn AgentSession>, String) {
    let (root, client, spec) = fixture();
    std::fs::write(root.path().join("scenario"), scenario).unwrap();
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session.start_turn(text, &spec.config).await.unwrap();
    (root, session, turn)
}

fn steer_requests(root: &tempfile::TempDir) -> Vec<Value> {
    std::fs::read_to_string(root.path().join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|frame| frame["method"] == "mcode/session/steer")
        .collect()
}

#[tokio::test]
async fn steer_records_the_acknowledged_input_once_in_the_running_turn() {
    let (root, mut session, turn) = running("steer", "wait").await;
    let prompt = AgentPrompt {
        client_message_id: Some("follow-up".into()),
        ..AgentPrompt::text("revised")
    };
    session.steer_input(&turn, &prompt).await.unwrap();
    let events = finish(session.as_mut()).await;
    session.close().await.unwrap();

    let messages = events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] != "reasoning" => {
                assert_eq!(entry.turn_id.as_ref(), Some(&turn));
                Some(entry)
            }
            _ => None,
        })
        .collect::<Vec<_>>();
    assert_eq!(messages.len(), 4);
    assert_eq!(messages[0].item["text"], "wait");
    assert_eq!(messages[1].item["text"], "before");
    assert_eq!(messages[2].item["type"], "user_message");
    assert_eq!(messages[2].item["clientMessageId"], "follow-up");
    assert_eq!(messages[2].item["text"], "revised");
    assert_ne!(messages[0].key, messages[2].key);
    assert_eq!(messages[3].item["text"], "revised");
    assert_eq!(prompt_count(&root), 1);
    let steers = steer_requests(&root);
    assert_eq!(steers.len(), 1);
    assert_eq!(
        steers[0]["params"],
        json!({
            "sessionId":"minimax-session","text":"revised","clientRequestId":"follow-up"
        })
    );
}

#[tokio::test]
async fn ids_that_mcode_would_trim_stay_on_the_host() {
    for id in [" ", " padded", "padded ", "\u{feff}"] {
        let (root, mut session, turn) = running("steer", "wait").await;
        let prompt = AgentPrompt {
            client_message_id: Some(id.into()),
            ..AgentPrompt::text("revised")
        };
        session.steer_input(&turn, &prompt).await.unwrap();
        let events = finish(session.as_mut()).await;
        session.close().await.unwrap();

        let steers = steer_requests(&root);
        assert_eq!(steers.len(), 1);
        assert!(steers[0]["params"].get("clientRequestId").is_none());
        assert!(events.iter().any(|event| matches!(event,
            AgentTurnEvent::Timeline(entry) if entry.item["clientMessageId"] == id
        )));
    }
}

#[tokio::test]
async fn steering_preserves_an_in_flight_permission_callback() {
    let (_root, mut session, turn) = running("steer", "approve").await;
    // No poll yet. The callback arrives on the same stream before the steer reply.
    session.steer_turn(&turn, "follow-up").await.unwrap();
    let permissions = session.pending_permissions();
    assert_eq!(permissions.len(), 1);
    assert_eq!(
        session.steer_turn(&turn, "wait for approval").await,
        Err(AgentSessionError::Rejected)
    );
    session
        .respond_permission(
            permissions[0]["id"].as_str().unwrap(),
            &json!({"behavior":"allow"}),
        )
        .await
        .unwrap();
    let events = finish(session.as_mut()).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some("approved".into())))
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn rejected_steer_preserves_a_racing_prompt_completion() {
    let (_root, mut session, turn) = running("steer-race", "wait").await;
    assert_eq!(
        session.steer_turn(&turn, "late").await,
        Err(AgentSessionError::Rejected)
    );
    let events = finish(session.as_mut()).await;
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some("already finished".into())))
    );
    assert!(!events.iter().any(|event| matches!(event,
        AgentTurnEvent::Timeline(entry) if entry.item["text"] == "late"
    )));
    session.close().await.unwrap();
}

#[tokio::test]
async fn only_definite_refusals_allow_the_host_to_requeue() {
    for (scenario, expected) in [
        ("steer-busy", AgentSessionError::Rejected),
        ("steer-missing", AgentSessionError::Rejected),
        ("steer-unknown", AgentSessionError::Failed),
        ("steer-error", AgentSessionError::Failed),
        ("steer-mismatch", AgentSessionError::Failed),
        ("steer-disconnect", AgentSessionError::Failed),
    ] {
        let (_root, mut session, turn) = running(scenario, "wait").await;
        assert_eq!(session.steer_turn(&turn, "follow-up").await, Err(expected));
        session.close().await.unwrap();
    }
}

#[tokio::test]
async fn accepted_steer_precedes_even_a_racing_terminal_event() {
    let (_root, mut session, turn) = running("steer-late-ack", "wait").await;
    session.steer_turn(&turn, "updated").await.unwrap();
    let events = finish(session.as_mut()).await;
    assert!(events.iter().any(|event| matches!(event,
        AgentTurnEvent::Timeline(entry)
        if entry.item["type"] == "user_message" && entry.item["text"] == "updated"
    )));
    assert_eq!(
        events.last(),
        Some(&AgentTurnEvent::Completed(Some("updated".into())))
    );
    assert_eq!(session.poll_turn().unwrap(), None);
    session.close().await.unwrap();
}

#[tokio::test]
async fn unsupported_steers_send_no_partial_input() {
    for scenario in ["normal", "queue-only", "steer"] {
        let (root, mut session, turn) = running(scenario, "wait").await;
        if scenario == "steer" {
            let image = AgentPrompt {
                images: vec![provider_core::protocol::prompt::PromptImage {
                    data: "aW1hZ2U=".into(),
                    mime_type: "image/png".into(),
                }],
                ..AgentPrompt::text("see picture")
            };
            assert_eq!(
                session.steer_input(&turn, &image).await,
                Err(AgentSessionError::Rejected)
            );
            assert_eq!(
                session.steer_turn("stale", "hello").await,
                Err(AgentSessionError::Rejected)
            );
        } else {
            assert_eq!(
                session.steer_turn(&turn, "hello").await,
                Err(AgentSessionError::Rejected)
            );
        }
        session.cancel_turn(&turn).await.unwrap();
        session.close().await.unwrap();
        assert!(steer_requests(&root).is_empty());
        assert_eq!(prompt_count(&root), 1);
    }
}
