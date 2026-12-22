use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::Command;

use filesystem::forge::rpc::METHODS as FORGE_METHODS;
use serde_json::json;

use super::transport::{connect, method_names, request};
use super::{ready, start_with_path, terminate};

#[path = "forge/gitlab.rs"]
mod gitlab;

#[tokio::test]
async fn binary_serves_all_forge_and_pull_request_methods() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    let remote = root.path().join("remote.git");
    create_repository(&repository, &remote);
    let bin = root.path().join("bin");
    fs::create_dir(&bin).unwrap();
    fake_gh(&bin.join("gh"));
    let path = prepend_path(&bin);
    let state = root.path().join("server");
    let log = root.path().join("server.log");
    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, &method_names(FORGE_METHODS)).await;

    let search = request(
        &mut client,
        "forge.search.request",
        json!({"cwd":repository,"query":"fix"}),
    )
    .await;
    assert_eq!(search["result"]["items"][1]["kind"], "issue", "{search}");
    assert_eq!(search["result"]["authState"], "authenticated");
    let legacy = request(
        &mut client,
        "github.search.request",
        json!({"cwd":repository,"query":"fix","kinds":["pr"]}),
    )
    .await;
    assert_eq!(legacy["result"]["items"][0]["kind"], "pr");
    assert_eq!(legacy["result"]["githubFeaturesEnabled"], true);

    let created = request(
        &mut client,
        "checkout.pr.create.request",
        json!({"cwd":repository,"title":"Fix","body":"Details","baseRef":"main"}),
    )
    .await;
    assert_eq!(created["result"]["number"], 3, "{created}");
    publish_and_merge(&mut client, &repository).await;

    let enabled = request(
        &mut client,
        "checkout.forge.set_auto_merge.request",
        json!({"cwd":repository,"enabled":true,"mergeMethod":"merge"}),
    )
    .await;
    assert_eq!(enabled["result"]["success"], true, "{enabled}");
    let disabled = request(
        &mut client,
        "checkout.github.set_auto_merge.request",
        json!({"cwd":repository,"enabled":false}),
    )
    .await;
    assert_eq!(disabled["result"]["enabled"], false, "{disabled}");

    let timeline = request(
        &mut client,
        "checkout.pr.timeline.request",
        json!({"cwd":repository,"prNumber":3,"repoOwner":"acme","repoName":"app"}),
    )
    .await;
    assert_eq!(
        timeline["result"]["items"][0]["kind"], "review",
        "{timeline}"
    );
    for method in [
        "checkout.forge.get_check_details.request",
        "checkout.github.get_check_details.request",
    ] {
        let details = request(
            &mut client,
            method,
            json!({
                "cwd":repository,
                "repoOwner":"acme",
                "repoName":"app",
                "checkRunId":9,
                "workflowRunId":44
            }),
        )
        .await;
        assert_eq!(details["result"]["success"], true, "{details}");
        assert_eq!(
            details["result"]["details"]["annotations"][0]["path"],
            "src/lib.rs"
        );
    }

    terminate(&mut process).await;
}

#[tokio::test]
async fn binary_serves_a_versioned_review_and_only_retries_the_displayed_job() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repository");
    create_repository(&repository, &root.path().join("remote.git"));
    let bin = root.path().join("bin");
    fs::create_dir(&bin).unwrap();
    let gh = bin.join("gh");
    fs::write(&gh, r#"#!/bin/sh
set -eu
case "$1 $2" in
  "api rate_limit") echo '{"resources":{"core":{"remaining":20,"limit":30,"reset":100}}}'; exit 0 ;;
  "api user") echo test-user; exit 0 ;;
  "api --include") echo "X-OAuth-Scopes: repo"; exit 0 ;;
  "issue list") echo '[{"number":4,"title":"Issue","url":"https://github.com/acme/app/issues/4"}]'; exit 0 ;;
  "api -X")
    if [ "$3 $4" = "POST repos/acme/app/pulls/3/comments" ]; then
      cat > "$0.inline"
      echo '{}'
      exit 0
    fi
    if [ "$3 $4" = "POST repos/acme/app/issues/3/comments" ]; then
      cat > "$0.body"
      echo '{}'
      exit 0
    fi ;;
esac
head=$(git rev-parse HEAD)
base=$(git rev-parse main)
pr='{"number":3,"url":"https://github.com/acme/app/pull/3","title":"Change","body":"Review","headRefOid":"'"$head"'","baseRefOid":"'"$base"'","state":"OPEN","statusCheckRollup":[{"__typename":"CheckRun","status":"COMPLETED","name":"tests","conclusion":"FAILURE","detailsUrl":"https://github.com/acme/app/actions/runs/44/job/9"}]}'
case "$1 $2" in
  "pr view") [ "$3" = 3 ] || exit 2; echo "$pr" ;;
  "api graphql") echo '{"data":{"repository":{"pullRequest":'"$pr"'}}}' ;;
  "api repos/acme/app/actions/jobs/9") echo '{"head_sha":"'"$head"'","run_id":44,"status":"completed","conclusion":"failure"}' ;;
  "api -X") [ "$3 $4" = "POST repos/acme/app/actions/jobs/9/rerun" ] && echo retry >> "$0.calls" ;;
  *) exit 2 ;;
esac
"#).unwrap();
    fs::set_permissions(&gh, fs::Permissions::from_mode(0o700)).unwrap();
    let log = root.path().join("server.log");
    let mut process = start_with_path(&root.path().join("server"), &log, Some(&prepend_path(&bin)));
    let address = ready(&mut process, &log).await;
    let mut client = connect(&address, &method_names(FORGE_METHODS)).await;
    let timeline = request(
        &mut client,
        "checkout.pr.timeline.request",
        json!({"cwd":repository,"prNumber":3,"repoOwner":"acme","repoName":"app"}),
    )
    .await;
    let account = request(&mut client, "github.account.request", json!({})).await;
    assert_eq!(account["result"]["data"]["login"], "test-user", "{account}");
    assert_eq!(account["result"]["data"]["scopes"], "repo");
    let issues = request(
        &mut client,
        "checkout.github.browse.request",
        json!({"cwd":repository,"kind":"issue","action":"list"}),
    )
    .await;
    assert_eq!(
        issues["result"]["data"]["items"][0]["number"], 4,
        "{issues}"
    );
    let selected = request(
        &mut client,
        "checkout.github.browse.request",
        json!({"cwd":repository,"kind":"pr","action":"detail","number":3}),
    )
    .await;
    let status = &selected["result"]["data"]["prStatus"];
    assert_eq!(status["number"], 3, "{selected}");
    assert_eq!(status["checks"][0]["checkRunId"], 9);
    assert_eq!(status["checks"][0]["workflowRunId"], 44);
    let review = &timeline["result"]["summary"];
    assert_eq!(review["body"], "Review", "{timeline}");
    let mut params = json!({"cwd":repository,"prNumber":3,"expectedUrl":review["url"],"headSha":review["headSha"],"baseSha":review["baseSha"]});
    let files = request(&mut client, "checkout.pr.diff.request", params.clone()).await;
    assert_eq!(
        files["result"]["files"][0]["path"], "feature.txt",
        "{files}"
    );
    params["path"] = json!("feature.txt");
    let source = request(&mut client, "checkout.pr.diff.request", params).await;
    assert_eq!(source["result"]["source"], "feature\n", "{source}");
    assert_review_writes(&mut client, &repository, &bin, review).await;
    let mut retry = json!({"cwd":repository,"prNumber":3,"expectedUrl":review["url"],"headSha":review["baseSha"],"jobId":9,"runId":44});
    let stale = request(&mut client, "checkout.pr.rerun.request", retry.clone()).await;
    assert_eq!(stale["result"]["success"], false, "{stale}");
    retry["headSha"] = review["headSha"].clone();
    let result = request(&mut client, "checkout.pr.rerun.request", retry).await;
    assert_eq!(result["result"]["success"], true, "{result}");
    assert_eq!(fs::read_to_string(bin.join("gh.calls")).unwrap(), "retry\n");
    terminate(&mut process).await;
}

async fn assert_review_writes(
    client: &mut super::transport::Socket,
    repository: &Path,
    bin: &Path,
    review: &serde_json::Value,
) {
    let comment = request(
        client,
        "checkout.github.change.request",
        json!({
          "cwd":repository,"prNumber":3,"expectedUrl":review["url"],"headSha":review["headSha"],
          "action":"comment","body":"Text on stdin"
        }),
    )
    .await;
    assert_eq!(comment["result"]["data"]["success"], true, "{comment}");
    assert_eq!(
        fs::read_to_string(bin.join("gh.body")).unwrap(),
        r#"{"body":"Text on stdin"}"#
    );
    let mut inline = json!({
        "cwd":repository,"prNumber":3,"expectedUrl":review["url"],"headSha":review["headSha"],
        "baseSha":review["baseSha"],"action":"inline",
        "comments":[{"path":"feature.txt","side":"RIGHT","line":2,"body":"Review"}]
    });
    let outside = request(client, "checkout.github.change.request", inline.clone()).await;
    assert!(outside["result"]["error"].is_object());
    assert!(!bin.join("gh.inline").exists());
    inline["comments"][0]["line"] = json!(1);
    let posted = request(client, "checkout.github.change.request", inline).await;
    assert_eq!(posted["result"]["data"]["success"], true, "{posted}");
    let input: serde_json::Value =
        serde_json::from_slice(&fs::read(bin.join("gh.inline")).unwrap()).unwrap();
    assert_eq!(input["commit_id"], review["headSha"]);
    assert_eq!(input["path"], "feature.txt");
}

async fn publish_and_merge(client: &mut super::transport::Socket, repository: &Path) {
    let status = request(
        client,
        "checkout.pr.status.request",
        json!({"cwd":repository}),
    )
    .await;
    assert_eq!(status["result"]["status"]["number"], 3, "{status}");
    assert_eq!(status["result"]["status"]["checksStatus"], "success");
    let expected = &status["result"]["status"]["url"];
    assert_eq!(status["result"]["status"]["isDraft"], true);
    let published = request(
        client,
        "checkout.pr.update.request",
        json!({"cwd":repository, "action":"ready", "expectedUrl":expected}),
    )
    .await;
    assert_eq!(published["result"]["success"], true, "{published}");
    let stale = request(
        client,
        "checkout.pr.update.request",
        json!({"cwd":repository,"action":"close","expectedUrl":"https://github.com/acme/app/pull/4"}),
    )
    .await;
    assert_eq!(stale["result"]["success"], false, "{stale}");
    let merged = request(
        client,
        "checkout.pr.merge.request",
        json!({"cwd":repository,"mergeMethod":"squash","expectedUrl":expected}),
    )
    .await;
    assert_eq!(merged["result"]["success"], true, "{merged}");
}

fn create_repository(repository: &Path, remote: &Path) {
    fs::create_dir_all(repository).unwrap();
    run(repository, &["init", "-b", "main"]);
    run(
        repository,
        &["config", "user.email", "server@example.invalid"],
    );
    run(repository, &["config", "user.name", "Server Test"]);
    fs::write(repository.join("tracked.txt"), "base\n").unwrap();
    run(repository, &["add", "."]);
    run(repository, &["commit", "-m", "base"]);
    run(
        repository,
        &["init", "--bare", "-b", "main", remote.to_str().unwrap()],
    );
    run(
        repository,
        &["remote", "add", "origin", "https://github.com/acme/app.git"],
    );
    run(
        repository,
        &[
            "config",
            &format!("url.{}.insteadOf", remote.display()),
            "https://github.com/acme/app.git",
        ],
    );
    run(repository, &["push", "-u", "origin", "main"]);
    run(repository, &["checkout", "-b", "feature"]);
    fs::write(repository.join("feature.txt"), "feature\n").unwrap();
    run(repository, &["add", "."]);
    run(repository, &["commit", "-m", "feature"]);
}

fn run(path: &Path, arguments: &[&str]) {
    let output = Command::new("git")
        .args(arguments)
        .current_dir(path)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "git {arguments:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
}

fn prepend_path(bin: &Path) -> OsString {
    let mut paths = vec![bin.to_path_buf()];
    paths.extend(std::env::split_paths(
        &std::env::var_os("PATH").unwrap_or_default(),
    ));
    std::env::join_paths(paths).unwrap()
}

fn fake_gh(path: &Path) {
    let script = r#"#!/bin/sh
if [ "$1 $2" = "issue list" ]; then
  echo '[{"number":1,"title":"Issue","url":"https://github.com/acme/app/issues/1","state":"OPEN","body":"body","labels":[{"name":"bug"}],"updatedAt":"2026-01-01T00:00:00Z"}]'
elif [ "$1 $2" = "pr list" ]; then
  echo '[{"number":3,"title":"PR","url":"https://github.com/acme/app/pull/3","state":"OPEN","body":null,"labels":[],"baseRefName":"main","headRefName":"feature","updatedAt":"2026-02-01T00:00:00Z"}]'
elif [ "$1 $2" = "pr view" ] && [ ! -f "$0.ready" ]; then
  echo '{"number":3,"url":"https://github.com/acme/app/pull/3","title":"PR","state":"OPEN","headRefOid":"'"$(git rev-parse HEAD)"'","isDraft":true,"statusCheckRollup":[{"status":"COMPLETED","conclusion":"SUCCESS","name":"tests","__typename":"CheckRun"}]}'
elif [ "$1 $2 $3" = "pr ready https://github.com/acme/app/pull/3" ]; then
  touch "$0.ready"
elif [ "$1 $2 $3" = "pr close https://github.com/acme/app/pull/3" ]; then
  exit 0
elif [ "$1 $2" = "pr view" ]; then
  echo '{"number":3,"url":"https://github.com/acme/app/pull/3","title":"PR","state":"OPEN","headRefOid":"'"$(git rev-parse HEAD)"'","isDraft":false,"baseRefName":"main","headRefName":"feature","mergedAt":null,"reviewDecision":"APPROVED","mergeable":"MERGEABLE","statusCheckRollup":[{"__typename":"CheckRun","name":"tests","status":"COMPLETED","conclusion":"SUCCESS","detailsUrl":"https://example/check","databaseId":9,"checkSuite":{"workflowRun":{"databaseId":44}}}]}'
elif [ "$1 $2 $3" = "pr merge https://github.com/acme/app/pull/3" ]; then
  [ "$4 $5 $6" = "--squash --match-head-commit $(git rev-parse HEAD)" ] || exit 2
elif [ "$1 $2 $3" = "pr merge 3" ]; then
  [ "$4" = "--auto" ] || [ "$4" = "--disable-auto" ] || exit 2
elif [ "$1" = "api" ] && [ "$2" = "-X" ]; then
  echo '{"number":3,"html_url":"https://github.com/acme/app/pull/3"}'
elif [ "$1 $2" = "api graphql" ]; then
  echo '{"data":{"repository":{"pullRequest":{"number":3,"reviews":{"nodes":[{"id":"R1","state":"APPROVED","body":"ship","url":"https://example/review","submittedAt":"2026-01-01T00:00:00Z","author":{"login":"octo","url":null,"avatarUrl":null}}],"pageInfo":{"hasNextPage":false}},"comments":{"nodes":[],"pageInfo":{"hasNextPage":false}},"reviewThreads":{"nodes":[],"pageInfo":{"hasNextPage":false}}}}}}'
elif [ "$1" = "api" ] && [ "$2" = "repos/acme/app/check-runs/9" ]; then
  echo '{"id":9,"name":"tests","status":"completed","conclusion":"success","html_url":"https://example/check","details_url":"https://example/details","check_suite":{"workflow_run":{"id":44}},"output":null}'
# Query parameters must stay in the path; extra fields would turn `gh api` into a POST.
elif [ "$#" -eq 2 ] && [ "$1" = "api" ] && [ "$2" = "repos/acme/app/check-runs/9/annotations?per_page=20" ]; then
  echo '[{"path":"src/lib.rs","start_line":1,"end_line":1,"annotation_level":"notice","message":"ok"}]'
elif [ "$#" -eq 2 ] && [ "$1" = "api" ] && [ "$2" = "repos/acme/app/actions/runs/44/jobs?per_page=100" ]; then
  echo '{"jobs":[]}'
else
  echo "unexpected: $*" >&2
  exit 2
fi
"#;
    fs::write(path, script).unwrap();
    fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
}
