use super::*;

#[test]
fn usage_preserves_buckets_reports_missing_windows_and_rejects_malformed_metrics() {
    let result = usage(&json!({"rateLimitsByLimitId":{"codex":{"planType":"plus","primary":{"usedPercent":105,"resetsAt":1_700_000_000}},"review":{"secondary":{"usedPercent":80}}}})).unwrap();
    assert_eq!(result["windows"][0]["remainingPct"], 0);
    assert_eq!(result["windows"][0]["tone"], "danger");
    assert_eq!(result["windows"][1]["tone"], "warning");
    assert_eq!(result["planLabel"], "plus");
    assert!(result["windows"][0].get("shortLabel").is_none());
    assert_eq!(
        usage(&json!({"rateLimits":{"primary":{"usedPercent":25,"windowDurationMins":300},"secondary":{"usedPercent":30,"windowDurationMins":10080}}})).unwrap()["windows"][0]["shortLabel"],
        "5h"
    );
    assert_eq!(
        usage(&json!({"rateLimits":{}})).unwrap()["status"],
        "unavailable"
    );
    for response in [
        json!({}),
        json!({"rateLimits":{"primary":{"usedPercent":-1}}}),
        json!({"rateLimits":{"primary":{"usedPercent":1,"resetsAt":i64::MAX}}}),
    ] {
        assert!(usage(&response).is_err());
    }
}

#[cfg(unix)]
#[tokio::test]
async fn diagnostics_do_not_expose_private_account_fields() {
    let fixture = crate::testing::Fixture::new();
    std::fs::write(
        fixture.program.with_extension("cwd"),
        fixture.cwd.to_str().unwrap(),
    )
    .unwrap();
    let diagnostic = fixture.client().diagnostic().await.unwrap();
    assert!(diagnostic.contains("ChatGPT login"));
    assert!(!diagnostic.contains("private@example.test"));
    fixture.mode("vertex");
    let diagnostic = fixture.client().diagnostic().await.unwrap();
    assert!(diagnostic.contains("Google Cloud Vertex AI"));
    fixture.mode("normal");
    let result = fixture.client().usage().await.unwrap();
    assert_eq!(result["status"], "available");
    assert_eq!(result["windows"][0]["usedPct"], 25);
    let requests = fixture.requests();
    for method in ["account/read", "account/rateLimits/read"] {
        assert!(requests.iter().any(|request| request["method"] == method));
    }
    let client = CodexClient::new(fixture.root.path().join("missing"));
    assert_eq!(
        client.diagnostic().await.unwrap(),
        "Codex executable: unavailable"
    );
    assert!(client.usage().await.is_err());
}

#[cfg(unix)]
#[tokio::test]
async fn prepared_usage_resolves_identity_before_polling_and_reuses_one_native_process() {
    let fixture = crate::testing::Fixture::new();
    std::fs::write(
        fixture.program.with_extension("cwd"),
        fixture.cwd.to_str().unwrap(),
    )
    .unwrap();
    let client = fixture.client();
    let prepared = client
        .prepare_native_usage_in(fixture.cwd.to_str().unwrap())
        .await
        .unwrap();
    assert!(prepared.identity.is_some());
    assert!(
        !fixture
            .requests()
            .iter()
            .any(|request| request["method"] == "account/rateLimits/read")
    );
    let report = prepared.report.await.unwrap();
    assert_eq!(report["status"], "available");
    assert_eq!(
        fixture
            .requests()
            .iter()
            .filter(|request| request["method"] == "initialize")
            .count(),
        1
    );
}

#[cfg(unix)]
#[tokio::test]
async fn quota_resume_only_uses_the_codex_chat_pool() {
    let fixture = crate::testing::Fixture::new();
    let mut session = fixture
        .client()
        .create_session(&fixture.spec())
        .await
        .unwrap();
    for id in ["codex:primary", "codex:secondary"] {
        assert!(session.is_plan_window(&json!({"id":id})));
    }
    assert!(!session.is_plan_window(&json!({"id":"review:primary"})));
    session.close().await.unwrap();
}
