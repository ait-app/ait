//! Tool-disabled native side questions belonging only to a fresh auxiliary root.

use provider_core::ports::agent_session::AgentSessionError;
use serde_json::{Value, json};

use super::Client;

/// Exact native enum resolved from the current harness catalog, never guessed from a slug.
#[derive(Clone, Debug)]
pub(crate) struct Model(String);

impl Model {
    fn select(
        catalog: &Value,
        model: &str,
        effort: Option<&str>,
    ) -> Result<Self, AgentSessionError> {
        let models = catalog["response"]["models"]
            .as_object()
            .ok_or(AgentSessionError::Unavailable)?;
        let variant = effort.map_or_else(|| model.to_owned(), |effort| format!("{model}-{effort}"));
        let config = models.get(&variant).ok_or(AgentSessionError::Unavailable)?;
        let native = config["model"]
            .as_str()
            .filter(|model| model.starts_with("MODEL_") && *model != "MODEL_UNSPECIFIED")
            .ok_or(AgentSessionError::Unavailable)?;
        Ok(Self(native.to_owned()))
    }
}

/// Verified native side identity; cannot target the main conversation or arbitrary UUIDs.
#[derive(Clone, Debug)]
pub(crate) struct Side {
    client: Client,
    model: Model,
}

/// Bounded native stream retained without exposing its local endpoint.
pub(crate) struct Subscription(super::stream::Events);

impl Subscription {
    /// Read one state update; no polling, input replay or model execution is initiated.
    pub(crate) async fn next(&mut self) -> Result<Value, AgentSessionError> {
        loop {
            match self.0.next().await? {
                super::stream::Frame::Value(value) => return Ok(value),
                super::stream::Frame::Skipped { size } => {
                    tracing::warn!(
                        size,
                        "Skipped oversized Antigravity side-question stream frame"
                    );
                }
            }
        }
    }
}

impl Client {
    /// Resolve the ACP-confirmed model and effort using this process's current native catalog.
    pub(crate) async fn side_model(
        &self,
        model: &str,
        effort: Option<&str>,
    ) -> Result<Model, AgentSessionError> {
        Model::select(
            &self.request("GetAvailableModels", json!({})).await?,
            model,
            effort,
        )
    }

    /// Fork only our new, empty auxiliary root; this does not touch the main agent's context.
    pub(crate) async fn start_side(
        &self,
        cwd: &str,
        model: Model,
    ) -> Result<Side, AgentSessionError> {
        let uri =
            reqwest::Url::from_directory_path(cwd).map_err(|()| AgentSessionError::Rejected)?;
        let result = self
            .request(
                "StartCascade",
                json!({
                    "source":"CORTEX_TRAJECTORY_SOURCE_CLI",
                    "trajectoryType":"CORTEX_TRAJECTORY_TYPE_SIDE_QUESTION",
                    "baseTrajectoryIdentifier":{"cascadeId":self.root},
                    "workspaceUris":[uri.as_str()],
                    "interactionMode":"INTERACTION_MODE_NON_INTERACTIVE"
                }),
            )
            .await?;
        let id = result["cascadeId"]
            .as_str()
            .ok_or(AgentSessionError::Failed)?;
        super::valid_id(id)?;
        let snapshot = self
            .request("GetCascadeTrajectory", json!({"cascadeId":id}))
            .await?;
        verify_side(&snapshot, id, &self.root)?;
        let mut client = self.clone();
        id.clone_into(&mut client.root);
        Ok(Side { client, model })
    }
}

fn verify_side(snapshot: &Value, id: &str, root: &str) -> Result<(), AgentSessionError> {
    let trajectory = &snapshot["trajectory"];
    if id == root
        || trajectory["cascadeId"] != id
        || trajectory["trajectoryType"] != "CORTEX_TRAJECTORY_TYPE_SIDE_QUESTION"
        || !trajectory["parentReferences"]
            .as_array()
            .is_some_and(|parents| {
                parents.len() == 1
                    && parents[0]["conversationId"] == root
                    && parents[0]["referenceType"] == "CORTEX_TRAJECTORY_REFERENCE_TYPE_FORK"
            })
    {
        return Err(AgentSessionError::Rejected);
    }
    Ok(())
}

impl Side {
    /// Native identifier used only for pre-send ownership bookkeeping.
    pub(crate) fn id(&self) -> &str {
        &self.client.root
    }

    /// Subscribe before sending the question, retaining fast responses without a race.
    pub(crate) async fn subscribe(&self) -> Result<Subscription, AgentSessionError> {
        self.client.subscribe(self.id()).await.map(Subscription)
    }

    /// Submit once with native tools disabled. A failed response is never retried.
    pub(crate) async fn ask(&self, request: &str, prompt: &str) -> Result<(), AgentSessionError> {
        self.client
            .request(
                "SendUserCascadeMessage",
                json!({
                    "cascadeId":self.id(),"items":[{"text":prompt}],
                    "clientMessageId":request,
                    "cascadeConfig":{"plannerConfig":{
                        "requestedModel":{"model":self.model.0},"planModel":self.model.0,
                        "toolConfig":{"forceDisableToolCalling":true}}}
                }),
            )
            .await?;
        Ok(())
    }

    /// Stop only the auxiliary side; the owned process is reaped before Ait reports cancellation.
    pub(crate) async fn cancel(&self) -> Result<(), AgentSessionError> {
        self.client
            .request(
                "CancelCascadeInvocation",
                json!({
                    "cascadeId":self.id(),"notifyParent":false,"killBackgroundTasks":true
                }),
            )
            .await?;
        Ok(())
    }
}

#[cfg(test)]
pub(crate) mod tests;
