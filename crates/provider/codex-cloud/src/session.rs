//! One durable Cloud UUID per Agent. The local worker exists only while a turn is running.

use std::borrow::Cow;
use std::path::Path;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};
use provider_core::ports::agent_session::{
    AgentSession, AgentSessionError, AgentSessionSpec, AgentTurnEvent,
};
use provider_core::protocol::prompt::AgentPrompt;
use serde_json::{Value, json};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use uuid::Uuid;

use crate::events::{self, Update};
use crate::exec::Run;
use crate::repositories::Project;
use crate::{CodexCloudClient, PROVIDER, config};

const CLOUD_BINDING: &str = "cloudBinding";

#[derive(Debug)]
struct Active {
    turn: String,
    rx: mpsc::Receiver<Update>,
    stop: Option<oneshot::Sender<()>>,
    task: JoinHandle<()>,
}

impl Drop for Active {
    fn drop(&mut self) {
        self.task.abort();
    }
}

#[derive(Debug)]
struct Session {
    client: CodexCloudClient,
    spec: AgentSessionSpec,
    // The runtime needs a handle even if a draft closes before its first input.
    // This local id is never passed to exec resume.
    draft: Uuid,
    thread: Option<Uuid>,
    preparing: bool,
    active: Option<Active>,
    failure: Option<&'static str>,
    closed: bool,
}

fn binding(config: &StoredAgentConfig, preparing: bool) -> Value {
    json!({
        "environmentId":config::environment(config),
        "model":config::model(config),
        "preparing":preparing
    })
}

/// Validate the saved model and environment and return whether setup still needs to finish.
pub(super) fn saved_preparation(
    handle: &AgentPersistenceHandle,
    config: &StoredAgentConfig,
) -> Result<bool, AgentSessionError> {
    // Older Cloud sessions put structured state in the string-only nativeHandle field.
    let state = handle
        .metadata
        .as_ref()
        .and_then(|metadata| metadata.get(CLOUD_BINDING))
        .or(handle.native_handle.as_ref())
        .ok_or(AgentSessionError::Rejected)?;
    if handle.provider != PROVIDER {
        return Err(AgentSessionError::Rejected);
    }
    if handle.session_id.starts_with("draft:") {
        return (*state == json!({"draft":true}))
            .then_some(false)
            .ok_or(AgentSessionError::Rejected);
    }
    let preparing = state["preparing"]
        .as_bool()
        .ok_or(AgentSessionError::Rejected)?;
    (*state == binding(config, preparing))
        .then_some(preparing)
        .ok_or(AgentSessionError::Rejected)
}

pub(super) fn open(
    client: &CodexCloudClient,
    spec: &AgentSessionSpec,
    handle: Option<&AgentPersistenceHandle>,
) -> Result<Box<dyn AgentSession>, AgentSessionError> {
    config::validate(&spec.config)?;
    let cwd = Path::new(&spec.cwd);
    if spec.provider != PROVIDER
        || spec.confinement.is_some()
        || !cwd.is_absolute()
        || !cwd.is_dir()
    {
        return Err(AgentSessionError::Rejected);
    }
    let mut session = Session {
        client: client.clone(),
        spec: spec.clone(),
        draft: Uuid::new_v4(),
        thread: None,
        preparing: false,
        active: None,
        failure: None,
        closed: false,
    };
    if let Some(handle) = handle {
        session.preparing = saved_preparation(handle, &spec.config)?;
        if let Some(id) = handle.session_id.strip_prefix("draft:") {
            session.draft = Uuid::parse_str(id).map_err(|_| AgentSessionError::Rejected)?;
        } else {
            session.thread =
                Some(Uuid::parse_str(&handle.session_id).map_err(|_| AgentSessionError::Rejected)?);
        }
    }
    Ok(Box::new(session))
}

impl Session {
    fn info(&self) -> StoredAgentRuntimeInfo {
        StoredAgentRuntimeInfo {
            provider: PROVIDER.to_owned(),
            session_id: self.thread.map(|id| id.to_string()),
            model: self.spec.config.model.clone(),
            thinking_option_id: self.spec.config.thinking_option_id.clone(),
            mode_id: None,
            extra: None,
        }
    }

    fn receive(&mut self, update: Update) -> AgentTurnEvent {
        match update {
            Update::Thread { id, preparing } => {
                self.thread = Some(id);
                self.preparing = preparing;
                AgentTurnEvent::RuntimeInfo(self.info())
            }
            Update::Message(entry) => AgentTurnEvent::Timeline(entry),
            Update::Usage(usage) => AgentTurnEvent::Usage(usage),
            Update::Completed(answer) => {
                self.active = None;
                AgentTurnEvent::Completed(Some(answer))
            }
            Update::Failed(message) => {
                self.failure = Some(message);
                self.active = None;
                AgentTurnEvent::Failed
            }
            Update::Cancelled => {
                self.active = None;
                AgentTurnEvent::Cancelled
            }
        }
    }
}

#[async_trait::async_trait]
impl AgentSession for Session {
    fn provider(&self) -> &'static str {
        PROVIDER
    }

    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(self.info())
    }

    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        let (session_id, state) = match self.thread {
            Some(id) => (id.to_string(), binding(&self.spec.config, self.preparing)),
            None => (format!("draft:{}", self.draft), json!({"draft":true})),
        };
        Some(AgentPersistenceHandle {
            provider: PROVIDER.to_owned(),
            session_id,
            native_handle: None,
            metadata: Some([(CLOUD_BINDING.to_owned(), state)].into()),
        })
    }

    fn validate_config_update(&self, next: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        config::validate(next)?;
        if (self.active.is_some() || self.thread.is_some())
            && binding(&self.spec.config, false) != binding(next, false)
        {
            return Err(AgentSessionError::Rejected);
        }
        Ok(())
    }

    fn accepts_images(&self) -> bool {
        true
    }

    fn failure_message(&self) -> Option<Cow<'_, str>> {
        let reason = self.failure?;
        if let Some(id) = self.thread
            && matches!(reason, events::APPROVAL | events::LOST)
        {
            return Some(Cow::Owned(format!(
                "{reason} Run `codex resume --cloud {id}`."
            )));
        }
        Some(Cow::Borrowed(reason))
    }

    async fn start_turn(
        &mut self,
        text: &str,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.start_input(&AgentPrompt::text(text), config).await
    }

    async fn start_input(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        if self.closed || self.active.is_some() || prompt.output_schema.is_some() {
            return Err(AgentSessionError::Rejected);
        }
        self.validate_config_update(config)?;
        let (text, blocks) = provider_native::prompt_blocks::split(prompt.blocks()?);
        if !blocks.is_empty()
            && (text.len()
                + prompt
                    .images
                    .iter()
                    .map(|image| image.data.len() + 128)
                    .sum::<usize>()
                > 3840 * 1024)
        {
            return Err(AgentSessionError::Rejected);
        }
        let images = if blocks.is_empty() {
            Vec::new()
        } else {
            let store = self.client.images.clone();
            tokio::task::spawn_blocking(move || {
                blocks
                    .iter()
                    .map(|block| store.source(block).map(Cow::into_owned))
                    .collect::<Result<Vec<_>, _>>()
            })
            .await
            .map_err(|_| AgentSessionError::Failed)??
        };
        let project = Project::resolve(
            &self.client,
            self.spec.workspace_id.as_deref(),
            &self.spec.cwd,
        )?;
        if self.preparing && project.roots.is_empty() {
            return Err(AgentSessionError::Rejected);
        }
        let turn = Uuid::new_v4().to_string();
        let mut item = json!({"type":"user_message","text":text});
        if let Some(id) = &prompt.client_message_id {
            item["clientMessageId"] = json!(id);
        }
        if !images.is_empty() {
            item["imageSources"] = json!(images);
        }
        let (tx, rx) = mpsc::channel(16);
        tx.try_send(events::message(&turn, "user", item))
            .map_err(|_| AgentSessionError::Failed)?;
        let (stop, stopped) = oneshot::channel();
        let run = Run {
            program: self.client.program.clone(),
            workspace: self.spec.workspace_id.clone(),
            project,
            config: config.clone(),
            turn: turn.clone(),
            thread: self.thread,
            preparing: self.preparing,
            // exec rejects an empty stdin even with --image.
            text: if text.is_empty() {
                "Review the attached image(s).".to_owned()
            } else {
                text
            },
            images,
        };
        self.spec.config = config.clone();
        self.failure = None;
        self.active = Some(Active {
            turn: turn.clone(),
            rx,
            stop: Some(stop),
            task: tokio::spawn(run.execute(tx, stopped)),
        });
        Ok(turn)
    }

    fn poll_turn(&mut self) -> Result<Option<AgentTurnEvent>, AgentSessionError> {
        let Some(active) = &mut self.active else {
            return Ok(None);
        };
        let update = match active.rx.try_recv() {
            Ok(update) => update,
            Err(mpsc::error::TryRecvError::Empty) => return Ok(None),
            Err(mpsc::error::TryRecvError::Disconnected) => Update::Failed(events::LOST),
        };
        Ok(Some(self.receive(update)))
    }

    async fn cancel_turn(&mut self, id: &str) -> Result<(), AgentSessionError> {
        let active = self
            .active
            .as_mut()
            .filter(|active| active.turn == id)
            .ok_or(AgentSessionError::Rejected)?;
        if let Some(stop) = active.stop.take() {
            let _ = stop.send(());
        }
        Ok(())
    }

    async fn close(&mut self) -> Result<(), AgentSessionError> {
        self.closed = true;
        if let Some(mut active) = self.active.take() {
            if let Some(stop) = active.stop.take() {
                let _ = stop.send(());
            }
            while let Some(update) = active.rx.recv().await {
                self.receive(update);
            }
            let _ = (&mut active.task).await;
        }
        Ok(())
    }
}
