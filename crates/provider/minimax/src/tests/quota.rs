//! Exercise the installed-package boundary without signing in or contacting `MiniMax`.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

use provider::testing::{Workbench, request};

use super::*;

fn login(root: &Path, generation: u64) {
    let directory = root.join("auth/prod/cn/mcode-public");
    fs::create_dir_all(&directory).unwrap();
    fs::write(
        directory.join("auth-state.json"),
        json!({"status":"authenticated","region":"cn","storeKind":"file",
            "generation":generation,"expiresAtMs":4_000_000_000_000_i64})
        .to_string(),
    )
    .unwrap();
}

fn installed() -> (tempfile::TempDir, MiniMaxClient, AgentSessionSpec) {
    let (root, mut client, spec) = fixture();
    let path = root.path();
    let cli = path.join("cli.js");
    fs::copy(&client.program, &cli).unwrap();
    std::os::unix::fs::symlink(cli, path.join("mcode")).unwrap();
    client.program = path.join("mcode");
    client.environment = AgentEnvironment::try_from(BTreeMap::from([
        ("MINIMAX_DATA_DIR".into(), spec.cwd.clone()),
        ("MAVIS_REGION".into(), "cn".into()),
    ]))
    .unwrap();
    login(path, 1);
    fs::write(
        path.join("package.json"),
        json!({"name":"@minimax-ai/code","version":"0.8.8","type":"module",
            "bin":{"mcode":"./cli.js"}})
        .to_string(),
    )
    .unwrap();
    let chunks = path.join("chunks");
    fs::create_dir(&chunks).unwrap();
    fs::write(
        chunks.join("data-dir-TEST.js"),
        "export function prepareTuiDataDir() { return process.env.MINIMAX_DATA_DIR; }",
    )
    .unwrap();
    fs::write(
        chunks.join("lifecycle-TEST.js"),
        r#"import { readFileSync, appendFileSync } from "node:fs";
export function createTuiRuntime({dataDir, workspaceDir}) {
    return {adapter: {getAccountStatus(session, options) {
        if (session || !options.includeMembership || !options.forceRefresh) throw Error();
        appendFileSync(dataDir + "/queries", JSON.stringify([workspaceDir,
            process.env.AIT_WORKSPACE_ID]) + "\n");
        return JSON.parse(readFileSync(dataDir + "/status.json"));
    }}};
}
export function shutdownTuiRuntime() {}"#,
    )
    .unwrap();
    fs::write(
        path.join("status.json"),
        json!({
            "managedTokenPresent":true, "tokenPlanQuotaState":"available",
            "tokenPlanSummary":{"tier":"M Plan","creditBalance":"3.5"},
            "tokenPlanQuota":{"fiveHour":{"unlimited":true},
                "weekly":{"remainingPercent":62.5,"resetAtMs":1_800_000_000_000_i64}},
            "identity":{"email":"private@example.invalid"}
        })
        .to_string(),
    )
    .unwrap();
    (root, client, spec)
}

#[tokio::test]
async fn subscription_list_shows_weekly_only_and_refreshes_per_login() {
    let (root, client, _) = installed();
    let bench = Workbench::new();
    let (execution, _) = provider::testing::worker(
        &bench,
        model::creation::Creations::default(),
        Box::new(client),
    );
    let list = |force| {
        request(
            &execution,
            "provider.usage.list.request",
            json!({"forceRefresh":force,"providerId":PROVIDER}),
        )
    };
    let result = list(false).await;
    let providers = result["providers"].as_array().unwrap();
    assert_eq!(providers.len(), 1);
    let report = &providers[0];
    assert_eq!(report["status"], "available");
    assert_eq!(report["displayName"], "MiniMax Code");
    assert_eq!(report["planLabel"], "M Plan");
    assert_eq!(report["balances"][0]["remaining"], 3.5);
    assert!(!report.to_string().contains("private"));
    assert_eq!(report["windows"].as_array().unwrap().len(), 1);
    let weekly = &report["windows"][0];
    assert_eq!(weekly["id"], "weekly");
    assert_eq!(weekly["summary"], true);
    assert_eq!(weekly["usedPct"], 37.5);
    assert_eq!(weekly["remainingPct"], 62.5);
    assert_eq!(weekly["resetsAt"], "2027-01-15T08:00:00Z");

    fs::write(root.path().join("status.json"), "invalid").unwrap();
    assert_eq!(list(false).await["providers"][0], *report);
    let failed = list(true).await;
    assert_eq!(failed["providers"][0]["status"], "error");
    assert!(failed["providers"][0]["lastSuccessful"].is_object());
    login(root.path(), 2);
    let switched = list(false).await;
    assert_eq!(switched["providers"][0]["status"], "error");
    assert!(switched["providers"][0].get("lastSuccessful").is_none());
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn live_quota_stays_with_the_launch_login_and_leaves_acp_idle() {
    let (root, client, mut spec) = installed();
    spec.workspace_id = Some("test-workspace".into());
    let mut session = client.create_session(&spec).await.unwrap();
    {
        let prepared = session.prepare_account_usage().await.unwrap();
        assert!(prepared.identity.is_some());
        assert!(!root.path().join("queries").exists());
        assert_eq!(prepared.report.await.unwrap()["status"], "available");
    }
    let log = fs::read_to_string(root.path().join("queries")).unwrap();
    let call: Value = serde_json::from_str(&log).unwrap();
    assert_eq!(
        Path::new(call[0].as_str().unwrap()),
        root.path().canonicalize().unwrap()
    );
    assert_eq!(call[1], "test-workspace");
    login(root.path(), 2);
    assert_eq!(
        session.account_usage().await,
        Err(AgentSessionError::Unavailable)
    );
    assert_eq!(
        fs::read_to_string(root.path().join("queries")).unwrap(),
        log
    );
    session.close().await.unwrap();
    assert!(
        !fs::read_to_string(root.path().join("requests.jsonl"))
            .unwrap()
            .contains("session/prompt")
    );
}

#[tokio::test]
async fn workspace_read_uses_the_selected_installation_and_rechecks_the_login() {
    let (root, mut client, spec) = installed();
    let path = std::env::join_paths(
        std::iter::once(root.path().to_owned())
            .chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let mut env: BTreeMap<_, _> = client
        .environment
        .entries()
        .map(|(name, value)| (name.to_owned(), value.to_owned()))
        .collect();
    env.insert("PATH".to_owned(), path.into_string().unwrap());
    client.environment = AgentEnvironment::try_from(env).unwrap();
    client.program = PathBuf::from("mcode");
    let prepared = client.prepare_usage_in(&spec.cwd).await.unwrap();
    assert_eq!(
        prepared.identity,
        client.usage_cache_key_in(&spec.cwd).await
    );
    login(root.path(), 3);
    assert_eq!(prepared.report.await, Err(AgentSessionError::Failed));
    let calls = fs::read_to_string(root.path().join("queries")).unwrap();
    let call: Value = serde_json::from_str(&calls).unwrap();
    assert_eq!(
        Path::new(call[0].as_str().unwrap()),
        root.path().canonicalize().unwrap()
    );
    assert!(call[1].is_null());
    fs::write(
        root.path().join("package.json"),
        r#"{"name":"another-package"}"#,
    )
    .unwrap();
    assert_eq!(client.usage().await, Err(AgentSessionError::Unavailable));
}

#[tokio::test]
async fn missing_or_malformed_profile_login_disables_reuse() {
    let (root, mut client, _) = installed();
    client.environment = AgentEnvironment::try_from(BTreeMap::from([
        ("HOME".into(), root.path().to_str().unwrap().to_owned()),
        ("MINIMAX_PROFILE".into(), "work".into()),
        ("MAVIS_REGION".into(), "cn".into()),
    ]))
    .unwrap();
    let profile = root.path().join(".minimax-work");
    assert!(client.usage_cache_key().await.is_none());
    login(&profile, 1);
    assert!(client.usage_cache_key().await.is_some());
    let state = profile.join("auth/prod/cn/mcode-public/auth-state.json");
    for invalid in ["bad".to_owned(), "{}".to_owned(), "x".repeat(8193)] {
        fs::write(&state, invalid).unwrap();
        assert!(client.usage_cache_key().await.is_none());
    }
}
