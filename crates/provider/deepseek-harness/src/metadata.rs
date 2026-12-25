//! Native one-shot profile, retaining model adapters and credentials but no tools or journal.
use std::collections::BTreeSet;

use serde_json::{Value, json};
use tokio::process::Command;

use super::DeepSeekHarnessClient;
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_native::metadata_process;

impl DeepSeekHarnessClient {
    pub(super) async fn metadata(
        &self,
        spec: &AgentSessionSpec,
        prompt: &str,
        schema: &Value,
    ) -> Result<String, AgentSessionError> {
        let model = spec
            .config
            .model
            .as_deref()
            .and_then(provider_native::model_route::split)
            .ok_or(AgentSessionError::Rejected)?;
        let client = self.pinned().await?;
        let mut probe = client.metadata_command(&spec.cwd).await?;
        probe.args(["--profile", "headless", "--dump-config"]);
        // A wedged native command must not hold the summary call forever.
        let configuration =
            tokio::time::timeout(self.deadline, metadata_process::output(&mut probe))
                .await
                .map_err(|_| AgentSessionError::Failed)??;
        let mut patch = isolated_patch(&configuration, &model, prompt, schema)?;
        if let Some(effort) = &spec.config.thinking_option_id {
            if model[0] != "deepseek-official" {
                return Err(AgentSessionError::Rejected);
            }
            patch
                .as_array_mut()
                .expect("isolated patch is an array")
                .push(json!({"id":"llm-deepseek","config":{"reasoningEffort":effort}}));
        }
        let directory = tempfile::tempdir().map_err(|_| AgentSessionError::Failed)?;
        let patch_path = directory.path().join("metadata.json");
        tokio::fs::write(&patch_path, patch.to_string())
            .await
            .map_err(|_| AgentSessionError::Failed)?;
        let mut command = client.metadata_command(&spec.cwd).await?;
        command
            .args(["--profile", "headless", "--patch"])
            .arg(&patch_path);
        let output = tokio::time::timeout(self.deadline, metadata_process::output(&mut command))
            .await
            .map_err(|_| AgentSessionError::Failed)??;
        Ok(output)
    }

    async fn metadata_command(&self, cwd: &str) -> Result<Command, AgentSessionError> {
        let mut command = self.command().await?;
        command.current_dir(cwd);
        Ok(command)
    }
}

fn isolated_patch(
    configuration: &str,
    model: &[String],
    prompt: &str,
    schema: &Value,
) -> Result<Value, AgentSessionError> {
    let mut ids = BTreeSet::new();
    let mut patch = Vec::new();
    // DSH before 0.3 composes `agents: []`; later releases refuse the key, even when empty.
    let mut declares_agents = false;
    let mut root = "";
    for line in configuration.lines() {
        let Some(id) = line.strip_prefix("- id: ") else {
            declares_agents |= root == "agent-loop" && line.trim_start().starts_with("agents:");
            continue;
        };
        let id = id.trim().trim_matches(['\'', '"']);
        if id.is_empty()
            || !id
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            || !ids.insert(id)
        {
            return Err(AgentSessionError::Failed);
        }
        root = id;
        // Disable every composed root first, including user tool/persistence plugins.
        patch.push(json!({"id":id,"disabled":true}));
    }
    let core = [
        "timer",
        "llm",
        "deepseek-llm-api-extensions",
        "session",
        "session-log-deepseek",
        "session-title",
        "agent",
        "agent-default-model",
        "llm-retry",
        "credentials",
        "llm-pi-ai",
        "llm-deepseek",
        "session-projection",
        "tools",
        "system-prompt",
        "agent-loop",
        "headless-runner",
    ];
    if !core.iter().all(|id| ids.contains(id)) {
        return Err(AgentSessionError::Unavailable);
    }
    // Roots that only some releases compose: native tool schemas, in-memory session data and
    // DeepSeek credentials. The API key and the signed-in account are separate model routes.
    let optional = [
        "tool-executor-native",
        "tool-registry-native",
        "session-data-persisted",
        "authorization",
        "deepseek-auth",
        "deepseek-account",
        "llm-deepseek-account",
    ];
    patch.extend(
        core.iter()
            .chain(optional.iter().filter(|id| ids.contains(*id)))
            .map(|id| json!({"id":id,"disabled":false})),
    );
    patch.extend([
        json!({"id":"headless-runner","inject":[],"config":{"task":format!("{prompt}\nReturn only JSON matching this schema: {schema}")}}),
        json!({"id":"agent-default-model","config":{"provider":model[0],"model":model[1]}}),
        json!({"id":"system-prompt","config":{"includeHarnessIdentity":false,"includeRuntimeContext":false,
            "personaPrefix":"Generate only the requested metadata from the supplied text.","personaSuffix":""}}),
    ]);
    // A separate native tool root replaced the `mode` setting, which `tools` then refuses.
    if !ids.contains("tool-executor-native") && !ids.contains("tool-registry-native") {
        patch.push(json!({"id":"tools","config":{"mode":"native"}}));
    }
    if declares_agents {
        patch.push(json!({"id":"agent-loop","config":{"agents":[]}}));
    }
    Ok(Value::Array(patch))
}

#[cfg(test)]
mod tests;
