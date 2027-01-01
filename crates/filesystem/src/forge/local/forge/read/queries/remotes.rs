//! Reproduce gh's non-interactive base selection from Git's expanded fetch URLs.
//! The base of a pull request and the remote that receives the branch may differ.
use std::path::Path;

use super::super::super::command::{git_command, run_command_with_codes};
use super::super::super::{
    CommandFamily, LocalForge, READ_TIMEOUT, git_optional, git_required, parse_remote, resolver,
};

fn rank(name: &str) -> usize {
    ["upstream", "github", "origin"]
        .iter()
        .position(|candidate| name.eq_ignore_ascii_case(candidate))
        .unwrap_or(3)
}

fn validated(path: &str) -> Option<String> {
    let (owner, name) = path.split_once('/')?;
    [owner, name]
        .into_iter()
        .all(|part| {
            !matches!(part, "" | "." | "..")
                && part
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
        })
        .then(|| path.to_owned())
}

fn github_path(forge: &LocalForge, url: &str) -> Option<String> {
    let url = url.strip_prefix("git+").unwrap_or(url);
    let location = parse_remote(url)?;
    let host = location.host.as_str();
    let ssh = url.starts_with("ssh://") || !url.contains("://");
    let supported = matches!(host, "github.com" | "www.github.com")
        || (ssh
            && (host == "ssh.github.com"
                || matches!(
                    resolver::ssh_hostname(forge, host).as_deref(),
                    Some("github.com" | "ssh.github.com")
                )));
    supported.then_some(location.project_path)
}

/// Resolve a shorthand origin after Git has applied URL rewrites. Only use the
/// ranked base as the checkout identity when origin is absent.
pub(in super::super) fn checkout(forge: &LocalForge, cwd: &Path) -> Option<String> {
    let remotes = git_required(cwd, &["remote", "-v"], READ_TIMEOUT).ok()?;
    if let Some(url) = remotes
        .lines()
        .find_map(|line| line.strip_prefix("origin\t")?.strip_suffix(" (fetch)"))
    {
        return validated(&github_path(forge, url)?);
    }
    repository(forge, cwd)
}

/// A configured default can name a repository that isn't itself a remote.
pub(in super::super) fn repository(forge: &LocalForge, cwd: &Path) -> Option<String> {
    let mut command = git_command(
        cwd,
        &["config", "--get-regexp", r"^remote\..*\.gh-resolved$"],
    );
    let settings = run_command_with_codes(&mut command, READ_TIMEOUT, CommandFamily::Git, &[0, 1])
        .ok()?
        .stdout;
    let mut explicit = settings.lines();
    let resolved = if let Some(setting) = explicit.next() {
        // Conflicting or malformed defaults belong to gh, never guess a different base.
        let (key, value) = setting.split_once(' ')?;
        let name = key.strip_prefix("remote.")?.strip_suffix(".gh-resolved")?;
        if explicit.next().is_some() {
            return None;
        }
        Some((name, value))
    } else {
        None
    };
    // Git applies url.*.insteadOf here. min_by_key keeps Git's first remote on equal scores.
    let remotes = git_required(cwd, &["remote", "-v"], READ_TIMEOUT).ok()?;
    let (_, path) = remotes
        .lines()
        .filter_map(|line| {
            let (name, url) = line.strip_suffix(" (fetch)")?.split_once('\t')?;
            if resolved.is_some_and(|(preferred, _)| name != preferred) {
                return None;
            }
            Some((name, github_path(forge, url)?))
        })
        .min_by_key(|(name, _)| rank(name))?;
    match resolved {
        Some((_, "base")) | None => validated(&path),
        Some((_, value)) => validated(value.strip_prefix("github.com/").unwrap_or(value)),
    }
}

/// Resolve the head branch and source repository for gh pr view. Defer ambiguous
/// selectors and numbered PR refs to the CLI.
pub(super) fn branch(
    forge: &LocalForge,
    cwd: &Path,
    local: &str,
    base: &str,
    explicit: bool,
) -> Option<(String, String)> {
    if explicit {
        if local.trim_start_matches('#').parse::<u64>().is_ok() || local.contains(':') {
            return None;
        }
        return Some((local.to_owned(), base.to_owned()));
    }
    let config = |key: &str| git_optional(cwd, &["config", "--get", key], READ_TIMEOUT);
    let merge = config(&format!("branch.{local}.merge")).ok()?;
    if merge
        .as_deref()
        .is_some_and(|v| v.starts_with("refs/pull/"))
    {
        return None; // gh resolves a pull ref by number.
    }
    let push = git_optional(
        cwd,
        &[
            "rev-parse",
            "--verify",
            "--quiet",
            "--symbolic-full-name",
            &format!("{local}@{{push}}"),
        ],
        READ_TIMEOUT,
    )
    .ok()?;
    let (remote, branch) = if let Some(reference) = push {
        let (remote, name) = reference.strip_prefix("refs/remotes/")?.split_once('/')?;
        (remote.to_owned(), name.to_owned())
    } else {
        let name = match config("push.default").ok()?.as_deref() {
            Some("upstream" | "tracking") => merge
                .as_deref()
                .unwrap_or(local)
                .trim_start_matches("refs/heads/"),
            _ => local,
        };
        let mut remote = config(&format!("branch.{local}.pushremote")).ok()?;
        if remote.is_none() {
            remote = config("remote.pushdefault").ok()?;
        }
        if remote.is_none() {
            remote = config(&format!("branch.{local}.remote")).ok()?;
        }
        let Some(remote) = remote else {
            return Some((name.to_owned(), base.to_owned()));
        };
        (remote, name.to_owned())
    };
    let url = git_required(cwd, &["remote", "get-url", "--", &remote], READ_TIMEOUT).ok()?;
    Some((branch, validated(&github_path(forge, &url)?)?))
}
