//! In-memory HTTP and a disposable gh. No external network or credentials.
mod accounts;

use std::fs;
use std::io::{Read, Write};
use std::os::unix::fs::PermissionsExt;
use std::os::unix::net::{UnixListener, UnixStream};
use std::process::Command;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use bytes::Bytes;
use http::{HeaderMap, StatusCode, Uri};
use secrecy::{ExposeSecret, SecretString};
use serde_json::json;
use tokio::time::advance;

use super::super::{ForgeKind, ForgeRuntime, GithubAccount, github::limits::Limits};
use super::api::Transport;
use super::queries::Operation;
use super::*;
use crate::forge::github_http::{GithubHttp, TransportError};

type Reply = (StatusCode, HeaderMap, String);
type Handler = dyn Fn(usize, Uri, HeaderMap, Bytes) -> Reply + Send + Sync;

#[derive(Default)]
struct FakeHttp {
    hits: Arc<AtomicUsize>,
    handler: Option<Box<Handler>>,
}

#[async_trait::async_trait]
impl GithubHttp for FakeHttp {
    async fn send(
        &self,
        request: http::Request<Bytes>,
        limit: usize,
    ) -> std::result::Result<http::Response<Bytes>, TransportError> {
        let index = self.hits.fetch_add(1, Ordering::Relaxed);
        let handler = self.handler.as_ref().ok_or(TransportError::Unavailable)?;
        let (parts, body) = request.into_parts();
        let (status, headers, response) = handler(index, parts.uri, parts.headers, body);
        if response.len() > limit {
            return Err(TransportError::TooLarge);
        }
        let mut result = http::Response::new(Bytes::from(response));
        *result.status_mut() = status;
        *result.headers_mut() = headers;
        Ok(result)
    }
}

fn server(
    handler: impl Fn(usize, Uri, HeaderMap, Bytes) -> Reply + Send + Sync + 'static,
) -> (Arc<dyn GithubHttp>, Arc<AtomicUsize>) {
    let hits = Arc::new(AtomicUsize::new(0));
    let http = FakeHttp {
        hits: hits.clone(),
        handler: Some(Box::new(handler)),
    };
    (Arc::new(http), hits)
}

fn response(status: u16, v: &Value) -> Reply {
    (
        StatusCode::from_u16(status).unwrap(),
        HeaderMap::new(),
        v.to_string(),
    )
}
fn fake(body: &str) -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("gh");
    fs::write(
        &path,
        format!(
            r#"#!/bin/sh
root=$(dirname "$0")
if [ "$1 $2" = "auth token" ]; then
 [ "$3 $4 $5" = "--hostname github.com --user" ] || exit 10
 printf '%s\n' "$6" >> "$root/users"
 {body}
 exit 0
fi
case "$1" in
 config) cat "$root/login";;
 *) echo cli >> "$root/calls";cat "$root/reply";;
esac
"#
        ),
    )
    .unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).unwrap();
    fs::write(dir.path().join("login"), "one").unwrap();
    fs::write(dir.path().join("reply"), "[]").unwrap();
    dir
}
fn session(dir: &Path, http: Arc<dyn GithubHttp>) -> Session {
    Session {
        pool: Arc::new(Transport::new(http)),
        limits: Limits::default(),
        login: "one".into(),
        executable: dir.join("gh"),
    }
}
fn rest() -> Operation {
    Operation::Rest(
        "repos/a/b/actions/jobs/7".into(),
        "application/vnd.github+json",
    )
}
fn user_calls(dir: &Path) -> String {
    fs::read_to_string(dir.join("users")).unwrap()
}
fn context() -> ForgeContext {
    ForgeContext {
        host: "github.com".into(),
        kind: ForgeKind::Github,
        project_path: "fork/app".into(),
    }
}
fn pinned(s: &Session) -> LocalForge {
    let mut forge = LocalForge::with_executable(s.executable.clone());
    forge.reads.pool = Some(s.pool.clone());
    forge.reads.account = Some(GithubAccount {
        login: s.login.clone(),
        scope: "snapshot".into(),
    });
    forge
}

fn fallback_reason(result: std::result::Result<String, Failure>) -> &'static str {
    let Failure::Unavailable(reason) = result.unwrap_err() else {
        panic!("expected a CLI fallback");
    };
    reason.as_str()
}

fn blocked_rotation() -> (tempfile::TempDir, UnixListener) {
    let fixture = fake(
        r#"exec python3 -c '
import socket,sys
s=socket.socket(socket.AF_UNIX)
s.connect(sys.argv[1])
s.sendall(b"started")
if s.recv(1)!=b"1": sys.exit(1)
s.sendall(b"rotated")
print("test-rotated")
' "$root/socket""#,
    );
    let socket = UnixListener::bind(fixture.path().join("socket")).unwrap();
    (fixture, socket)
}

async fn rotating_process(socket: UnixListener) -> UnixStream {
    tokio::task::spawn_blocking(move || {
        let (mut gh, _) = socket.accept().unwrap();
        let mut event = [0; 7];
        gh.read_exact(&mut event).unwrap();
        assert_eq!(&event, b"started");
        gh
    })
    .await
    .unwrap()
}

#[tokio::test]
async fn timed_out_reads_can_rejoin_the_same_rotation_without_cooldown() {
    let (fixture, socket) = blocked_rotation();
    let (http, hits) = server(|_, _, headers, _| {
        assert_eq!(headers["authorization"], "Bearer test-rotated");
        response(200, &json!({}))
    });
    let s = session(fixture.path(), http);
    tokio::time::pause();
    let (first, second, ()) = tokio::join!(biased;
        s.execute(rest()), s.execute(rest()), advance(Duration::from_secs(1)) // virtual time
    );
    tokio::time::resume();
    assert_eq!(fallback_reason(first), "credential_pending");
    assert_eq!(fallback_reason(second), "credential_pending");
    assert_eq!(hits.load(Ordering::Relaxed), 0);

    let mut gh = rotating_process(socket).await;
    // Both new callers join before the original gh is allowed to complete.
    let (a, b, ()) = tokio::join!(biased;
        s.execute(rest()), s.execute(rest()), async { gh.write_all(b"1").unwrap() }
    );
    assert_eq!(a.unwrap(), "{}");
    assert_eq!(b.unwrap(), "{}");
    assert_eq!(hits.load(Ordering::Relaxed), 2);
    assert_eq!(user_calls(fixture.path()), "one\n");
}

#[tokio::test]
async fn rotation_reports_a_late_failure_even_if_no_reader_is_left() {
    let (fixture, socket) = blocked_rotation();
    let credentials = Arc::new(auth::Credentials::default());
    let (sent, mut received) = tokio::sync::oneshot::channel();
    tokio::time::pause();
    let pending = credentials.get(fixture.path().join("gh"), "one".into(), move |login| {
        sent.send(login.to_owned()).unwrap();
    });
    let (result, ()) = tokio::join!(biased; pending, advance(Duration::from_secs(1))); // virtual time
    tokio::time::resume();
    assert!(matches!(result, Err(auth::TokenError::Pending)));
    let mut gh = rotating_process(socket).await;
    assert!(received.try_recv().is_err());
    gh.write_all(b"0").unwrap();
    assert_eq!(received.await.unwrap(), "one");
}

#[tokio::test]
async fn completed_failures_have_specific_reasons_and_bounded_cooldowns() {
    let (denied, _) = server(|_, _, _, _| response(401, &json!({"message":"denied"})));
    let offline: Arc<dyn GithubHttp> = Arc::new(FakeHttp::default());
    for (http, script, reason) in [
        (denied, "echo synthetic", "unauthorized"),
        (offline.clone(), "echo synthetic", "connection_failed"),
        (offline, "exit 1", "no_token"),
    ] {
        let fixture = fake(script);
        let s = session(fixture.path(), http);
        assert_eq!(fallback_reason(s.execute(rest()).await), reason);
        tokio::time::pause();
        advance(Duration::from_secs(179)).await; // virtual time
        assert_eq!(fallback_reason(s.execute(rest()).await), "cooldown");
        advance(Duration::from_secs(2)).await; // virtual time
        tokio::time::resume();
        assert_eq!(fallback_reason(s.execute(rest()).await), reason);
    }
}

#[tokio::test]
async fn single_flight_expiry_and_account_switch() {
    let fixture = fake("printf 'test-%s' \"$6\"");
    let vault = Arc::new(auth::Credentials::default());
    let get = |login: &str| {
        vault.get(fixture.path().join("gh"), login.to_owned(), |_| {
            panic!("unexpected credential failure")
        })
    };
    let (a, b, c) = tokio::join!(get("one"), get("one"), get("one"));
    assert!(Arc::ptr_eq(&a.unwrap(), &b.unwrap()));
    assert_eq!(c.unwrap().expose_secret(), "test-one");
    assert_eq!(user_calls(fixture.path()), "one\n");
    tokio::time::pause();
    advance(Duration::from_secs(61)).await; // virtual time
    tokio::time::resume();
    assert_eq!(get("one").await.unwrap().expose_secret(), "test-one");
    assert_eq!(get("two").await.unwrap().expose_secret(), "test-two");
    assert_eq!(user_calls(fixture.path()), "one\none\ntwo\n");
}

#[tokio::test]
async fn unauthorized_refreshes_once() {
    let dir = fake("printf 'test-%s' \"$(wc -l < \"$root/users\" | tr -d ' ')\"");
    let (http, hits) = server(|i, _, headers, _| {
        assert_eq!(headers["authorization"], format!("Bearer test-{}", i + 1));
        response(if i == 0 { 401 } else { 200 }, &json!({}))
    });
    let s = session(dir.path(), http);
    assert_eq!(s.execute(rest()).await.unwrap(), "{}");
    assert_eq!(hits.load(Ordering::Relaxed), 2);
    assert_eq!(user_calls(dir.path()), "one\none\n");
}

#[tokio::test]
async fn second_unauthorized_and_transport_failure_defer_to_cli() {
    let (http, hits) = server(|_, _, _, _| response(401, &json!({"message":"unauthorized"})));
    let disconnected = FakeHttp::default();
    let failed_requests = disconnected.hits.clone();
    let closed: Arc<dyn GithubHttp> = Arc::new(disconnected);
    for (endpoint, script, n) in [
        (http, "echo not-real", 2),
        (closed.clone(), "echo not-real", 1),
        (closed, "exit 17", 1),
    ] {
        let fixture = fake(script);
        let cwd = fixture.path().to_path_buf();
        let forge = pinned(&session(&cwd, endpoint));
        tokio::task::spawn_blocking(move || {
            for _ in 0..2 {
                let v = forge
                    .fetch_gh(
                        &cwd,
                        &context(),
                        Request::Rest("rate_limit", "application/json"),
                        &["api".into()],
                    )
                    .unwrap();
                assert_eq!(v.trim(), "[]");
            }
        })
        .await
        .unwrap();
        assert_eq!(user_calls(fixture.path()).lines().count(), n);
        assert_eq!(
            fs::read_to_string(fixture.path().join("calls")).unwrap(),
            "cli\ncli\n"
        );
    }
    assert_eq!(hits.load(Ordering::Relaxed), 2);
    assert_eq!(failed_requests.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn errors_are_terminal_and_redacted() {
    for status in [404, 403, 429, 200] {
        let fixture = fake("echo fake-sensitive");
        let (http, _) = server(move |_, _, _, _| {
            let mut r = response(
                status,
                &json!({"message":"fake-sensitive","errors":[{"message":"invalid fake-sensitive"}]}),
            );
            if status == 429 {
                r.1.insert("retry-after", "77".parse().unwrap());
            }
            r
        });
        let s = session(fixture.path(), http);
        let forge = pinned(&s);
        let cwd = fixture.path().to_path_buf();
        let error = tokio::task::spawn_blocking(move || {
            let req = if status == 200 {
                Request::Graph("query{viewer{login}}", json!({}))
            } else {
                Request::Rest("repos/a/b", "application/json")
            };
            let error = forge
                .fetch(&cwd, &context(), req, || {
                    panic!("business failure replayed")
                })
                .unwrap_err();
            if status == 429 {
                assert!(forge.limits.check_login("one").is_err());
            }
            error
        })
        .await
        .unwrap();
        assert_eq!(
            error.kind,
            match status {
                404 => ForgeFailureKind::NotFound,
                403 => ForgeFailureKind::Forbidden,
                _ => ForgeFailureKind::Unknown,
            }
        );
        let client = s.client(&SecretString::from("fake-sensitive")).unwrap();
        assert!(
            !format!("{error:?} {client:?} {s:?} {}", error.message).contains("fake-sensitive")
        );
    }
}

#[tokio::test]
async fn log_redirect_drops_authorization() {
    let dir = fake("echo synthetic");
    let (api, seen) = server(|index, uri, headers, _| {
        assert_eq!(uri.scheme_str(), Some("https"));
        match uri.host() {
            Some("api.github.com") => {
                assert_eq!(index, 0);
                assert_eq!(headers["authorization"], "Bearer synthetic");
                assert!(headers["authorization"].is_sensitive());
                let mut redirect = HeaderMap::new();
                redirect.insert(
                    "location",
                    "https://storage.example.com/plain".parse().unwrap(),
                );
                (StatusCode::FOUND, redirect, String::new())
            }
            Some("storage.example.com") => {
                assert_eq!(index, 1);
                assert_eq!(uri.path(), "/plain");
                assert!(!headers.contains_key("authorization"));
                (StatusCode::OK, HeaderMap::new(), "job log".into())
            }
            _ => panic!("unexpected redirect destination"),
        }
    });
    let result = session(dir.path(), api)
        .execute(Operation::Rest(
            "repos/a/b/actions/jobs/4/logs".into(),
            "application/vnd.github+json",
        ))
        .await
        .unwrap();
    assert_eq!(result, "job log");
    assert_eq!(seen.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn etag_is_local_to_resource_and_login() {
    let dir = fake("printf 'test-%s' \"$6\"");
    let (http, _) = server(|i, _, headers, _| {
        assert_eq!(headers.get("if-none-match").is_some(), i == 1);
        let mut r = response(if i == 1 { 304 } else { 200 }, &json!({"index":i}));
        r.1.insert("etag", "\"ver\"".parse().unwrap());
        r
    });
    let mut s = session(dir.path(), http);
    let first = s.execute(rest()).await.unwrap();
    assert_eq!(first, s.execute(rest()).await.unwrap());
    assert_ne!(
        first,
        s.execute(Operation::Rest("other".into(), "application/json"))
            .await
            .unwrap()
    );
    s.login = "two".into();
    assert_ne!(first, s.execute(rest()).await.unwrap());
}

#[test]
fn slow_rotation_outlives_the_host_and_uses_cli() {
    // Start a short-lived host in a separate process so normal test teardown cannot reap gh.
    if let Some(path) = std::env::var_os("AIT_GH_ROTATION_FIXTURE") {
        let cwd = Path::new(&path);
        let forge = pinned(&session(cwd, Arc::new(FakeHttp::default())));
        let result = forge
            .fetch_gh(
                cwd,
                &context(),
                Request::Rest("rate_limit", "application/json"),
                &["api".into()],
            )
            .unwrap();
        assert_eq!(result.trim(), "[]");
        return;
    }
    let (fixture, socket) = blocked_rotation();
    let mut host = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "forge::local::forge::read::tests::slow_rotation_outlives_the_host_and_uses_cli",
        ])
        .env("AIT_GH_ROTATION_FIXTURE", fixture.path())
        .spawn()
        .unwrap();
    assert!(host.wait().unwrap().success());
    // The rotating process has already connected and is still waiting for us.
    socket.set_nonblocking(true).unwrap();
    let (mut gh, _) = socket.accept().unwrap();
    let mut event = [0; 7];
    gh.read_exact(&mut event).unwrap();
    assert_eq!(&event, b"started");
    assert_eq!(
        fs::read_to_string(fixture.path().join("calls")).unwrap(),
        "cli\n"
    );
    gh.write_all(b"1").unwrap();
    gh.read_exact(&mut event).unwrap();
    assert_eq!(&event, b"rotated");
}

fn repository(dir: &Path) {
    for args in [
        vec!["init", "-q"],
        vec!["remote", "add", "origin", "https://github.com/fork/app.git"],
        vec!["remote", "add", "upstream", "git@github.com:owner/base.git"],
    ] {
        assert!(
            Command::new("git")
                .current_dir(dir)
                .args(args)
                .status()
                .unwrap()
                .success()
        );
    }
}

#[tokio::test]
async fn cli_and_graphql_list_use_the_same_upstream_and_projection_without_a_default() {
    let dir = fake("echo local-sample");
    repository(dir.path());
    let (http, hits) = server(|i, uri, _, body| {
        assert_eq!(uri.path(), "/graphql");
        let payload: Value = serde_json::from_slice(&body).unwrap();
        let vars = &payload["variables"];
        assert_eq!(vars["owner"], "owner");
        assert_eq!(vars["name"], "base");
        assert_eq!(
            vars["cursor"],
            if i == 0 { Value::Null } else { json!("end") }
        );
        let count = if i == 0 { 100 } else { 1 };
        let rows=(1..=count).map(|n|json!({"number":n+100*i,"author":null,
          "labels":{"nodes":[]},"assignees":{"nodes":[]},"reviewDecision":null,
          "reviewRequests":{"nodes":[{"requestedReviewer":{"slug":"core"}}]},
          "latestReviews":{"nodes":[{"author":null,"state":"COMMENTED"}]},
          "commits":{"nodes":[{"commit":{"statusCheckRollup":{"contexts":{"nodes":[
            {"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"SUCCESS"},
            {"__typename":"StatusContext","context":"docs","state":"PENDING"}
          ]}}}}]}
        })).collect::<Vec<_>>();
        response(
            200,
            &json!({"data":{"repository":{"page":{"nodes":rows,"pageInfo":{"endCursor":"end","hasNextPage":i==0}}}}}),
        )
    });
    let s = session(dir.path(), http);
    let rows=(1..=101).map(|n|json!({"number":n,"author":{"login":"app/","is_bot":true},
       "assignees":[],"labels":[],"reviewDecision":"",
       "reviewRequests":[{"slug":"core"}],"latestReviews":[{"author":{"login":""},"state":"COMMENTED"}],
       "statusCheckRollup":[{"__typename":"CheckRun","name":"unit","status":"COMPLETED","conclusion":"SUCCESS"},
       {"__typename":"StatusContext","context":"docs","state":"PENDING"}]})).collect::<Vec<_>>();
    fs::write(dir.path().join("reply"), json!(rows).to_string()).unwrap();
    tokio::task::spawn_blocking(move || {
        let cli = LocalForge::with_executable(s.executable.clone());
        let read = |forge: &LocalForge| {
            forge
                .github(
                    dir.path().to_str().unwrap(),
                    &json!({"action":"list","kind":"pr"}),
                    false,
                )
                .unwrap()
                .data
        };
        let items = read(&pinned(&s));
        assert_eq!(items["items"].as_array().unwrap().len(), 101);
        assert_eq!(
            items["items"][0]["reviewers"],
            json!({"team/core":"PENDING"})
        );
        let expected = read(&cli);
        assert_eq!(items["items"][0], expected["items"][0]);
        assert_eq!(items, expected);
    })
    .await
    .unwrap();
    assert_eq!(hits.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn issue_detail_and_budget_share_the_graphql_response() {
    let dir = fake("echo local-sample");
    repository(dir.path());
    let (http, hits) = server(|_, _, _, _| {
        let mut r = response(
            200,
            &json!({"data":{"repository":{"item":{
                "number":2,"author":{"__typename":"User","id":"a","login":"ada","name":null},
                "comments":{"nodes":[{"author":null,"minimizedReason":null,"reactionGroups":[{"users":{"totalCount":0}}]}]},
                "labels":{"nodes":[{"name":"help","description":null}]}
            }}}}),
        );
        for (name, val) in [
            ("x-ratelimit-resource", "graphql"),
            ("x-ratelimit-limit", "100"),
            ("x-ratelimit-remaining", "19"),
        ] {
            r.1.insert(name, val.parse().unwrap());
        }
        r
    });
    let s = session(dir.path(), http);
    fs::write(
        dir.path().join("reply"),
        json!({"number":2,
        "author":{"id":"a","login":"ada","name":"","is_bot":false},
        "comments":[{"author":{"login":""},"minimizedReason":"","reactionGroups":[]}],
        "labels":[{"name":"help","description":""}]})
        .to_string(),
    )
    .unwrap();
    tokio::task::spawn_blocking(move || {
        let cli = LocalForge::with_executable(s.executable.clone());
        let live = pinned(&s);
        let cwd = dir.path().to_str().unwrap();
        let read = |forge: &LocalForge| {
            forge
                .github(
                    cwd,
                    &json!({"action":"detail","kind":"issue","number":2}),
                    false,
                )
                .unwrap()
                .data
        };
        assert_eq!(read(&live), read(&cli));
        assert_eq!(
            live.github(cwd, &json!({"action":"budget"}), false)
                .unwrap()
                .data["allow"],
            false
        );
    })
    .await
    .unwrap();
    assert_eq!(hits.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn rejected_echo_never_survives_rotation_through_a_validator() {
    let dir = fake(r#"printf 'test-%s' "$(wc -l < "$root/users" | tr -d ' ')""#);
    let (http, hits) = server(|i, _, headers, _| {
        assert!(!headers.contains_key("if-none-match"));
        let mut r = match i {
            0 => response(200, &json!({"echo": "test-1"})),
            1 => response(200, &json!({})),
            2 => response(401, &json!({"message":"unauthorized"})),
            _ => response(304, &Value::Null),
        };
        let tag = if i == 1 { r#""test-1""# } else { r#""ok""# };
        r.1.insert("etag", tag.parse().unwrap());
        r
    });
    let s = session(dir.path(), http);
    for _ in 0..3 {
        let error = s.execute(rest()).await.unwrap_err();
        assert!(matches!(error, Failure::Refused(_)));
        assert!(!format!("{error:?}").contains("test-1"));
    }
    assert_eq!(hits.load(Ordering::Relaxed), 4);
}

#[tokio::test]
async fn secondary_limits_block_only_the_current_login() {
    let dir = fake("echo local-sample");
    for graph in [false, true] {
        let (http, hits) = server(move |i, _, _, _| {
            if i > 0 {
                return response(200, &json!({}));
            }
            if graph {
                response(
                    200,
                    &json!({"errors":[{"message":"API rate limit exceeded"}]}),
                )
            } else {
                response(
                    403,
                    &json!({"message":"You have exceeded a secondary rate limit."}),
                )
            }
        });
        let mut s = session(dir.path(), http);
        let operation = if graph {
            Operation::Graph("query { viewer { login } }".into(), json!({}))
        } else {
            rest()
        };
        assert!(matches!(s.execute(operation).await, Err(Failure::Limited)));
        assert!(matches!(s.execute(rest()).await, Err(Failure::Limited)));
        s.login = "another".into();
        assert_eq!(s.execute(rest()).await.unwrap(), "{}");
        assert_eq!(hits.load(Ordering::Relaxed), 2);
    }
}

#[tokio::test]
async fn a_paused_login_blocks_direct_reads_and_cli_fallback_but_can_probe_quota() {
    let dir = fake("echo local-sample");
    let (http, hits) = server(|i, uri, _, _| {
        if i == 0 {
            return response(429, &json!({"message":"rate limit exceeded"}));
        }
        assert_eq!(uri.path(), "/rate_limit");
        response(200, &json!({"resources":{}}))
    });
    let forge = pinned(&session(dir.path(), http));
    tokio::task::spawn_blocking(move || {
        let fetch = |request| {
            forge.fetch(dir.path(), &context(), request, || {
                panic!("unexpected CLI read")
            })
        };
        let accept = "application/vnd.github+json";
        assert!(fetch(Request::Rest("repos/a/b/actions/jobs/7", accept)).is_err());
        assert!(fetch(Request::Graph("query PullRequestTimeline", json!({}))).is_err());
        // No Git repository in this directory, so this selector normally falls back to gh.
        assert!(
            fetch(Request::Items(Items {
                kind: "pr",
                fields: "title",
                target: Target::Number(7),
            }))
            .is_err()
        );
        assert!(fetch(Request::Rest("rate_limit", accept)).is_ok());
        assert!(fetch(Request::Rest("repos/a/b/actions/jobs/8", accept)).is_err());
    })
    .await
    .unwrap();
    assert_eq!(hits.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn exhausted_paginated_query_is_not_replayed() {
    let dir = fake("echo local-sample");
    let (http, hits) = server(|_, _, _, _| {
        let mut r = response(
            200,
            &json!({"data":{"page":{"nodes":[{"number":1}],"pageInfo":{
                "endCursor":"end","hasNextPage":true
            }}}}),
        );
        r.1.insert("x-ratelimit-remaining", "0".parse().unwrap());
        r.1.insert("retry-after", "120".parse().unwrap());
        r
    });
    let s = session(dir.path(), http);
    let op = Operation::Items {
        query: "query test".into(),
        vars: json!({}),
        result: queries::Shape::List(1000),
    };
    assert!(matches!(s.execute(op).await, Err(Failure::Limited)));
    assert_eq!(hits.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn pr_details_keep_check_workflow_and_context_data_on_both_transports() {
    let dir = fake("echo local-sample");
    repository(dir.path());
    let pr = json!({
        "url":"https://github.com/owner/base/pull/8", "number":8, "title":"a change",
        "state":"OPEN","headRefOid":"a".repeat(40),"baseRefOid":"b".repeat(40),
        "body":"description","autoMergeRequest":null
    });
    let mut run = json!({
        "__typename":"CheckRun", "status":"COMPLETED","conclusion":"SUCCESS",
        "name":"unit","detailsUrl":"https://github.com/owner/base/actions/runs/12/job/45"
    });
    let status = json!({"__typename":"StatusContext","context":"docs","state":"PENDING"});
    let mut cli = pr.clone();
    run["workflowName"] = json!("CI");
    cli["statusCheckRollup"] = json!([run, status]);
    fs::write(dir.path().join("reply"), cli.to_string()).unwrap();
    run.as_object_mut().unwrap().remove("workflowName");
    run["checkSuite"] = json!({"workflowRun":{"workflow":{"name":"CI"}}});
    let mut item = pr;
    item["commits"] = json!({"nodes":[{"commit":{"statusCheckRollup":{
        "contexts":{"nodes":[run,status]}}}}]});
    let (http, hits) = server(move |_, _, _, body| {
        let payload: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(
            payload["variables"],
            json!({"owner":"owner","name":"base","n":8})
        );
        response(200, &json!({"data":{"repository":{"item":item}}}))
    });
    let s = session(dir.path(), http);
    tokio::task::spawn_blocking(move || {
        let read = |forge: &LocalForge| {
            let result = forge
                .github(
                    dir.path().to_str().unwrap(),
                    &json!({"action":"detail","kind":"pr","number":8}),
                    false,
                )
                .unwrap();
            (result.data, result.status.unwrap())
        };
        let live = read(&pinned(&s));
        assert_eq!(
            live,
            read(&LocalForge::with_executable(s.executable.clone()))
        );
        assert_eq!(live.1.checks.len(), 2);
    })
    .await
    .unwrap();
    assert_eq!(hits.load(Ordering::Relaxed), 1);
}
