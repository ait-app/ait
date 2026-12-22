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

/// Server-selected gh projection and repository-relative selection.
pub(super) struct Items<'a> {
    pub(super) kind: &'a str,
    pub(super) fields: &'a str,
    pub(super) target: Target<'a>,
}

pub(super) enum Target<'a> {
    Number(u64),
    Branch(&'a str),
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
    pub(super) fn shared() -> Self {
        static POOL: LazyLock<Option<Arc<Transport>>> =
            LazyLock::new(|| Transport::new().map(Arc::new));
        Self {
            pool: POOL.clone(),
            account: None,
        }
    }

    #[cfg(test)]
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
    /// Execute one logical read. Only transport and authentication failures use the same CLI
    /// read, including during cooldown. Never replay a refused request through another client.
    pub(super) fn fetch(
        &self,
        cwd: &Path,
        context: &ForgeContext,
        request: Request<'_>,
        cli: impl FnOnce() -> Result<String>,
    ) -> Result<String> {
        if context.host != "github.com" {
            return cli();
        }
        let Some(pool) = &self.reads.pool else {
            return cli();
        };
        let current = || auth::login(&self.executable, cwd, &context.host);
        let account = self.reads.account.as_ref();
        let Some(login) = account.map(|a| a.login.clone()).or_else(current) else {
            return cli();
        };
        self.limits.check(&context.host)?;
        let session = Session {
            pool: pool.clone(),
            login: login.clone(),
            executable: self.executable.clone(),
            limits: self.limits.clone(),
        };
        let fallback = || {
            if current().as_ref() != Some(&login) {
                return Err(changed());
            }
            let value = cli()?;
            if current().as_ref() != Some(&login) {
                return Err(changed());
            }
            Ok(value)
        };
        let Some(runtime) = RUNTIME.as_ref() else {
            return fallback();
        };
        let operation = match request {
            Request::Graph(query, vars) => queries::Operation::Graph(query.to_owned(), vars),
            Request::Rest(path, accept) => queries::Operation::Rest(path.to_owned(), accept),
            Request::Items(items) => {
                let Some(op) = queries::prepare(cwd, context, items) else {
                    return fallback();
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
            Ok(Err(Failure::Refused(error))) => return Err(error),
            Ok(Err(Failure::Limited)) => return Err(api::limited()),
            Ok(Err(Failure::Unavailable)) | Err(_) => return fallback(),
        };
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
