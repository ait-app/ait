use std::path::Path;

use tempfile::TempDir;

use super::{Items, LocalForge, Operation, Shape, Target, prepare, repository};
use crate::support::process::git_command;
use serde_json::json;

fn git(cwd: &Path, args: &[&str]) {
    let result = git_command(cwd)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", cwd.join("empty.gitconfig"))
        .args(args)
        .output()
        .unwrap();
    assert!(
        result.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&result.stderr)
    );
}

fn checkout(remotes: &[(&str, &str)]) -> TempDir {
    let dir = tempfile::tempdir().unwrap();
    git(dir.path(), &["init", "-q"]);
    for (name, url) in remotes {
        git(dir.path(), &["remote", "add", name, url]);
    }
    dir
}

fn selected(dir: &TempDir) -> Option<String> {
    repository(&LocalForge::new(), dir.path())
}

#[test]
fn noninteractive_gh_ranks_remote_names_then_keeps_git_order() {
    for (first, second, expected) in [
        ("origin", "upstream", "upstream"),
        ("upstream", "github", "upstream"),
        ("github", "origin", "github"),
        ("origin", "another", "origin"),
        ("bbb", "aaa", "aaa"),
        ("github", "uPsTrEaM", "uPsTrEaM"),
        ("origin", "GitHub", "GitHub"),
        ("another", "Origin", "Origin"),
    ] {
        let dir = checkout(&[
            (first, &format!("https://github.com/{first}/app.git")),
            (second, &format!("https://github.com/{second}/app.git")),
        ]);
        let context = LocalForge::new().read_context(dir.path()).unwrap();
        assert_eq!(context.host, "github.com");
        assert_eq!(
            selected(&dir),
            Some(format!("{expected}/app")),
            "{first} + {second}"
        );
    }
}

#[test]
fn ranks_github_fetch_urls_only_and_tolerates_duplicate_repositories() {
    let dir = checkout(&[
        ("upstream", "https://gitlab.com/not-github/project.git"),
        ("origin", "git@github.com:Team/Project.git"),
        ("mirror", "https://github.com/Team/Project.git"),
    ]);
    git(
        dir.path(),
        &[
            "remote",
            "set-url",
            "--push",
            "origin",
            "git@github.com:fork/app.git",
        ],
    );
    assert_eq!(selected(&dir).as_deref(), Some("Team/Project"));
}

#[test]
fn leaves_resolution_to_gh_without_a_github_candidate() {
    let dir = checkout(&[]);
    assert_eq!(selected(&dir), None);
    git(
        dir.path(),
        &["remote", "add", "origin", "https://gitlab.com/fork/app.git"],
    );
    assert_eq!(selected(&dir), None);
}

#[test]
fn explicit_gh_base_and_named_repository_override_upstream() {
    let dir = checkout(&[
        ("origin", "ssh://git@GitHub.com/Team/Project.git"),
        ("upstream", "https://github.com/parent/app.git"),
    ]);
    for (setting, expected) in [
        ("base", "Team/Project"),
        ("different/repo", "different/repo"),
        ("github.com/other/project", "other/project"),
    ] {
        git(
            dir.path(),
            &["config", "--local", "remote.origin.gh-resolved", setting],
        );
        assert_eq!(selected(&dir).as_deref(), Some(expected), "{setting}");
    }
}

#[test]
fn invalid_default_does_not_silently_select_another_repository() {
    let dir = checkout(&[
        ("origin", "git@github.com:fork/app.git"),
        ("upstream", "https://github.com/parent/app.git"),
    ]);
    for invalid in ["missing-owner", "gitlab.com/group/app"] {
        git(
            dir.path(),
            &["config", "--local", "remote.origin.gh-resolved", invalid],
        );
        assert_eq!(selected(&dir), None, "{invalid}");
    }
}

#[test]
fn automatic_and_explicit_base_use_git_url_rewrites() {
    let dir = checkout(&[
        ("origin", "git@github.com:fork/app.git"),
        ("upstream", "ait-test:App.git"),
    ]);
    git(
        dir.path(),
        &[
            "config",
            "--local",
            "url.ssh://git@github.com/Org/.insteadOf",
            "ait-test:",
        ],
    );
    assert_eq!(selected(&dir).as_deref(), Some("Org/App"));
    git(
        dir.path(),
        &["config", "--local", "remote.upstream.gh-resolved", "base"],
    );
    assert_eq!(selected(&dir).as_deref(), Some("Org/App"));
}

#[test]
fn reads_share_the_base_while_workspace_pulls_match_the_push_repository() {
    let dir = checkout(&[
        ("origin", "my-fork:app.git"),
        ("upstream", "https://github.com/base/app.git"),
        ("other", "https://github.com/other/app.git"),
    ]);
    let cwd = dir.path();
    git(
        cwd,
        &["config", "url.git@github.com:me/.insteadOf", "my-fork:"],
    );
    git(cwd, &["config", "branch.topic.remote", "upstream"]);
    git(cwd, &["config", "branch.topic.pushRemote", "origin"]);
    let forge = LocalForge::new();
    let context = forge.read_context(cwd).unwrap();
    assert_eq!(context.project_path, "me/app");
    let resolve = |target| {
        let repo = repository(&forge, cwd).unwrap();
        let items = Items {
            kind: "pr",
            fields: "number",
            target,
        };
        let Operation::Items { vars, result, .. } = prepare(&forge, cwd, repo, items).unwrap()
        else {
            panic!("expected an items query")
        };
        (vars, result)
    };
    let all = json!({});
    for target in [Target::List(&all), Target::Number(42)] {
        let (vars, _) = resolve(target);
        assert_eq!(vars["owner"], "base");
        assert_eq!(vars["name"], "app");
    }
    let (vars, _) = resolve(Target::Search("topic", false, 10));
    assert_eq!(vars["q"], "repo:base/app is:pr is:open topic");
    let (vars, result) = resolve(Target::Branch {
        name: "topic",
        explicit: false,
    });
    assert_eq!(vars, json!({"owner":"base","name":"app","head":"topic"}));
    assert!(matches!(result,Shape::Branch{source,same_repo:false} if source=="me/app"));
    let (_, result) = resolve(Target::Branch {
        name: "topic",
        explicit: true,
    });
    assert!(matches!(result,Shape::Branch{source,same_repo:true} if source=="base/app"));
    git(cwd, &["config", "branch.topic.merge", "refs/pull/23/head"]);
    assert!(super::remotes::branch(&forge, cwd, "topic", "base/app", false).is_none());
}

#[test]
fn conflicting_defaults_and_malformed_github_paths_do_not_pick_a_different_remote() {
    let dir = checkout(&[
        ("origin", "git@github.com:me/project.git"),
        ("upstream", "https://github.com/org/extra/project.git"),
    ]);
    assert!(selected(&dir).is_none());
    git(dir.path(), &["config", "remote.origin.gh-resolved", "base"]);
    assert_eq!(selected(&dir).as_deref(), Some("me/project"));
    git(
        dir.path(),
        &["config", "remote.upstream.gh-resolved", "org/project"],
    );
    assert!(selected(&dir).is_none());
}

#[test]
fn a_local_git_mirror_does_not_replace_the_configured_forge_identity() {
    let origin = "https://github.com/org/app.git";
    let dir = checkout(&[("origin", origin)]);
    git(
        dir.path(),
        &[
            "config",
            "url.file:///tmp/local-mirror.git.insteadOf",
            origin,
        ],
    );
    let context = LocalForge::new().read_context(dir.path()).unwrap();
    assert_eq!(context.host, "github.com");
    assert_eq!(context.project_path, "org/app");
    assert!(selected(&dir).is_none());
}
