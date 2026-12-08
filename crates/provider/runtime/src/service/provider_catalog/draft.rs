use std::collections::BTreeMap;
use std::sync::Arc;

use chrono::Utc;
use model::ErrorCode;
use serde_json::{Value, json};

use crate::protocol::provider::FeaturesRequest;
use provider_core::ports::agent_session::{AgentClient, AgentSessionError, AgentSessionSpec};

pub(super) async fn features(
    clients: &BTreeMap<String, Arc<dyn AgentClient>>,
    request: FeaturesRequest,
) -> Result<Value, ErrorCode> {
    let mut config = request.draft_config;
    let mut response = json!({"provider":config.provider,"fetchedAt":Utc::now().to_rfc3339()});
    let directory = super::scope::directory(&config.cwd);
    let error = if let Ok(cwd) = directory {
        if let Some(client) = clients.get(&config.provider) {
            config.stored.model = config.stored.model.and_then(|model| {
                let model = model.trim();
                (!model.is_empty() && model != "default").then(|| model.to_owned())
            });
            match client
                .draft_features(&AgentSessionSpec {
                    provider: config.provider,
                    cwd,
                    config: config.stored,
                    confinement: None,
                    prompt_suggestions: false,
                    workspace_id: None,
                })
                .await
            {
                Ok(features) => {
                    if let Some(available) = client.computer_use_available() {
                        response["computerUseAvailable"] = json!(available);
                    }
                    response["features"] = json!(features);
                    None
                }
                Err(AgentSessionError::Unavailable) => Some("Provider executable is unavailable"),
                Err(_) => Some("Provider feature discovery failed"),
            }
        } else {
            Some("Provider is not installed")
        }
    } else {
        Some("Working directory is unavailable")
    };
    response["error"] = json!(error);
    crate::rpc::timeline::bounded(response)
}
