//! Stub ports for the offline services: nothing here reaches a native program or the network.

use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

use domain::bot::AgentOwner;
use domain::schedule::{Schedule, Target};
use domain::workspace::worktrees::{
    CreatedWorktreeWorkspace, DirectoryGit, WorktreeCreation, WorktreeCreationError,
};
use model::workspace::worktrees::WorktreeProvisioning;
use provider::service::bot_execution::Action;
use schedule::ports::{Outcome, Progress, Runner};
use secrecy::SecretString;
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

/// Bot turns stay idle, credentials and worktrees are unavailable, and schedules never run.
#[derive(Debug)]
pub struct Idle;

#[async_trait::async_trait]
impl bot::ports::Executor for Idle {
    async fn execute(&self, _: AgentOwner, _: Action) -> Result<Value, model::ErrorCode> {
        Ok(json!({"status":"idle","lastMessage":null}))
    }
}

impl bot::ports::Credentials for Idle {
    fn resolve(&self, _: &str) -> Result<SecretString, model::ErrorCode> {
        Err(model::ErrorCode::BotIo)
    }
}

impl WorktreeProvisioning for Idle {
    fn prepare_directory(&self, _: &str, _: &DirectoryGit) -> Result<(), WorktreeCreationError> {
        Err(worktree_unavailable())
    }

    fn archive(&self, _: &str, _: &str) -> Result<(), WorktreeCreationError> {
        Err(worktree_unavailable())
    }

    fn create(
        &self,
        _: &WorktreeCreation,
        _: &str,
    ) -> Result<CreatedWorktreeWorkspace, WorktreeCreationError> {
        Err(worktree_unavailable())
    }
}

fn worktree_unavailable() -> WorktreeCreationError {
    WorktreeCreationError {
        code: "test_unavailable",
        message: "Worktrees are unavailable in this fixture".to_owned(),
    }
}

#[async_trait::async_trait]
impl Runner for Idle {
    async fn resolve(
        &self,
        _: String,
        target: Target,
    ) -> Result<Target, domain::storage::schedule::Error> {
        Ok(target)
    }

    async fn run(&self, _: Schedule, _: String, _: Progress, _: CancellationToken) -> Outcome {
        Outcome {
            agent_id: None,
            workspace_id: None,
            output: None,
            error: Some("idle".to_owned()),
            target_gone: false,
        }
    }
}

/// A summary generator that is always unavailable.
#[derive(Debug)]
pub struct Silent;

#[async_trait::async_trait]
impl model::summary::SummaryGenerator for Silent {
    async fn generate(
        &self,
        _: domain::summary::SummaryRequest,
    ) -> Result<Value, domain::summary::SummaryError> {
        Err(domain::summary::SummaryError::Unavailable)
    }

    fn shutdown(&self) {}
}

/// Terminal processes with no operating-system PTY that exit when killed or once `exited` is
/// set.
#[derive(Debug, Default)]
pub struct Pty {
    /// Marks every process this runtime spawned as naturally exited.
    pub exited: Arc<AtomicBool>,
}

impl terminal::ports::Runtime for Pty {
    fn directory(&self, path: &str) -> Result<String, terminal::Error> {
        std::fs::canonicalize(path)
            .map(|path| path.to_string_lossy().into_owned())
            .map_err(|_| terminal::Error::Invalid)
    }

    fn spawn(
        &self,
        _: &terminal::ports::Launch,
    ) -> Result<Box<dyn terminal::ports::Process>, terminal::Error> {
        Ok(Box::new(Shell {
            killed: false,
            exited: self.exited.clone(),
        }))
    }
}

#[derive(Debug)]
struct Shell {
    killed: bool,
    exited: Arc<AtomicBool>,
}

impl terminal::ports::Process for Shell {
    fn title(&self) -> Option<String> {
        None
    }

    fn exited(&mut self) -> Result<bool, terminal::Error> {
        Ok(self.killed || self.exited.load(Ordering::SeqCst))
    }

    fn send(&mut self, _: &terminal::protocol::Input) -> Result<(), terminal::Error> {
        Ok(())
    }

    fn observe(
        &mut self,
        _: Option<u64>,
        _: Option<&terminal::protocol::Restore>,
    ) -> Result<terminal::ports::Observation, terminal::Error> {
        Err(terminal::Error::NotFound)
    }

    fn capture(&self) -> Result<Vec<String>, terminal::Error> {
        Ok(vec!["prompt".to_owned()])
    }

    fn kill(&mut self) -> Result<(), terminal::Error> {
        self.killed = true;
        Ok(())
    }
}
