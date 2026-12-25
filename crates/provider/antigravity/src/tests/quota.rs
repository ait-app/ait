use std::path::Path;

use super::*;
use provider::service::agent_manager::AgentManager;
use provider::testing::Manager;

/// Write the native login of `home` as AGY stores it.
fn sign_in(home: &Path, email: &str, access_token: &str) {
    let state = home.join(".gemini/antigravity-cli");
    std::fs::create_dir_all(&state).unwrap();
    std::fs::write(
        state.join("antigravity-oauth-token"),
        json!({"id_token_email":email,"auth_method":"test",
            "token":{"access_token":access_token}})
        .to_string(),
    )
    .unwrap();
}

/// Set one launch variable of the client, keeping the others.
fn with_variable(client: &mut AntigravityClient, name: &str, value: &str) {
    let mut variables = client
        .environment
        .entries()
        .map(|(key, value)| (key.to_owned(), value.to_owned()))
        .collect::<BTreeMap<_, _>>();
    variables.insert(name.to_owned(), value.to_owned());
    client.environment = AgentEnvironment::try_from(variables).unwrap();
}

/// Point the client's `HOME` at `home`, keeping its other launch variables.
fn with_home(client: &mut AntigravityClient, home: &Path) {
    with_variable(client, "HOME", home.to_str().unwrap());
}

fn manager(directory: &TempDir, client: AntigravityClient) -> Manager {
    let mut manager = Manager::new(AgentManager::new(Box::new(
        persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry::new(
            directory.path().join("agents.json"),
        ),
    )));
    manager.register(Box::new(client)).unwrap();
    manager
}

fn count(calls: &[Value], args: &[&str]) -> usize {
    calls
        .iter()
        .filter(|call| call["args"] == json!(args))
        .count()
}

const USAGE: [&str; 3] = ["usage", "--output-format", "json"];

/// Quota reads start only the usage subcommand (the fixture does not log its version probe):
/// nothing that can sign in.
fn assert_headless(calls: &[Value]) {
    for call in calls {
        assert_eq!(call["args"], json!(USAGE), "{call}");
    }
}

#[tokio::test]
async fn signed_in_host_quota_is_cached_and_read_by_the_usage_subcommand() {
    let (directory, mut client, _) = fixture();
    let home = directory.path().join("host-home");
    sign_in(&home, "host@example.invalid", "first-test");
    with_home(&mut client, &home);
    let manager = manager(&directory, client);

    let first = manager.usage(None, Some(PROVIDER), false).await.unwrap();
    assert_eq!(first["providers"][0]["status"], "available");
    assert_eq!(count(&logs(&directory), &USAGE), 1);

    let started = logs(&directory).len();
    let cached = manager.usage(None, Some(PROVIDER), false).await.unwrap();
    assert_eq!(cached["providers"][0], first["providers"][0]);
    assert_eq!(
        logs(&directory).len(),
        started,
        "a cached read starts no process"
    );

    manager.usage(None, Some(PROVIDER), true).await.unwrap();
    assert_eq!(count(&logs(&directory), &USAGE), 2);

    sign_in(&home, "host@example.invalid", "refreshed-test");
    let refreshed = manager.usage(None, Some(PROVIDER), false).await.unwrap();
    assert_eq!(refreshed["providers"][0]["status"], "available");
    assert_eq!(count(&logs(&directory), &USAGE), 3, "rewritten login");
    assert_headless(&logs(&directory));
}

#[tokio::test]
async fn host_quota_without_a_saved_login_is_read_again_on_every_read() {
    let (directory, mut client, _) = fixture();
    with_home(&mut client, &directory.path().join("signed-out-home"));
    let manager = manager(&directory, client);
    for _ in 0..2 {
        let report = manager.usage(None, Some(PROVIDER), false).await.unwrap();
        assert_eq!(report["providers"][0]["status"], "available");
    }
    assert_eq!(count(&logs(&directory), &USAGE), 2);
    assert_headless(&logs(&directory));
}

#[tokio::test]
async fn cli_without_the_usage_subcommand_reports_no_quota_and_starts_no_query() {
    let (directory, mut client, _) = fixture();
    with_variable(&mut client, "AGY_ACP_VERSION", "1.5.21");

    let report = client.usage().await.unwrap();

    assert_eq!(report["status"], "unavailable");
    assert_eq!(report["windows"], json!([]));
    assert_eq!(report["problem"]["kind"], "no_quota");
    let detail = report["problem"]["detail"].as_str().unwrap();
    assert!(detail.contains("1.5.22"), "{detail}");
    assert!(
        !directory.path().join("requests.jsonl").exists(),
        "no query starts"
    );
}

#[tokio::test]
async fn logged_in_antigravity_host_and_session_quotas_use_native_command() {
    let (directory, mut client, spec) = fixture();
    with_home(&mut client, &directory.path().join("signed-out-home"));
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
    assert_eq!(logs(&directory).len(), query_count + 1);
    manager.usage(None, Some(PROVIDER), true).await.unwrap();
    assert_eq!(logs(&directory).len(), query_count + 2);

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
        .filter(|call| call["args"][0] == "usage")
        .collect();
    assert_eq!(quota_calls.len(), 5);
    assert_eq!(quota_calls[3]["cwd"], spec.cwd);
    for call in quota_calls {
        assert_eq!(call["args"], json!(USAGE));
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
