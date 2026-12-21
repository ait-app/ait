//! A new auxiliary ACP root, never a writer attached to the main conversation.

use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_native::{acp_config, acp_transport::Transport};
use serde_json::json;

use crate::{AntigravityClient, PROVIDER, discovery, harness};

/// The native process and its loopback local server have the same lifetime.
#[derive(Debug)]
pub(crate) struct Connection {
    pub(crate) transport: Transport,
    pub(crate) harness: harness::Client,
    pub(crate) model: harness::side::Model,
}

/// Confirm the exact frozen model without submitting a prompt or carrying main MCP grants.
pub(crate) async fn open(
    client: &AntigravityClient,
    spec: &AgentSessionSpec,
) -> Result<Connection, AgentSessionError> {
    let selection = discovery::catalog(client, &spec.cwd)
        .await?
        .select(&spec.config)?;
    if selection.model.is_none() {
        return Err(AgentSessionError::Unavailable);
    }
    let mut auxiliary = spec.clone();
    auxiliary.config.mode_id = Some("default".into());
    let (command, prepared) = super::command(client, &auxiliary)?;
    let prepared = prepared.ok_or(AgentSessionError::Unavailable)?;
    let mut transport = Transport::spawn(command, &spec.cwd, client.deadline, PROVIDER)?;
    let result = initialize(&mut transport, spec, &selection).await;
    let (root, model, effort) = match result {
        Ok(result) => result,
        Err(error) => {
            let _ = transport.close().await;
            return Err(error);
        }
    };
    let bound = async {
        let harness = prepared.bind(&root).await?;
        let model = harness.side_model(&model, effort.as_deref()).await?;
        Ok((harness, model))
    }
    .await;
    let (harness, model) = match bound {
        Ok(bound) => bound,
        Err(error) => {
            let _ = transport.close().await;
            return Err(match error {
                AgentSessionError::Rejected => AgentSessionError::Unavailable,
                other => other,
            });
        }
    };
    Ok(Connection {
        transport,
        harness,
        model,
    })
}

async fn initialize(
    transport: &mut Transport,
    spec: &AgentSessionSpec,
    selection: &discovery::Selection,
) -> Result<(String, String, Option<String>), AgentSessionError> {
    let initialized = transport
        .request(
            "initialize",
            json!({"protocolVersion":1,
            "clientInfo":{"name":"ait-btw","version":env!("CARGO_PKG_VERSION")},
            "clientCapabilities":{}}),
        )
        .await?;
    if initialized["protocolVersion"] != 1 {
        return Err(AgentSessionError::Unavailable);
    }
    let result = transport
        .request("session/new", json!({"cwd":spec.cwd,"mcpServers":[]}))
        .await?;
    let root = acp_config::text(&result, "sessionId")?.to_owned();
    let mut options = acp_config::state(&result)?;
    super::config::apply(transport, &root, &mut options, selection, Some("default"))
        .await
        .map_err(super::OpenError::session)?;
    let selected = |category| {
        acp_config::option(&options, category)
            .and_then(|option| option["currentValue"].as_str())
            .map(str::to_owned)
    };
    let model = selected("model").ok_or(AgentSessionError::Unavailable)?;
    Ok((root, model, selected("thought_level")))
}
