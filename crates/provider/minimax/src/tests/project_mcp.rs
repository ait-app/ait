//! Workspace `.mcp.json` servers awaiting native approval are reported without delaying a turn.

use super::*;

fn workspace(scenario: &str) -> (tempfile::TempDir, MiniMaxClient, AgentSessionSpec) {
    let (root, client, spec) = fixture();
    std::fs::write(root.path().join("scenario"), scenario).unwrap();
    std::fs::write(root.path().join(".mcp.json"), r#"{"mcpServers":{}}"#).unwrap();
    (root, client, spec)
}

async fn turn(session: &mut dyn AgentSession, spec: &AgentSessionSpec) -> Vec<AgentTurnEvent> {
    session.start_turn("hello", &spec.config).await.unwrap();
    finish(session).await
}

/// Timeline items of `events` with the given type.
fn items<'a>(events: &'a [AgentTurnEvent], kind: &str) -> Vec<&'a Value> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) | AgentTurnEvent::Progress { entry, .. } => {
                Some(&entry.item)
            }
            _ => None,
        })
        .filter(|item| item["type"] == kind)
        .collect()
}

/// Number of `/mcp` commands the native agent received.
fn listings(root: &tempfile::TempDir) -> usize {
    std::fs::read_to_string(root.path().join("requests.jsonl"))
        .unwrap()
        .lines()
        .filter(|line| {
            let request: Value = serde_json::from_str(line).unwrap();
            request["params"]["prompt"][0]["text"] == "/mcp"
        })
        .count()
}

#[tokio::test]
async fn servers_awaiting_approval_are_reported_once_per_configuration() {
    let (root, client, spec) = workspace("project-mcp");
    let mut session = client.create_session(&spec).await.unwrap();

    let first = turn(session.as_mut(), &spec).await;
    let unchanged = turn(session.as_mut(), &spec).await;
    std::fs::write(
        root.path().join(".mcp.json"),
        r#"{"mcpServers":{"docs":{}}}"#,
    )
    .unwrap();
    let changed = turn(session.as_mut(), &spec).await;
    session.close().await.unwrap();

    for events in [&first, &changed] {
        let notices = items(events, "notification");
        assert_eq!(notices.len(), 1);
        assert_eq!(notices[0]["level"], "warning");
        let message = notices[0]["message"].as_str().unwrap();
        assert!(message.contains("docs"), "{message}");
        assert!(message.contains("mcode mcp approve"), "{message}");
    }
    assert!(items(&unchanged, "notification").is_empty());
    assert_eq!(listings(&root), 2);
    // The listing belongs to Ait, not to the assistant's reply.
    for events in [&first, &unchanged, &changed] {
        assert!(
            items(events, "assistant_message")
                .iter()
                .all(|item| item["text"] == "Hello from MiniMax")
        );
        assert!(matches!(events.last(), Some(AgentTurnEvent::Completed(_))));
    }
}

#[tokio::test]
async fn approved_servers_and_refused_listings_leave_the_turn_unchanged() {
    for scenario in ["project-mcp", "project-mcp-refused"] {
        let (root, client, spec) = workspace(scenario);
        std::fs::write(root.path().join("approved"), "").unwrap();
        let mut session = client.create_session(&spec).await.unwrap();

        let events = turn(session.as_mut(), &spec).await;
        session.close().await.unwrap();

        assert_eq!(listings(&root), 1, "{scenario}");
        assert!(items(&events, "notification").is_empty(), "{scenario}");
        assert!(
            matches!(events.last(), Some(AgentTurnEvent::Completed(_))),
            "{scenario}"
        );
    }
}

#[tokio::test]
async fn the_listing_needs_a_configuration_a_native_command_and_prompt_queueing() {
    for (scenario, configured) in [
        ("project-mcp", false),
        ("project-mcp-unlisted", true),
        ("project-mcp-unqueued", true),
    ] {
        let (root, client, spec) = workspace(scenario);
        if !configured {
            std::fs::remove_file(root.path().join(".mcp.json")).unwrap();
        }
        let mut session = client.create_session(&spec).await.unwrap();

        let events = turn(session.as_mut(), &spec).await;
        session.close().await.unwrap();

        assert_eq!(listings(&root), 0, "{scenario}");
        assert!(
            matches!(events.last(), Some(AgentTurnEvent::Completed(_))),
            "{scenario}"
        );
    }
}

#[tokio::test]
async fn an_unanswered_listing_neither_delays_admission_nor_survives_cancellation() {
    let (root, client, spec) = workspace("project-mcp-held");
    let mut session = client.create_session(&spec).await.unwrap();

    let id = session.start_turn("wait", &spec.config).await.unwrap();
    session.cancel_turn(&id).await.unwrap();
    let cancelled = finish(session.as_mut()).await;
    let resumed = turn(session.as_mut(), &spec).await;
    session.close().await.unwrap();

    assert_eq!(cancelled.last(), Some(&AgentTurnEvent::Cancelled));
    assert!(matches!(resumed.last(), Some(AgentTurnEvent::Completed(_))));
    assert_eq!(listings(&root), 1);
}
