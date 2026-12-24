use std::ffi::OsString;
use std::fs;
use std::path::Path;

use model::ErrorCode;
use provider::mcp_servers::service::McpServers;
use serde_json::{Value, json};

use super::*;

const IDS: [&str; 7] = [
    "opencode",
    "codex",
    "claude",
    "antigravity",
    "minimax-code",
    "omp",
    "pi",
];

/// Management over the real dialects of an isolated `home`, in [`IDS`] order.
fn management(home: &Path) -> McpServers {
    let lookup = |name: &str| (name == "HOME").then(|| OsString::from(home));
    let natives = [
        Box::new(provider_opencode::native_mcp::native_mcp(lookup).unwrap()) as _,
        Box::new(provider_codex::native_mcp::native_mcp(lookup).unwrap()) as _,
        Box::new(provider_claude::native_mcp::native_mcp(lookup).unwrap()) as _,
        Box::new(provider_antigravity::native_mcp::native_mcp(lookup).unwrap()) as _,
        Box::new(provider_minimax::native_mcp::native_mcp(lookup).unwrap()) as _,
        Box::new(provider_omp::native_mcp::OmpServers::new(
            home.join(".omp/agent"),
        )) as _,
        Box::new(provider_pi::native_mcp::native_mcp(lookup).unwrap()) as _,
    ];
    McpServers::new(
        IDS.map(str::to_owned).into_iter().zip(natives).collect(),
        home,
    )
}

#[test]
fn the_adapters_with_editable_configuration_declare_it_in_catalog_order() {
    let root = tempfile::tempdir().unwrap();
    let ids: Vec<_> = configured(root.path(), |_| None)
        .native_mcp()
        .into_iter()
        .map(|(id, _)| id)
        .collect();
    assert!(
        !ids.iter()
            .any(|id| id == "ait-agent" || id == "deepseek-harness")
    );
    assert_eq!(ids, IDS);
}

#[test]
fn a_definition_round_trips_through_every_dialect() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path();
    for directory in [
        ".config/opencode",
        ".codex",
        ".claude",
        ".gemini/antigravity-cli",
        ".minimax",
        ".omp/agent",
        ".pi/agent",
    ] {
        fs::create_dir_all(home.join(directory)).unwrap();
    }
    fs::write(
        home.join(".codex/config.toml"),
        "[mcp_servers.files]\ncommand = \"run\"\nargs = [\"-v\"]\nenv = { K = \"hunter2\" }\n",
    )
    .unwrap();
    let mut service = management(home);
    let mut call = |operation: &str, params: Value| {
        service
            .execute(&format!("agent.mcp.{operation}.request").into(), params)
            .unwrap()
    };

    for id in IDS {
        call(
            "set_enabled",
            json!({"name":"files","provider":id,"enabled":true}),
        );
    }
    let snapshot = call("list", json!({}));
    let server = &snapshot["servers"][0];
    assert_eq!(server["differs"], false, "{snapshot}");
    for cell in server["cells"].as_array().unwrap() {
        assert_eq!(cell["state"], "enabled", "{snapshot}");
    }
    assert!(!snapshot.to_string().contains("hunter2"));

    for id in IDS {
        let disabled = call(
            "set_enabled",
            json!({"name":"files","provider":id,"enabled":false}),
        );
        assert_eq!(disabled["servers"][0]["differs"], false, "{id}");
    }
    let removed = call("remove", json!({"name":"files"}));
    assert_eq!(removed["servers"], json!([]));
}

#[test]
fn a_literal_is_never_copied_to_a_cli_that_would_expand_or_run_it() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path();
    for directory in [".codex", ".pi/agent", ".omp/agent", ".claude"] {
        fs::create_dir_all(home.join(directory)).unwrap();
    }
    fs::write(
        home.join(".codex/config.toml"),
        "[mcp_servers.run]\ncommand = \"x\"\nenv = { K = \"!touch /x\" }\n\
         [mcp_servers.word]\ncommand = \"x\"\nargs = [\"pa$word\"]\n",
    )
    .unwrap();
    let mut service = management(home);
    let mut call = |operation: &str, params: Value| {
        service.execute(&format!("agent.mcp.{operation}.request").into(), params)
    };

    let snapshot = call("list", json!({})).unwrap();
    for server in snapshot["servers"].as_array().unwrap() {
        for cell in server["cells"].as_array().unwrap() {
            let expands = ["omp", "pi"].contains(&cell["provider"].as_str().unwrap());
            assert_eq!(cell["state"] == "unsupported", expands, "{snapshot}");
        }
    }
    for target in ["pi", "omp"] {
        let params = json!({"name": "run", "provider": target, "enabled": true});
        assert_eq!(call("set_enabled", params), Err(ErrorCode::McpUnsupported));
        let params = json!({
            "name": "word", "mode": "update", "source": "codex",
            "providers": ["codex", target],
            "config": {"type": "stdio", "command": "x", "args": ["pa$word"]}
        });
        assert_eq!(call("save", params), Err(ErrorCode::McpUnsupported));
    }
    assert!(!home.join(".pi/agent/mcp.json").exists());

    // One CLI edited from itself, and a definition typed for CLIs that agree, still save.
    let own = json!({
        "name": "word", "mode": "update", "source": "codex", "providers": ["codex"],
        "config": {"type": "stdio", "command": "y", "args": ["pa$word"]}
    });
    call("save", own).unwrap();
    let typed = json!({
        "name": "typed", "mode": "create", "providers": ["pi", "omp"],
        "config": {"type": "stdio", "command": "x", "env": {"K": "$KEY"}}
    });
    call("save", typed).unwrap();
}

#[test]
fn values_a_cli_already_holds_can_be_saved_there_again() {
    let root = tempfile::tempdir().unwrap();
    let home = root.path();
    let source = r#"{"mcpServers":{
        "word":{"command":"x","env":{"ROOT":"$HOME/x"}},
        "base":{"type":"http","url":"${API_BASE:-https://x.test}/mcp","headers":{"A":"1"}}}}"#;
    fs::create_dir_all(home.join(".pi/agent")).unwrap();
    fs::create_dir_all(home.join(".codex")).unwrap();
    fs::write(home.join(".claude.json"), source).unwrap();
    fs::write(
        home.join(".pi/agent/mcp.json"),
        r#"{"mcpServers":{"word":{"command":"x","env":{"ROOT":"$HOME/x"}}}}"#,
    )
    .unwrap();
    let mut service = management(home);
    let mut save = |params: Value| service.execute(&"agent.mcp.save.request".into(), params);

    let word = |providers: Value| {
        json!({"name": "word", "mode": "update", "source": "claude", "providers": providers,
               "config": {"type": "stdio", "command": "y", "env": {"ROOT": null}}})
    };
    save(word(json!(["claude", "pi"]))).unwrap();
    save(word(json!(["pi"]))).unwrap();
    // Codex does not hold it, and would not read it as Pi does.
    assert_eq!(
        save(word(json!(["codex", "pi"]))),
        Err(ErrorCode::McpUnsupported)
    );

    let base = |url: &str| {
        json!({"name": "base", "mode": "update", "source": "claude", "providers": ["claude"],
               "config": {"type": "http", "url": url, "headers": {"A": "2"}}})
    };
    save(base("${API_BASE:-https://x.test}/mcp")).unwrap();
    assert_eq!(save(base("${OTHER}/mcp")), Err(ErrorCode::InvalidMessage));
    let saved = fs::read_to_string(home.join(".claude.json")).unwrap();
    assert!(saved.contains(r#""A":"2""#), "{saved}");
}
