use super::*;
use provider_native::scripted_model::{ScriptedModel, hold_conversation};

#[tokio::test]
#[ignore = "requires an installed Claude Code CLI; loopback model and temporary configuration"]
async fn installed_claude_holds_a_conversation_and_reopens_it() {
    let model = ScriptedModel::start().await;
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("work");
    std::fs::create_dir(&cwd).unwrap();
    let mut client = ClaudeClient::new(
        std::env::var_os("AIT_SERVER_CLAUDE_BIN").map_or_else(|| "claude".into(), Into::into),
    );
    client.config_dir = Some(root.path().join("config"));
    client.environment = serde_json::from_value(json!({
        "ANTHROPIC_BASE_URL": model.origin(),
        "ANTHROPIC_API_KEY": "loopback-only",
    }))
    .unwrap();
    let mut spec = spec(&cwd);
    spec.config.mode_id = Some("default".to_owned());
    hold_conversation(
        &client,
        &spec,
        r#"Bash {"command":"echo approved > approved.txt","description":"Write a file"}"#,
        &cwd.join("approved.txt"),
        async |session| next_within(session, Duration::from_secs(30)).await.unwrap(),
    )
    .await;
}
