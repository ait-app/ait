//! Offline subprocess counterparts of Paseo forge CLI and GitHub service tests.
use std::time::Instant;

use super::*;
use crate::forge::ports::ChangeRequestDiffStat;
use crate::support::checkout_base;
use serde_json::json;

struct Fixture {
    root: tempfile::TempDir,
    repository: PathBuf,
    forge: LocalForge,
}

impl Fixture {
    fn new(body: &str) -> Self {
        let root = tempfile::tempdir().unwrap();
        let repository = root.path().join("repo");
        create_repository(&repository, true);
        let executable = root.path().join("gh");
        fs::write(&executable, format!("#!/bin/sh\nroot=${{0%/*}}\nprintf '%s\\n' \"$@\" >> \"$root/calls\"\nprintf '%s|%s|%s\\n' \"$GH_HOST\" \"$GH_PROMPT_DISABLED\" \"$GIT_TERMINAL_PROMPT\" >> \"$root/environment\"\n{body}\n")).unwrap();
        fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
        Self {
            root,
            repository,
            forge: LocalForge::with_executable(executable),
        }
    }

    fn cwd(&self) -> &str {
        self.repository.to_str().unwrap()
    }

    fn payload(&self, name: &str, value: &Value) {
        fs::write(self.root.path().join(name), value.to_string()).unwrap();
    }

    fn calls(&self) -> String {
        fs::read_to_string(self.root.path().join("calls")).unwrap()
    }
}

#[test]
fn updates_only_the_displayed_open_pull_request() {
    let fixture = Fixture::new(r#"if [ "$2" = view ]; then cat "$root/pr"; fi"#);
    let url = "https://github.com/upstream/app/pull/7";
    let mut pull = json!({
        "number":7, "title":"Feature","headRefOid":"abc", "url":url, "state":"OPEN", "isDraft":true
    });
    fixture.payload("pr", &pull);
    let update = |expected, action| {
        fixture
            .forge
            .update_current_pull_request(fixture.cwd(), Some(expected), action)
    };
    let merge = PullRequestAction::Merge(PullRequestMergeMethod::Squash);
    assert!(update(url, merge).is_err());
    assert!(
        fixture
            .forge
            .update_current_pull_request(fixture.cwd(), None, PullRequestAction::Ready)
            .is_err()
    );
    assert!(
        update(
            "https://github.com/other/app/pull/7",
            PullRequestAction::Close
        )
        .is_err()
    );
    assert!(
        update(
            "https://github.com/upstream/app/pull/8",
            PullRequestAction::Ready
        )
        .is_err()
    );
    update(url, PullRequestAction::Ready).unwrap();
    update(url, PullRequestAction::Close).unwrap();
    pull["isDraft"] = json!(false);
    fixture.payload("pr", &pull);
    assert!(update(url, PullRequestAction::Ready).is_err());
    update(url, merge).unwrap();
    pull["state"] = json!("CLOSED");
    fixture.payload("pr", &pull);
    assert!(update(url, PullRequestAction::Close).is_err());
    assert!(update(url, merge).is_err());

    let calls = fixture.calls();
    for command in ["ready", "close", "merge"] {
        assert_eq!(calls.matches(&format!("pr\n{command}\n")).count(), 1);
        assert!(calls.contains(&format!("pr\n{command}\n{url}\n")));
    }
    assert!(!calls.contains("--delete-branch"));
}

#[test]
fn enterprise_gh_calls_route_to_remote_host_with_interactive_prompts_disabled() {
    let fixture = Fixture::new("printf '[]'");
    run(
        &fixture.repository,
        &[
            "remote",
            "set-url",
            "origin",
            "https://github.enterprise/acme/app.git",
        ],
    );
    fixture
        .forge
        .search(
            fixture.cwd(),
            "",
            1,
            &[ForgeSearchKind::Issue],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(
        fs::read_to_string(fixture.root.path().join("environment")).unwrap(),
        "|1|0\ngithub.enterprise|1|0\n"
    );
}

#[test]
fn search_only_requests_pull_requests_when_issues_are_excluded() {
    let fixture = Fixture::new("printf '[]'");
    fixture
        .forge
        .search(
            fixture.cwd(),
            "bug",
            8,
            &[ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    let calls = fixture.calls();
    assert!(calls.starts_with("pr\nlist\n--search\nbug\n"), "{calls}");
    assert!(!calls.contains("issue\n"));
    assert!(calls.ends_with("--limit\n8\n"));
}

#[test]
fn search_reaches_merged_and_closed_items_only_when_asked_for_every_state() {
    let fixture = Fixture::new("printf '[]'");
    let kinds = [ForgeSearchKind::Issue, ForgeSearchKind::ChangeRequest];
    fixture
        .forge
        .search(fixture.cwd(), "795", 5, &kinds, ForgeSearchStates::Open)
        .unwrap();
    assert!(!fixture.calls().contains("--state\n"));
    fixture
        .forge
        .search(fixture.cwd(), "795", 5, &kinds, ForgeSearchStates::All)
        .unwrap();
    let calls = fixture.calls();
    assert_eq!(calls.matches("--state\nall\n--limit\n5\n").count(), 2);
}

#[test]
fn search_merges_kinds_by_recency_before_applying_the_shared_result_limit() {
    let fixture = Fixture::new("cat \"$root/$1.json\"");
    fixture.payload("issue.json", &json!([
        {"number":1,"title":"older","url":"https://example/1","state":"OPEN","updatedAt":"2026-01-01"},
        {"number":3,"title":"newest","url":"https://example/3","state":"OPEN","updatedAt":"2026-03-01"}]));
    fixture.payload("pr.json", &json!([{ "number":2,"title":"middle","url":"https://example/2","state":"OPEN","updatedAt":"2026-02-01"}]));
    let result = fixture
        .forge
        .search(
            fixture.cwd(),
            "",
            2,
            &[ForgeSearchKind::Issue, ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(
        result
            .items
            .iter()
            .map(|item| item.number)
            .collect::<Vec<_>>(),
        [3, 2]
    );
    assert_eq!(result.items[1].kind, ForgeSearchKind::ChangeRequest);
}

#[test]
fn search_reads_change_request_author_diff_size_and_draft() {
    let fixture = Fixture::new("cat \"$root/$1.json\"");
    fixture.payload(
        "pr.json",
        &json!([
            {"number":7,"title":"sized","url":"https://example/7","state":"OPEN",
             "author":{"login":"octocat","is_bot":false},
             "additions":963,"deletions":354,"changedFiles":15,"isDraft":true},
            {"number":8,"title":"automated","url":"https://example/8","state":"OPEN",
             "author":{"login":"app/dependabot","is_bot":true},"additions":1,"isDraft":false}
        ]),
    );
    let result = fixture
        .forge
        .search(
            fixture.cwd(),
            "",
            2,
            &[ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert!(
        fixture
            .calls()
            .contains("author,additions,deletions,changedFiles,isDraft\n")
    );
    let sized = &result.items[0];
    assert_eq!(sized.author.as_deref(), Some("octocat"));
    assert_eq!(
        sized.author_avatar_url.as_deref(),
        Some("https://github.com/octocat.png?size=64")
    );
    assert_eq!(
        sized.diff_stat,
        Some(ChangeRequestDiffStat {
            additions: 963,
            deletions: 354,
            changed_files: 15,
        })
    );
    assert_eq!(sized.is_draft, Some(true));
    let automated = &result.items[1];
    assert_eq!(automated.is_draft, Some(false));
    assert_eq!(automated.author.as_deref(), Some("app/dependabot"));
    assert_eq!(automated.author_avatar_url, None);
    assert_eq!(automated.diff_stat, None);
}

#[test]
fn partial_search_command_failure_preserves_successful_results() {
    let fixture = Fixture::new(
        "if [ \"$1\" = issue ]; then echo 'HTTP 403 forbidden' >&2; exit 1; fi\ncat \"$root/pr.json\"",
    );
    fixture.payload(
        "pr.json",
        &json!([{ "number":2,"title":"available","url":"https://example/2","state":"OPEN"}]),
    );
    let result = fixture
        .forge
        .search(
            fixture.cwd(),
            "",
            2,
            &[ForgeSearchKind::Issue, ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(result.auth_state, ForgeAuthState::Authenticated);
    assert_eq!(result.items.len(), 1);
    assert_eq!(result.items[0].number, 2);
}

#[test]
fn malformed_search_json_fails_instead_of_returning_a_successful_empty_result() {
    let fixture = Fixture::new("printf '{invalid'");
    let error = fixture
        .forge
        .search(
            fixture.cwd(),
            "",
            2,
            &[ForgeSearchKind::Issue],
            ForgeSearchStates::Open,
        )
        .unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Unknown);
}

#[test]
fn fork_timeline_uses_the_explicit_parent_repository_identity() {
    let fixture =
        Fixture::new("printf '{\"data\":{\"repository\":{\"pullRequest\":{\"number\":42}}}}'");
    let result = fixture
        .forge
        .pull_request_timeline(fixture.cwd(), 42, "parent", "upstream")
        .unwrap();
    assert_eq!(result.pr_number, 42);
    let calls = fixture.calls();
    assert!(
        calls.contains("-f\nowner=parent\n-f\nname=upstream\n-F\nnumber=42\n"),
        "{calls}"
    );
    assert!(calls.contains("pullRequestReview"));
}

#[test]
fn checkout_lookup_passes_numeric_looking_repository_names_as_strings() {
    use model::workspace::worktrees::ChangeRequestResolver;
    let fixture = Fixture::new(
        "if [ \"$1\" = repo ]; then printf '{\"owner\":{\"login\":\"2048\"},\"name\":\"@app\"}'; \
         else printf '{\"data\":{\"repository\":{\"pullRequest\":{\"number\":7,\"headRefName\":\"topic\"}}}}'; fi",
    );
    let target = fixture
        .forge
        .resolve_change_request(
            fixture.cwd(),
            &domain::workspace::worktrees::WorktreeChangeRequest {
                forge: Some("github".to_owned()),
                number: 7,
                project_path: None,
                expected_head_sha: None,
                expected_base_sha: None,
            },
            None,
        )
        .unwrap();
    assert_eq!(target.head_ref, "topic");
    let calls = fixture.calls();
    assert!(
        calls.contains("-f\nowner=2048\n-f\nname=@app\n-F\nnumber=7\n"),
        "{calls}"
    );
}

#[test]
fn timeline_distinguishes_missing_pull_requests_forbidden_access_and_unrelated_failures() {
    let fixture = Fixture::new("cat \"$root/error\" >&2\nexit 1");
    for (message, expected) in [
        (
            "Could not resolve to a PullRequest",
            Some(TimelineErrorKind::NotFound),
        ),
        (
            "HTTP 403 resource not accessible",
            Some(TimelineErrorKind::Forbidden),
        ),
        ("unrelated repository not found", None),
    ] {
        fs::write(fixture.root.path().join("error"), message).unwrap();
        let result = fixture
            .forge
            .pull_request_timeline(fixture.cwd(), 42, "parent", "upstream");
        if let Some(expected) = expected {
            let result = result.unwrap();
            assert!(result.items.is_empty());
            assert_eq!(result.error.unwrap().kind, expected);
        } else {
            assert_eq!(result.unwrap_err().kind, ForgeFailureKind::Unknown);
        }
    }
}

#[test]
fn status_reports_github_merge_readiness_and_the_target_repository_methods() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr.json" ;;
  "api graphql") cat "$root/policy.json" ;;
  *) exit 1 ;;
esac"#,
    );
    fixture.payload(
        "pr.json",
        &json!({
            "number": 7, "url": "https://github.com/parent/upstream/pull/7",
            "title": "Work", "state": "OPEN", "mergeable": "MERGEABLE",
            "mergeStateStatus": "CLEAN", "autoMergeRequest": null
        }),
    );
    let policy = json!({
        "mergeCommitAllowed": false, "squashMergeAllowed": true, "rebaseMergeAllowed": false
    });
    fixture.payload("policy.json", &json!({"data": {"repository": policy}}));

    let status = fixture
        .forge
        .current_pull_request_status(fixture.cwd())
        .unwrap()
        .status
        .unwrap();

    let facts = status.forge_specific.unwrap();
    assert_eq!(facts["forge"], "github");
    assert_eq!(facts["mergeStateStatus"], "CLEAN");
    assert_eq!(facts["repository"], policy);
    assert_eq!(status.github.unwrap()["repository"], policy);
    let calls = fixture.calls();
    assert!(calls.contains("mergeStateStatus"));
    assert!(calls.contains("-f\nowner=parent\n-f\nname=upstream\n"));
}

#[test]
fn status_keeps_github_restrictions_when_the_method_lookup_fails() {
    let fixture = Fixture::new(r#"test "$1" = pr || exit 1; cat "$root/pr.json""#);
    fixture.payload(
        "pr.json",
        &json!({
            "number": 7, "url": "https://github.com/acme/app/pull/7",
            "title": "Work", "state": "OPEN", "mergeable": "MERGEABLE",
            "mergeStateStatus": "BLOCKED",
            "autoMergeRequest": {
                "mergeMethod": "SQUASH", "enabledBy": {"login": "octocat"},
                "enabledAt": "2026-12-15T01:00:00Z", "commitBody": "private body"
            }
        }),
    );

    let status = fixture
        .forge
        .current_pull_request_status(fixture.cwd())
        .unwrap()
        .status
        .unwrap();

    let facts = status.forge_specific.unwrap();
    assert_eq!(facts["mergeStateStatus"], "BLOCKED");
    assert!(facts.get("repository").is_none());
    assert_eq!(
        facts["autoMergeRequest"],
        json!({
            "mergeMethod": "SQUASH", "enabledBy": "octocat", "enabledAt": "2026-12-15T01:00:00Z"
        })
    );
    assert!(fixture.calls().contains("autoMergeRequest"));
}

#[test]
fn status_distinguishes_an_unmatched_branch_from_authentication_failure() {
    let fixture = Fixture::new("cat \"$root/error\" >&2\nexit 1");
    for (message, expected) in [
        (
            "no pull requests found for branch",
            ForgeAuthState::Authenticated,
        ),
        (
            "authentication required; gh auth login",
            ForgeAuthState::Unauthenticated,
        ),
    ] {
        fs::write(fixture.root.path().join("error"), message).unwrap();
        let result = fixture
            .forge
            .current_pull_request_status(fixture.cwd())
            .unwrap();
        assert!(result.status.is_none());
        assert_eq!(result.auth_state, expected);
    }
}

#[test]
fn bounded_command_kills_a_hung_process_at_the_requested_deadline() {
    let mut command = Command::new("/bin/sh");
    command.args(["-c", "while :; do :; done"]);
    let started = Instant::now();
    let error = run_command(command, Duration::from_millis(30), CommandFamily::Forge).unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Unknown);
    assert!(error.message.contains("timed out"));
    assert!(started.elapsed() < Duration::from_secs(5));
}

#[test]
fn bounded_command_accepts_the_output_limit_and_rejects_one_extra_byte() {
    for (size, succeeds) in [(OUTPUT_LIMIT, true), (OUTPUT_LIMIT + 1, false)] {
        let mut command = Command::new("/bin/sh");
        command.args([
            "-c",
            "head -c \"$1\" /dev/zero",
            "fixture",
            &size.to_string(),
        ]);
        let result = run_command(command, Duration::from_secs(5), CommandFamily::Forge);
        if succeeds {
            assert_eq!(result.unwrap().stdout.len() as u64, OUTPUT_LIMIT);
        } else {
            assert!(result.unwrap_err().message.contains("output exceeded"));
        }
    }
}

#[test]
fn detached_checkout_has_no_current_pull_request_and_never_invokes_the_cli() {
    let fixture = Fixture::new("exit 99");
    run(&fixture.repository, &["switch", "--detach", "--quiet"]);
    let result = fixture
        .forge
        .current_pull_request_status(fixture.cwd())
        .unwrap();
    assert!(result.status.is_none());
    assert_eq!(result.forge.as_deref(), Some("github"));
    assert_eq!(result.auth_state, ForgeAuthState::NoRemote);
    assert!(!fixture.root.path().join("calls").exists());
}

#[test]
fn check_identity_is_validated_before_requesting_remote_data() {
    use crate::forge::ports::CheckDetailsQuery;
    let fixture = Fixture::new("exit 99");
    for query in [
        CheckDetailsQuery::default(),
        CheckDetailsQuery {
            repo_owner: Some("acme"),
            ..Default::default()
        },
        CheckDetailsQuery {
            repo_owner: Some("acme"),
            repo_name: Some("app"),
            ..Default::default()
        },
    ] {
        let error = fixture
            .forge
            .check_details(fixture.cwd(), query)
            .unwrap_err();
        assert_eq!(error.kind, ForgeFailureKind::Invalid);
    }
    assert!(!fixture.root.path().join("calls").exists());
}

#[test]
fn matrix_jobs_outside_the_first_page_share_a_verified_lookup() {
    use crate::forge::ports::CheckDetailsQuery;

    let fixture = Fixture::new(
        r#"
case "$2" in
  */annotations*) echo '[]' ;;
  */runs/*/jobs?per_page=100) cat "$root/page" ;;
  */jobs/101) cat "$root/selected" ;;
  */jobs/101/logs) echo 'test output' ;;
  */check-runs/101) echo '{"id":101,"name":"matrix","status":"completed"}' ;;
  *) exit 1 ;;
esac"#,
    );
    let jobs = (1..=100)
        .map(|id| json!({"id":id,"name":"matrix","conclusion":"failure"}))
        .collect::<Vec<_>>();
    fixture.payload("page", &json!({"total_count":101,"jobs":jobs}));
    let selected = json!({
        "id":101,"run_id":42,"name":"matrix","status":"completed","conclusion":"failure",
        "steps":[{"name":"last shard","conclusion":"failure"}]
    });
    fixture.payload("selected", &selected);
    let read = |part, run, scope| {
        fixture.forge.check_details(
            fixture.cwd(),
            CheckDetailsQuery {
                part,
                scope,
                repo_owner: Some("acme"),
                repo_name: Some("app"),
                check_run_id: Some(101),
                workflow_run_id: Some(run),
                ..Default::default()
            },
        )
    };
    let overview = read(Some("overview"), 42, Some("user")).unwrap();
    assert!(overview.truncated);
    assert_eq!(overview.steps[0].name, "last shard");
    assert!(overview.failed_jobs.iter().any(|job| job.job_id == 101));
    let log = read(Some("log"), 42, Some("user")).unwrap();
    assert_eq!(log.log_tail.as_deref(), Some("test output"));
    let calls = fixture.calls();
    assert_eq!(calls.matches("/runs/42/jobs?").count(), 1);
    assert_eq!(calls.matches("/jobs/101\n").count(), 1);

    // A cached job must still belong to the requested run.
    assert!(read(Some("log"), 43, Some("user")).is_err());
    let legacy = read(None, 42, None).unwrap();
    let failed = legacy
        .failed_jobs
        .iter()
        .find(|job| job.job_id == 101)
        .unwrap();
    assert_eq!(failed.log_tail.as_deref(), Some("test output"));
    for (key, value) in [
        ("id", json!(102)),
        ("run_id", json!(43)),
        ("status", json!("in_progress")),
        ("conclusion", Value::Null),
    ] {
        let mut invalid = selected.clone();
        invalid[key] = value;
        fixture.payload("selected", &invalid);
        assert!(read(Some("log"), 42, None).is_err(), "{key}");
        assert!(read(Some("overview"), 42, None).is_err(), "{key}");
    }
}

#[test]
fn cli_limit_blocks_timeline_and_actions_across_readers_without_reprobing() {
    let fixture = Fixture::new(
        r#"
if [ "$2" = rate_limit ]; then
  echo '{"resources":{}}'
else
  echo "HTTP 429" >&2
  exit 1
fi"#,
    );
    let reader = fixture.forge.clone();
    let cwd = fixture.cwd();
    assert!(
        fixture
            .forge
            .pull_request_timeline(cwd, 7, "acme", "app")
            .is_err()
    );
    let calls = fixture.calls();
    assert_eq!(calls.matches("api\nrate_limit\n").count(), 1);
    assert!(reader.pull_request_timeline(cwd, 8, "acme", "app").is_err());
    for part in [Some("overview"), Some("log"), None] {
        let result = reader.check_details(
            cwd,
            crate::forge::ports::CheckDetailsQuery {
                part,
                repo_owner: Some("acme"),
                repo_name: Some("app"),
                check_run_id: Some(9),
                workflow_run_id: Some(42),
                ..Default::default()
            },
        );
        assert!(result.unwrap_err().message.contains("rate limit"));
    }
    assert_eq!(fixture.calls(), calls);
    let context = reader.read_context(&fixture.repository).unwrap();
    reader
        .fetch_gh(
            &fixture.repository,
            &context,
            read::Request::Rest("rate_limit", "application/vnd.github+json"),
            &strings(&["api", "rate_limit"]),
        )
        .unwrap();
    assert_eq!(fixture.calls().matches("api\nrate_limit\n").count(), 2);
}

#[test]
fn standalone_checks_do_not_request_an_unrelated_workflow() {
    let fixture = Fixture::new(
        "case \"$2\" in */annotations?per_page=20) printf '[]';; *) printf '{\"id\":9,\"name\":\"lint\"}';; esac",
    );
    let result = fixture
        .forge
        .check_details(
            fixture.cwd(),
            crate::forge::ports::CheckDetailsQuery {
                repo_owner: Some("acme"),
                repo_name: Some("app"),
                check_run_id: Some(9),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(result.check_run_id, 9);
    assert!(result.workflow_run_id.is_none());
    assert!(result.failed_jobs.is_empty());
    assert!(!result.truncated);
    assert!(!fixture.calls().contains("actions/runs"));
}

#[test]
fn unexpected_cli_failures_are_not_reported_as_successful_empty_status() {
    let fixture = Fixture::new("echo 'unexpected transport failure' >&2; exit 1");
    let error = fixture
        .forge
        .current_pull_request_status(fixture.cwd())
        .unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Unknown);
    assert!(error.message.contains("unexpected transport failure"));
    for source in [
        fixture.repository.join("tracked.txt"),
        fixture.root.path().to_path_buf(),
    ] {
        assert!(
            fixture
                .forge
                .current_pull_request_status(source.to_str().unwrap())
                .is_err()
        );
    }
}

#[test]
fn inferred_pull_request_base_prefers_remote_head_and_rejects_using_head_itself() {
    let fixture = Fixture::new("exit 99");
    assert_eq!(
        resolve_base(&fixture.repository, None, "feature").unwrap(),
        "main"
    );
    run(
        &fixture.repository,
        &["update-ref", "refs/remotes/origin/release", "HEAD"],
    );
    run(
        &fixture.repository,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/release",
        ],
    );
    assert_eq!(
        resolve_base(&fixture.repository, None, "feature").unwrap(),
        "release"
    );
    run(
        &fixture.repository,
        &["symbolic-ref", "--delete", "refs/remotes/origin/HEAD"],
    );
    run(&fixture.repository, &["branch", "-m", "main", "master"]);
    assert_eq!(
        resolve_base(&fixture.repository, None, "feature").unwrap(),
        "master"
    );
    assert_eq!(
        resolve_base(&fixture.repository, None, "master")
            .unwrap_err()
            .kind,
        ForgeFailureKind::Unknown
    );
    assert!(!fixture.root.path().join("calls").exists());
}

#[test]
fn inferred_pull_request_base_prefers_the_recorded_base_over_the_remote_head() {
    let fixture = Fixture::new("exit 99");
    run(
        &fixture.repository,
        &["update-ref", "refs/remotes/origin/release", "HEAD"],
    );
    run(
        &fixture.repository,
        &[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/release",
        ],
    );
    checkout_base::write(&fixture.repository.join(".git"), "develop").unwrap();
    assert_eq!(
        resolve_base(&fixture.repository, None, "feature").unwrap(),
        "release",
        "a recorded branch that does not exist is not a pull request target"
    );

    run(&fixture.repository, &["branch", "develop"]);
    let local_only = resolve_base(&fixture.repository, None, "feature").unwrap_err();
    assert_eq!(local_only.kind, ForgeFailureKind::Unknown);
    assert!(
        local_only
            .message
            .contains("Base branch develop is not on origin"),
        "{}",
        local_only.message
    );

    run(
        &fixture.repository,
        &["update-ref", "refs/remotes/origin/develop", "HEAD"],
    );
    assert_eq!(
        resolve_base(&fixture.repository, None, "feature").unwrap(),
        "develop"
    );
    assert_eq!(
        resolve_base(&fixture.repository, None, "develop").unwrap(),
        "release",
        "a branch is not its own pull request target"
    );
    assert_eq!(
        resolve_base(&fixture.repository, Some("origin/hotfix"), "feature").unwrap(),
        "hotfix"
    );
    assert!(!fixture.root.path().join("calls").exists());
}

#[test]
fn checkout_falls_back_to_pr_view_for_a_missing_head_and_rejects_mismatched_forge_data() {
    use domain::workspace::worktrees::WorktreeChangeRequest;
    let fixture = Fixture::new(
        "case \"$1\" in repo) printf '{\"owner\":{\"login\":\"acme\"},\"name\":\"app\"}';; api) cat \"$root/facts\";; pr) printf '{\"headRefName\":\"feature/fallback\"}';; esac",
    );
    let source = WorktreeChangeRequest {
        forge: Some("github".to_owned()),
        number: 42,
        project_path: None,
        expected_head_sha: None,
        expected_base_sha: None,
    };
    fixture.payload(
        "facts",
        &json!({"data":{"repository":{"pullRequest":{"number":42,"baseRefName":"main"}}}}),
    );
    let checkout = fixture
        .forge
        .resolve_change_request(fixture.cwd(), &source, None)
        .unwrap();
    assert_eq!(checkout.head_ref, "feature/fallback");
    assert_eq!(checkout.local_branch, "feature/fallback");
    assert!(checkout.track_origin);
    assert!(
        fixture
            .calls()
            .contains("pr\nview\n42\n--json\nheadRefName")
    );
    fixture.payload(
        "facts",
        &json!({"data":{"repository":{"pullRequest":{"number":43}}}}),
    );
    assert!(
        fixture
            .forge
            .resolve_change_request(fixture.cwd(), &source, None)
            .is_err()
    );
    let other_forge = WorktreeChangeRequest {
        forge: Some("gitlab".to_owned()),
        number: 42,
        project_path: None,
        expected_head_sha: None,
        expected_base_sha: None,
    };
    assert_eq!(
        fixture
            .forge
            .resolve_change_request(fixture.cwd(), &other_forge, None),
        Err(domain::workspace::worktrees::WorktreeError::ForgeUnavailable)
    );
}

#[test]
fn reset_detaches_existing_prs_and_allows_new_prs_on_the_same_branch() {
    let fixture = Fixture::new("cat \"$root/status.json\"");
    let branch = git_optional(
        &fixture.repository,
        &["branch", "--show-current"],
        READ_TIMEOUT,
    )
    .unwrap()
    .unwrap();
    run(
        &fixture.repository,
        &[
            "config",
            &format!("branch.{branch}.ait-reset-at"),
            "2026-10-13T00:00:00Z",
        ],
    );
    for state in ["OPEN", "CLOSED", "MERGED"] {
        for (created_at, expected) in [
            (Some("2026-10-12T00:00:00Z"), false),
            (Some("2026-10-13T00:00:00Z"), false),
            (Some("2026-10-14T00:00:00Z"), true),
            (None, false),
        ] {
            fixture.payload(
                "status.json",
                &json!({
                    "number": 42,
                    "url": "https://github.com/acme/app/pull/42",
                    "title": "Work",
                    "state": state,
                    "createdAt": created_at,
                }),
            );
            let read = fixture
                .forge
                .current_pull_request_status(fixture.cwd())
                .unwrap();
            assert_eq!(read.status.is_some(), expected, "{state}: {created_at:?}");
        }
    }
}

#[test]
fn status_names_a_renamed_upstream_that_gh_cannot_resolve_through_push() {
    let renamed = ["branch.feature.merge=refs/heads/claude/fix"].as_slice();
    let same_name = ["branch.feature.merge=refs/heads/feature"].as_slice();
    let default_branch = ["branch.feature.merge=refs/heads/main"].as_slice();
    let push_upstream = [
        "branch.feature.merge=refs/heads/claude/fix",
        "push.default=upstream",
    ]
    .as_slice();
    for (settings, expected) in [
        (&[][..], "pr\nview\n--json\n"),
        (renamed, "pr\nview\nclaude/fix\n--json\n"),
        (same_name, "pr\nview\n--json\n"),
        (default_branch, "pr\nview\n--json\n"),
        (push_upstream, "pr\nview\n--json\n"),
    ] {
        let fixture = Fixture::new("cat \"$root/status.json\"");
        fixture.payload(
            "status.json",
            &json!({
                "number": 7,
                "url": "https://github.com/acme/app/pull/7",
                "title": "Work",
                "state": "OPEN",
                "headRefName": "claude/fix",
            }),
        );
        let main = git_required(&fixture.repository, &["rev-parse", "main"], READ_TIMEOUT).unwrap();
        for reference in ["refs/remotes/origin/main", "refs/remotes/origin/claude/fix"] {
            run(&fixture.repository, &["update-ref", reference, &main]);
        }
        run(
            &fixture.repository,
            &[
                "symbolic-ref",
                "refs/remotes/origin/HEAD",
                "refs/remotes/origin/main",
            ],
        );
        run(
            &fixture.repository,
            &["config", "branch.feature.remote", "origin"],
        );
        for setting in settings {
            let (key, value) = setting.split_once('=').unwrap();
            run(&fixture.repository, &["config", key, value]);
        }

        let read = fixture
            .forge
            .current_pull_request_status(fixture.cwd())
            .unwrap();

        assert_eq!(read.status.unwrap().number, Some(7), "{settings:?}");
        let calls = fixture.calls();
        assert!(calls.starts_with(expected), "{settings:?}: {calls}");
    }
}

#[test]
fn review_snapshot_pins_committed_sources_and_guards_retries() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr" ;;
  "config get") echo test-user ;;
  "api -X") exit 0 ;;
  *actions/*) cat "$root/target" ;;
  *) exit 1 ;;
esac"#,
    );
    let cwd = &fixture.repository;
    let base = git_required(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    fs::write(cwd.join("tracked.txt"), "committed\n").unwrap();
    run(cwd, &["commit", "-am", "feature"]);
    let head = git_required(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    fs::write(cwd.join("tracked.txt"), "dirty\n").unwrap();
    let url = "https://github.com/acme/app/pull/7";
    fixture.payload("pr", &json!({
        "number":7, "url":url, "title":"PR", "state":"OPEN",
        "baseRefOid":base, "headRefOid":head, "statusCheckRollup":[
            {"__typename":"CheckRun","status":"COMPLETED","conclusion":"FAILURE","name":"lint",
             "detailsUrl":"https://github.com/acme/app/actions/runs/12/job/34?check_suite_focus=true"}
        ]
    }));
    let target = ReviewTarget {
        number: None,
        url,
        head: &head,
    };
    let forge = crate::forge::service::Forge::new(Box::new(fixture.forge.clone()));
    let detail = fixture.forge.github(
        fixture.cwd(),
        &json!({"action":"detail","kind":"pr","number":7}),
        false,
    );
    assert!(detail.is_ok(), "{detail:?}");
    let call_count = || fixture.calls().matches("pr\nview").count();
    let count = call_count();
    let pinned = ReviewTarget {
        number: Some(7),
        ..target
    };
    forge
        .review_content(fixture.cwd(), pinned, &base, None)
        .unwrap();
    assert_eq!(call_count(), count);
    assert!(
        forge
            .review_content(fixture.cwd(), pinned, &head, None)
            .is_err()
    );
    assert_eq!(call_count(), count + 1);
    let read = |base, path| forge.review_content(fixture.cwd(), target, base, path);
    let ReviewContent::Files(files) = read(&base, None).unwrap() else {
        panic!()
    };
    assert_eq!(
        files.files[0].hunks[0].lines.last().unwrap().content,
        "committed"
    );
    let ReviewContent::Source(text) = read(&base, Some("tracked.txt")).unwrap() else {
        panic!()
    };
    assert_eq!(text, "committed\n");
    assert!(read(&head, None).is_err());
    assert!(read(&base, Some("../secret")).is_err());
    let retry = |run, job| forge.rerun_check(fixture.cwd(), target, run, job);
    assert!(retry(13, None).is_err());
    assert!(retry(12, Some(35)).is_err());
    assert!(
        forge
            .rerun_check(
                fixture.cwd(),
                ReviewTarget {
                    number: None,
                    url,
                    head: &base
                },
                12,
                None
            )
            .is_err()
    );
    fixture.payload("target", &json!({"head_sha":base,"run_id":12}));
    assert!(retry(12, Some(34)).is_err());
    fixture.payload(
        "target",
        &json!({"head_sha":head,"run_id":12,"status":"completed","conclusion":"failure"}),
    );
    retry(12, Some(34)).unwrap();
    retry(12, None).unwrap();
    let calls = fixture.calls();
    assert_eq!(calls.matches("POST").count(), 2);
    assert!(calls.contains("repos/acme/app/actions/jobs/34/rerun"));
    assert!(calls.contains("repos/acme/app/actions/runs/12/rerun-failed-jobs"));
}

#[test]
fn review_names_a_renamed_upstream_when_a_tag_shares_the_branch_name() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr" ;;
  *) exit 1 ;;
esac"#,
    );
    let cwd = &fixture.repository;
    let base = git_required(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    fs::write(cwd.join("tracked.txt"), "committed\n").unwrap();
    run(cwd, &["commit", "-am", "feature"]);
    let head = git_required(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    run(
        cwd,
        &["update-ref", "refs/remotes/origin/claude/fix", &head],
    );
    run(cwd, &["config", "branch.feature.remote", "origin"]);
    run(
        cwd,
        &["config", "branch.feature.merge", "refs/heads/claude/fix"],
    );
    run(cwd, &["tag", "feature", &base]);
    let url = "https://github.com/acme/app/pull/7";
    fixture.payload(
        "pr",
        &json!({"number":7, "url":url, "baseRefOid":base, "headRefOid":head}),
    );
    let target = ReviewTarget {
        number: None,
        url,
        head: &head,
    };

    crate::forge::service::Forge::new(Box::new(fixture.forge.clone()))
        .review_content(fixture.cwd(), target, &base, None)
        .unwrap();

    let calls = fixture.calls();
    assert!(calls.contains("pr\nview\nclaude/fix\n"), "{calls}");
}

#[test]
fn review_falls_back_to_pinned_remote_objects_and_preserves_thread_context() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr" ;;
  "api graphql") cat "$root/timeline" ;;
  *compare*) printf 'diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n' ;;
  *contents*) printf 'remote\n' ;;
  *) exit 1 ;;
esac"#,
    );
    let url = "https://github.com/acme/app/pull/7";
    let head = "a".repeat(40);
    let base = "b".repeat(40);
    fixture.payload(
        "pr",
        &json!({"url":url,"baseRefOid":base,"headRefOid":head}),
    );
    fixture.payload("timeline",&json!({"data":{"repository":{"pullRequest":{
        "number":7,"url":url,"body":"summary",
        "assignees":{"nodes":[{"login":"author"}]},
        "latestReviews":{"nodes":[{"state":"APPROVED","author":{"login":"peer"}}]},
        "reviewRequests":{"nodes":[{"requestedReviewer":{"slug":"team"}}]},
        "reviewThreads":{"nodes":[{"id":"t","path":"f","diffSide":"LEFT","isOutdated":true,
            "comments":{"nodes":[{"id":"c","author":{"login":"bot","__typename":"Bot"},"diffHunk":"@@ -1 +1 @@\n-a"}]}
        }]}
    }}}}));
    let summary = fixture
        .forge
        .pull_request_timeline(fixture.cwd(), 7, "acme", "app")
        .unwrap()
        .summary
        .unwrap();
    assert_eq!(summary["threads"]["t"]["patch"], "@@ -1 +1 @@\n-a");
    assert_eq!(summary["reviewers"]["team/team"], "PENDING");
    assert_eq!(summary["reviewers"]["peer"], "APPROVED");
    assert_eq!(summary["bots"][0], "bot");
    let read = |path| {
        fixture
            .forge
            .review_content(
                fixture.cwd(),
                ReviewTarget {
                    number: None,
                    url,
                    head: &head,
                },
                &base,
                path,
            )
            .unwrap()
    };
    assert!(matches!(read(None),ReviewContent::Files(diff) if diff.files.len()==1));
    assert!(matches!(read(Some("a b/#?.rs")),ReviewContent::Source(text) if text=="remote\n"));
    let calls = fixture.calls();
    assert!(calls.contains(&format!("compare/{base}...{head}")));
    assert!(calls.contains(&format!("contents/a%20b/%23%3F.rs?ref={head}")));
}

#[test]
fn completed_actions_expose_selected_logs_and_limit_retries_to_valid_targets() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr" ;;
  "api -X") exit 0 ;;
  */annotations*) echo '[]' ;;
  */jobs\?*) echo '{"jobs":[{"id":9,"name":"lint","conclusion":"success"},{"id":10,"name":"other","conclusion":"skipped"}]}' ;;
  */9/logs) test "$3" = --allow-escape-sequences || exit 1; printf '\033[32mdone\033[0m\r\n' ;;
  */jobs/9) cat "$root/target" ;;
  *) echo '{"id":9,"name":"lint"}' ;;
esac"#,
    );
    let url = "https://github.com/acme/app/pull/7";
    let head = git_required(&fixture.repository, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    fixture.payload(
        "pr",
        &json!({
            "number":7, "url":url, "title":"PR", "state":"OPEN", "isDraft":true,
            "headRefOid":head, "statusCheckRollup":[
                {"__typename":"CheckRun","status":"COMPLETED","conclusion":"SUCCESS","name":"lint",
                 "detailsUrl":"https://github.com/acme/app/actions/runs/42/job/9"},
                {"__typename":"CheckRun","status":"COMPLETED","conclusion":"SKIPPED","name":"other",
                 "detailsUrl":"https://github.com/acme/app/actions/runs/42/job/10"}
            ]
        }),
    );
    let details = |id| {
        fixture
            .forge
            .check_details(
                fixture.cwd(),
                crate::forge::ports::CheckDetailsQuery {
                    repo_owner: Some("acme"),
                    repo_name: Some("app"),
                    check_run_id: Some(id),
                    workflow_run_id: Some(42),
                    ..Default::default()
                },
            )
            .unwrap()
    };
    let result = details(9);
    assert_eq!(result.log_tail.as_deref(), Some("done"));
    assert_eq!(result.log_truncated, Some(false));
    assert!(result.failed_jobs.is_empty());
    assert!(details(10).log_tail.is_none());
    assert!(!fixture.calls().contains("10/logs"));

    let forge = crate::forge::service::Forge::new(Box::new(fixture.forge.clone()));
    let retry = |job| {
        forge.rerun_check(
            fixture.cwd(),
            ReviewTarget {
                number: None,
                url,
                head: &head,
            },
            42,
            job,
        )
    };
    assert!(retry(None).is_err());
    assert!(retry(Some(10)).is_err());
    fixture.payload(
        "target",
        &json!({"head_sha":head,"run_id":42,"status":"in_progress"}),
    );
    assert!(retry(Some(9)).is_err());
    fixture.payload(
        "target",
        &json!({"head_sha":head,"run_id":42,"status":"completed","conclusion":"success"}),
    );
    retry(Some(9)).unwrap();
    assert_eq!(fixture.calls().matches("POST").count(), 1);
    assert!(
        fixture
            .calls()
            .contains("repos/acme/app/actions/jobs/9/rerun")
    );
}

#[test]
fn failed_job_logs_limit_lines_and_bytes_without_hiding_unavailable_logs() {
    let fixture = Fixture::new(
        r#"
case "$2" in
  */annotations*) echo '[]' ;;
  */jobs\?*) echo '{"jobs":[{"id":9,"name":"lint","conclusion":"failure","steps":[{"name":"clippy","conclusion":"failure"}]},{"id":10,"name":"other","conclusion":"failure"}]}' ;;
  */9/logs) cat "$root/log" ;;
  *) echo '{"id":9,"name":"lint"}' ;;
esac"#,
    );
    let details = || {
        fixture
            .forge
            .check_details(
                fixture.cwd(),
                crate::forge::ports::CheckDetailsQuery {
                    repo_owner: Some("acme"),
                    repo_name: Some("app"),
                    check_run_id: Some(9),
                    workflow_run_id: Some(42),
                    ..Default::default()
                },
            )
            .unwrap()
    };
    assert!(details().failed_jobs[0].log_tail.is_none());
    fs::write(
        fixture.root.path().join("log"),
        format!("first\n{}last\n", "line\n".repeat(149)),
    )
    .unwrap();
    let result = details();
    assert_eq!(result.steps[0].name, "clippy");
    let job = &result.failed_jobs[0];
    let tail = job.log_tail.as_ref().unwrap();
    assert_eq!(tail.lines().count(), 150);
    assert!(tail.ends_with("last"));
    assert_eq!(job.log_truncated, Some(true));
    assert!(!fixture.calls().contains("10/logs"));
    let large = "中".repeat(12_000);
    assert!(review::log_tail(&large).0.len() <= 32768);
}

#[test]
fn review_writes_reject_a_moved_base_even_with_a_pinned_diff() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr" ;;
  "config get") echo test-user ;;
  "api -X") cat > "$root/input"; echo '{}' ;;
  *) exit 1 ;;
esac"#,
    );
    let cwd = &fixture.repository;
    let base = git_required(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    fs::write(cwd.join("tracked.txt"), "feature\n").unwrap();
    run(cwd, &["commit", "-am", "feature"]);
    let head = git_required(cwd, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    let url = "https://github.com/acme/app/pull/7";
    let mut pr = json!({
        "number":7,"url":url,"title":"PR","state":"OPEN","baseRefOid":base,"headRefOid":head
    });
    fixture.payload("pr", &pr);
    fixture
        .forge
        .github(
            fixture.cwd(),
            &json!({"action":"detail","kind":"pr","number":7}),
            false,
        )
        .unwrap();
    let apply = |action| {
        let request = json!({
            "action":action,"prNumber":7,"expectedUrl":url,"headSha":head,"baseSha":base,
            "event":"COMMENT","body":"Review",
            "comments":[{"path":"tracked.txt","line":1,"side":"RIGHT","body":"Note"}]
        });
        fixture
            .forge
            .github_operation(fixture.cwd(), &request, true)
    };
    for action in ["inline", "review"] {
        apply(action).unwrap();
    }
    let calls = fixture.calls();
    assert_eq!(calls.matches("pr\nview").count(), 3);
    assert_eq!(calls.matches("POST").count(), 2);

    pr["baseRefOid"] = json!("a".repeat(40));
    fixture.payload("pr", &pr);
    for action in ["inline", "review"] {
        assert!(apply(action).is_err());
    }
    assert_eq!(fixture.calls().matches("POST").count(), 2);
}

#[test]
fn repository_review_checks_the_selected_number_url_and_revision_before_writing() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "pr view") cat "$root/pr" ;;
  "api -X") cat > "$root/input"; echo '{}' ;;
  *) exit 1 ;;
esac"#,
    );
    let url = "https://github.com/acme/app/pull/7";
    fixture.payload(
        "pr",
        &json!({"number":7,"url":url,"title":"Display","headRefOid":"abc","state":"OPEN"}),
    );
    let apply = |input: &Value| fixture.forge.github_operation(fixture.cwd(), input, true);
    let mut request =
        json!({"prNumber":8,"expectedUrl":url,"action":"comment","body":"hello","headSha":"abc"});
    assert!(apply(&request).is_err());
    request["prNumber"] = json!(0);
    assert!(apply(&request).is_err());
    request["prNumber"] = json!(7);
    request["expectedUrl"] = json!("https://github.com/other/app/pull/7");
    assert!(apply(&request).is_err());
    request["expectedUrl"] = json!(url);
    request["headSha"] = json!("stale");
    assert!(apply(&request).is_err());
    assert!(!fixture.calls().contains("POST"));
    request["headSha"] = json!("abc");
    apply(&request).unwrap();
    assert!(fixture.calls().contains("pr\nview\n7\n--json"));
    assert_eq!(fixture.calls().matches("POST").count(), 1);
}

#[test]
fn github_browse_summarizes_reviews_and_checks_in_one_list_request() {
    let fixture = Fixture::new(r#"cat "$root/pulls""#);
    fixture.payload(
        "pulls",
        &json!([{
        "number":7, "isDraft":true, "mergeStateStatus":"BLOCKED",
        "reviewRequests":[{"login":"ana"},{"slug":"release"}],
        "latestReviews":[
            {"author":{"login":"ana"},"state":"APPROVED"},
            {"author":{"login":"tom"},"state":"CHANGES_REQUESTED","body":"review"}
        ],
        "statusCheckRollup":[
            {"__typename":"CheckRun","name":"build","status":"COMPLETED","conclusion":"FAILURE"},
            {"__typename":"StatusContext","context":"lint","state":"PENDING"}
        ]
    },{"number":8}]),
    );
    let result = fixture
        .forge
        .github_operation(
            fixture.cwd(),
            &json!({"action":"list","kind":"pr","filter":"review"}),
            false,
        )
        .unwrap();
    assert_eq!(
        result.data["items"],
        json!([{
        "number":7,"isDraft":true,"mergeStateStatus":"BLOCKED",
        "reviewers":{"ana":"PENDING","tom":"CHANGES_REQUESTED","team/release":"PENDING"},
        "checkStatuses":["failure","pending"]
    },{"number":8,"reviewers":{},"checkStatuses":[]}])
    );
    let calls = fixture.calls();
    assert_eq!(calls.matches("pr\nlist").count(), 1);
    assert!(calls.contains("reviewRequests,latestReviews,statusCheckRollup"));
    assert!(calls.contains("review-requested:@me"));
    assert!(!calls.contains("view\n"));
}

#[test]
fn issue_comment_targets_the_verified_issue_and_keeps_the_body_off_argv() {
    let fixture = Fixture::new(
        r#"
if [ "$2" = view ]; then cat "$root/issue"; else
cat > "$root/input"
echo '{"data":{"addComment":{"clientMutationId":null}}}'
fi"#,
    );
    let url = "https://github.com/acme/app/issues/8";
    fixture.payload("issue", &json!({"url":url,"id":"I_8","state":"OPEN"}));
    let apply = |request: &Value| fixture.forge.github_operation(fixture.cwd(), request, true);
    let mut request = json!({
        "action":"comment","number":8,"body":"@file","expectedUrl":"https://github.com/other/app/issues/8"
    });
    assert!(apply(&request).is_err());
    request["expectedUrl"] = json!(url);
    request["prNumber"] = json!(8);
    assert!(apply(&request).is_err());
    request.as_object_mut().unwrap().remove("prNumber");
    assert!(!fixture.calls().contains("POST"));
    apply(&request).unwrap();
    let sent: Value =
        serde_json::from_slice(&fs::read(fixture.root.path().join("input")).unwrap()).unwrap();
    assert_eq!(sent["variables"], json!({"id":"I_8","body":"@file"}));
    assert!(sent["query"].as_str().unwrap().contains("addComment"));
    assert!(!fixture.calls().contains("@file"));
}

#[test]
fn github_browse_and_issue_assignment_are_scoped_to_the_checkout() {
    let fixture = Fixture::new(
        r#"
case "$2" in
list) echo '[{"title":"Fix","number":8}]';;
view) echo '{"url":"https://github.com/acme/app/issues/8","state":"OPEN"}';;
edit) exit 0;;
*) exit 20;;
esac"#,
    );
    let read = fixture
        .forge
        .github_operation(
            fixture.cwd(),
            &json!({"action":"list","kind":"issue","filter":"assigned","label":"help wanted"}),
            false,
        )
        .unwrap();
    assert_eq!(read.data["items"][0]["number"], 8);
    assert!(!fixture.calls().contains("statusCheckRollup"));
    assert!(
        fixture
            .calls()
            .contains("--assignee\n@me\n--label=help wanted")
    );
    let mut assign = json!({"action":"assignIssue","number":8,"expectedUrl":"https://github.com/acme/app/issues/9"});
    assert!(
        fixture
            .forge
            .github_operation(fixture.cwd(), &assign, true)
            .is_err()
    );
    assert!(!fixture.calls().contains("edit"));
    assign["expectedUrl"] = json!("https://github.com/acme/app/issues/8");
    fixture
        .forge
        .github_operation(fixture.cwd(), &assign, true)
        .unwrap();
    assert!(fixture.calls().contains("edit\n8\n--add-assignee\n@me"));
}

#[test]
fn github_writes_reject_stale_heads_and_foreign_thread_ids_and_keep_bodies_off_argv() {
    let fixture = Fixture::new(
        r#"
if [ "$2" = view ]; then cat "$root/pr"; else
cat > "$root/input"
echo '{"data":{"node":{"pullRequest":{"id":"another"}}}}'
fi"#,
    );
    let url = "https://github.com/acme/app/pull/7";
    fixture.payload("pr",&json!({"id":"PR_A","url":url,"number":7,"state":"OPEN","headRefOid":"abc","reviewRequests":[]}));
    let mut request = json!({"expectedUrl":url,"action":"comment","body":"@/tmp/private\n--help","headSha":"old"});
    let apply = |input: &Value| fixture.forge.github_operation(fixture.cwd(), input, true);
    assert!(apply(&request).is_err());
    assert!(!fixture.calls().contains("POST"));
    request["headSha"] = json!("abc");
    apply(&request).unwrap();
    assert!(fixture.calls().contains("repos/acme/app/issues/7/comments"));
    assert!(!fixture.calls().contains("private"));
    let body: Value =
        serde_json::from_slice(&fs::read(fixture.root.path().join("input")).unwrap()).unwrap();
    assert_eq!(body["body"], request["body"]);
    request["target"] = json!("thread");
    request["action"] = json!("resolve");
    assert!(apply(&request).is_err());
    assert!(
        !fs::read_to_string(fixture.root.path().join("input"))
            .unwrap()
            .contains("mutation")
    );
    request["action"] = json!("review");
    request["event"] = json!("APPROVE");
    request["comments"] = json!([]);
    apply(&request).unwrap();
    assert!(fixture.calls().contains("repos/acme/app/pulls/7/reviews"));
    request["comments"] = json!([{"line":100,"path":"outside","side":"LEFT","body":"outside"}]);
    request["baseSha"] = json!("stale");
    assert!(apply(&request).is_err());
}

#[test]
fn follow_requires_clean_matching_checkout() {
    let fixture = Fixture::new("exit 1");
    let head = git_required(&fixture.repository, &["rev-parse", "HEAD"], READ_TIMEOUT).unwrap();
    assert!(LocalForge::clean_head(fixture.cwd(), &head));
    assert!(!LocalForge::clean_head(fixture.cwd(), "stale"));
    fs::write(fixture.repository.join("new"), "local").unwrap();
    assert!(!LocalForge::clean_head(fixture.cwd(), &head));
}

/// No mutation reaches GitHub. Capture JSON on stdin separately from the command log.
#[test]
fn merge_policy_pins_the_number_url_method_and_head_for_merge_and_update() {
    let fixture = Fixture::new(
        r#"
if [ "$1" = pr ]; then cat "$root/pr"; exit; fi
payload=$(cat)
case "$payload" in
*MergeTarget*) printf '{"data":{"repository":{"pullRequest":'; cat "$root/pr"; printf '}}}' ;;
*) printf '%s' "$payload" > "$root/body"
   echo '{"merged":true,"data":{"updatePullRequestBranch":{},"enablePullRequestAutoMerge":{},"disablePullRequestAutoMerge":{},"markPullRequestReadyForReview":{},"deleteRef":{},"reopenPullRequest":{}}}' ;;
esac"#,
    );
    let url = "https://github.com/acme/app/pull/7";
    let mut pr = json!({"id":"PR","number":7,"state":"OPEN","isDraft":false,"url":url,"headRefOid":"abc",
        "repository":{"viewerPermission":"WRITE","squashMergeAllowed":true,"rebaseMergeAllowed":true,"autoMergeAllowed":true},
        "mergeStateStatus":"UNSTABLE","viewerCanUpdateBranch":true});
    let apply = |request: &Value| fixture.forge.github_operation(fixture.cwd(), request, true);
    let body = || {
        serde_json::from_str::<Value>(
            &fs::read_to_string(fixture.root.path().join("body")).unwrap(),
        )
        .unwrap()
    };
    fixture.payload("pr", &pr);
    let mut request = json!({"prNumber":7,"expectedUrl":url,"headSha":"abc","action":"merge","method":"SQUASH","headline":"Topic","body":"line\n2"});
    for (key, val) in [
        ("headSha", json!("old")),
        ("prNumber", json!(8)),
        ("expectedUrl", json!("https://github.com/other/app/pull/7")),
        ("method", json!("MERGE")),
    ] {
        let mut invalid = request.clone();
        invalid[key] = val;
        assert!(apply(&invalid).is_err());
    }
    assert!(!fixture.root.path().join("body").exists());
    apply(&request).unwrap();
    assert_eq!(
        body(),
        json!({"merge_method":"squash","sha":"abc","commit_title":"Topic","commit_message":"line\n2"})
    );
    assert!(
        fixture
            .calls()
            .contains("PUT\nrepos/acme/app/pulls/7/merge")
    );
    request["method"] = json!("REBASE");
    apply(&request).unwrap();
    assert_eq!(body(), json!({"merge_method":"rebase","sha":"abc"}));
    for state in ["BLOCKED", "DIRTY", "UNKNOWN", "BEHIND"] {
        pr["mergeStateStatus"] = json!(state);
        fixture.payload("pr", &pr);
        assert!(apply(&request).is_err());
    }
    request["action"] = json!("updateBranch");
    for method in ["REBASE", "MERGE"] {
        request["method"] = json!(method);
        apply(&request).unwrap();
        assert_eq!(
            body()["variables"]["input"],
            json!({"pullRequestId":"PR","expectedHeadOid":"abc","updateMethod":method})
        );
    }
    pr["viewerCanUpdateBranch"] = json!(false);
    fixture.payload("pr", &pr);
    assert!(apply(&request).is_err());
    request["method"] = json!("SQUASH");
    for (action, permission, state) in [
        ("autoMerge", "viewerCanEnableAutoMerge", "OPEN"),
        ("cancelAutoMerge", "viewerCanDisableAutoMerge", "OPEN"),
        ("ready", "viewerDidAuthor", "OPEN"),
        ("reopen", "viewerCanReopen", "CLOSED"),
        ("deleteHead", "viewerCanDeleteHeadRef", "MERGED"),
    ] {
        pr["state"] = json!(state);
        pr[permission] = json!(true);
        pr["isDraft"] = json!(action == "ready");
        pr["headRef"] = json!({"id":"REF","target":{"oid":"abc"}});
        fixture.payload("pr", &pr);
        request["action"] = json!(action);
        apply(&request).unwrap();
        if action == "deleteHead" {
            assert_eq!(body()["variables"]["input"]["refId"], "REF");
        }
        if action == "autoMerge" {
            assert_eq!(body()["variables"]["input"]["expectedHeadOid"], "abc");
        }
    }
    pr["headRef"]["target"]["oid"] = json!("new");
    fixture.payload("pr", &pr);
    assert!(apply(&request).is_err());
}

#[test]
fn cached_browse_is_account_scoped_and_a_failed_refresh_preserves_the_saved_answer() {
    let fixture = Fixture::new(
        r#"
case "$1" in
config) cat "$root/login";;
issue) cat "$root/list";;
esac"#,
    );
    let run = |cached| {
        let forge = crate::forge::service::Forge::new(Box::new(fixture.forge.clone()))
            .with_review_cache(fixture.root.path());
        crate::forge::rpc::execute(
            &forge,
            &model::methods::Method::from("checkout.github.browse.request"),
            json!({"cwd":fixture.cwd(),"cacheOnly":cached,"action":"list","kind":"issue"}),
        )
        .unwrap()
    };
    let login = |name| fs::write(fixture.root.path().join("login"), name).unwrap();
    login("alex");
    fixture.payload("list", &json!([{"title":"saved"}]));
    assert!(run(true)["data"].is_null());
    assert_eq!(run(false)["data"]["items"][0]["title"], "saved");
    login("sam");
    assert!(run(true)["data"].is_null());
    login("alex");
    assert!(run(true)["cachedAt"].is_number());
    fs::remove_file(fixture.root.path().join("list")).unwrap();
    assert!(!run(false)["error"].is_null());
    assert_eq!(run(true)["data"]["items"][0]["title"], "saved");
    fixture.payload("list", &json!([{"title":"fresh"}]));
    run(false);
    assert_eq!(run(true)["data"]["items"][0]["title"], "fresh");
}

#[test]
fn github_choices_use_bounded_cursor_variables_and_correct_connections() {
    let fixture = Fixture::new(r#"cat > "$root/input";cat "$root/choices""#);
    fixture.payload("choices",&json!({"data":{"repository":{"page":{"nodes":[{"name":"one"}],"pageInfo":{"hasNextPage":true,"endCursor":"two"}}}}}));
    for (field, connection) in [
        ("assignees", "assignableUsers"),
        ("reviewers", "collaborators"),
        ("labels", "labels"),
    ] {
        let request = json!({"action":"choices","url":"https://github.com/acme/app/pull/2","number":2,"field":field,"query":"a,b","cursor":"one"});
        fixture
            .forge
            .github(fixture.cwd(), &request, false)
            .unwrap();
        let input: Value =
            serde_json::from_slice(&fs::read(fixture.root.path().join("input")).unwrap()).unwrap();
        assert_eq!(input["variables"]["q"], "a,b");
        assert_eq!(input["variables"]["cursor"], "one");
        let query = input["query"].as_str().unwrap();
        assert!(query.contains(connection) && !query.contains("a,b"));
    }
}

#[test]
fn github_commit_pages_match_url_head_and_cursor() {
    let fixture = Fixture::new(r#"cat > "$root/input";cat "$root/page""#);
    let url = "https://github.com/acme/app/pull/2";
    fixture.payload("page",&json!({"data":{"repository":{"pullRequest":{"url":url,"headRefOid":"abc","commits":{"nodes":[{"commit":{"oid":"abc"}}],"pageInfo":{"hasNextPage":true,"endCursor":"two"}}}}}}));
    let read = |head| {
        fixture.forge.github(
            fixture.cwd(),
            &json!({"action":"commits","url":url,"number":2,"headSha":head,"cursor":"one"}),
            false,
        )
    };
    let result = read("abc").unwrap();
    assert_eq!(result.data["items"][0]["oid"], "abc");
    assert_eq!(result.data["next"], "two");
    let input: Value =
        serde_json::from_slice(&fs::read(fixture.root.path().join("input")).unwrap()).unwrap();
    assert_eq!(input["variables"]["cursor"], "one");
    assert!(read("different").is_err());
}

#[test]
fn finished_actions_share_the_run_and_restore_each_part_from_the_account_cache() {
    let fixture = Fixture::new(
        r#"
case "$1 $2" in
  "config get") cat "$root/login";;
  */annotations*) echo '[]';;
  */runs/42/jobs?*) echo '{"jobs":[{"id":9,"name":"lint","conclusion":"success","steps":[{"name":"compile","conclusion":"success"}]},{"id":10,"name":"ui","conclusion":"success"}]}';;
  */logs) echo 'log text';;
  *) echo '{"id":9,"name":"lint","status":"completed","conclusion":"success"}';;
esac"#,
    );
    let run = |part: &str, job: u64| {
        let forge = crate::forge::service::Forge::new(Box::new(fixture.forge.clone()))
            .with_review_cache(fixture.root.path());
        crate::forge::rpc::execute(&forge,&model::methods::Method::from("checkout.forge.get_check_details.request"),
            json!({"cwd":fixture.cwd(),"repoOwner":"acme","repoName":"app","part":part,"checkRunId":job,"workflowRunId":42})).unwrap()
    };
    fs::write(fixture.root.path().join("login"), "alex").unwrap();
    let scope = fixture.forge.github_scope(fixture.cwd()).unwrap();
    let old_key = json!([scope, "actions", "overview", "acme", "app", 42, 9]).to_string();
    crate::forge::cache::Cache::open(fixture.root.path())
        .unwrap()
        .store(&old_key, &json!({"details":{"truncated":true,"steps":[]}}))
        .unwrap();
    assert_eq!(run("overview", 9)["details"]["steps"][0]["name"], "compile");
    assert!(!fixture.calls().contains("/logs"));
    assert_eq!(run("log", 9)["details"]["logTail"], "log text");
    assert_eq!(run("log", 10)["details"]["logTail"], "log text");
    assert_eq!(fixture.calls().matches("/runs/42/jobs").count(), 1);
    assert!(run("overview", 9)["cachedAt"].is_number());
    assert!(run("log", 9)["cachedAt"].is_number());
    fs::write(fixture.root.path().join("login"), "other").unwrap();
    assert!(run("log", 9)["cachedAt"].is_null());
    assert_eq!(fixture.calls().matches("/jobs/9/logs").count(), 2);
    assert_eq!(fixture.calls().matches("/runs/42/jobs").count(), 2);
    assert_eq!(run("log", 11)["success"], false);
}

#[test]
fn concurrent_github_edits_only_touch_explicit_names_and_check_original_body() {
    let fixture = Fixture::new(
        r#"
if [ "$2" = view ]; then cat "$root/pr"; else
cat >> "$root/edits"
echo '{}'
fi"#,
    );
    let url = "https://github.com/acme/app/pull/7";
    fixture.payload("pr",&json!({"id":"PR_A","url":url,"number":7,"state":"OPEN","headRefOid":"abc","body":"changed","reviewRequests":[{"login":"someone-else"}]}));
    let apply = |mut input: Value| {
        input["expectedUrl"] = json!(url);
        input["headSha"] = json!("abc");
        fixture.forge.github_operation(fixture.cwd(), &input, true)
    };
    assert!(apply(json!({"action":"labels","names":["overwrite"]})).is_err());
    assert!(apply(json!({"action":"description","originalBody":"old","body":"mine"})).is_err());
    assert!(!fixture.calls().contains("PATCH"));
    apply(json!({"action":"description","originalBody":"changed","body":"mine"})).unwrap();
    for action in ["labels", "reviewers", "assignees"] {
        let removed = if action == "labels" { "ui /ux#" } else { "old" };
        apply(json!({"action":action,"addNames":["new"],"removeNames":[removed]})).unwrap();
    }
    let calls = fixture.calls();
    assert!(calls.contains("issues/7/labels/ui%20%2Fux%23"));
    assert!(calls.contains("issues/7/assignees"));
    assert!(calls.contains("pulls/7/requested_reviewers"));
    let edits = fs::read_to_string(fixture.root.path().join("edits")).unwrap();
    assert!(edits.contains(r#"{"reviewers":["old"]}"#));
    assert!(edits.contains(r#"{"labels":["new"]}"#));
    assert!(!edits.contains("someone-else"));
}
