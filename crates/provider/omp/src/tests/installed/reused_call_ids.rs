//! Tool calls whose native ids the model reuses in later runs, as Kimi numbers its calls per
//! response (`read:0`), against the official peer and a loopback mock model.
use std::collections::BTreeSet;

use super::*;

/// Launch the installed peer with a mock model whose every run reads `probe.txt` under the
/// call id `read:0`.
async fn installed_with_numbered_calls() -> Installed {
    let fixture = installed_with_plugins().await;
    std::fs::write(fixture.root.path().join("probe.txt"), "probe line\n").unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let router = axum::Router::new().route(
        "/v1/chat/completions",
        axum::routing::post(mock_numbered_completion),
    );
    let server = tokio_util::task::AbortOnDropHandle::new(tokio::spawn(async move {
        axum::serve(listener, router).await.unwrap();
    }));
    std::fs::write(
        fixture.root.path().join("agent").join("models.yml"),
        json!({"providers":{"ait-local-fixture":{
        "baseUrl":format!("http://{address}/v1"),"api":"openai-completions","auth":"none",
        "models":[{"id":"fixture","name":"Local fixture","reasoning":false,"input":["text"],
            "contextWindow":32768,"maxTokens":1024,
            "cost":{"input":0,"output":0,"cacheRead":0,"cacheWrite":0}}]}}})
        .to_string(),
    )
    .unwrap();
    Installed {
        _server: server,
        ..fixture
    }
}

/// The tool rows of `events` as `(key, callId)` pairs.
fn calls(events: &[AgentTurnEvent]) -> BTreeSet<(String, String)> {
    events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Progress { entry, .. } | AgentTurnEvent::Timeline(entry)
                if entry.item["type"] == "tool_call" =>
            {
                Some((
                    entry.key.clone(),
                    entry.item["callId"].as_str().unwrap().to_owned(),
                ))
            }
            _ => None,
        })
        .collect()
}

#[tokio::test]
#[ignore = "requires official AIT_TEST_OMP_BIN; runs loopback-only inference"]
async fn installed_omp_keeps_each_call_of_a_reused_native_id_on_its_own_rows() {
    let fixture = installed_with_numbered_calls().await;
    let mut session = fixture.client.create_session(&fixture.spec).await.unwrap();
    let mut runs = Vec::new();
    for prompt in ["Read the probe", "Read the probe again"] {
        session
            .start_turn(prompt, &fixture.spec.config)
            .await
            .unwrap();
        let events = complete(session.as_mut()).await;
        assert!(
            matches!(events.last(), Some(AgentTurnEvent::Completed(_))),
            "{events:?}"
        );
        runs.push(events);
    }

    let (first, second) = (calls(&runs[0]), calls(&runs[1]));
    // OMP passes the model's per-response id through; each call keeps one row identity.
    assert_eq!(first.len(), 1, "{first:?}");
    assert!(first.iter().all(|(_, call)| call == "read:0"), "{first:?}");
    assert_eq!(second.len(), 1, "{second:?}");
    assert!(
        first
            .iter()
            .all(|(key, call)| second.iter().all(|(other, id)| key != other && call != id)),
        "{first:?} {second:?}"
    );

    // History replays both calls under the rows live output recorded.
    let handle = session.persistence().unwrap();
    session.close().await.unwrap();
    let history = fixture
        .client
        .history(&handle, &fixture.spec.cwd)
        .await
        .unwrap();
    let recorded: Vec<_> = runs
        .into_iter()
        .flatten()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(entry) if !entry.key.contains(":notice:") => Some(entry),
            _ => None,
        })
        .collect();
    assert_eq!(history, untagged(recorded));
}

/// One `read:0` call per run, then text once its result is in.
async fn mock_numbered_completion(
    axum::Json(request): axum::Json<Value>,
) -> ([(&'static str, &'static str); 1], String) {
    let messages = request["messages"].as_array().unwrap();
    let last_user = messages
        .iter()
        .rposition(|message| message["role"] == "user")
        .unwrap_or_default();
    let answered = messages[last_user..]
        .iter()
        .any(|message| message["role"] == "tool");
    let delta = if answered {
        json!({"role":"assistant","content":"Read complete"})
    } else {
        json!({"role":"assistant","tool_calls":[{"index":0,"id":"read:0","type":"function",
            "function":{"name":"read","arguments":json!({"path":"probe.txt"}).to_string()}}]})
    };
    let finish = if answered { "stop" } else { "tool_calls" };
    let first = json!({"id":"fixture","object":"chat.completion.chunk","created":0,"model":"fixture",
        "choices":[{"index":0,"delta":delta,"finish_reason":null}]});
    let last = json!({"id":"fixture","object":"chat.completion.chunk","created":0,"model":"fixture",
        "choices":[{"index":0,"delta":{},"finish_reason":finish}],
        "usage":{"prompt_tokens":5,"completion_tokens":2,"total_tokens":7}});
    (
        [("content-type", "text/event-stream")],
        format!("data: {first}\n\ndata: {last}\n\ndata: [DONE]\n\n"),
    )
}
