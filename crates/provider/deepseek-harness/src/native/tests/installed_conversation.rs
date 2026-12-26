use super::*;
use provider_native::scripted_model::{ScriptedModel, hold_conversation};
use std::time::Duration;

#[tokio::test]
#[ignore = "requires an installed DSH CLI via AIT_TEST_DSH_BIN; loopback model and temporary DSH home"]
async fn installed_dsh_holds_a_conversation_and_reopens_it() {
    let model = ScriptedModel::start().await;
    let root = tempfile::tempdir().unwrap();
    let cwd = root.path().join("work");
    std::fs::create_dir(&cwd).unwrap();
    let mut client = DeepSeekHarnessClient::new(
        std::env::var_os("AIT_TEST_DSH_BIN")
            .expect("set AIT_TEST_DSH_BIN")
            .into(),
    );
    client.environment = AgentEnvironment::try_from(BTreeMap::from([
        (
            "DSH_HOME".into(),
            root.path().join("dsh").to_str().unwrap().into(),
        ),
        ("DEEPSEEK_API_KEY".into(), "loopback-only".into()),
        ("DEEPSEEK_BASE_URL".into(), model.origin().into()),
    ]))
    .unwrap();
    let spec = AgentSessionSpec {
        provider: PROVIDER.into(),
        cwd: cwd.to_str().unwrap().into(),
        config: StoredAgentConfig {
            mode_id: Some("read-only".into()),
            ..StoredAgentConfig::default()
        },
        confinement: None,
        prompt_suggestions: false,
        workspace_id: None,
    };
    hold_conversation(
        &client,
        &spec,
        r#"bash {"command":"echo approved > approved.txt","description":"Write a file","sandbox_permissions":"danger-full-access","justification":"Write a file"}"#,
        &cwd.join("approved.txt"),
        async |session| fixture::next_within(session, Duration::from_secs(30)).await,
    )
    .await;
}
