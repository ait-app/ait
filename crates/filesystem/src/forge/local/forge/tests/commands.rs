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
        "number":7, "title":"Feature", "url":url, "state":"OPEN", "isDraft":true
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
