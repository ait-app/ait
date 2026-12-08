//! Opt-in conversation rewind through the installed Pi's `fork` RPC.

use super::*;
use provider_core::ports::native_history::SessionHistory;

fn user_row(events: &[AgentTurnEvent]) -> String {
    events
        .iter()
        .find_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if entry.item["type"] == "user_message" => {
                entry.item["messageId"].as_str().map(str::to_owned)
            }
            _ => None,
        })
        .unwrap()
}

fn texts(history: &SessionHistory) -> Vec<&str> {
    history
        .entries
        .iter()
        .filter(|entry| entry.item["type"] == "user_message")
        .filter_map(|entry| entry.item["text"].as_str())
        .collect()
}

fn handle_for(history: &SessionHistory) -> AgentPersistenceHandle {
    AgentPersistenceHandle {
        provider: PROVIDER.into(),
        session_id: history.descriptor.provider_handle_id.clone(),
        native_handle: None,
        metadata: Some(history.resume_metadata.clone()),
    }
}

async fn send(session: &mut dyn AgentSession, text: &str, spec: &AgentSessionSpec) -> String {
    session.start_turn(text, &spec.config).await.unwrap();
    let events = terminal(session).await;
    assert!(
        matches!(events.last(), Some(AgentTurnEvent::Completed(Some(_)))),
        "{events:?}"
    );
    user_row(&events)
}

/// Resume `history` through the ordinary resume path and continue it with one prompt.
async fn continue_rewound(
    client: &PiClient,
    history: &SessionHistory,
    spec: &AgentSessionSpec,
) -> AgentPersistenceHandle {
    let mut resumed = client
        .resume_session(&handle_for(history), spec, AgentResumePurpose::Interactive)
        .await
        .unwrap();
    send(resumed.as_mut(), "Third prompt", spec).await;
    let handle = resumed.persistence().unwrap();
    resumed.close().await.unwrap();
    assert_eq!(handle.session_id, history.descriptor.provider_handle_id);
    handle
}

#[tokio::test]
#[ignore = "requires Pi >= 1.2 on PATH; uses only an isolated loopback model"]
async fn installed_pi_rewinds_live_messages_into_resumable_forks() {
    let directory = tempfile::tempdir().unwrap();
    let root = directory.path().canonicalize().unwrap();
    let (address, _requests, _server) = loopback_model().await;
    let (client, spec) = loopback_client(&root, address);
    let mut session = client.create_session(&spec).await.unwrap();
    let first = send(session.as_mut(), "First prompt", &spec).await;
    let second = send(session.as_mut(), "Second prompt", &spec).await;
    let source = session.persistence().unwrap();
    session.close().await.unwrap();
    let imported = client.inspect_session(&source, &spec.cwd).await.unwrap();
    let second_row = imported
        .entries
        .iter()
        .position(|entry| entry.item["text"] == "Second prompt")
        .unwrap();

    let rewound = client.rewind(&source, &spec, &second).await.unwrap();

    assert_eq!(rewound.entries, imported.entries[..second_row]);
    assert_ne!(rewound.descriptor.provider_handle_id, source.session_id);
    let unchanged = client.inspect_session(&source, &spec.cwd).await.unwrap();
    assert_eq!(unchanged.entries, imported.entries);
    let continued = continue_rewound(&client, &rewound, &spec).await;
    let continued = client.inspect_session(&continued, &spec.cwd).await.unwrap();
    assert_eq!(texts(&continued), ["First prompt", "Third prompt"]);

    let emptied = client.rewind(&source, &spec, &first).await.unwrap();
    assert!(emptied.entries.is_empty());
    let continued = continue_rewound(&client, &emptied, &spec).await;
    let continued = client.inspect_session(&continued, &spec.cwd).await.unwrap();
    assert_eq!(texts(&continued), ["Third prompt"]);
}
