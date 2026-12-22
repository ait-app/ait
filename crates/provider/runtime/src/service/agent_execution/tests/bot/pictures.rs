//! Whether a Bot message's pictures reach the provider inline.

use std::sync::Mutex;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig, StoredAgentRuntimeInfo};

use super::*;
use provider_core::ports::agent_session::{
    AgentClient, AgentResumePurpose, AgentSession, AgentSessionError, AgentSessionSpec,
};
use provider_core::protocol::prompt::{AgentPrompt, PromptImage};

const TEXT_ONLY: &str = "text-only";
const PICTURE: &str = "aGVsbG8=";

/// A provider whose sessions refuse any input that carries a picture and record the text of
/// each input they start.
#[derive(Debug)]
struct TextOnly(Arc<Mutex<Vec<String>>>);

#[async_trait::async_trait]
impl AgentClient for TextOnly {
    fn provider(&self) -> &'static str {
        TEXT_ONLY
    }
    fn validate_config(&self, _: &StoredAgentConfig) -> Result<(), AgentSessionError> {
        Ok(())
    }
    async fn is_available(&self) -> Result<bool, AgentSessionError> {
        Ok(true)
    }
    async fn create_session(
        &self,
        _: &AgentSessionSpec,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        Ok(Box::new(TextOnlySession(Arc::clone(&self.0))))
    }
    async fn resume_session(
        &self,
        _: &AgentPersistenceHandle,
        spec: &AgentSessionSpec,
        _: AgentResumePurpose,
    ) -> Result<Box<dyn AgentSession>, AgentSessionError> {
        self.create_session(spec).await
    }
}

#[derive(Debug)]
struct TextOnlySession(Arc<Mutex<Vec<String>>>);

#[async_trait::async_trait]
impl AgentSession for TextOnlySession {
    fn provider(&self) -> &'static str {
        TEXT_ONLY
    }
    fn persistence(&self) -> Option<AgentPersistenceHandle> {
        Some(AgentPersistenceHandle {
            provider: TEXT_ONLY.to_owned(),
            session_id: "native".to_owned(),
            native_handle: None,
            metadata: None,
        })
    }
    async fn runtime_info(&mut self) -> Result<StoredAgentRuntimeInfo, AgentSessionError> {
        Ok(StoredAgentRuntimeInfo {
            provider: TEXT_ONLY.to_owned(),
            session_id: Some("native".to_owned()),
            model: None,
            thinking_option_id: None,
            mode_id: None,
            extra: None,
        })
    }
    async fn start_turn(
        &mut self,
        text: &str,
        _: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        self.0.lock().unwrap().push(text.to_owned());
        Ok("turn".to_owned())
    }
    async fn start_input(
        &mut self,
        prompt: &AgentPrompt,
        config: &StoredAgentConfig,
    ) -> Result<String, AgentSessionError> {
        prompt.validate()?;
        if !prompt.images.is_empty() {
            return Err(AgentSessionError::Rejected);
        }
        self.start_turn(&prompt.text, config).await
    }
    async fn close(&mut self) -> Result<(), AgentSessionError> {
        Ok(())
    }
}

fn message(id: &str, text: &str) -> Action {
    Action::Send {
        agent_id: id.to_owned(),
        message_id: uuid::Uuid::new_v4().to_string(),
        text: text.to_owned(),
        images: vec![PromptImage {
            data: PICTURE.to_owned(),
            mime_type: "image/png".to_owned(),
        }],
        output_schema: None,
    }
}

#[tokio::test]
async fn a_session_that_takes_pictures_receives_the_bot_message_with_its_picture() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let (owner, id) = create_permission_bot(&execution, "codex", None).await;

    execution
        .bot(&owner, message(&id, "what is this?"))
        .await
        .unwrap();

    let requests = fixture.requests();
    let input = &requests
        .iter()
        .find(|request| request["method"] == "turn/start")
        .unwrap()["params"]["input"];
    assert_eq!(input.as_array().unwrap().len(), 2);
    assert_eq!(input[0]["text"], "what is this?");
    assert_eq!(input[1]["url"], format!("data:image/png;base64,{PICTURE}"));
    execution.shutdown().await.unwrap();
}

/// The Bot releases its session after every turn, so from its second turn on a picture
/// arrives for a session that has to be resumed before it can say what it takes.
#[tokio::test]
async fn a_released_session_still_receives_the_picture() {
    let fixture = Fixture::new();
    let (execution, _) = worker(&fixture);
    let (owner, id) = create_permission_bot(&execution, "codex", None).await;
    execution
        .bot(
            &owner,
            Action::Release {
                agent_id: id.clone(),
            },
        )
        .await
        .unwrap();

    execution
        .bot(&owner, message(&id, "after release"))
        .await
        .unwrap();

    let requests = fixture.requests();
    let input = &requests
        .iter()
        .find(|request| request["method"] == "turn/start")
        .unwrap()["params"]["input"];
    assert_eq!(input.as_array().unwrap().len(), 2);
    assert_eq!(input[1]["url"], format!("data:image/png;base64,{PICTURE}"));
    execution.shutdown().await.unwrap();
}

#[tokio::test]
async fn a_text_only_session_receives_the_bot_message_without_its_picture() {
    let fixture = Fixture::new();
    let started = Arc::new(Mutex::new(Vec::new()));
    let (execution, _) = worker_with_client(
        &fixture,
        model::creation::Creations::default(),
        Box::new(TextOnly(Arc::clone(&started))),
    );
    let (owner, id) = create_permission_bot(&execution, TEXT_ONLY, None).await;

    execution
        .bot(&owner, message(&id, "what is this?"))
        .await
        .unwrap();

    assert_eq!(started.lock().unwrap().as_slice(), ["what is this?"]);
    execution.shutdown().await.unwrap();
}
