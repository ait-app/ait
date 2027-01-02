use std::fs;
use std::path::Path;
use std::process::Command;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use domain::workspace::protocol::workspace::{CheckStatus, ChecksStatus};

use crate::forge::ports::{
    ForgeAuthState, ForgeRuntime, ForgeSearchKind, ForgeSearchStates, PullRequestMergeMethod,
    PullRequestTimelineItem,
};
use model::workspace::worktrees::ChangeRequestResolver;

use super::command::classify_command_error;
use super::*;

#[cfg(unix)]
mod commands;
mod paseo;

#[cfg(unix)]
#[test]
fn github_cli_adapter_parses_search_status_timeline_checks_and_mutations() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repo");
    create_repository(&repository, true);
    let log = root.path().join("gh.log");
    let executable = fake_gh(root.path(), &log);
    let forge = LocalForge::with_executable(executable);

    let search = forge
        .search(
            repository.to_str().unwrap(),
            "fix",
            20,
            &[ForgeSearchKind::Issue, ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(search.auth_state, ForgeAuthState::Authenticated);
    assert_eq!(search.items.len(), 2);
    assert_eq!(search.items[0].number, 2);
    assert_eq!(search.items[1].labels, ["bug"]);

    let status = forge
        .current_pull_request_status(repository.to_str().unwrap())
        .unwrap();
    let status = status.status.unwrap();
    assert_eq!(status.number, Some(2));
    assert_eq!(status.repo_owner.as_deref(), Some("acme"));
    assert_eq!(status.checks[0].status, CheckStatus::Failure);
    assert_eq!(status.checks_status, ChecksStatus::Failure);

    forge
        .update_current_pull_request(
            repository.to_str().unwrap(),
            None,
            PullRequestAction::Merge(PullRequestMergeMethod::Squash),
        )
        .unwrap();
    forge
        .set_current_pull_request_auto_merge(
            repository.to_str().unwrap(),
            true,
            Some(PullRequestMergeMethod::Rebase),
        )
        .unwrap();
    forge
        .set_current_pull_request_auto_merge(repository.to_str().unwrap(), false, None)
        .unwrap();

    let timeline = forge
        .pull_request_timeline(repository.to_str().unwrap(), 2, "acme", "app")
        .unwrap();
    assert_eq!(timeline.items.len(), 3);
    assert!(timeline.truncated);
    assert!(matches!(
        timeline.items[0],
        PullRequestTimelineItem::Comment { .. }
    ));
    assert!(matches!(
        timeline.items[2],
        PullRequestTimelineItem::Review { .. }
    ));

    let details = forge
        .check_details(
            repository.to_str().unwrap(),
            crate::forge::ports::CheckDetailsQuery {
                repo_owner: Some("acme"),
                repo_name: Some("app"),
                check_run_id: Some(9),
                workflow_run_id: None,
                change_request_number: Some(2),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(details.workflow_run_id, Some(44));
    assert_eq!(details.annotations.len(), 1);
    assert_eq!(details.failed_jobs.len(), 1);
    assert_eq!(details.failed_jobs[0].job_id, 70);

    let calls = fs::read_to_string(log).unwrap();
    assert!(
        calls.contains(
            "pr merge https://github.com/acme/app/pull/2 --squash --match-head-commit abc"
        ),
        "{calls}"
    );
    assert!(calls.contains("pr merge 2 --auto --rebase"), "{calls}");
    assert!(calls.contains("pr merge 2 --disable-auto"), "{calls}");
}

#[test]
fn search_reports_no_remote_without_invoking_a_forge_cli() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repo");
    create_repository(&repository, false);
    let forge = LocalForge::with_executable(root.path().join("missing-gh"));
    let search = forge
        .search(
            repository.to_str().unwrap(),
            "",
            20,
            &[ForgeSearchKind::Issue],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(search.auth_state, ForgeAuthState::NoRemote);
    assert!(search.items.is_empty());
}

#[cfg(unix)]
#[test]
fn missing_cli_and_authentication_failures_have_distinct_states() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repo");
    create_repository(&repository, true);
    let missing = LocalForge::with_executable(root.path().join("missing-gh"));
    assert_eq!(
        missing
            .search(
                repository.to_str().unwrap(),
                "",
                20,
                &[ForgeSearchKind::Issue],
                ForgeSearchStates::Open,
            )
            .unwrap()
            .auth_state,
        ForgeAuthState::CliMissing
    );

    let executable = root.path().join("auth-gh");
    fs::write(
        &executable,
        "#!/bin/sh\necho 'authentication required; run gh auth login' >&2\nexit 1\n",
    )
    .unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    let auth = LocalForge::with_executable(executable);
    assert_eq!(
        auth.search(
            repository.to_str().unwrap(),
            "",
            20,
            &[ForgeSearchKind::Issue],
            ForgeSearchStates::Open,
        )
        .unwrap()
        .auth_state,
        ForgeAuthState::Unauthenticated
    );
}

#[test]
fn parses_supported_remote_spellings() {
    assert_eq!(
        parse_remote("git@github.com:acme/app.git")
            .unwrap()
            .project_path,
        "acme/app"
    );
    assert_eq!(
        parse_remote("https://github.example/acme/app.git")
            .unwrap()
            .host,
        "github.example"
    );
    assert!(parse_remote("/tmp/repo.git").is_none());
    for remote in [
        "ssh://git@github.com/acme/app.git",
        "http://github.com/acme/app.git",
        "https://github.com/acme/app/",
    ] {
        assert_eq!(parse_remote(remote).unwrap().project_path, "acme/app");
    }
    for remote in [
        "ssh://github.com",
        "http://github.com",
        "https://github.com/",
    ] {
        assert!(parse_remote(remote).is_none());
    }
}

#[test]
fn https_remotes_with_userinfo_resolve_to_the_forge_host() {
    for remote in [
        "https://x-access-token:secret-token@github.com/acme/app.git",
        "https://user@github.com/acme/app.git",
        "http://user:password@github.com:8080/acme/app",
        "ssh://git@github.com:22/acme/app.git",
    ] {
        let location = parse_remote(remote).unwrap();
        assert_eq!(location.host, "github.com", "{remote}");
        assert_eq!(location.project_path, "acme/app", "{remote}");
    }
}

#[test]
fn forge_directory_aliases_and_git_diagnostics_keep_their_failure_categories() {
    let home = std::env::var("HOME").unwrap();
    assert_eq!(require_git_directory("~"), require_git_directory(&home));
    assert_eq!(require_git_directory("~/."), require_git_directory(&home));
    for (message, expected) in [
        (
            "fatal: not a git repository",
            ForgeFailureKind::NotGitRepository,
        ),
        ("unmerged files remain", ForgeFailureKind::MergeConflict),
    ] {
        assert_eq!(
            classify_command_error(CommandFamily::Git, message),
            expected
        );
    }
}

fn create_repository(path: &Path, remote: bool) {
    fs::create_dir_all(path).unwrap();
    run(path, &["init", "-b", "main"]);
    run(path, &["config", "user.email", "server@example.invalid"]);
    run(path, &["config", "user.name", "Server Test"]);
    fs::write(path.join("tracked.txt"), "base\n").unwrap();
    run(path, &["add", "."]);
    run(path, &["commit", "-m", "base"]);
    run(path, &["checkout", "-b", "feature"]);
    if remote {
        run(
            path,
            &["remote", "add", "origin", "git@github.com:acme/app.git"],
        );
    }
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

#[cfg(unix)]
fn fake_gh(directory: &Path, log: &Path) -> PathBuf {
    let executable = directory.join("gh");
    let script = format!(
        r#"#!/bin/sh
echo "$*" >> '{}'
if [ "$1 $2" = "issue list" ]; then
  echo '[{{"number":1,"title":"Issue","url":"https://github.com/acme/app/issues/1","state":"OPEN","body":"body","labels":[{{"name":"bug"}}],"updatedAt":"2026-01-01T00:00:00Z"}}]'
elif [ "$1 $2" = "pr list" ]; then
  echo '[{{"number":2,"title":"PR","url":"https://github.com/acme/app/pull/2","state":"OPEN","body":null,"labels":[],"baseRefName":"main","headRefName":"feature","updatedAt":"2026-02-01T00:00:00Z"}}]'
elif [ "$1 $2" = "pr view" ]; then
  echo '{{"number":2,"url":"https://github.com/acme/app/pull/2","title":"PR","state":"OPEN","headRefOid":"abc","isDraft":false,"baseRefName":"main","headRefName":"feature","mergedAt":null,"reviewDecision":"CHANGES_REQUESTED","mergeable":"CONFLICTING","statusCheckRollup":[{{"__typename":"CheckRun","name":"tests","status":"COMPLETED","conclusion":"FAILURE","detailsUrl":"https://example/check","databaseId":9,"checkSuite":{{"workflowRun":{{"databaseId":44}}}}}}]}}'
elif [ "$1 $2" = "pr merge" ]; then
  exit 0
elif [ "$1 $2" = "api graphql" ]; then
  echo '{{"data":{{"repository":{{"pullRequest":{{"number":2,"reviews":{{"nodes":[{{"id":"R1","state":"APPROVED","body":"ship","url":"https://example/review","submittedAt":"2026-01-03T00:00:00Z","author":{{"login":"reviewer","url":null,"avatarUrl":null}}}}],"pageInfo":{{"hasNextPage":false}}}},"comments":{{"nodes":[{{"id":"C1","body":"general","url":"https://example/comment","createdAt":"2026-01-01T00:00:00Z","author":{{"login":"commenter","url":null,"avatarUrl":null}}}}],"pageInfo":{{"hasNextPage":true}}}},"reviewThreads":{{"nodes":[{{"id":"T1","path":"src/lib.rs","line":5,"startLine":4,"isResolved":false,"isOutdated":false,"comments":{{"nodes":[{{"id":"C2","body":"inline","url":"https://example/inline","createdAt":"2026-01-02T00:00:00Z","author":{{"login":"inline","url":null,"avatarUrl":null}},"pullRequestReview":{{"id":"R1"}}}}],"pageInfo":{{"hasNextPage":false}}}}}}],"pageInfo":{{"hasNextPage":false}}}}}}}}}}}}'
elif [ "$1" = "api" ] && [ $# -ne 2 ]; then
  echo "REST reads take no fields, which would switch gh to POST: $*" >&2
  exit 2
elif [ "$1" = "api" ] && [ "$2" = "repos/acme/app/check-runs/9" ]; then
  echo '{{"id":9,"name":"tests","status":"completed","conclusion":"failure","html_url":"https://example/check","details_url":"https://example/details","check_suite":{{"workflow_run":{{"id":44}}}},"output":{{"title":"failed","summary":"summary","text":"text"}}}}'
elif [ "$1" = "api" ] && [ "$2" = "repos/acme/app/check-runs/9/annotations?per_page=20" ]; then
  echo '[{{"path":"src/lib.rs","start_line":4,"end_line":5,"annotation_level":"failure","message":"broken","title":"lint","raw_details":"details"}}]'
elif [ "$1" = "api" ] && [ "$2" = "repos/acme/app/actions/runs/44/jobs?per_page=100" ]; then
  echo '{{"jobs":[{{"id":70,"name":"test","status":"completed","conclusion":"failure","html_url":"https://example/job"}}]}}'
else
  echo "unexpected: $*" >&2
  exit 2
fi
"#,
        log.display()
    );
    fs::write(&executable, script).unwrap();
    fs::set_permissions(&executable, fs::Permissions::from_mode(0o700)).unwrap();
    executable
}

#[test]
fn a_git_directory_found_without_a_work_tree_is_not_a_forge_checkout() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repo");
    create_repository(&repository, false);
    let embedded = repository.join("embedded.git");
    let embedded_path = embedded.to_str().unwrap();
    run(&repository, &["init", "--bare", embedded_path]);
    // Its configuration would otherwise name the work tree and the remote this adapter reads.
    run(&embedded, &["config", "core.bare", "false"]);
    run(
        &embedded,
        &["config", "core.worktree", repository.to_str().unwrap()],
    );
    run(
        &embedded,
        &["remote", "add", "origin", "git@github.com:acme/app.git"],
    );
    let forge = LocalForge::with_executable(root.path().join("unused-gh"));

    let error = forge
        .admits_repository(embedded_path, "acme", "app")
        .unwrap_err();

    assert_eq!(error.kind, ForgeFailureKind::NotGitRepository);
}

#[test]
fn guest_repository_identity_must_match_the_checkout_origin() {
    let root = tempfile::tempdir().unwrap();
    let repository = root.path().join("repo");
    create_repository(&repository, true);
    let service = crate::forge::service::Forge::new(Box::new(LocalForge::with_executable(
        root.path().join("unused-gh"),
    )));
    let cwd = repository.to_str().unwrap();
    assert!(service.admits_repository(cwd, "acme", "app").unwrap());
    assert!(service.admits_repository(cwd, "ACME", "App").unwrap());
    assert!(!service.admits_repository(cwd, "private", "other").unwrap());
    assert!(!service.admits_repository(cwd, "acme", "other").unwrap());
    assert!(
        service
            .admits_repository(root.path().to_str().unwrap(), "acme", "app")
            .is_err()
    );
}

#[test]
fn review_metadata_keeps_creation_and_associations_separate_from_updates() {
    let pr = serde_json::json!({"url":"https://github.com/acme/lib/pull/7","createdAt":"created","updatedAt":"updated","authorAssociation":"OWNER","repository":{"owner":{"login":"acme"}},"headRepositoryOwner":{"login":"alex"},"commits":{"totalCount":3},"comments":{"nodes":[{"id":"c","authorAssociation":"MEMBER"}]},"reviews":{"nodes":[{"id":"r","authorAssociation":"COLLABORATOR"}]},"reviewThreads":{"nodes":[{"id":"t","comments":{"nodes":[{"id":"i","authorAssociation":"CONTRIBUTOR"}]}}]}});
    let data = review::summary(&pr).unwrap();
    assert_eq!(data["createdAt"], "created");
    assert_eq!(data["commitCount"], 3);
    assert_eq!(data["baseOwner"], "acme");
    assert_eq!(data["headOwner"], "alex");
    assert_eq!(data["authorAssociation"], "OWNER");
    assert_eq!(
        data["associations"],
        serde_json::json!({"c":"MEMBER","r":"COLLABORATOR","i":"CONTRIBUTOR"})
    );
}

#[test]
fn review_events_filter_unknown_variants_and_non_issue_links() {
    let pr = serde_json::json!({"url":"pr","timelineItems":{"nodes":[
 {"id":"1","__typename":"RenamedTitleEvent","previousTitle":"old","currentTitle":"new","createdAt":"now"},
 {"id":"2","__typename":"FutureEvent","createdAt":"tomorrow"},
 {"id":"3","__typename":"ConnectedEvent","createdAt":"now","subject":{}},
 {"id":"4","__typename":"PullRequestCommit","commit":{"committedDate":"then","messageHeadline":"subject","author":{"user":{"login":"alice"}}}},
 {"id":"5","__typename":"ConnectedEvent","createdAt":"now","subject":{"number":7,"title":"issue"}}
 ],"pageInfo":{"hasPreviousPage":true}}});
    let summary = review::summary(&pr).unwrap();
    let rows = summary["events"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["text"], "old -> new");
    assert_eq!(rows[1]["actor"], "alice");
    assert_eq!(rows[2]["text"], "#7 issue");
    assert_eq!(summary["earlierEvents"], true);
}
