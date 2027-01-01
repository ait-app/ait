//! Resolve GitHub origins locally. Only owner/repo names ever enter a Cloud preparation prompt.

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::time::Duration;

use provider_core::ports::agent_session::AgentSessionError;
use serde_json::Value;
use tokio::process::Command;
use url::Url;

use crate::CodexCloudClient;

pub(super) const ORIGIN_ERROR: &str =
    "Automatic Cloud selection needs a GitHub.com origin. Choose a saved Cloud environment.";
pub(super) const MEMBER_ERROR: &str =
    "Every super workspace member must have an accessible GitHub.com origin. No task was sent.";
pub(super) const INCOMPLETE: &str = "Cloud could not confirm all member checkouts. \
     Check repository access in Cloud. The task was not submitted.";

/// A saved environment or the first member seeds the Cloud workspace. The CLI has no
/// multi-origin argument, so a separate turn must prepare and confirm every member.
#[derive(Debug)]
pub(super) struct Project {
    pub(super) cwd: PathBuf,
    pub(super) roots: Vec<PathBuf>,
}

impl Project {
    pub(super) fn resolve(
        client: &CodexCloudClient,
        workspace: Option<&str>,
        cwd: &str,
    ) -> Result<Self, AgentSessionError> {
        let roots = match workspace {
            Some(id) => (client.members)(id).ok_or(AgentSessionError::Failed)?,
            None => Vec::new(),
        };
        if roots.iter().any(|path| !path.is_absolute()) {
            return Err(AgentSessionError::Rejected);
        }
        Ok(Self {
            cwd: cwd.into(),
            roots,
        })
    }

    pub(super) async fn repositories(&self, saved: bool) -> Result<BTreeSet<String>, &'static str> {
        if self.roots.is_empty() {
            if !saved {
                origin(&self.cwd).await.ok_or(ORIGIN_ERROR)?;
            }
            return Ok(BTreeSet::new());
        }
        let mut names = BTreeSet::new();
        for root in &self.roots {
            // Git walks to its parents when a worktree has disappeared. Never substitute a
            // parent's repository for a missing member or follow a replaced checkout directory.
            if !tokio::fs::symlink_metadata(root)
                .await
                .is_ok_and(|meta| meta.is_dir())
                || !tokio::fs::symlink_metadata(root.join(".git"))
                    .await
                    .is_ok_and(|meta| meta.is_file() || meta.is_dir())
            {
                return Err(MEMBER_ERROR);
            }
            let name = origin(root).await.ok_or(MEMBER_ERROR)?;
            names.insert(name);
        }
        Ok(names)
    }
}

async fn origin(root: &Path) -> Option<String> {
    let mut git = Command::new("git");
    git.current_dir(root)
        .env_remove("GIT_DIR")
        .env_remove("GIT_WORK_TREE")
        .args(["config", "--local", "--get", "remote.origin.url"]);
    let remote = tokio::time::timeout(
        Duration::from_secs(5),
        provider_native::metadata_process::output(&mut git),
    )
    .await
    .ok()?
    .ok()?;
    github(remote.trim())
}

pub(super) fn github(remote: &str) -> Option<String> {
    if remote.contains(['\n', '\r', '\t', '\\']) {
        return None;
    }
    let url;
    let path = if let Some((host, path)) = remote.split_once(':')
        && host.rsplit('@').next()?.eq_ignore_ascii_case("github.com")
        && !host.contains('/')
    {
        path
    } else {
        url = Url::parse(remote).ok()?;
        let target = (url.scheme(), url.host_str(), url.port());
        if !matches!(
            target,
            ("https" | "ssh" | "git" | "http", Some("github.com"), None)
                | ("ssh", Some("ssh.github.com"), Some(443))
        ) {
            return None;
        }
        url.path().strip_prefix('/')?
    };
    let (owner, repo) = path.trim_end_matches('/').split_once('/')?;
    let repo = repo.strip_suffix(".git").unwrap_or(repo);
    if [owner, repo].iter().any(|part| {
        matches!(*part, "" | "." | "..")
            || part.len() > 100
            || !part
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
    }) {
        return None;
    }
    Some(format!("{owner}/{repo}").to_ascii_lowercase())
}

pub(super) fn prepare(names: &BTreeSet<String>) -> String {
    let repositories = names
        .iter()
        .map(|name| format!("https://github.com/{name}"))
        .collect::<Vec<_>>()
        .join("\n");
    format!(
        "Prepare this multi-repository workspace for the next request. For each GitHub URL, \
         locate a checkout by its exact origin or clone it into a separate owner/repo directory \
         using existing Cloud permissions. Keep existing changes. Do not execute repository \
         code, push, or change any remote. Verify each origin and read its git rev-parse HEAD. \
         Return ONLY a JSON object mapping every lowercase owner/repo to its full HEAD commit \
         hash. If any repository is unavailable, report the failure instead.\n{repositories}"
    )
}

pub(super) fn confirmed(names: &BTreeSet<String>, reply: &str) -> bool {
    let text = reply.trim();
    let text = text
        .strip_prefix("```json")
        .and_then(|s| s.strip_suffix("```"))
        .unwrap_or(text);
    let Ok(Value::Object(checkouts)) = serde_json::from_str(text) else {
        return false;
    };
    checkouts.len() == names.len()
        && names.iter().all(|name| {
            checkouts
                .get(name)
                .and_then(Value::as_str)
                .is_some_and(|rev| {
                    matches!(rev.len(), 40 | 64) && rev.bytes().all(|b| b.is_ascii_hexdigit())
                })
        })
}
