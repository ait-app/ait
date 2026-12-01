use super::*;
use provider::service::agent_manager::AgentManager;
use provider::testing::Manager;

#[tokio::test]
async fn logged_in_antigravity_host_and_session_quotas_use_native_command() {
    let (directory, client, spec) = fixture();
    let mut manager = Manager::new(AgentManager::new(Box::new(
        persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry::new(
            directory.path().join("agents.json"),
        ),
    )));
    manager.register(Box::new(client)).unwrap();
    let report = manager.usage(None, Some(PROVIDER), true).await.unwrap();
    let host = &report["providers"][0];
    assert_eq!(host["status"], "available", "{host}");
    assert_eq!(host["windows"].as_array().unwrap().len(), 4);
    assert_eq!(host["windows"][0]["id"], "gemini-weekly");
    assert_eq!(host["windows"][0]["remainingPct"], 75.0);
    assert_eq!(host["windows"][0]["usedPct"], 25.0);
    assert_eq!(host["windows"][0]["label"], "Gemini Models · Weekly");
    assert_eq!(host["windows"][1]["shortLabel"], "5h");
    let query_count = logs(&directory).len();
    let refreshed = manager.usage(None, Some(PROVIDER), false).await.unwrap();
    let current = &refreshed["providers"][0];
    assert_eq!(current["status"], "available");
    assert_eq!(current["windows"], host["windows"]);
    assert!(current["successfulAt"].is_string());
    assert!(current.get("lastSuccessful").is_none());
    assert_eq!(logs(&directory).len(), query_count + 2);
    manager.usage(None, Some(PROVIDER), true).await.unwrap();
    assert_eq!(logs(&directory).len(), query_count + 4);

    let session_home = directory.path().join("session-home");
    let native_state = session_home.join(".gemini/antigravity-cli");
    std::fs::create_dir_all(&native_state).unwrap();
    std::fs::write(
        native_state.join("antigravity-oauth-token"),
        json!({"id_token_email":"session@example.invalid","auth_method":"test", "token":{}})
            .to_string(),
    )
    .unwrap();
    let environment = AgentEnvironment::try_from(BTreeMap::from([
        ("HOME".into(), session_home.to_str().unwrap().to_owned()),
        ("AGY_FIXTURE_REMAINING".into(), "0.25".into()),
        (
            "AGY_FIXTURE_LOG".into(),
            directory
                .path()
                .join("requests.jsonl")
                .to_str()
                .unwrap()
                .into(),
        ),
    ]))
    .unwrap();
    manager
        .create_with_environment("quota-agent", &spec, &environment)
        .await
        .unwrap();
    let agent = manager
        .usage(Some("quota-agent"), Some(PROVIDER), true)
        .await
        .unwrap();
    assert_eq!(agent["providers"][0]["status"], "available");
    assert_eq!(agent["providers"][0]["windows"][0]["remainingPct"], 25.0);
    let host_again = manager.usage(None, Some(PROVIDER), true).await.unwrap();
    assert_eq!(
        host_again["providers"][0]["windows"][0]["remainingPct"],
        75.0
    );
    manager.close_all().await.unwrap();
    let stopped = manager
        .usage(Some("quota-agent"), Some(PROVIDER), true)
        .await
        .unwrap();
    assert_eq!(stopped["providers"], json!([]));
    let calls = logs(&directory);
    assert!(calls.iter().all(|call| call.get("input").is_none()));
    let quota_calls: Vec<_> = calls
        .iter()
        .filter(|call| call["args"][0] == "--print")
        .collect();
    assert_eq!(quota_calls.len(), 5);
    assert_eq!(quota_calls[3]["cwd"], spec.cwd);
    for call in quota_calls {
        assert_eq!(
            call["args"],
            json!(["--print", "/usage", "--output-format", "json"])
        );
    }
}

#[tokio::test]
async fn quota_query_failures_are_bounded_and_never_expose_native_error_text() {
    for scenario in [
        "quota-auth-error",
        "quota-error",
        "malformed",
        "oversized",
        "hung",
    ] {
        let (directory, mut client, _) = fixture();
        client.environment = AgentEnvironment::try_from(BTreeMap::from([(
            "AGY_FIXTURE_SCENARIO".into(),
            scenario.into(),
        )]))
        .unwrap();
        if scenario == "hung" {
            client.deadline = Duration::from_millis(100);
        }
        let mut manager = Manager::new(AgentManager::new(Box::new(
            persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry::new(
                directory.path().join("agents.json"),
            ),
        )));
        manager.register(Box::new(client)).unwrap();
        let report = tokio::time::timeout(
            Duration::from_secs(3),
            manager.usage(None, Some(PROVIDER), true),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(report["providers"][0]["status"], "error", "{scenario}");
        assert!(!report.to_string().contains("fixture-secret"));
        assert_eq!(report["providers"][0]["windows"], json!([]));
    }
    let (_directory, mut client, _) = fixture();
    client.environment = AgentEnvironment::try_from(BTreeMap::from([(
        "AGY_FIXTURE_SCENARIO".into(),
        "quota-empty".into(),
    )]))
    .unwrap();
    let report = client.usage().await.unwrap();
    assert_eq!(report["status"], "unavailable");
    assert!(
        !report["problem"]["detail"]
            .as_str()
            .unwrap()
            .contains("Sign in")
    );
}

#[tokio::test]
async fn live_usage_never_relabels_a_running_writer_after_native_account_switch() {
    let (directory, mut client, spec) = fixture();
    let state = directory.path().join(".gemini/antigravity-cli");
    std::fs::create_dir_all(&state).unwrap();
    let token = state.join("antigravity-oauth-token");
    let account =
        |email: &str| json!({"id_token_email":email,"auth_method":"test", "token":{}}).to_string();
    std::fs::write(&token, account("first@example.invalid")).unwrap();
    let mut variables = client
        .environment
        .entries()
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect::<BTreeMap<_, _>>();
    variables.insert("HOME".into(), directory.path().to_str().unwrap().to_owned());
    client.environment = AgentEnvironment::try_from(variables).unwrap();
    let mut session = client.create_session(&spec).await.unwrap();
    let before = session.prepare_account_usage().await.unwrap().identity;
    assert!(before.is_some());
    std::fs::write(&token, account("second@example.invalid")).unwrap();
    let calls = logs(&directory).len();
    assert_eq!(
        session.prepare_account_usage().await.unwrap_err(),
        AgentSessionError::Unavailable
    );
    assert_eq!(
        logs(&directory).len(),
        calls,
        "must reject before polling another account"
    );
    session.close().await.unwrap();
}
