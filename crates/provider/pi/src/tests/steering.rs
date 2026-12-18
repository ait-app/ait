use super::*;
use provider_core::protocol::prompt::PromptImage;

fn image_prompt(text: &str, client: &str) -> AgentPrompt {
    AgentPrompt {
        text: text.into(),
        client_message_id: Some(client.into()),
        images: vec![PromptImage {
            data: "aGVsbG8=".into(),
            mime_type: "image/png".into(),
        }],
        ..AgentPrompt::default()
    }
}

#[tokio::test]
async fn steering_accepts_rich_input_and_projects_it_before_the_next_assistant_output() {
    let (directory, client, spec) = fixture("");
    let image_directory = directory.path().join("images");
    let client = client.with_image_directory(image_directory);
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session.start_turn("wait", &spec.config).await.unwrap();

    session
        .steer_input(&turn, &image_prompt("steer-finish", "client-steer"))
        .await
        .unwrap();
    let events = terminal(session.as_mut()).await;

    let rows: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "user_message" => Some(entry),
            _ => None,
        })
        .collect();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].item["text"], "wait");
    assert_eq!(rows[1].item["text"], "steer-finish");
    assert_eq!(rows[1].item["clientMessageId"], "client-steer");
    assert_eq!(
        rows[1].item["messageId"],
        format!("native:pi:{turn}:steer:1")
    );
    assert_eq!(rows[1].key, format!("native:pi:{turn}:steer:1:0"));
    assert_eq!(rows[1].turn_id.as_deref(), Some(turn.as_str()));
    let sources = rows[1].item["imageSources"].as_array().unwrap();
    assert_eq!(sources.len(), 1);
    assert_eq!(
        std::fs::read(sources[0].as_str().unwrap()).unwrap(),
        b"hello"
    );

    let steer = events
        .iter()
        .position(|event| {
            matches!(
                event,
                AgentTurnEvent::Timeline(entry)
                    if entry.item["type"] == "user_message" && entry.item["text"] == "steer-finish"
            )
        })
        .unwrap();
    let reply = events
        .iter()
        .position(|event| {
            matches!(
                event,
                AgentTurnEvent::Timeline(entry) if entry.item["type"] == "assistant_message"
            )
        })
        .unwrap();
    assert!(steer < reply);
    assert!(
        matches!(events.last(), Some(AgentTurnEvent::Completed(Some(text))) if text == "Steered")
    );

    let requests = std::fs::read_to_string(directory.path().join("requests.jsonl")).unwrap();
    let steers: Vec<Value> = requests
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|command| command["type"] == "steer")
        .collect();
    assert_eq!(steers.len(), 1);
    assert_eq!(steers[0]["message"], "steer-finish");
    assert_eq!(
        steers[0]["images"],
        json!([{"type":"image","data":"aGVsbG8=","mimeType":"image/png"}])
    );
    session.close().await.unwrap();
}

#[tokio::test]
async fn handled_and_queued_steers_keep_distinct_rows_and_turn_identity() {
    let (_directory, client, spec) = fixture("");
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session.start_turn("wait", &spec.config).await.unwrap();

    session.steer_turn(&turn, "steer-handled").await.unwrap();
    session.steer_turn(&turn, "second").await.unwrap();
    let mut rows = Vec::new();
    while let Some(event) = session.poll_turn().unwrap() {
        if let AgentTurnEvent::Timeline(entry) = event
            && entry.item["type"] == "user_message"
        {
            rows.push(entry);
        }
    }

    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0].item["text"], "wait");
    assert_eq!(rows[1].item["text"], "steer-handled");
    assert_eq!(rows[2].item["text"], "second");
    assert_eq!(rows[1].key, format!("native:pi:{turn}:steer:1:0"));
    assert_eq!(rows[2].key, format!("native:pi:{turn}:steer:2:0"));
    assert_eq!(
        rows[1].item["messageId"],
        format!("native:pi:{turn}:steer:1")
    );
    assert_eq!(
        rows[2].item["messageId"],
        format!("native:pi:{turn}:steer:2")
    );
    assert!(
        rows.iter()
            .all(|row| row.turn_id.as_deref() == Some(turn.as_str()))
    );

    session.cancel_turn(&turn).await.unwrap();
    let events = terminal(session.as_mut()).await;
    assert!(matches!(events.last(), Some(AgentTurnEvent::Cancelled)));
    session.close().await.unwrap();
}

#[tokio::test]
async fn rejected_steering_preserves_the_active_turn_and_omits_invalid_commands() {
    let (directory, client, spec) = fixture("");
    let mut session = client.create_session(&spec).await.unwrap();
    let turn = session.start_turn("wait", &spec.config).await.unwrap();

    assert_eq!(
        session.steer_turn("wrong", "ignored").await,
        Err(AgentSessionError::Rejected)
    );
    assert_eq!(
        session.steer_turn(&turn, "/review").await,
        Err(AgentSessionError::Rejected)
    );
    let mut structured = AgentPrompt::text("structured");
    structured.output_schema = Some(json!({"type":"object"}));
    assert_eq!(
        session.steer_input(&turn, &structured).await,
        Err(AgentSessionError::Rejected)
    );
    assert_eq!(
        session.steer_turn(&turn, "steer-reject").await,
        Err(AgentSessionError::Rejected)
    );

    session.steer_turn(&turn, "still-active").await.unwrap();
    session.cancel_turn(&turn).await.unwrap();
    let events = terminal(session.as_mut()).await;
    let users: Vec<_> = events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "user_message" => {
                Some(entry.item["text"].clone())
            }
            _ => None,
        })
        .collect();
    assert_eq!(users, vec![json!("wait"), json!("still-active")]);
    assert!(matches!(events.last(), Some(AgentTurnEvent::Cancelled)));

    let requests = std::fs::read_to_string(directory.path().join("requests.jsonl")).unwrap();
    let steers: Vec<Value> = requests
        .lines()
        .map(|line| serde_json::from_str::<Value>(line).unwrap())
        .filter(|command| command["type"] == "steer")
        .collect();
    let messages: Vec<_> = steers
        .iter()
        .map(|command| command["message"].as_str().unwrap())
        .collect();
    assert_eq!(messages, ["steer-reject", "still-active"]);
    assert!(session.failure_diagnostic().is_none());
    session.close().await.unwrap();
}
