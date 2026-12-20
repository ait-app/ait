use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use axum::Router;
use axum::http::{HeaderMap, StatusCode};
use axum::routing::get;
use chrono::{DateTime, TimeZone, Utc};
use secrecy::{ExposeSecret, SecretString};
use serde_json::json;
use tempfile::tempdir;
use tokio::net::TcpListener;

use super::{
    MAX_RESPONSE_BYTES, fetch_from, is_go_plan_window, login_key, parse_auth_export,
    parse_auth_file, prepare, project, retry_after_timestamp,
};
use crate::client::OpenCodeClient;
use provider_core::ports::agent_session::AgentSessionError;

fn fixed_now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 20, 12, 0, 0)
        .single()
        .expect("valid timestamp")
}

async fn spawn_mock_server(app: Router) -> String {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind loopback");
    let addr = listener.local_addr().expect("local addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    format!("http://{addr}/zen/go/v1/usage")
}

#[cfg(unix)]
fn write_executable(path: &Path, body: &str) {
    use std::os::unix::fs::PermissionsExt;

    std::fs::write(path, body).expect("write script");
    std::fs::set_permissions(path, std::fs::Permissions::from_mode(0o755)).expect("chmod script");
}

#[cfg(unix)]
fn isolated_client(program: PathBuf, home: &Path, endpoint: Option<String>) -> OpenCodeClient {
    let mut client = OpenCodeClient::new(program);
    let home_str = home.to_string_lossy().into_owned();
    client
        .environment
        .insert("XDG_DATA_HOME".to_owned(), home_str.clone());
    client.environment.insert("HOME".to_owned(), home_str);
    client
        .environment
        .insert("OPENCODE_GO_API_KEY".to_owned(), String::new());
    client
        .environment
        .insert("OPENCODE_API_KEY".to_owned(), String::new());
    client.usage_endpoint = endpoint;
    client
}

#[test]
fn parse_auth_export_prefers_opencode_go_and_extracts_oauth_metadata() {
    let now = fixed_now();
    let future_ms = (now + chrono::TimeDelta::hours(2)).timestamp_millis();
    let raw = json!([
        {
            "integrationID": "opencode",
            "active": true,
            "value": {
                "type": "oauth",
                "access": "st_general",
                "expires": future_ms,
                "metadata": { "email": "general@example.com" }
            }
        },
        {
            "integrationID": "opencode-go",
            "active": false,
            "value": { "type": "api", "key": "sk_inactive" }
        },
        {
            "integrationID": "opencode-go",
            "active": true,
            "value": {
                "type": "oauth",
                "access": "st_go_active",
                "expires": future_ms,
                "metadata": { "email": "go@example.com" }
            }
        }
    ])
    .to_string();

    let cred = parse_auth_export(&raw, now).expect("should resolve opencode-go");
    assert_eq!(cred.token.expose_secret(), "st_go_active");
    assert_eq!(cred.account_label.as_deref(), Some("go@example.com"));
    assert!(cred.expired_at.is_none());
}

#[test]
fn parse_auth_export_marks_expired_oauth_token() {
    let now = fixed_now();
    let past_ms = (now - chrono::TimeDelta::minutes(5)).timestamp_millis();
    let raw = json!([
        {
            "integrationID": "opencode",
            "active": true,
            "value": {
                "type": "oauth",
                "access": "st_expired",
                "expires": past_ms,
                "metadata": { "email": "user@example.com" }
            }
        }
    ])
    .to_string();

    let cred = parse_auth_export(&raw, now).expect("should resolve expired credential");
    assert_eq!(cred.token.expose_secret(), "st_expired");
    assert_eq!(cred.expired_at.as_deref(), Some("2026-12-20T11:55:00Z"));
}

#[test]
fn parse_auth_export_distinguishes_malformed_from_missing_credentials() {
    let now = fixed_now();
    assert_eq!(
        parse_auth_export("not json", now).err(),
        Some(AgentSessionError::Failed)
    );
    assert_eq!(
        parse_auth_export("[]", now).err(),
        Some(AgentSessionError::Unavailable)
    );
}

#[test]
fn parse_auth_file_falls_back_from_opencode_go_to_opencode() {
    let now = fixed_now();
    let bytes = serde_json::to_vec(&json!({
        "opencode": { "type": "api", "key": "sk_from_file" }
    }))
    .expect("json bytes");

    let cred = parse_auth_file(&bytes, now).expect("should resolve opencode api key");
    assert_eq!(cred.token.expose_secret(), "sk_from_file");
    assert!(cred.account_label.is_none());

    assert!(parse_auth_file(b"{}", now).is_none());
}

#[test]
fn project_maps_all_windows_and_tones() {
    let native = json!({
        "usage": {
            "rolling": { "status": "ok", "percent": 12.5, "resetsAt": "2026-12-20T17:00:00.000Z" },
            "weekly": { "status": "ok", "percent": 75, "resetsAt": "2026-12-21T00:00:00.000Z" },
            "monthly": { "status": "limited", "percent": 95, "resetsAt": "2027-01-19T12:43:56.000Z" }
        }
    });

    let report = project(&native, Some("dev@example.com")).expect("valid projection");
    assert_eq!(report["providerId"], "opencode");
    assert_eq!(report["displayName"], "OpenCode");
    assert_eq!(report["planLabel"], "Go");
    assert_eq!(report["status"], "available");
    assert_eq!(report["accountLabel"], "dev@example.com");
    assert_eq!(report["sourceLabel"], "OpenCode Go");

    let windows = report["windows"].as_array().expect("windows array");
    assert_eq!(windows.len(), 3);

    assert_eq!(windows[0]["id"], "rolling");
    assert_eq!(windows[0]["shortLabel"], "5h");
    assert_eq!(windows[0]["summary"], true);
    assert_eq!(windows[0]["usedPct"], 12.5);
    assert_eq!(windows[0]["remainingPct"], 87.5);
    assert_eq!(windows[0]["tone"], "ok");
    assert_eq!(windows[0]["resetsAt"], "2026-12-20T17:00:00Z");

    assert_eq!(windows[1]["id"], "weekly");
    assert_eq!(windows[1]["shortLabel"], "wk");
    assert_eq!(windows[1]["summary"], false);
    assert_eq!(windows[1]["tone"], "warning");

    assert_eq!(windows[2]["id"], "monthly");
    assert_eq!(windows[2]["shortLabel"], "mo");
    assert_eq!(windows[2]["summary"], false);
    assert_eq!(windows[2]["tone"], "danger");
}

#[test]
fn project_rejects_empty_or_out_of_range_windows() {
    assert_eq!(
        project(&json!({"usage": {}}), None),
        Err(AgentSessionError::Failed)
    );
    assert_eq!(
        project(&json!({"usage": {"rolling": {"percent": 101}}}), None),
        Err(AgentSessionError::Failed)
    );
    assert_eq!(
        project(&json!({"usage": {"rolling": {"percent": -1}}}), None),
        Err(AgentSessionError::Failed)
    );
}

#[test]
fn parse_auth_export_rejects_control_characters_in_token() {
    let now = fixed_now();
    let raw = json!([
        {
            "integrationID": "opencode",
            "active": true,
            "value": { "type": "api", "key": "sk_bad\r\nX-Injected: 1" }
        }
    ])
    .to_string();
    assert_eq!(
        parse_auth_export(&raw, now).err(),
        Some(AgentSessionError::Unavailable)
    );
}

#[test]
fn identity_changes_when_oauth_token_expires() {
    let before = fixed_now();
    let expires_at = before + chrono::TimeDelta::minutes(10);
    let after = expires_at + chrono::TimeDelta::seconds(1);
    let raw = json!([
        {
            "integrationID": "opencode",
            "active": true,
            "value": {
                "type": "oauth",
                "access": "st_same_token",
                "expires": expires_at.timestamp_millis()
            }
        }
    ])
    .to_string();

    let active_cred = parse_auth_export(&raw, before).expect("active");
    let expired_cred = parse_auth_export(&raw, after).expect("expired");
    assert_ne!(active_cred.identity(), expired_cred.identity());
}

#[test]
fn retry_after_parses_numeric_and_clamps_rfc2822_dates() {
    let now = fixed_now();
    let mut headers = HeaderMap::new();
    headers.insert(
        reqwest::header::RETRY_AFTER,
        reqwest::header::HeaderValue::from_static("120"),
    );
    assert_eq!(
        retry_after_timestamp(&headers, now).as_deref(),
        Some("2026-12-20T12:02:00Z")
    );

    headers.insert(
        reqwest::header::RETRY_AFTER,
        reqwest::header::HeaderValue::from_static("Thu, 01 Jan 2099 00:00:00 GMT"),
    );
    assert_eq!(
        retry_after_timestamp(&headers, now).as_deref(),
        Some("2026-12-21T12:00:00Z")
    );

    headers.insert(
        reqwest::header::RETRY_AFTER,
        reqwest::header::HeaderValue::from_static("Sun, 20 Dec 2026 11:00:00 GMT"),
    );
    assert_eq!(retry_after_timestamp(&headers, now), None);
}

#[tokio::test]
async fn fetch_from_reads_usage_and_sends_bearer_token() {
    let calls = Arc::new(AtomicUsize::new(0));
    let seen_calls = calls.clone();
    let app = Router::new().route(
        "/zen/go/v1/usage",
        get(move |headers: HeaderMap| {
            let seen_calls = seen_calls.clone();
            async move {
                seen_calls.fetch_add(1, Ordering::SeqCst);
                let auth = headers
                    .get("authorization")
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default();
                if auth != "Bearer st_test_secret" {
                    return (StatusCode::UNAUTHORIZED, "bad token".to_owned());
                }
                (
                    StatusCode::OK,
                    json!({
                        "usage": {
                            "rolling": {"status": "ok", "percent": 0, "resetsAt": "2026-12-20T15:00:00.000Z"},
                            "weekly": {"status": "ok", "percent": 68, "resetsAt": "2026-12-21T00:00:00.000Z"},
                            "monthly": {"status": "ok", "percent": 29, "resetsAt": "2027-01-19T12:43:56.000Z"}
                        }
                    })
                    .to_string(),
                )
            }
        }),
    );

    let url = spawn_mock_server(app).await;
    let token = SecretString::from("st_test_secret".to_owned());
    let report = fetch_from(&token, Some("a@b.com"), &url, Duration::from_secs(5), false)
        .await
        .expect("should succeed");

    assert_eq!(calls.load(Ordering::SeqCst), 1);
    assert_eq!(report["status"], "available");
    assert_eq!(report["planLabel"], "Go");
    assert_eq!(report["windows"][1]["usedPct"], 68.0);
    assert_eq!(report["windows"][1]["remainingPct"], 32.0);

    let downgraded = fetch_from(&token, None, &url, Duration::from_secs(5), true).await;
    assert_eq!(downgraded, Err(AgentSessionError::Failed));
}

#[tokio::test]
async fn fetch_from_maps_auth_rejection_not_found_and_rate_limit() {
    let app = Router::new()
        .route(
            "/401",
            get(|| async { (StatusCode::UNAUTHORIZED, "secret upstream error body") }),
        )
        .route(
            "/404",
            get(|| async { (StatusCode::NOT_FOUND, "not subscribed") }),
        )
        .route(
            "/429",
            get(|| async {
                let mut headers = HeaderMap::new();
                headers.insert("retry-after", "60".parse().expect("header"));
                (StatusCode::TOO_MANY_REQUESTS, headers, "slow down")
            }),
        )
        .route(
            "/redirect",
            get(|| async {
                let mut headers = HeaderMap::new();
                headers.insert(
                    "location",
                    "https://example.invalid".parse().expect("header"),
                );
                (StatusCode::FOUND, headers, "")
            }),
        )
        .route(
            "/oversized",
            get(|| async { (StatusCode::OK, "x".repeat(MAX_RESPONSE_BYTES + 16)) }),
        );

    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind loopback");
    let addr = listener.local_addr().expect("local addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");
    let token = SecretString::from("st_token".to_owned());

    let rejected = fetch_from(
        &token,
        None,
        &format!("{base}/401"),
        Duration::from_secs(5),
        false,
    )
    .await
    .expect("401 returns visible error report");
    assert_eq!(rejected["status"], "error");
    assert_eq!(rejected["problem"]["kind"], "rejected");
    assert_eq!(rejected["problem"]["status"], 401);
    assert!(
        rejected["error"]
            .as_str()
            .is_some_and(|msg| msg.contains("opencode auth login"))
    );
    assert!(!rejected.to_string().contains("secret upstream error body"));

    let not_found = fetch_from(
        &token,
        None,
        &format!("{base}/404"),
        Duration::from_secs(5),
        false,
    )
    .await;
    assert_eq!(not_found, Err(AgentSessionError::Unavailable));

    let limited = fetch_from(
        &token,
        None,
        &format!("{base}/429"),
        Duration::from_secs(5),
        false,
    )
    .await
    .expect("429 returns rate limited error report");
    assert_eq!(limited["status"], "error");
    assert!(limited["nextRefreshAt"].as_str().is_some());

    let redirected = fetch_from(
        &token,
        None,
        &format!("{base}/redirect"),
        Duration::from_secs(5),
        false,
    )
    .await;
    assert_eq!(redirected, Err(AgentSessionError::Failed));

    let oversized = fetch_from(
        &token,
        None,
        &format!("{base}/oversized"),
        Duration::from_secs(5),
        false,
    )
    .await;
    assert_eq!(oversized, Err(AgentSessionError::Failed));
}

#[cfg(unix)]
#[tokio::test]
async fn prepare_reads_auth_file_for_opencode_v1_and_short_circuits_expired_oauth() {
    let dir = tempdir().expect("tempdir");
    let fake_bin = dir.path().join("opencode-v1");
    write_executable(
        &fake_bin,
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"1.4.0\"; exit 0; fi\nexit 1\n",
    );
    let opencode_dir = dir.path().join("opencode");
    tokio::fs::create_dir_all(&opencode_dir)
        .await
        .expect("create opencode dir");
    let past_ms = (Utc::now() - chrono::TimeDelta::hours(1)).timestamp_millis();
    let auth_payload = json!({
        "opencode": {
            "type": "oauth",
            "access": "st_expired_local",
            "expires": past_ms,
            "metadata": { "email": "expired@example.com" }
        }
    });
    tokio::fs::write(
        opencode_dir.join("auth.json"),
        serde_json::to_vec(&auth_payload).expect("serialize"),
    )
    .await
    .expect("write auth.json");

    let client = isolated_client(fake_bin, dir.path(), None);
    assert!(login_key(&client).is_none());

    let prepared = prepare(&client, None).await.expect("prepare succeeds");
    assert!(prepared.identity.is_some());
    let report = prepared.report.await.expect("expired report");
    assert_eq!(report["status"], "error");
    assert_eq!(report["problem"]["kind"], "expired");
    assert_eq!(report["accountLabel"], "expired@example.com");
}

#[tokio::test]
async fn prepare_returns_unavailable_when_no_credentials_exist() {
    let dir = tempdir().expect("tempdir");
    let mut client = OpenCodeClient::new(PathBuf::from("/nonexistent-opencode-bin"));
    client.environment.insert(
        "XDG_DATA_HOME".to_owned(),
        dir.path().to_string_lossy().into_owned(),
    );
    client
        .environment
        .insert("HOME".to_owned(), dir.path().to_string_lossy().into_owned());
    client
        .environment
        .insert("OPENCODE_GO_API_KEY".to_owned(), String::new());
    client
        .environment
        .insert("OPENCODE_API_KEY".to_owned(), String::new());

    assert!(login_key(&client).is_none());
    let err = prepare(&client, None).await.unwrap_err();
    assert_eq!(err, AgentSessionError::Unavailable);
}

#[cfg(unix)]
#[tokio::test]
async fn transient_v2_export_failure_never_falls_back_to_stale_auth_file() {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    let dir = tempdir().expect("tempdir");
    // Place stale account B in legacy auth.json.
    let opencode_dir = dir.path().join("opencode");
    tokio::fs::create_dir_all(&opencode_dir)
        .await
        .expect("create opencode dir");
    tokio::fs::write(
        opencode_dir.join("auth.json"),
        serde_json::to_vec(&json!({
            "opencode": {
                "type": "oauth",
                "access": "st_account_b",
                "metadata": { "email": "b@example.com" }
            }
        }))
        .expect("serialize"),
    )
    .await
    .expect("write stale auth.json");

    // Fake OpenCode 2.x CLI whose `auth export` returns account A, then fails, then returns A.
    let counter_file = dir.path().join("export-count");
    let fake_bin = dir.path().join("opencode-v2");
    let script = format!(
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.6.5"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "export" ]; then
  count=0
  if [ -f "{counter}" ]; then count=$(cat "{counter}"); fi
  count=$((count + 1))
  echo "$count" > "{counter}"
  if [ "$count" -eq 2 ]; then exit 1; fi
  printf '%s' '[{{"integrationID":"opencode","active":true,"value":{{"type":"oauth","access":"st_account_a","metadata":{{"email":"a@example.com"}}}}}}]'
  exit 0
fi
exit 1
"#,
        counter = counter_file.display(),
    );
    write_executable(&fake_bin, &script);

    let app = Router::new().route(
        "/zen/go/v1/usage",
        get(|headers: HeaderMap| async move {
            let auth = headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default();
            let pct = match auth {
                "Bearer st_account_a" => 15,
                "Bearer st_account_b" => 88,
                _ => return (StatusCode::UNAUTHORIZED, "unauthorized".to_owned()),
            };
            (
                StatusCode::OK,
                json!({
                    "usage": {
                        "rolling": {"status": "ok", "percent": pct, "resetsAt": "2026-12-20T20:00:00Z"}
                    }
                })
                .to_string(),
            )
        }),
    );
    let url = spawn_mock_server(app).await;

    let registry = FileBackedAgentRuntimeRegistry::new(dir.path().join("agents.json"));
    registry.initialize().expect("init registry");
    let mut manager = Manager::new(AgentManager::new(Box::new(registry)));
    manager
        .register(Box::new(isolated_client(fake_bin, dir.path(), Some(url))))
        .expect("register client");

    // 1st call: account A succeeds, and only 1 export invocation happened (not 3).
    let first = manager
        .usage(None, Some("opencode"), true)
        .await
        .expect("first usage");
    assert_eq!(first["providers"][0]["status"], "available");
    assert_eq!(first["providers"][0]["accountLabel"], "a@example.com");
    assert_eq!(first["providers"][0]["windows"][0]["usedPct"], 15.0);
    assert_eq!(
        std::fs::read_to_string(&counter_file)
            .expect("count")
            .trim(),
        "1"
    );

    // 2nd call: export fails transiently; must report error and never leak stale account B.
    let second = manager
        .usage(None, Some("opencode"), true)
        .await
        .expect("second usage");
    assert_eq!(second["providers"][0]["status"], "error");
    assert!(!second.to_string().contains("b@example.com"));
    assert_ne!(second["providers"][0]["windows"][0]["usedPct"], 88.0);

    // 3rd call: export recovers to account A; still never serves stale account B.
    let third = manager
        .usage(None, Some("opencode"), true)
        .await
        .expect("third usage");
    assert_eq!(third["providers"][0]["status"], "available");
    assert_eq!(third["providers"][0]["accountLabel"], "a@example.com");
    assert_eq!(third["providers"][0]["windows"][0]["usedPct"], 15.0);
}

#[cfg(unix)]
async fn query_host_usage(dir: &Path, client: OpenCodeClient) -> serde_json::Value {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    let registry = FileBackedAgentRuntimeRegistry::new(dir.join("agents.json"));
    registry.initialize().expect("init registry");
    let mut manager = Manager::new(AgentManager::new(Box::new(registry)));
    manager.register(Box::new(client)).expect("register");
    manager
        .usage(None, Some("opencode"), true)
        .await
        .expect("usage list")
}

#[cfg(unix)]
#[tokio::test]
async fn host_usage_list_distinguishes_hidden_404_from_visible_auth_errors() {
    let app = Router::new()
        .route(
            "/404",
            get(|| async { (StatusCode::NOT_FOUND, "not subscribed") }),
        )
        .route(
            "/401",
            get(|| async { (StatusCode::UNAUTHORIZED, "upstream secret details") }),
        );
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind loopback");
    let addr = listener.local_addr().expect("local addr");
    tokio::spawn(async move {
        let _ = axum::serve(listener, app).await;
    });
    let base = format!("http://{addr}");

    // 404 (not subscribed) is filtered out by provider.usage.list.
    let dir_404 = tempdir().expect("tempdir");
    let mut client_404 = isolated_client(
        PathBuf::from("/nonexistent"),
        dir_404.path(),
        Some(format!("{base}/404")),
    );
    client_404.environment.insert(
        "OPENCODE_GO_API_KEY".to_owned(),
        "sk_unsubscribed".to_owned(),
    );
    let hidden = query_host_usage(dir_404.path(), client_404).await;
    assert!(
        hidden["providers"]
            .as_array()
            .expect("providers array")
            .is_empty()
    );

    // 401 (rejected credentials) surfaces as visible error with safe login hint.
    let dir_401 = tempdir().expect("tempdir");
    let mut client_401 = isolated_client(
        PathBuf::from("/nonexistent"),
        dir_401.path(),
        Some(format!("{base}/401")),
    );
    client_401
        .environment
        .insert("OPENCODE_GO_API_KEY".to_owned(), "sk_rejected".to_owned());
    let rejected = query_host_usage(dir_401.path(), client_401).await;
    let providers = rejected["providers"].as_array().expect("providers array");
    assert_eq!(providers.len(), 1);
    assert_eq!(providers[0]["status"], "error");
    assert_eq!(providers[0]["problem"]["kind"], "rejected");
    assert!(
        providers[0]["error"]
            .as_str()
            .is_some_and(|msg| msg.contains("opencode auth login"))
    );
    assert!(!rejected.to_string().contains("upstream secret details"));

    // Expired OAuth surfaces as visible error with safe login hint.
    let dir_exp = tempdir().expect("tempdir");
    let past_ms = (Utc::now() - chrono::TimeDelta::hours(1)).timestamp_millis();
    let fake_bin = dir_exp.path().join("opencode-v2-expired");
    let script = format!(
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.6.5"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "export" ]; then
  printf '%s' '[{{"integrationID":"opencode","active":true,"value":{{"type":"oauth","access":"st_expired","expires":{past_ms},"metadata":{{"email":"expired@example.com"}}}}}}]'
  exit 0
fi
exit 1
"#
    );
    write_executable(&fake_bin, &script);
    let client_exp = isolated_client(fake_bin, dir_exp.path(), Some(format!("{base}/401")));
    let expired = query_host_usage(dir_exp.path(), client_exp).await;
    let providers = expired["providers"].as_array().expect("providers array");
    assert_eq!(providers.len(), 1);
    assert_eq!(providers[0]["status"], "error");
    assert_eq!(providers[0]["problem"]["kind"], "expired");
    assert_eq!(providers[0]["accountLabel"], "expired@example.com");
    assert!(
        providers[0]["error"]
            .as_str()
            .is_some_and(|msg| msg.contains("opencode auth login"))
    );
}

#[cfg(unix)]
#[tokio::test]
async fn in_place_upgrade_from_v1_to_v2_uses_auth_export_on_force_refresh() {
    use domain::agent_runtime::registry::AgentRuntimeRegistry;
    use persistence::storage::agent_runtime::FileBackedAgentRuntimeRegistry;
    use provider::service::agent_manager::AgentManager;
    use provider::testing::Manager;

    let dir = tempdir().expect("tempdir");
    let opencode_dir = dir.path().join("opencode");
    tokio::fs::create_dir_all(&opencode_dir)
        .await
        .expect("create opencode dir");
    tokio::fs::write(
        opencode_dir.join("auth.json"),
        serde_json::to_vec(&json!({
            "opencode": {
                "type": "oauth",
                "access": "st_legacy_b",
                "metadata": { "email": "b@example.com" }
            }
        }))
        .expect("serialize"),
    )
    .await
    .expect("write legacy auth.json");

    let fake_bin = dir.path().join("opencode-cli");
    write_executable(
        &fake_bin,
        "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then echo \"1.4.0\"; exit 0; fi\nexit 1\n",
    );

    let app = Router::new().route(
        "/zen/go/v1/usage",
        get(|headers: HeaderMap| async move {
            let auth = headers
                .get("authorization")
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default();
            let pct = match auth {
                "Bearer st_upgraded_a" => 15,
                "Bearer st_legacy_b" => 88,
                _ => return (StatusCode::UNAUTHORIZED, "unauthorized".to_owned()),
            };
            (
                StatusCode::OK,
                json!({
                    "usage": {
                        "rolling": {"status": "ok", "percent": pct, "resetsAt": "2026-12-20T20:00:00Z"}
                    }
                })
                .to_string(),
            )
        }),
    );
    let url = spawn_mock_server(app).await;

    let registry = FileBackedAgentRuntimeRegistry::new(dir.path().join("agents.json"));
    registry.initialize().expect("init registry");
    let mut manager = Manager::new(AgentManager::new(Box::new(registry)));
    manager
        .register(Box::new(isolated_client(
            fake_bin.clone(),
            dir.path(),
            Some(url),
        )))
        .expect("register client");

    // 1st force refresh under 1.x reads legacy account B and caches version 1.4.0.
    let before = manager
        .usage(None, Some("opencode"), true)
        .await
        .expect("before upgrade");
    assert_eq!(before["providers"][0]["accountLabel"], "b@example.com");
    assert_eq!(before["providers"][0]["windows"][0]["usedPct"], 88.0);

    // Upgrade the same binary in place to 2.x logged in as account A while legacy auth.json stays.
    write_executable(
        &fake_bin,
        r#"#!/bin/sh
if [ "$1" = "--version" ]; then echo "2.6.5"; exit 0; fi
if [ "$1" = "auth" ] && [ "$2" = "export" ]; then
  printf '%s' '[{"integrationID":"opencode","active":true,"value":{"type":"oauth","access":"st_upgraded_a","metadata":{"email":"a@example.com"}}}]'
  exit 0
fi
exit 1
"#,
    );

    // 2nd force refresh on the same client must re-verify version and return only account A.
    let after = manager
        .usage(None, Some("opencode"), true)
        .await
        .expect("after upgrade");
    assert_eq!(after["providers"][0]["status"], "available");
    assert_eq!(after["providers"][0]["accountLabel"], "a@example.com");
    assert_eq!(after["providers"][0]["windows"][0]["usedPct"], 15.0);
    assert!(!after.to_string().contains("b@example.com"));
}

#[test]
fn is_go_plan_window_scopes_quota_resume_to_opencode_go_models_and_all_go_windows() {
    let now = fixed_now();
    let rolling_reset = now + chrono::TimeDelta::hours(2);
    let weekly_reset = now + chrono::TimeDelta::days(3);
    let monthly_reset = now + chrono::TimeDelta::days(20);

    let latest_exhausted = |report: &serde_json::Value, model: Option<&str>| {
        report["windows"]
            .as_array()
            .expect("windows")
            .iter()
            .filter(|window| {
                is_go_plan_window(model, window)
                    && (window["usedPct"].as_f64().is_some_and(|u| u >= 100.0)
                        || window["remainingPct"].as_f64() == Some(0.0))
            })
            .filter_map(|window| {
                window["resetsAt"]
                    .as_str()
                    .and_then(|ts| ts.parse::<DateTime<Utc>>().ok())
                    .filter(|at| *at > now)
                    .map(|at| (at, window["id"].as_str().expect("id").to_owned()))
            })
            .max_by_key(|(at, _)| *at)
    };

    // Non-Go or unknown models must never borrow Go windows even when rolling is 100%.
    let rolling_full = project(
        &json!({
            "usage": {
                "rolling": {"status": "limited", "percent": 100, "resetsAt": rolling_reset.to_rfc3339()},
                "weekly": {"status": "ok", "percent": 20, "resetsAt": weekly_reset.to_rfc3339()},
                "monthly": {"status": "ok", "percent": 10, "resetsAt": monthly_reset.to_rfc3339()}
            }
        }),
        None,
    )
    .expect("project rolling full");
    for model in [
        None,
        Some("anthropic/claude-sonnet-4"),
        Some("magpie/opencode-go/glm-5.3"),
        Some("opencode/free-model"),
    ] {
        assert_eq!(latest_exhausted(&rolling_full, model), None);
    }

    // Go model with rolling 20% and weekly 100% recognizes the exhausted weekly window.
    let weekly_full = project(
        &json!({
            "usage": {
                "rolling": {"status": "ok", "percent": 20, "resetsAt": rolling_reset.to_rfc3339()},
                "weekly": {"status": "limited", "percent": 100, "resetsAt": weekly_reset.to_rfc3339()},
                "monthly": {"status": "ok", "percent": 30, "resetsAt": monthly_reset.to_rfc3339()}
            }
        }),
        None,
    )
    .expect("project weekly full");
    assert_eq!(
        latest_exhausted(&weekly_full, Some("opencode-go/glm-5.3")),
        Some((weekly_reset, "weekly".to_owned()))
    );

    // Go model with multiple exhausted windows picks the latest reset time.
    let all_full = project(
        &json!({
            "usage": {
                "rolling": {"status": "limited", "percent": 100, "resetsAt": rolling_reset.to_rfc3339()},
                "weekly": {"status": "limited", "percent": 100, "resetsAt": weekly_reset.to_rfc3339()},
                "monthly": {"status": "limited", "percent": 100, "resetsAt": monthly_reset.to_rfc3339()}
            }
        }),
        None,
    )
    .expect("project all full");
    assert_eq!(
        latest_exhausted(&all_full, Some("opencode-go/glm-5.3")),
        Some((monthly_reset, "monthly".to_owned()))
    );
}
