use super::*;
use crate::native::presets::{PERMISSION, PREFIX};
use provider_native::scripted_model::{ScriptedModel, hold_conversation};
use serde_json::json;
use std::time::Duration;

/// The same command as each built-in mode runs it: directly, or inside an Agent Mode program.
const CALLS: [(&str, &str); 2] = [
    (
        "standard",
        r#"bash {"command":"echo approved > approved.txt","description":"Write a file","sandbox_permissions":"danger-full-access","justification":"Write a file"}"#,
    ),
    (
        "ptc",
        r#"run_code {"code":"await tools.bash({command:'echo approved > approved.txt',description:'Write a file',sandbox_permissions:'danger-full-access',justification:'Write a file'})","description":"Write a file"}"#,
    ),
];

/// Uses every built-in mode the CLI lists, because releases differ in which one is the default and
/// which ones they turn off.
#[tokio::test]
#[ignore = "requires an installed DSH CLI via AIT_TEST_DSH_BIN; loopback model and temporary DSH home"]
async fn installed_dsh_holds_a_conversation_and_reopens_it() {
    let model = ScriptedModel::start().await;
    let root = tempfile::tempdir().unwrap();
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
    let offered = client
        .discover(root.path().to_str().unwrap())
        .await
        .unwrap()
        .modes;
    let listed = |mode: &str| {
        let id = format!("{PREFIX}{mode}");
        offered.iter().any(|option| option["id"] == id)
    };
    assert!(listed("ptc"), "Agent Mode should be offered: {offered:?}");
    for (mode, call) in CALLS.into_iter().filter(|(mode, _)| listed(mode)) {
        let cwd = root.path().join(mode);
        std::fs::create_dir(&cwd).unwrap();
        let spec = AgentSessionSpec {
            provider: PROVIDER.into(),
            cwd: cwd.to_str().unwrap().into(),
            config: StoredAgentConfig {
                mode_id: Some(format!("{PREFIX}{mode}")),
                feature_values: Some(BTreeMap::from([(
                    PERMISSION.to_owned(),
                    json!("read-only"),
                )])),
                ..StoredAgentConfig::default()
            },
            confinement: None,
            prompt_suggestions: false,
            workspace_id: None,
        };
        hold_conversation(
            &client,
            &spec,
            call,
            &cwd.join("approved.txt"),
            async |session| fixture::next_within(session, Duration::from_secs(30)).await,
        )
        .await;
    }
}
