//! Host-to-native-client MCP discovery, invocation and daemon restart integration.

use super::super::native::launches;
use super::*;

async fn assert_child(client: &Client, cwd: &std::path::Path, id: &str, workspace: &str) {
    let child: Value = serde_json::from_str(
        &std::fs::read_to_string(cwd.join("mcp-injection-child.json")).unwrap(),
    )
    .unwrap();
    let child_id = child["agentId"].as_str().unwrap();
    assert_ne!(child_id, id);
    assert_eq!(child["agent"]["workspaceId"], workspace);
    assert_eq!(
        client
            .tool("agent_get", json!({"agentId":child_id}), None)
            .await["snapshot"]["labels"]["ait.agent.parent-id"],
        id
    );
    assert_eq!(launches(cwd, child_id).len(), 1);
}

fn assert_private(state: &std::path::Path, log: &std::path::Path, credential: &str) {
    for path in [
        state.join("agents/agents.json"),
        state.join("config.json"),
        log.to_path_buf(),
    ] {
        assert!(!std::fs::read_to_string(path).unwrap().contains(credential));
    }
}

/// Assert that the injected credential `authorization` acts as the Agent titled `title` in
/// `workspace` and as no other: its calls are that Agent's without the caller header, and it
/// cannot name another Agent.
async fn assert_bound(client: &Client, authorization: &str, title: &str, workspace: &str) {
    let write = |caller: Option<&str>| {
        let mut request = client
            .http
            .post(&client.url)
            .header("authorization", authorization)
            .header("accept", "application/json, text/event-stream")
            .json(
                &json!({"jsonrpc":"2.0","id":1,"method":"tools/call","params":{
                "name":"notepad_write","arguments":{"text":"bound","mode":"append"}}}),
            );
        if let Some(caller) = caller {
            request = request.header("x-ait-agent-id", caller);
        }
        async move { request.send().await.unwrap().json::<Value>().await.unwrap() }
    };
    let own = write(None).await;
    assert_eq!(
        own["result"]["structuredContent"]["workspaceId"], workspace,
        "{own}"
    );
    let forged = write(Some("another-agent")).await;
    assert_eq!(
        forged["error"]["message"], "Caller does not match credential",
        "{forged}"
    );
    let read = client
        .tool("notepad_read", json!({"workspaceId":workspace}), None)
        .await;
    let text = read["text"].as_str().unwrap();
    assert_eq!(text.matches("]\nbound\n").count(), 1, "{text}");
    assert!(text.starts_with(&format!("[{title} · ")), "{text}");
}

async fn probe(client: &Client, id: &str) {
    client
        .tool(
            "agent_prompt",
            json!({"agentId":id,"prompt":"ait-mcp-probe"}),
            None,
        )
        .await;
    assert_eq!(
        client.tool("agent_wait", json!({"agentId":id}), None).await["lastMessage"],
        "Echo: mcp-injection-ok"
    );
}

#[tokio::test]
async fn native_client_calls_injected_mcp_across_turns_and_daemon_restart() {
    let NativeFixture { root, cwd, path } = NativeFixture::new();
    let state = root.path().join("state");
    let log = root.path().join("server.log");
    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let client = Client::new(&address);
    let workspace = client
        .tool(
            "workspace_create",
            json!({"path":cwd,"isolation":"local"}),
            None,
        )
        .await;
    let workspace_id = workspace["workspace"]["id"].as_str().unwrap();
    let created = client
        .tool(
            "agent_create",
            json!({"provider":"codex/offline-model","workspaceId":workspace_id,
                "title":"MCP injection probe","initialPrompt":"ready"}),
            None,
        )
        .await;
    let id = created["agentId"].as_str().unwrap();
    client.tool("agent_wait", json!({"agentId":id}), None).await;

    probe(&client, id).await;
    probe(&client, id).await;

    assert_child(&client, &cwd, id, workspace_id).await;
    let before = launches(&cwd, id);
    assert_eq!(
        before.len(),
        1,
        "later turns must keep the original native MCP connection"
    );
    let server = &before[0]["params"]["config"]["mcp_servers"]["ait"];
    assert_eq!(server["url"], format!("http://{address}/mcp/agents"));
    assert_eq!(server["http_headers"]["X-Ait-Agent-Id"], id);
    let authorization = server["http_headers"]["Authorization"].as_str().unwrap();
    assert_ne!(authorization, format!("Bearer {TOKEN}"));
    assert_private(&state, &log, authorization.trim_start_matches("Bearer "));
    assert_bound(&client, authorization, "MCP injection probe", workspace_id).await;
    let listed = client.tool("workspace_list", json!({}), None).await;
    assert_eq!(
        listed["workspaces"][0]["title"],
        "Renamed through injected MCP"
    );
    terminate(&mut process).await;

    let mut process = start_with_path(&state, &log, Some(&path));
    let resumed_address = ready(&mut process, &log).await;
    let resumed = Client::new(&resumed_address);

    assert_eq!(
        resumed
            .http
            .post(&resumed.url)
            .header("authorization", authorization)
            .send()
            .await
            .unwrap()
            .status(),
        reqwest::StatusCode::UNAUTHORIZED
    );

    probe(&resumed, id).await;

    let after = launches(&cwd, id);
    let server = &after.last().unwrap()["params"]["config"]["mcp_servers"]["ait"];
    assert_eq!(
        server["url"],
        format!("http://{resumed_address}/mcp/agents")
    );
    assert_eq!(server["http_headers"]["X-Ait-Agent-Id"], id);
    let renewed = server["http_headers"]["Authorization"].as_str().unwrap();
    assert_ne!(
        renewed, authorization,
        "the private MCP credential rotates on daemon restart"
    );
    assert_private(&state, &log, renewed.trim_start_matches("Bearer "));
    let probes: Vec<Value> = std::fs::read_to_string(cwd.join("mcp-injection-probes.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(probes.len(), 3);
    assert!(probes.iter().all(|probe| probe["caller"] == id));
    terminate(&mut process).await;
}
