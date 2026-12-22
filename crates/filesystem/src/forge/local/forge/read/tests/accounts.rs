//! Exercise the RPC snapshot boundary with isolated gh login and environment changes.
use super::*;
use crate::forge::{rpc, service::Forge};
use crate::support::error::ErrorCode;

const CHILD: &str = "AIT_TEST_GITHUB_ACCOUNT";
const OVERRIDES: [&str; 4] = [
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "GH_ENTERPRISE_TOKEN",
    "GITHUB_ENTERPRISE_TOKEN",
];

// Never change the environment of concurrent tests or use an inherited gh credential.
fn isolated(test: &str, credential: Option<&str>) {
    let module = module_path!().split_once("::").unwrap().1;
    let mut child = Command::new(std::env::current_exe().unwrap());
    child
        .args(["--exact", &format!("{module}::{test}")])
        .env(CHILD, "1");
    for key in OVERRIDES {
        child.env_remove(key);
    }
    if let Some(key) = credential {
        child.env(key, "synthetic");
    }
    let output = child.output().unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(String::from_utf8_lossy(&output.stdout).contains("1 passed"));
}

fn cached_forge(dir: &Path, base: Uri) -> Forge {
    repository(dir);
    let mut local = LocalForge::with_executable(dir.join("gh"));
    local.reads.pool = Some(session(dir, base).pool);
    let forge = Forge::new(Box::new(local)).with_review_cache(dir);
    assert!(forge.cache.is_some());
    forge
}

fn browse(forge: &Forge, dir: &Path, cached: bool) -> std::result::Result<Value, ErrorCode> {
    rpc::execute(
        forge,
        &model::methods::Method::from("checkout.github.browse.request"),
        json!({"cwd":dir,"action":"list","kind":"issue","cacheOnly":cached}),
    )
}

#[tokio::test]
async fn account_change_during_rpc_discards_the_response_before_storage() {
    if std::env::var_os(CHILD).is_none() {
        isolated(
            "account_change_during_rpc_discards_the_response_before_storage",
            None,
        );
        return;
    }
    let fixture = fake("echo test-one");
    let login = fixture.path().join("login");
    let (base, hits) = server(move |i, _, headers, _| {
        assert_eq!(headers["authorization"], "Bearer test-one");
        if i == 0 {
            fs::write(&login, "two").unwrap();
        }
        response(
            200,
            &json!({"data":{"repository":{"page":{
                "nodes":[{"number":1,"title":"private issue"}],
                "pageInfo":{"hasNextPage":false}
            }}}}),
        )
    })
    .await;
    tokio::task::spawn_blocking(move || {
        let dir = fixture.path();
        let forge = cached_forge(dir, base);
        assert_eq!(browse(&forge, dir, false), Err(ErrorCode::ProjectIo));
        assert!(browse(&forge, dir, true).unwrap()["data"].is_null());
        fs::write(dir.join("login"), "one").unwrap();
        assert!(browse(&forge, dir, true).unwrap()["data"].is_null());
        let fresh = browse(&forge, dir, false).unwrap();
        assert_eq!(fresh["data"]["items"][0]["title"], "private issue");
        assert_eq!(browse(&forge, dir, true).unwrap()["data"], fresh["data"]);
    })
    .await
    .unwrap();
    assert_eq!(hits.load(Ordering::Relaxed), 2);
}

#[test]
fn environment_credentials_use_cli_without_snapshots() {
    if std::env::var_os(CHILD).is_none() {
        for key in OVERRIDES {
            isolated(
                "environment_credentials_use_cli_without_snapshots",
                Some(key),
            );
        }
        return;
    }
    let fixture = fake("exit 1");
    let dir = fixture.path();
    let forge = cached_forge(dir, "http://127.0.0.1:1".parse().unwrap());
    fs::write(dir.join("reply"), r#"[{"number":1,"title":"CLI issue"}]"#).unwrap();
    let data = browse(&forge, dir, false).unwrap();
    assert_eq!(data["data"]["items"][0]["title"], "CLI issue");
    assert_eq!(fs::read_to_string(dir.join("calls")).unwrap(), "cli\n");
    assert!(!dir.join("users").exists());
    assert!(browse(&forge, dir, true).unwrap()["data"].is_null());
    assert!(
        fs::read_dir(dir.join("github-review-v1"))
            .unwrap()
            .next()
            .is_none()
    );
}

#[test]
fn fallback_rechecks_the_pinned_account_after_cli_returns() {
    if std::env::var_os(CHILD).is_none() {
        isolated(
            "fallback_rechecks_the_pinned_account_after_cli_returns",
            None,
        );
        return;
    }
    let fixture = fake("exit 1");
    let dir = fixture.path();
    let forge = pinned(&session(dir, "http://127.0.0.1:1".parse().unwrap()));
    let request = Request::Rest("repos/a/b/actions/runs/1/jobs", "application/json");
    let result = forge.fetch(dir, &context(), request, || {
        fs::write(dir.join("login"), "two").unwrap();
        forge.gh(dir, &context(), &["api".into()], READ_TIMEOUT)
    });
    assert_eq!(user_calls(dir), "one\n");
    assert_eq!(fs::read_to_string(dir.join("calls")).unwrap(), "cli\n");
    assert_eq!(result.unwrap_err().kind, ForgeFailureKind::Unauthenticated);
}
