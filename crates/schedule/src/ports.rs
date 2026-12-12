//! Host execution and durable storage boundaries.

use domain::schedule::{Run, Schedule, Target};
use domain::storage::schedule::Error;
use tokio_util::sync::CancellationToken;

/// Completed execution, including identities allocated before an error.
#[derive(Debug, Clone, Default)]
pub struct Outcome {
    /// Agent that ran.
    pub agent_id: Option<String>,
    /// Workspace in which this occurrence executed.
    pub workspace_id: Option<String>,
    /// Final output.
    pub output: Option<String>,
    /// Safe failure message; absence means success.
    pub error: Option<String>,
    /// Permanently missing target completes the schedule.
    pub target_gone: bool,
}

/// Asynchronous host execution, isolated from persistence and transport.
#[async_trait::async_trait]
pub trait Runner: Send + Sync + std::fmt::Debug {
    /// Check active Workspace ownership and target membership before accepting a task change.
    /// `workspace_id` identifies the owner; `target` selects an existing Agent or its creation config.
    /// Returns the validated target, with new-Agent placement set to the current canonical directory.
    ///
    /// # Errors
    /// Returns validation or storage errors when the owner or target is unavailable or incompatible.
    async fn resolve(&self, workspace_id: String, target: Target) -> Result<Target, Error>;
    /// Whether an Agent still awaits the specified quota failure. Called from the schedule
    /// worker, so implementations read the shared snapshot without calling a native provider.
    /// # Errors
    /// Returns a storage error if the current record is unavailable.
    fn awaits_quota_resume(&self, _agent_id: &str, _failure: &str) -> Result<bool, Error> {
        Ok(false)
    }
    /// Execute an occurrence; honor cancellation and release owned resources before returning.
    async fn run(
        &self,
        schedule: Schedule,
        run_id: String,
        progress: Progress,
        cancel: CancellationToken,
    ) -> Outcome;
    /// Observe occurrence `run` of `schedule` once its settlement is durably saved, including
    /// runs settled as interrupted when the worker opens its store. Every occurrence that ended
    /// shortly before the worker opens is reported again then, so a report lost to a shutdown or
    /// crash is delivered; observers dedupe by run id. Called on the schedule worker, so it
    /// must hand off any slow work instead of blocking. The default ignores it.
    fn settled(&self, schedule: &Schedule, run: &Run) {
        let _ = (schedule, run);
    }
}

/// Acknowledged durable occurrence identity updates, sent before starting the native turn.
#[derive(Debug, Clone)]
pub struct Progress {
    pub(crate) sender: tokio::sync::mpsc::Sender<Checkpoint>,
    pub(crate) schedule_id: String,
    pub(crate) run_id: String,
}
#[derive(Debug)]
pub(crate) struct Checkpoint {
    pub(crate) schedule_id: String,
    pub(crate) run_id: String,
    pub(crate) agent_id: Option<String>,
    pub(crate) workspace_id: Option<String>,
    pub(crate) reply: tokio::sync::oneshot::Sender<Result<(), Error>>,
}
impl Progress {
    /// Persist allocated identities before further side effects.
    /// # Errors
    /// Returns storage errors; the runner must clean up its allocated resources on failure.
    pub async fn record(
        &self,
        agent_id: Option<String>,
        workspace_id: Option<String>,
    ) -> Result<(), Error> {
        let (reply, receive) = tokio::sync::oneshot::channel();
        self.sender
            .send(Checkpoint {
                schedule_id: self.schedule_id.clone(),
                run_id: self.run_id.clone(),
                agent_id,
                workspace_id,
                reply,
            })
            .await
            .map_err(|_| Error::Storage)?;
        receive.await.map_err(|_| Error::Storage)?
    }
}
