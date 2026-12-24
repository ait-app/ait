//! Read-only GitHub adapter. The blocking forge worker never enters or blocks on its own
//! Tokio runtime. A host-wide I/O runtime owns the pool and wakes the waiting worker.
mod api;
pub(super) mod auth;
mod queries;
#[cfg(all(test, unix))]
mod tests;

use std::path::Path;
use std::sync::{Arc, LazyLock, mpsc};

use serde_json::Value;
use tokio::runtime::{Builder, Runtime};

use super::{
    ForgeContext, ForgeFailureKind, ForgeRuntimeError, LocalForge, READ_TIMEOUT, forge_error,
    git_required,
};
use api::{Failure, Session, Transport};

type Result<T> = std::result::Result<T, ForgeRuntimeError>;

static RUNTIME: LazyLock<Option<Runtime>> = LazyLock::new(|| {
    Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .thread_name("github-read")
        .build()
        .ok()
});

/// Explicitly selected reads only. CLI mutation preflights never enter this adapter.
pub(super) enum Request<'a> {
    Graph(&'a str, Value),
    Rest(&'a str, &'static str),
    Items(Items<'a>),
}

impl Request<'_> {
    // Only fixed labels enter diagnostics. Never interpolate a URL, query, variable or error.
    fn label(&self) -> &'static str {
        match self {
            Self::Items(items) => match (items.kind, &items.target) {
                ("pr", Target::List(_)) => "pr_list",
                ("issue", Target::List(_)) => "issue_list",
                ("pr", Target::Number(_)) => "pr_detail",
                ("issue", Target::Number(_)) => "issue_detail",
                (_, Target::Branch { .. }) => "pr_branch",
                (_, Target::Search(..)) => "search",
                _ => "items",
            },
            Self::Rest(path, _) if path.ends_with("/logs") => "job_logs",
            Self::Rest("rate_limit", _) => "rate_limit",
            Self::Rest(..) => "rest",
            Self::Graph(query, _) if query.contains("PullRequestTimeline") => "timeline",
            Self::Graph(..) => "graphql",
        }
    }
}

fn route(operation: &'static str, transport: &'static str, reason: &'static str) {
    tracing::debug!(target: "ait::github_read", operation, transport, reason, "GitHub read");
}

/// Server-selected gh projection and repository-relative selection.
pub(super) struct Items<'a> {
    pub(super) kind: &'a str,
    pub(super) fields: &'a str,
    pub(super) target: Target<'a>,
}

pub(super) enum Target<'a> {
    Number(u64),
    Branch { name: &'a str, explicit: bool },
    List(&'a Value),
    Search(&'a str, bool, usize),
}

#[derive(Clone, Debug)]
pub(super) struct Reader {
    pool: Option<Arc<Transport>>,
    pub(super) account: Option<super::GithubAccount>,
}

impl Reader {
    /// Share the connection pool across foreground and background adapters.
    pub(super) fn with_client(client: Arc<dyn crate::forge::github_http::GithubHttp>) -> Self {
        Self {
            pool: Some(Arc::new(Transport::new(client))),
            account: None,
        }
    }

    pub(super) fn cli() -> Self {
        Self {
            pool: None,
            account: None,
        }
    }
}

pub(super) fn scope(cwd: &Path, context: &ForgeContext, login: &str) -> Option<String> {
    let remotes = git_required(cwd, &["remote", "-v"], READ_TIMEOUT).ok()?;
    Some(crate::forge::cache::digest(&format!(
        "{}\n{login}\n{}\n{remotes}",
        context.host, context.project_path
    )))
}

fn changed() -> ForgeRuntimeError {
    forge_error(
        ForgeFailureKind::Unauthenticated,
        "GitHub account changed. Refresh and retry.",
    )
}

impl LocalForge {
    /// Keep the configured origin as the forge identity even when Git fetches from
    /// a local mirror. A checkout without origin, or with only a URL shorthand, can
    /// still identify a GitHub base from Git's expanded URLs. Preserve other errors.
    pub(super) fn read_context(&self, cwd: &Path) -> Result<ForgeContext> {
        let error = match self.forge_context(cwd) {
            Err(error) if error.kind == ForgeFailureKind::NoRemote => error,
            result => return result,
        };
        let project_path = queries::checkout(self, cwd).ok_or(error)?;
        Ok(ForgeContext {
            kind: super::ForgeKind::Github,
            host: "github.com".into(),
            project_path,
        })
    }

    /// Execute one logical read. Only transport and authentication failures use the same CLI
    /// read, including during cooldown. Never replay a refused request through another client.
    pub(super) fn fetch(
        &self,
        cwd: &Path,
        context: &ForgeContext,
        request: Request<'_>,
        cli: impl FnOnce() -> Result<String>,
    ) -> Result<String> {
        let operation_name = request.label();
        // CLI-only hosts and environment credentials take early returns below.
        // A quota probe is the only read allowed to discover a new reset time.
        let quota_probe = matches!(request, Request::Rest("rate_limit", _));
        if !quota_probe {
            self.limits
                .check(&context.host)
                .inspect_err(|_| route(operation_name, "blocked", "rate_limit"))?;
        }
        let via_gh = |reason| {
            route(operation_name, "gh", reason);
            cli()
        };
        if context.host != "github.com" {
            return via_gh("unsupported_host");
        }
        let Some(pool) = &self.reads.pool else {
            return via_gh("no_transport");
        };
        let current = || auth::login(&self.executable, cwd, &context.host);
        let account = self.reads.account.as_ref();
        let Some(login) = account.map(|a| a.login.clone()).or_else(current) else {
            return via_gh(if auth::environment_override() {
                "environment_token"
            } else {
                "no_account"
            });
        };
        let session = Session {
            pool: pool.clone(),
            login: login.clone(),
            executable: self.executable.clone(),
            limits: self.limits.clone(),
        };
        let fallback = |reason| {
            if !quota_probe {
                self.limits
                    .check_login(&login)
                    .inspect_err(|_| route(operation_name, "blocked", "rate_limit"))?;
            }
            if current().as_ref() != Some(&login) {
                route(operation_name, "blocked", "account_changed");
                return Err(changed());
            }
            let value = via_gh(reason)?;
            if current().as_ref() != Some(&login) {
                return Err(changed());
            }
            Ok(value)
        };
        let Some(runtime) = RUNTIME.as_ref() else {
            return fallback("no_runtime");
        };
        let operation = match request {
            Request::Graph(query, vars) => queries::Operation::Graph(query.to_owned(), vars),
            Request::Rest(path, accept) => queries::Operation::Rest(path.to_owned(), accept),
            Request::Items(items) => {
                let Some(repo) = queries::repository(self, cwd) else {
                    return fallback("unresolved_repository");
                };
                let Some(op) = queries::prepare(self, cwd, repo, items) else {
                    return fallback("unsupported_query");
                };
                op
            }
        };
        let (tx, rx) = mpsc::sync_channel(1);
        runtime.spawn(async move {
            let result = session.execute(operation).await;
            let _ = tx.send(result);
        });
        let result = match rx.recv() {
            Ok(Ok(output)) => Ok(output),
            Ok(Err(Failure::Refused(error))) => Err(error),
            Ok(Err(Failure::Limited)) => Err(api::limited()),
            Ok(Err(Failure::Unavailable(reason))) => return fallback(reason.as_str()),
            Err(_) => return fallback("runtime_stopped"),
        };
        route(
            operation_name,
            "octocrab",
            if result.is_ok() { "success" } else { "refused" },
        );
        if account.is_none() && current().as_ref() != Some(&login) {
            return Err(changed());
        }
        result
    }

    /// Use the original CLI arguments verbatim on fallback.
    pub(super) fn fetch_gh(
        &self,
        cwd: &Path,
        context: &ForgeContext,
        request: Request<'_>,
        args: &[String],
    ) -> Result<String> {
        self.fetch(cwd, context, request, || {
            self.gh(cwd, context, args, READ_TIMEOUT)
        })
    }
}
