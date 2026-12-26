use super::fixture::{Fixture, next};
use provider_core::ports::agent_session::{AgentClient, AgentSession, AgentTurnEvent};
use serde_json::{Value, json};

fn queued(id: &str, source: &Value) -> Value {
    json!({"target":"next-turn","start":0,"inserted":[{"id":id,"role":"user","source":source,"content":[]}]})
}

fn taken() -> Value {
    json!({"target":"next-turn","start":0,"removedCount":1,"inserted":[]})
}

fn answer(turn: u64, text: &str) -> Value {
    json!({"turn":turn,"message":{"id":format!("answer-{turn}"),"content":[{"type":"text","text":text}]}})
}

/// Submit a prompt while the Host is already in a turn of its own that Ait has not seen yet.
/// Leaves the prompt waiting in the inbox behind native turn 1.
async fn prompt_behind_host_turn(fixture: &Fixture) -> (Box<dyn AgentSession>, String) {
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    let turn = session
        .start_turn("mine", &fixture.spec.config)
        .await
        .unwrap();
    let _ = next(session.as_mut()).await;
    let request = fixture.requests("session/prompt")[0]["request"]["requestId"].clone();
    fixture.history(
        1,
        "agent/inbox/spliced",
        queued("notice", &json!({"kind":"subagent-settled"})),
    );
    fixture.history(2, "turn/start", json!({"turn":1}));
    fixture.history(3, "agent/inbox/spliced", taken());
    fixture.history(
        4,
        "agent/inbox/spliced",
        queued("mine", &json!({"kind":"user","rpcId":request})),
    );
    (session, turn)
}

/// The terminal event of the active turn, skipping its output.
async fn terminal(session: &mut dyn AgentSession) -> AgentTurnEvent {
    loop {
        let event = next(session).await;
        if matches!(
            event,
            AgentTurnEvent::Completed(_) | AgentTurnEvent::Cancelled | AgentTurnEvent::Failed
        ) {
            return event;
        }
    }
}

#[tokio::test]
async fn a_prompt_is_not_settled_by_the_host_turn_it_waits_behind() {
    let fixture = Fixture::new().await;
    let (mut session, _) = prompt_behind_host_turn(&fixture).await;
    fixture.history(5, "assistant/message", answer(1, "subagent done"));
    fixture.history(
        6,
        "turn/end",
        json!({"turn":1,"reason":{"kind":"completed"}}),
    );
    fixture.history(7, "turn/start", json!({"turn":2}));
    fixture.history(8, "agent/inbox/spliced", taken());
    fixture.history(9, "assistant/message", answer(2, "my answer"));
    fixture.history(
        10,
        "turn/end",
        json!({"turn":2,"reason":{"kind":"completed"}}),
    );
    let AgentTurnEvent::Completed(message) = terminal(session.as_mut()).await else {
        panic!("own turn completes");
    };
    assert_eq!(message.as_deref(), Some("my answer"));
    assert!(session.poll_turn().unwrap().is_none());
    assert_eq!(fixture.requests("session/updateQueue"), [] as [Value; 0]);
}

#[tokio::test]
async fn stopping_or_failing_the_host_turn_withdraws_the_waiting_prompt() {
    for (reason, cancel) in [
        (json!({"kind":"aborted"}), true),
        (
            json!({"kind":"error","error":{"message":"no credit"}}),
            false,
        ),
    ] {
        let fixture = Fixture::new().await;
        fixture.reply("session/updateQueue", json!({"accepted":true}));
        let (mut session, turn) = prompt_behind_host_turn(&fixture).await;
        if cancel {
            session.cancel_turn(&turn).await.unwrap();
        }
        fixture.history(5, "turn/end", json!({"turn":1,"reason":reason}));
        fixture.history(6, "agent/inbox/spliced", taken());
        let event = terminal(session.as_mut()).await;
        if cancel {
            assert!(matches!(event, AgentTurnEvent::Cancelled));
        } else {
            assert!(matches!(event, AgentTurnEvent::Failed));
            assert!(session.failure_message().unwrap().contains("no credit"));
        }
        fixture.requested("session/updateQueue").await;
        assert_eq!(
            fixture.requests("session/updateQueue")[0]["request"],
            json!({"sessionId":"session","itemId":"mine","action":{"kind":"remove"}})
        );
        session
            .start_turn("again", &fixture.spec.config)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn a_host_turn_while_idle_is_reported_with_its_output_and_approvals() {
    let fixture = Fixture::new().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    // The approval may arrive before the durable records on its own logical stream.
    fixture.interaction(json!({"type":"waterfall","agentId":"session","eventId":"approval","event":"approval/request","request":{"toolName":"bash","callId":"call"}}));
    fixture.history(1, "turn/start", json!({"turn":1}));
    fixture.history(
        2,
        "tool/call",
        json!({"turn":1,"callId":"call","name":"bash","arguments":"{}"}),
    );
    let AgentTurnEvent::Started(turn) = next(session.as_mut()).await else {
        panic!("autonomous turn starts");
    };
    assert!(turn.starts_with("autonomous:"));
    let request = loop {
        if let AgentTurnEvent::PermissionRequested(request) = next(session.as_mut()).await {
            break request;
        }
    };
    session
        .respond_permission(request["id"].as_str().unwrap(), &json!({"behavior":"deny"}))
        .await
        .unwrap();
    assert!(
        session
            .start_turn("early", &fixture.spec.config)
            .await
            .is_err()
    );
    fixture.history(3, "assistant/message", answer(1, "follow-up"));
    fixture.history(
        4,
        "turn/end",
        json!({"turn":1,"reason":{"kind":"completed"}}),
    );
    let AgentTurnEvent::Completed(message) = terminal(session.as_mut()).await else {
        panic!("autonomous turn completes");
    };
    assert_eq!(message.as_deref(), Some("follow-up"));
    session
        .start_turn("later", &fixture.spec.config)
        .await
        .unwrap();
}
