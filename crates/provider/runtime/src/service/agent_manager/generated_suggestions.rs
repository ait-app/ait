//! The next prompt Ait predicts itself, for an Agent whose adapter predicts none.
//!
//! When a turn whose prediction the Host keeps ([`super::suggestions::after_turn`]) completes
//! and the adapter does not report one itself, the shared metadata generator writes one from
//! the user's last message and the agent's final reply. The generation runs beside the
//! session, never on its lane; the Agent's next turn and the end of its session cancel it.

use std::borrow::Cow;
use std::sync::Arc;

use domain::agent_runtime::PersistedAgentRuntimeRecord;
use domain::agent_runtime::registry::AgentRuntimeRegistry;
use domain::summary::{SummaryError, SummaryKind, SummaryRequest};
use model::storage::daemon_config::DaemonConfigStore;
use model::summary::SummaryGenerator;
use serde_json::Value;
use tokio::sync::Semaphore;
use tokio::task::JoinHandle;

use super::{AgentManager, LiveAgent, suggestions};
use crate::storage::side::redact_text;
use crate::storage::timeline::Timeline;

/// Longest start of the user's last message that the model reads, in characters.
const USER_CHARS: usize = 2_000;
/// Longest end of the agent's final reply that the model reads, in characters; a reply offers
/// its next step at the end.
const REPLY_CHARS: usize = 4_000;
/// Predictions generated at once on this Host. A turn that ends while they all run gets none,
/// so predictions never queue up in front of titles and commit messages.
const CONCURRENT: usize = 2;

/// The metadata generator every lane of the Host shares, and how many predictions it runs.
#[derive(Debug, Clone)]
pub(super) struct Generator {
    /// Installed by the daemon; without it nothing is predicted.
    summaries: Option<Arc<dyn SummaryGenerator>>,
    /// Permits of the predictions running now.
    running: Arc<Semaphore>,
}

impl Default for Generator {
    fn default() -> Self {
        Self {
            summaries: None,
            running: Arc::new(Semaphore::new(CONCURRENT)),
        }
    }
}

/// A prediction running for the turn of a live Agent that ended last. Dropping it, when the
/// next turn starts or the session goes away, cancels the generation.
#[derive(Debug)]
pub(super) struct Pending(JoinHandle<Result<Value, SummaryError>>);

impl Pending {
    /// Whether the generation has finished, so collecting it does not wait.
    pub(super) fn is_finished(&self) -> bool {
        self.0.is_finished()
    }
}

impl Drop for Pending {
    fn drop(&mut self) {
        self.0.abort();
    }
}

impl Generator {
    /// Predict with `summaries`, the generator of titles and commit messages.
    pub(super) fn install(&mut self, summaries: Arc<dyn SummaryGenerator>) {
        self.summaries = Some(summaries);
    }

    /// Start predicting the prompt that follows the turn `record`'s Agent just completed with
    /// the final `reply`, reading the user's last message from `timeline`.
    ///
    /// Returns `None`, and predicts nothing, without an installed generator or a reply, and
    /// while [`CONCURRENT`] predictions run.
    pub(super) fn start(
        &self,
        timeline: Option<&Timeline>,
        record: &PersistedAgentRuntimeRecord,
        reply: Option<&str>,
    ) -> Option<Pending> {
        let summaries = self.summaries.clone()?;
        let reply = reply.filter(|reply| !reply.trim().is_empty())?;
        let running = self.running.clone().try_acquire_owned().ok()?;
        let user = timeline.and_then(|timeline| timeline.last_user_text(&record.id).ok().flatten());
        let request = SummaryRequest {
            kind: SummaryKind::PromptSuggestion,
            cwd: record.cwd.clone(),
            context: context(user.as_deref(), reply),
            selection: Some(super::summary_selection(record)),
        };
        Some(Pending(tokio::spawn(async move {
            let _running = running;
            summaries.generate(request).await
        })))
    }
}

impl AgentManager {
    /// Start Ait's prediction after the turn of Agent `id` that just ended, whose committed
    /// record is `completed` when the turn completed, if the Host keeps its prediction and the
    /// adapter makes none itself.
    pub(super) fn start_suggestion(
        &mut self,
        id: &str,
        completed: Option<&PersistedAgentRuntimeRecord>,
    ) {
        let Some(agent) = self.live.get_mut(id) else {
            return;
        };
        let Some(record) =
            completed.filter(|_| agent.predictions == suggestions::Predictions::Kept)
        else {
            return;
        };
        if self
            .clients
            .get(&record.provider)
            .is_some_and(|client| client.predicts_prompts())
        {
            return;
        }
        agent.suggestion = self.generated_suggestions.start(
            self.timeline.as_ref(),
            record,
            agent.last_message.as_deref(),
        );
    }

    /// Keep each prediction that finished generating for a live Agent.
    pub(super) async fn collect_suggestions(&mut self) {
        let config = self.daemon_config.as_deref();
        for (id, agent) in &mut self.live {
            collect(self.registry.as_ref(), config, id, agent).await;
        }
    }
}

/// Keep the prediction generated for `agent`, Agent `id`, once it has finished, unless a turn
/// runs or the Host stopped showing suggestions meanwhile.
///
/// A failed or silent generation leaves the Agent without a suggestion, and so does a record
/// that cannot be written; none of them concerns the session, so they are only logged.
async fn collect(
    registry: &dyn AgentRuntimeRegistry,
    config: Option<&dyn DaemonConfigStore>,
    id: &str,
    agent: &mut LiveAgent,
) {
    let Some(mut pending) = agent.suggestion.take_if(|pending| pending.is_finished()) else {
        return;
    };
    let generated = match (&mut pending.0).await {
        Ok(Ok(value)) => value,
        Ok(Err(error)) => {
            tracing::debug!(agent_id = %id, error = %error, "Prompt suggestion was not generated");
            return;
        }
        Err(_) => return,
    };
    let Some(text) = generated["suggestion"].as_str().and_then(suggestions::text) else {
        return;
    };
    if agent.turn.is_some() || !suggestions::shown(config) {
        return;
    }
    let kept = registry.update_status(id, &|record| {
        let mut next = record.clone();
        suggestions::keep(&mut next, text);
        next
    });
    if kept.is_err() {
        tracing::warn!(agent_id = %id, "Generated prompt suggestion could not be kept");
    }
}

/// What the model reads: the start of the user's last message, with the text of an input
/// envelope instead of the envelope, and the end of the agent's final `reply`, both without
/// credentials.
fn context(user: Option<&str>, reply: &str) -> String {
    let skipped = reply.chars().count().saturating_sub(REPLY_CHARS);
    let reply = reply
        .char_indices()
        .nth(skipped)
        .map_or(reply, |(start, _)| &reply[start..]);
    let reply = redact_text(reply);
    let Some(user) = user else {
        return format!("Agent's final reply:\n{reply}");
    };
    let user =
        domain::input_envelope::parse(user).map_or(Cow::Borrowed(user), |envelope| envelope.text);
    let user = redact_text(&user.chars().take(USER_CHARS).collect::<String>());
    format!("User's last message:\n{user}\n\nAgent's final reply:\n{reply}")
}

#[cfg(test)]
mod tests;
