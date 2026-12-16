//! Host injection through the real ACP adapter, including next-turn settings and reopening.

use std::sync::Arc;

use domain::agent_runtime::registry::AgentRuntimeRegistry;
use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
use persistence::storage::daemon_config::FileDaemonConfigStore;

use super::*;
use provider::service::agent_manager::AgentManager;
use provider::service::agent_mcp::AgentMcp;
use provider::service::agent_mcp::tokens::AgentTokens;
use provider::testing::Manager;

fn manager(
    root: &std::path::Path,
    client: MiniMaxClient,
    port: u16,
    tokens: &Arc<AgentTokens>,
) -> (Manager, FileBackedAgentRuntimeRegistry) {
    let registry = FileBackedAgentRuntimeRegistry::new(root.join("agents.json"));
    registry.initialize().unwrap();
    let policy = Arc::new(FileDaemonConfigStore::with_defaults(
        root.join("config.json"),
    ));
    let mut manager = Manager::new(
        AgentManager::new(Box::new(registry.clone())).with_agent_mcp(AgentMcp::new(
            format!("127.0.0.1:{port}").parse().unwrap(),
            tokens.clone(),
            policy,
        )),
    );
    manager.register(Box::new(client)).unwrap();
    (manager, registry)
}

async fn turn(manager: &mut Manager, id: &str) {
    manager.send(id, "hello").await.unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        while manager.active_turn(id).is_some() {
            manager.poll().await.unwrap();
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(manager.last_message(id), Some("Hello from MiniMax"));
}

#[tokio::test]
async fn injected_mcp_survives_configuration_changes_and_rebinds_on_reopening() {
    let (root, client, spec) = fixture();
    let id = "minimax-agent";
    let tokens = AgentTokens::new();
    let renewed_tokens = AgentTokens::new();
    let (mut runtime, _) = manager(root.path(), client.clone(), 7316, &tokens);
    runtime.create(id, &spec).await.unwrap();
    turn(&mut runtime, id).await;
    runtime
        .configure(
            id,
            &serde_json::from_value(json!({"modelId":"minimax/pro","modeId":"plan"})).unwrap(),
        )
        .await
        .unwrap();
    turn(&mut runtime, id).await;
    assert!(
        runtime
            .configure(
                id,
                &serde_json::from_value(json!({"mcpServers":{"custom":{
                    "type":"http","url":"https://example.test/mcp"}}}))
                .unwrap(),
            )
            .await
            .is_err(),
        "a live ACP session still rejects real MCP configuration changes"
    );
    runtime.close(id).await.unwrap();

    let (mut runtime, registry) = manager(root.path(), client, 8321, &renewed_tokens);
    turn(&mut runtime, id).await;

    let requests: Vec<Value> = std::fs::read_to_string(root.path().join("requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let openings: Vec<_> = requests
        .iter()
        .filter(|request| {
            matches!(
                request["method"].as_str(),
                Some("session/new" | "session/resume")
            )
        })
        .collect();
    assert_eq!(
        openings.len(),
        2,
        "settings must not reopen the native session"
    );
    assert_eq!(openings[0]["method"], "session/new");
    assert_eq!(openings[1]["method"], "session/resume");
    let mut credentials = Vec::new();
    for (opening, port) in [(openings[0], 7316), (openings[1], 8321)] {
        let servers = opening["params"]["mcpServers"].as_array().unwrap();
        let internal = servers
            .iter()
            .find(|server| server["name"] == "ait")
            .expect("ACP receives the injected ait server");
        assert_eq!(
            internal["url"],
            format!("http://127.0.0.1:{port}/mcp/agents")
        );
        assert_eq!(internal["type"], "http");
        let credential = internal["headers"][0]["value"]
            .as_str()
            .and_then(|authorization| authorization.strip_prefix("Bearer "))
            .expect("ACP receives a bearer credential")
            .to_owned();
        assert_eq!(
            internal["headers"],
            json!([
                {"name":"Authorization","value":format!("Bearer {credential}")},
                {"name":"X-Ait-Agent-Id","value":id}
            ])
        );
        credentials.push(credential);
    }
    let [token, renewed] = credentials.try_into().unwrap();
    assert_eq!(
        tokens.resolve(&token),
        None,
        "closing the session revoked its token"
    );
    assert_eq!(renewed_tokens.resolve(&renewed).as_deref(), Some(id));
    runtime.close(id).await.unwrap();
    assert_eq!(renewed_tokens.resolve(&renewed), None);
    let record = registry.get(id).unwrap().unwrap();
    assert_eq!(
        record.config.as_ref().unwrap().model.as_deref(),
        Some("minimax/pro")
    );
    assert_eq!(
        record.config.as_ref().unwrap().mode_id.as_deref(),
        Some("plan")
    );
    assert!(record.config.as_ref().unwrap().mcp_servers.is_none());
    let durable = std::fs::read_to_string(root.path().join("agents.json")).unwrap();
    assert!(!durable.contains(&token));
    assert!(!durable.contains(&renewed));
}
