//! Offline cnb subprocess regression scenarios.

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use domain::forge::AuthorAccess;
use domain::workspace::worktrees::WorktreeChangeRequest;
use model::workspace::worktrees::ChangeRequestResolver;

use super::*;
use crate::forge::ports::{CheckDetailsQuery, ForgeRuntime};

/// The fake CLI: it records every call and the instance it was pointed at, answers the module
/// tools from the fixture payloads and exits 0 even for a failed request, like the real CLI.
/// A payload named after a list's state or page answers that state or page only, and a login
/// text named after a host answers that host only.
const CNB: &str = r#"
printf '%s\n' "$@" >> "$root/calls"
if [ "$1" = status ]; then
  cat "$root/login-$3.txt" 2>/dev/null || cat "$root/login.txt"
  exit 0
fi
printf '%s %s\n' "$CNB_API_ENDPOINT" "$GIT_DIR" >> "$root/instances"
if [ -f "$root/signed-out" ]; then
  echo '未找到有效的登录凭证，请先执行 `cnb login` 进行授权。' >&2
  exit 1
fi
if [ -f "$root/error-$2" ]; then cat "$root/error-$2"; exit 0; fi
page=1
state=
previous=
for argument in "$@"; do
  case "$previous" in
    --page) page=$argument ;;
    --state) state=$argument ;;
  esac
  previous=$argument
done
case "$1 $2" in
  'pulls list-pulls') cat "$root/list-$state-$page.json" 2>/dev/null || cat "$root/list.json" ;;
  'pulls get-pull') cat "$root/pull.json" ;;
  'pulls list-pull-commit-statuses') cat "$root/statuses.json" ;;
  'pulls list-pull-comments')
    cat "$root/comments-$page.json" 2>/dev/null || cat "$root/comments.json" ;;
  'pulls list-pull-reviews') cat "$root/reviews.json" ;;
  'pulls list-pull-review-comments') cat "$root/inline.json" ;;
  'pulls post-pull') cat "$root/created.json" ;;
  'pulls patch-pull') cat "$root/pull.json" ;;
  'pulls merge-pull') cat "$root/merged.json" ;;
  'issues list-issues') cat "$root/issues.json" ;;
  'members list-all-members') cat "$root/members.json" ;;
  'users get-user-info') cat "$root/user.json" ;;
  'build get-build-status') cat "$root/build.json" ;;
  *) echo "unexpected cnb call: $*" >&2; exit 2 ;;
esac
"#;

struct Fixture {
    root: tempfile::TempDir,
    repository: PathBuf,
    forge: LocalForge,
}

impl Fixture {
    fn new() -> Self {
        let root = tempfile::tempdir().unwrap();
        let repository = root.path().join("repo");
        fs::create_dir(&repository).unwrap();
        let forge = LocalForge::with_executable(root.path().join("gh"));
        let fixture = Self {
            root,
            repository,
            forge,
        };
        fixture.git(&["init", "-b", "main"]);
        fixture.git(&["config", "user.name", "Test"]);
        fixture.git(&["config", "user.email", "test@example.invalid"]);
        fixture.git(&["commit", "--allow-empty", "-m", "initial"]);
        fixture.git(&["switch", "-c", "feature"]);
        fixture.git(&[
            "remote",
            "add",
            "origin",
            "https://cnb.cool/group/team/project.git",
        ]);
        fixture.script("gh", "printf '%s\\n' \"$*\" >> \"$root/gh-calls\"\nexit 1");
        fixture.script(
            "glab",
            "printf '%s\\n' \"$*\" >> \"$root/glab-calls\"\nexit 1",
        );
        fixture.script("cnb", CNB);
        fixture.write("login.txt", "✅ 已登录。\n");
        fixture.write(
            "login-cnb.invalid.txt",
            "⚠️ 未登录，请执行 cnb login 进行授权。\n",
        );
        fixture.payload("pull", &pull());
        fixture.payload("list", &json!([pull()]));
        fixture.payload("statuses", &statuses());
        fixture.payload("comments", &json!([]));
        fixture.payload("reviews", &json!([]));
        fixture.payload("inline", &json!([]));
        fixture.payload("issues", &json!([]));
        fixture.payload("members", &json!([]));
        fixture.payload("user", &json!({"username": "owner"}));
        fixture.payload("created", &json!({"number": "42"}));
        fixture.payload("merged", &json!({"merged": true, "sha": "abc"}));
        fixture.payload(
            "build",
            &json!({
                "status": "failure",
                "pipelinesStatus": {"p1": {
                    "id": "p1",
                    "name": "verify",
                    "status": "failure",
                    "duration": 5000,
                    "stages": [
                        {"id": "s1", "name": "unit", "status": "success", "duration": 2000},
                        {"id": "s2", "name": "lint", "status": "failure", "duration": 1000}
                    ]
                }}
            }),
        );
        fixture
    }

    fn cwd(&self) -> &str {
        self.repository.to_str().unwrap()
    }

    fn script(&self, name: &str, body: &str) {
        let path = self.root.path().join(name);
        fs::write(
            &path,
            format!("#!/bin/sh\nroot=$(dirname \"$0\")\n{body}\n"),
        )
        .unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
    }

    fn git(&self, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(args)
            .current_dir(&self.repository)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap().trim().to_owned()
    }

    fn write(&self, name: &str, body: &str) {
        fs::write(self.root.path().join(name), body).unwrap();
    }

    fn payload(&self, name: &str, value: &Value) {
        self.write(
            &format!("{name}.json"),
            &json!({"status": 200, "data": value}).to_string(),
        );
    }

    fn paged(&self, name: &str, value: &Value, total: u64, pages: u64) {
        self.write(
            &format!("{name}.json"),
            &json!({"status": 200, "data": value, "total": total, "totalPages": pages}).to_string(),
        );
    }

    /// Make one tool answer with a failed request; the CLI still exits 0.
    fn failure(&self, tool: &str, status: u64, message: &str) {
        self.write(
            &format!("error-{tool}"),
            &json!({"status": status, "data": {"errmsg": message}}).to_string(),
        );
    }

    fn calls(&self) -> String {
        self.other_calls("calls")
    }

    fn other_calls(&self, name: &str) -> String {
        fs::read_to_string(self.root.path().join(name)).unwrap_or_default()
    }

    fn status(&self) -> PullRequestStatusRead {
        self.forge.current_pull_request_status(self.cwd()).unwrap()
    }
}

fn request(forge: Option<&str>) -> WorktreeChangeRequest {
    WorktreeChangeRequest {
        forge: forge.map(str::to_owned),
        number: 42,
        project_path: None,
        expected_head_sha: None,
        expected_base_sha: None,
    }
}

fn search_pull(title: &str, number: &str) -> Value {
    json!({
        "number": number,
        "state": "open",
        "title": title,
        "body": "",
        "updated_at": "2026-12-09T03:57:11Z",
        "labels": [],
        "author": {"username": "dev"},
        "base": {"ref": "refs/heads/main", "repo": repository()},
        "head": {"ref": "refs/heads/fix", "repo": repository()}
    })
}

#[test]
fn cnb_cloud_keeps_its_identity_and_never_invokes_github_or_glab() {
    let fixture = Fixture::new();
    let read = fixture.status();
    assert_eq!(read.forge.as_deref(), Some("cnb"));
    let status = read.status.unwrap();
    assert_eq!(status.checks_status, ChecksStatus::Success);
    assert_eq!(status.url, "https://cnb.cool/group/team/project/-/pulls/42");
    let facts = status.forge_specific.unwrap();
    assert_eq!(facts["forge"], "cnb");
    assert_eq!(facts["blockedOn"], "unblocked");
    assert_eq!(facts["buildSn"], "cnb-mnk-1");
    assert!(fixture.calls().contains("--repo\ngroup/team/project\n"));
    assert!(fixture.other_calls("gh-calls").is_empty());
    assert!(fixture.other_calls("glab-calls").is_empty());

    fixture.payload("list", &json!([]));
    let read = fixture.status();
    assert!(read.status.is_none());
    assert_eq!(read.auth_state, ForgeAuthState::Authenticated);
    assert_eq!(read.forge.as_deref(), Some("cnb"));
}

#[test]
fn a_self_managed_host_is_probed_once_through_the_cnb_login_text() {
    let fixture = Fixture::new();
    fixture.git(&[
        "remote",
        "set-url",
        "origin",
        "https://forge.company.test/group/team/project.git",
    ]);
    for _ in 0..2 {
        assert_eq!(fixture.status().forge.as_deref(), Some("cnb"));
    }
    assert_eq!(
        fixture
            .calls()
            .matches("status\n--host\nforge.company.test\n")
            .count(),
        1
    );
    assert!(
        fixture
            .other_calls("gh-calls")
            .contains("auth status --hostname forge.company.test")
    );
    assert!(
        fixture
            .other_calls("glab-calls")
            .contains("auth status --hostname forge.company.test")
    );
    assert!(fixture.calls().contains("--repo\ngroup/team/project\n"));
}

#[test]
fn a_signed_out_host_is_not_a_forge_and_its_negative_probe_is_bounded() {
    let fixture = Fixture::new();
    fixture.git(&[
        "remote",
        "set-url",
        "origin",
        "https://forge.company.test/group/team/project.git",
    ]);
    fixture.write("login.txt", "⚠️ 未登录，请执行 cnb login 进行授权。\n");
    for _ in 0..2 {
        assert_eq!(fixture.status().auth_state, ForgeAuthState::NoRemote);
    }
    assert_eq!(fixture.calls().matches("status\n--host\n").count(), 1);
    assert!(!fixture.calls().contains("list-pulls"));
}

#[test]
fn a_token_from_the_environment_does_not_make_an_unknown_host_cnb() {
    let fixture = Fixture::new();
    fixture.git(&[
        "remote",
        "set-url",
        "origin",
        "https://forge.company.test/group/team/project.git",
    ]);
    // With a token in its environment the CLI reports a login for every host.
    fixture.write("login-cnb.invalid.txt", "✅ 已登录。\n");
    assert_eq!(fixture.status().auth_state, ForgeAuthState::NoRemote);
    assert!(fixture.calls().contains("status\n--host\ncnb.invalid\n"));
    assert!(!fixture.calls().contains("list-pulls"));
}

#[test]
fn every_call_names_the_context_host_and_hides_the_checkout_remotes() {
    let fixture = Fixture::new();
    fixture.git(&[
        "remote",
        "add",
        "mirror",
        "https://cnb.company.test/group/team/project.git",
    ]);
    assert!(fixture.status().status.is_some());
    let instances = fixture.other_calls("instances");
    assert!(!instances.is_empty());
    for instance in instances.lines() {
        let (endpoint, git_dir) = instance.split_once(' ').unwrap();
        assert!(endpoint.starts_with("https://api.cnb.cool"), "{instance}");
        assert_eq!(git_dir, "/dev/null");
    }
}

#[test]
fn an_answer_from_another_instance_reads_as_signed_out() {
    let fixture = Fixture::new();
    let mut elsewhere = pull();
    elsewhere["base"]["repo"]["web_url"] = json!("https://cnb.company.test/group/team/project");
    fixture.payload("list", &json!([elsewhere]));
    fixture.payload("pull", &elsewhere);
    let read = fixture.status();
    assert!(read.status.is_none());
    assert_eq!(read.auth_state, ForgeAuthState::Unauthenticated);
    let error = fixture.forge.pull_request(fixture.cwd(), 42).unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Unauthenticated);
    let search = fixture
        .forge
        .search(
            fixture.cwd(),
            "",
            10,
            &[ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(search.auth_state, ForgeAuthState::Unauthenticated);
    assert!(search.items.is_empty());
}

#[test]
fn a_cli_without_a_login_reads_as_signed_out() {
    let fixture = Fixture::new();
    fixture.write("signed-out", "");
    let read = fixture.status();
    assert!(read.status.is_none());
    assert_eq!(read.auth_state, ForgeAuthState::Unauthenticated);
    assert_eq!(read.forge.as_deref(), Some("cnb"));
}

#[test]
fn a_fork_branch_of_the_same_name_is_not_the_current_merge_request() {
    let fixture = Fixture::new();
    let mut fork = pull();
    fork["head"]["repo"] = json!({
        "id": "2",
        "path": "other/project",
        "web_url": "https://cnb.cool/other/project"
    });
    fixture.payload("list", &json!([fork]));
    fixture.payload("pull", &fork);
    assert!(fixture.status().status.is_none());

    // A checkout of the fork's merge request tracks the fork instead of origin.
    fixture.git(&["config", "branch.feature.remote", "paseo-pr-42"]);
    assert_eq!(fixture.status().status.unwrap().number, Some(42));
}

#[test]
fn status_also_matches_a_tracked_branch_named_differently_from_the_local_one() {
    let renamed = ["branch.feature.merge=refs/heads/claude/fix"].as_slice();
    let same_name = ["branch.feature.merge=refs/heads/feature"].as_slice();
    let default_branch = ["branch.feature.merge=refs/heads/main"].as_slice();
    // `feature@{push}` resolves here; only `gh` finds a pull request through it.
    let push_upstream = [
        "branch.feature.merge=refs/heads/claude/fix",
        "push.default=upstream",
    ]
    .as_slice();
    for (settings, source, found) in [
        (&[][..], "claude/fix", false),
        (renamed, "claude/fix", true),
        (same_name, "claude/fix", false),
        (default_branch, "main", false),
        (push_upstream, "claude/fix", true),
    ] {
        let fixture = Fixture::new();
        let main = fixture.git(&["rev-parse", "main"]);
        for reference in ["refs/remotes/origin/main", "refs/remotes/origin/claude/fix"] {
            fixture.git(&["update-ref", reference, &main]);
        }
        fixture.git(&[
            "symbolic-ref",
            "refs/remotes/origin/HEAD",
            "refs/remotes/origin/main",
        ]);
        fixture.git(&["config", "branch.feature.remote", "origin"]);
        for setting in settings {
            let (key, value) = setting.split_once('=').unwrap();
            fixture.git(&["config", key, value]);
        }
        let mut request = pull();
        request["head"]["ref"] = json!(format!("refs/heads/{source}"));
        fixture.payload("list", &json!([request]));
        fixture.payload("pull", &request);

        assert_eq!(
            fixture.status().status.map(|status| status.head_ref_name),
            found.then(|| source.to_owned()),
            "{settings:?}"
        );
    }
}

#[test]
fn an_open_request_from_the_local_name_wins_and_a_closed_tracked_one_must_match_head() {
    let fixture = Fixture::new();
    fixture.git(&["config", "branch.feature.remote", "origin"]);
    fixture.git(&["config", "branch.feature.merge", "refs/heads/claude/fix"]);
    let mut tracked = pull();
    tracked["number"] = json!("7");
    tracked["head"]["ref"] = json!("refs/heads/claude/fix");
    // The tracked branch's request is the more recently updated of the two.
    fixture.payload("list", &json!([tracked, pull()]));

    fixture.status();
    let calls = fixture.calls();
    assert!(calls.contains("get-pull\n--repo\ngroup/team/project\n--number\n42\n"));
    assert!(!calls.contains("--number\n7\n"), "{calls}");

    tracked["state"] = json!("merged");
    tracked["head"]["sha"] = json!("outdated");
    fixture.payload("list", &json!([tracked]));
    assert!(fixture.status().status.is_none());
    tracked["head"]["sha"] = json!(fixture.git(&["rev-parse", "HEAD"]));
    fixture.payload("list", &json!([tracked]));
    fixture.payload("pull", &tracked);
    let status = fixture.status().status.unwrap();
    assert!(status.is_merged);
    assert_eq!(status.number, Some(7));
    assert_eq!(status.head_ref_name, "claude/fix");
}

#[test]
fn an_open_merge_request_past_the_first_page_is_still_found() {
    let fixture = Fixture::new();
    let mut other = pull();
    other["number"] = json!("7");
    other["head"]["ref"] = json!("refs/heads/other");
    fixture.paged("list-all-1", &json!([other]), 250, 3);
    fixture.paged("list-open-1", &json!([other]), 150, 2);
    fixture.paged("list-open-2", &json!([pull()]), 150, 2);
    assert_eq!(fixture.status().status.unwrap().number, Some(42));
    assert!(
        fixture
            .calls()
            .contains("--state\nopen\n--order-by\n-updated_at\n--page-size\n100\n--page\n2\n")
    );
    assert!(!fixture.calls().contains("--page\n3\n"));
}

#[test]
fn checkout_resolves_pull_refs_and_keeps_the_fork_trust_boundary() {
    let fixture = Fixture::new();
    let target = fixture
        .forge
        .resolve_change_request(fixture.cwd(), &request(None), None)
        .unwrap();
    assert_eq!(target.forge, "cnb");
    assert_eq!(target.checkout_refs[0].reference, "refs/pull/42/head");
    assert_eq!(target.checkout_refs[1].reference, "refs/heads/feature");
    assert!(target.track_origin && target.untrusted_repository.is_none());

    let mut value = pull();
    value["head"]["repo"] = json!({
        "id": "2",
        "path": "other/project",
        "web_url": "https://cnb.cool/other/project"
    });
    fixture.payload("pull", &value);
    let fork = fixture
        .forge
        .resolve_change_request(fixture.cwd(), &request(Some("cnb")), Some("review"))
        .unwrap();
    assert!(!fork.track_origin);
    assert_eq!(fork.local_branch, "review");
    assert_eq!(
        fork.untrusted_repository.as_deref(),
        Some("CNB repository other/project")
    );
    assert_eq!(
        fork.push_remote_url.as_deref(),
        Some("https://cnb.cool/other/project.git")
    );

    value["number"] = json!("99");
    fixture.payload("pull", &value);
    assert!(
        fixture
            .forge
            .resolve_change_request(fixture.cwd(), &request(Some("cnb")), None)
            .is_err()
    );
    assert!(
        fixture
            .forge
            .resolve_change_request(fixture.cwd(), &request(Some("github")), None)
            .is_err()
    );
}

#[test]
fn search_filters_merge_requests_here_and_passes_the_keyword_to_issues() {
    let fixture = Fixture::new();
    fixture.payload(
        "issues",
        &json!([{
            "number": "3",
            "state": "open",
            "title": "Bug",
            "body": "parser",
            "updated_at": "2026-12-09T03:57:11Z",
            "author": {"username": "dev"}
        }]),
    );
    fixture.payload(
        "list",
        &json!([
            search_pull("Fix the parser", "7"),
            search_pull("Unrelated", "8")
        ]),
    );
    let result = fixture
        .forge
        .search(
            fixture.cwd(),
            "parser",
            10,
            &[ForgeSearchKind::Issue, ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(result.items.len(), 2);
    let pull = result
        .items
        .iter()
        .find(|item| item.kind == ForgeSearchKind::ChangeRequest)
        .unwrap();
    assert_eq!(pull.number, 7);
    assert_eq!(pull.url, "https://cnb.cool/group/team/project/-/pulls/7");
    assert_eq!(pull.forge.as_deref(), Some("cnb"));
    // A keyword reads full pages, because the match may be past the first few rows.
    assert!(fixture.calls().contains("--page-size\n100\n--page\n1\n"));
    let issue = result
        .items
        .iter()
        .find(|item| item.kind == ForgeSearchKind::Issue)
        .unwrap();
    assert_eq!(issue.number, 3);
    // Only the issue read carries the keyword; merge requests are filtered here.
    assert_eq!(fixture.calls().matches("--keyword\n").count(), 1);
    assert!(fixture.calls().contains("--keyword\nparser\n"));

    fixture
        .forge
        .search(
            fixture.cwd(),
            "--not-an-option; echo test",
            10,
            &[ForgeSearchKind::Issue],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert!(
        fixture
            .calls()
            .contains("--keyword\n--not-an-option; echo test\n")
    );
}

#[test]
fn create_pushes_the_branch_and_returns_the_pull_number() {
    let fixture = Fixture::new();
    let remote = fixture.root.path().join("remote.git");
    fixture.git(&["init", "--bare", remote.to_str().unwrap()]);
    fixture.git(&[
        "config",
        &format!("url.{}.insteadOf", remote.display()),
        "https://cnb.cool/group/team/project.git",
    ]);
    let created = fixture
        .forge
        .create_pull_request(fixture.cwd(), "Title", "Details", Some("main"))
        .unwrap();
    assert_eq!(created.number, 42);
    assert_eq!(
        created.url,
        "https://cnb.cool/group/team/project/-/pulls/42"
    );
    assert!(fixture.calls().contains(
        "post-pull\n--repo\ngroup/team/project\n--title\nTitle\n--body\nDetails\n\
         --head\nfeature\n--base\nmain\n"
    ));
}

#[test]
fn publishing_a_cnb_draft_removes_only_the_wip_marker_and_close_uses_state() {
    let fixture = Fixture::new();
    let mut draft = pull();
    draft["is_wip"] = json!(true);
    let update = |action| {
        fixture.forge.update_current_pull_request(
            fixture.cwd(),
            Some("https://cnb.cool/group/team/project/-/pulls/42"),
            action,
        )
    };
    fixture.payload("pull", &draft);
    assert!(update(PullRequestAction::Ready).is_err());
    assert!(!fixture.calls().contains("patch-pull"));
    draft["title"] = json!("[WIP]  [api] Fix");
    fixture.payload("pull", &draft);
    update(PullRequestAction::Ready).unwrap();
    update(PullRequestAction::Close).unwrap();
    let calls = fixture.calls();
    assert!(calls.contains("--number\n42\n--data\n{\"title\":\"[api] Fix\"}\n"));
    assert!(calls.contains("--number\n42\n--state\nclosed\n"));
    fixture.write(
        "error-patch-pull",
        r#"{"status":403,"data":{"errmsg":"denied"}}"#,
    );
    assert_eq!(
        update(PullRequestAction::Close).unwrap_err().kind,
        ForgeFailureKind::Forbidden
    );
}

#[test]
fn merge_needs_ready_facts_and_reports_a_refusal_that_answered_200() {
    let fixture = Fixture::new();
    fixture
        .forge
        .update_current_pull_request(
            fixture.cwd(),
            None,
            PullRequestAction::Merge(PullRequestMergeMethod::Squash),
        )
        .unwrap();
    assert!(
        fixture.calls().contains(
            "merge-pull\n--repo\ngroup/team/project\n--number\n42\n--merge-style\nsquash\n"
        )
    );

    fixture.payload(
        "merged",
        &json!({"merged": false, "message": "merge request is blocked"}),
    );
    let error = fixture
        .forge
        .update_current_pull_request(
            fixture.cwd(),
            None,
            PullRequestAction::Merge(PullRequestMergeMethod::Merge),
        )
        .unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Invalid);
    assert_eq!(error.message, "merge request is blocked");

    let mut blocked = pull();
    blocked["blocked_on"] = json!("waiting_review");
    fixture.payload("pull", &blocked);
    fixture.payload("list", &json!([blocked]));
    let before = fixture.calls().matches("merge-pull").count();
    assert!(
        fixture
            .forge
            .update_current_pull_request(
                fixture.cwd(),
                None,
                PullRequestAction::Merge(PullRequestMergeMethod::Merge)
            )
            .is_err()
    );
    assert_eq!(fixture.calls().matches("merge-pull").count(), before);
}

#[test]
fn auto_merge_is_refused_without_calling_the_cli() {
    let fixture = Fixture::new();
    let error = fixture
        .forge
        .set_current_pull_request_auto_merge(
            fixture.cwd(),
            true,
            Some(PullRequestMergeMethod::Merge),
        )
        .unwrap_err();
    assert_eq!(error.kind, ForgeFailureKind::Invalid);
    assert!(error.message.contains("git:auto-merge"), "{error}");
    assert!(!fixture.calls().contains("merge-pull"));
}

#[test]
fn envelope_failures_become_setup_states_and_not_found() {
    let fixture = Fixture::new();
    fixture.failure("list-pulls", 401, "not logged in");
    assert_eq!(fixture.status().auth_state, ForgeAuthState::Unauthenticated);
    assert_eq!(fixture.status().forge.as_deref(), Some("cnb"));

    fixture.failure("list-pulls", 403, "forbidden");
    assert!(
        fixture
            .forge
            .current_pull_request_status(fixture.cwd())
            .is_err()
    );

    fs::remove_file(fixture.root.path().join("cnb")).unwrap();
    assert_eq!(fixture.status().auth_state, ForgeAuthState::CliMissing);
    assert_eq!(fixture.status().forge.as_deref(), Some("cnb"));

    let fixture = Fixture::new();
    fixture.failure("get-pull", 404, "Resource not found.");
    let error = fixture.forge.pull_request(fixture.cwd(), 404).unwrap_err();
    assert!(error.is_not_found(), "{error}");
}

#[test]
fn timeline_keeps_reviews_inline_locations_and_reports_truncation() {
    let fixture = Fixture::new();
    fixture.payload(
        "comments",
        &json!([{
            "id": "1",
            "body": "general",
            "created_at": "2026-12-09T01:00:00Z",
            "author": {"username": "dev"}
        }]),
    );
    fixture.payload(
        "reviews",
        &json!([{
            "id": "9",
            "state": "approved",
            "body": "",
            "created_at": "2026-12-09T02:00:00Z",
            "author": {"username": "alice"}
        }]),
    );
    fixture.payload(
        "inline",
        &json!([{
            "id": "11",
            "body": "inline",
            "created_at": "2026-12-09T03:00:00Z",
            "author": {"username": "alice"},
            "path": "src/lib.rs",
            "start_line": 3,
            "end_line": 5
        }]),
    );
    let result = fixture
        .forge
        .pull_request_timeline(fixture.cwd(), 42, "group", "project")
        .unwrap();
    assert_eq!(result.items.len(), 3);
    // The timeline is ordered oldest first: the general comment, the review, its inline reply.
    assert!(matches!(
        &result.items[0],
        PullRequestTimelineItem::Comment { location: None, .. }
    ));
    let PullRequestTimelineItem::Comment {
        location: Some(location),
        review_id,
        ..
    } = &result.items[2]
    else {
        panic!("expected an inline comment");
    };
    assert_eq!(location.path, "src/lib.rs");
    assert_eq!(location.line, Some(5));
    assert_eq!(location.start_line, Some(3));
    assert_eq!(location.thread_id.as_deref(), Some("9"));
    assert_eq!(review_id.as_deref(), Some("9"));
    assert!(matches!(
        &result.items[1],
        PullRequestTimelineItem::Review {
            review_state: TimelineReviewState::Approved,
            ..
        }
    ));
    assert_eq!(location.path, "src/lib.rs");
    assert!(!result.truncated);

    fixture.paged("comments", &json!([]), 250, 3);
    assert!(
        fixture
            .forge
            .pull_request_timeline(fixture.cwd(), 42, "group", "project")
            .unwrap()
            .truncated
    );

    fixture.failure("list-pull-comments", 404, "Resource not found.");
    assert!(
        fixture
            .forge
            .pull_request_timeline(fixture.cwd(), 42, "group", "project")
            .unwrap()
            .error
            .is_some()
    );
}

#[test]
fn check_details_address_the_merge_request_and_keep_stage_order() {
    let fixture = Fixture::new();
    let details = fixture
        .forge
        .check_details(
            fixture.cwd(),
            CheckDetailsQuery {
                change_request_number: Some(42),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(details.name, "Build cnb-mnk-1");
    assert_eq!(details.check_run_id, numeric_id("cnb-mnk-1"));
    assert_eq!(details.status.as_deref(), Some("failure"));
    assert_eq!(details.failed_jobs.len(), 1);
    assert_eq!(details.failed_jobs[0].name, "lint");
    assert_eq!(details.failed_jobs[0].job_id, numeric_id("p1/s2"));
    let pipeline = details.pipeline.unwrap();
    assert_eq!(pipeline["status"], "failed");
    assert_eq!(pipeline["stages"][0]["name"], "verify");
    assert_eq!(pipeline["stages"][0]["jobs"][0]["name"], "unit");
    assert_eq!(pipeline["stages"][0]["jobs"][0]["durationSeconds"], 2);
    assert!(
        fixture
            .calls()
            .contains("get-build-status\n--repo\ngroup/team/project\n--sn\ncnb-mnk-1\n")
    );

    let by_check = fixture
        .forge
        .check_details(
            fixture.cwd(),
            CheckDetailsQuery {
                check_run_id: Some(42),
                ..Default::default()
            },
        )
        .unwrap();
    assert_eq!(by_check.name, "Build cnb-mnk-1");
    assert!(
        fixture
            .forge
            .check_details(fixture.cwd(), CheckDetailsQuery::default())
            .is_err()
    );
}

#[test]
fn a_pull_read_by_number_marks_own_entries_and_confirmed_writers() {
    let fixture = Fixture::new();
    let mut merged = pull();
    merged["state"] = json!("merged");
    merged["is_merged"] = json!(true);
    merged["head"]["sha"] = json!("abc");
    fixture.payload("pull", &merged);
    fixture.payload(
        "comments",
        &json!([
            {"id": "5", "body": "coverage", "created_at": "2026-12-09T05:00:00Z",
             "author": {"username": "bot", "is_npc": true}},
            {"id": "4", "body": "try this", "created_at": "2026-12-09T04:00:00Z",
             "author": {"username": "visitor"}},
            {"id": "2", "body": "Done", "created_at": "2026-12-09T03:00:00Z",
             "author": {"username": "owner"}}
        ]),
    );
    fixture.payload(
        "reviews",
        &json!([{
            "id": "9",
            "state": "approved",
            "body": "looks good",
            "created_at": "2026-12-09T02:00:00Z",
            "author": {"username": "alice"}
        }]),
    );
    fixture.payload(
        "inline",
        &json!([{
            "id": "1",
            "body": "rename",
            "created_at": "2026-12-09T01:00:00Z",
            "author": {"username": "alice"},
            "path": "src/a.rs",
            "end_line": 7
        }]),
    );
    fixture.payload(
        "members",
        &json!([
            {"username": "owner", "access_level": "Owner"},
            {"username": "alice", "access_level": "Developer"},
            {"username": "visitor", "access_level": "Guest"}
        ]),
    );

    let snapshot = fixture.forge.pull_request(fixture.cwd(), 42).unwrap();

    assert_eq!(snapshot.state, domain::forge::PullState::Merged);
    assert_eq!(snapshot.head.as_deref(), Some("abc"));
    assert_eq!(
        snapshot.checks[0].name,
        "cnb/pull_request/pipeline-1(verify)"
    );
    let entries: Vec<_> = snapshot
        .items
        .iter()
        .map(|item| (item.id.as_str(), item.own, item.access))
        .collect();
    assert_eq!(
        entries,
        [
            ("5", false, AuthorAccess::Bot),
            ("4", false, AuthorAccess::Other),
            ("2", true, AuthorAccess::Writer),
            ("9", false, AuthorAccess::Writer),
            ("1", false, AuthorAccess::Writer),
        ]
    );
    let inline = &snapshot.items[4];
    assert_eq!(
        (inline.path.as_deref(), inline.line),
        (Some("src/a.rs"), Some(7))
    );
    assert!(
        fixture
            .calls()
            .contains("--slug\ngroup/team/project\n--names\nalice,bot,owner,visitor\n")
    );
}

#[test]
fn a_members_read_the_account_may_not_make_leaves_every_author_unconfirmed() {
    let fixture = Fixture::new();
    fixture.payload(
        "comments",
        &json!([{
            "id": "2",
            "body": "Done",
            "created_at": "2026-12-09T03:00:00Z",
            "author": {"username": "owner"}
        }]),
    );
    fixture.failure("list-all-members", 403, "forbidden");

    let snapshot = fixture.forge.pull_request(fixture.cwd(), 42).unwrap();

    assert_eq!(snapshot.items.len(), 1);
    assert_eq!(snapshot.items[0].access, AuthorAccess::Other);
    assert!(snapshot.items[0].own);
}

#[test]
fn branch_reuse_does_not_revive_a_request_that_predates_a_reset() {
    let fixture = Fixture::new();
    fixture.git(&[
        "config",
        "branch.feature.ait-reset-at",
        "2026-12-13T00:00:00Z",
    ]);
    for (created_at, expected) in [
        (Some("2026-12-12T00:00:00Z"), false),
        (Some("2026-12-13T00:00:00Z"), false),
        (Some("2026-12-14T00:00:00Z"), true),
        (None, false),
    ] {
        let mut value = pull();
        value["created_at"] = json!(created_at);
        fixture.payload("list", &json!([value]));
        assert_eq!(
            fixture.status().status.is_some(),
            expected,
            "{created_at:?}"
        );
    }
}

#[test]
fn a_keyword_search_reads_on_until_enough_merge_requests_match() {
    let fixture = Fixture::new();
    fixture.paged(
        "list-open-1",
        &json!([search_pull("Unrelated", "9")]),
        250,
        3,
    );
    fixture.paged(
        "list-open-2",
        &json!([search_pull("Fix the parser", "7")]),
        250,
        3,
    );
    let result = fixture
        .forge
        .search(
            fixture.cwd(),
            "parser",
            1,
            &[ForgeSearchKind::ChangeRequest],
            ForgeSearchStates::Open,
        )
        .unwrap();
    assert_eq!(result.items.len(), 1);
    assert_eq!(result.items[0].number, 7);
    assert!(!fixture.calls().contains("--page\n3\n"));
}

#[test]
fn a_followed_read_takes_the_newest_pages_and_no_withdrawn_review() {
    let fixture = Fixture::new();
    let comment = |id: u32, hour: u32| {
        json!({
            "id": id.to_string(),
            "body": "note",
            "created_at": format!("2026-12-{:02}T{:02}:00:00Z", 1 + hour / 24, hour % 24),
            "author": {"username": "dev"}
        })
    };
    // CNB lists oldest first: page 1 holds the oldest comment and page 3 the newest.
    fixture.paged("comments", &json!([comment(1, 0)]), 201, 3);
    let middle: Vec<Value> = (2..102).map(|id| comment(id, id)).collect();
    fixture.paged("comments-2", &json!(middle), 201, 3);
    fixture.paged("comments-3", &json!([comment(500, 200)]), 201, 3);
    fixture.payload(
        "reviews",
        &json!([
            {"id": "601", "state": "pending", "body": "draft",
             "created_at": "2026-12-09T01:00:00Z", "author": {"username": "alice"}},
            {"id": "602", "state": "dismissed", "body": "rewrite this",
             "created_at": "2026-12-09T02:00:00Z", "author": {"username": "alice"}},
            {"id": "603", "state": "changes_requested", "body": "fix the test",
             "created_at": "2026-12-09T03:00:00Z", "author": {"username": "alice"}}
        ]),
    );

    let snapshot = fixture.forge.pull_request(fixture.cwd(), 42).unwrap();

    let ids: Vec<&str> = snapshot.items.iter().map(|item| item.id.as_str()).collect();
    assert_eq!(ids.len(), 51);
    assert_eq!(ids[0], "500");
    assert_eq!(ids[1], "101");
    assert_eq!(ids[49], "53");
    assert_eq!(ids[50], "603");
    assert_eq!(
        snapshot.items[50].kind,
        domain::forge::PullItemKind::Review(domain::forge::ReviewState::ChangesRequested)
    );
}
