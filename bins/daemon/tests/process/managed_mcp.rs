//! Host-only import and restart across both websocket connection modes.

use serde_json::json;

use super::transport::{connect, request};
use super::{ready, start, terminate};

const METHOD: &str = "agent.mcp.manage.request";

#[tokio::test]
async fn managed_mcp_copies_selected_native_servers_and_only_returns_summaries() {
    let root = tempfile::tempdir().unwrap();
    let data = root.path().join("state");
    let log = root.path().join("server.log");
    let sources = [
        (
            ".config/opencode/opencode.jsonc",
            r#"{
            // an existing remote server
            "mcp":{"docs":{"type":"remote","url":"https://docs.test/private-path",}},
        }"#,
        ),
        (
            ".codex/config.toml",
            r#"[mcp_servers.codex_local]
command = "/bin/echo"
args = ["private-argument"]
"#,
        ),
        (
            "claude-config/.claude.json",
            r#"{"mcpServers":{
            "local":{"command":"/bin/echo","env":{"TOKEN":"private-credential"}}
        }}"#,
        ),
    ];
    for (path, contents) in sources {
        let file = root.path().join(path);
        std::fs::create_dir_all(file.parent().unwrap()).unwrap();
        std::fs::write(file, contents).unwrap();
    }
    let mut process = start(&data, &log);
    let address = ready(&mut process, &log).await;
    let mut socket = connect(&address, &[METHOD, "connection.single.v1"]).await;
    let scan = request(&mut socket, METHOD, json!({"operation":{"action":"scan"}})).await;
    assert!(!scan.to_string().contains("private-"));
    let candidates = scan["result"]["candidates"].as_array().unwrap();
    assert_eq!(candidates.len(), 3, "{scan}");
    let keys: Vec<_> = candidates
        .iter()
        .filter(|entry| entry["source"] != "codex")
        .map(|entry| &entry["key"])
        .collect();
    let import = request(
        &mut socket,
        METHOD,
        json!({"operation":{
            "action":"import","keys":keys,"scope":{"mode":"manual","projectIds":[]}
        }}),
    )
    .await;
    assert!(!import.to_string().contains("private-"));
    assert_eq!(
        import["result"]["servers"].as_array().unwrap().len(),
        2,
        "{import}"
    );
    drop(socket);
    terminate(&mut process).await;
    assert!(!std::fs::read_to_string(&log).unwrap().contains("private-"));
    for (path, contents) in sources {
        assert_eq!(
            std::fs::read_to_string(root.path().join(path)).unwrap(),
            contents
        );
    }
    let mut process = start(&data, &log);
    let address = ready(&mut process, &log).await;
    let mut socket = connect(&address, &[METHOD]).await;
    let listed = request(&mut socket, METHOD, json!({"operation":{"action":"list"}})).await;
    assert_eq!(listed["result"], import["result"]);
    drop(socket);
    terminate(&mut process).await;
}
