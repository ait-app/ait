use std::collections::{BTreeMap, BTreeSet};

use domain::agent_runtime::StoredAgentConfig;
use serde_json::{Value, json};

use super::{CodexClient, Transport, native_sessions};
use provider_core::ports::agent_session::{AgentSessionError, AgentSessionSpec};
use provider_core::ports::controls::NativeSubagent;

/// Native configuration keys paired with their turn-policy wire names.
pub(super) const WORKSPACE_FIELDS: [(&str, &str); 4] = [
    ("writable_roots", "writableRoots"),
    ("network_access", "networkAccess"),
    ("exclude_slash_tmp", "excludeSlashTmp"),
    ("exclude_tmpdir_env_var", "excludeTmpdirEnvVar"),
];

impl CodexClient {
    pub(super) async fn query(
        &self,
        cwd: &str,
        method: &str,
        params: Value,
    ) -> Result<Value, AgentSessionError> {
        let mut transport = self.launch_transport(cwd, false)?;
        let result = async {
            transport.initialize().await?;
            transport.request(method, params).await
        }
        .await;
        transport.close().await?;
        result
    }

    /// Check the host-visible selections in `spec` before saving an Agent configuration.
    ///
    /// # Errors
    /// Propagates local validation and native discovery errors. Returns `Rejected` for
    /// unsupported workflows, speed tiers or undeclared custom reasoning levels.
    pub(super) async fn validate_remote(
        &self,
        spec: &AgentSessionSpec,
    ) -> Result<(), AgentSessionError> {
        super::validate(spec)?;
        // The host can recognize built-in protocol values without consulting a
        // possibly different account. Other IDs need a model declaration.
        let custom = spec
            .config
            .thinking_option_id
            .as_deref()
            .filter(|id| !built_in_effort(id));
        let check_model = custom.is_some() || super::speed::selected(&spec.config) != "default";
        if !check_model
            && spec.config.mode_id.as_deref() != Some("auto-review")
            && !spec
                .config
                .feature_values
                .as_ref()
                .is_some_and(|values| values.contains_key("plan_mode"))
        {
            return Ok(());
        }
        let mut transport = self.launch_transport(&spec.cwd, false)?;
        let result = async {
            transport.initialize().await?;
            self.inspect_workflows(&mut transport).await?;
            self.validate_workflows(&spec.config)?;
            if check_model {
                let models = self.inspect_models(&mut transport).await?;
                validate_model_options(&spec.config, &models, custom)?;
            }
            Ok(())
        }
        .await;
        transport.close().await?;
        result
    }

    pub(super) async fn native_commands(&self, cwd: &str) -> Result<Vec<Value>, AgentSessionError> {
        let mut transport = self.launch_transport(cwd, false)?;
        let result = async {
            transport.initialize().await?;
            self.inspect_workflows(&mut transport).await?;
            let response = transport.request("skills/list", json!({"cwds":[cwd],"forceReload":true})).await?;
            let mut commands: Vec<_> = skills(&response,cwd)?.into_iter().map(|skill|json!({"name":skill.name,"description":skill.description,"argumentHint":"","kind":"skill"})).collect();
            commands.push(json!({"name":"compact","description":"Summarize the native conversation context","argumentHint":"","kind":"command"}));
            if self.goals() { commands.push(json!({"name":"goal","description":"Set, pause, resume or clear the native goal","argumentHint":"[<objective>|pause|resume|clear]","kind":"command"})); }
            commands.extend(super::prompts::list(&super::prompts::directory(&self.environment)?)?);
            commands.sort_by(|a,b| a["name"].as_str().cmp(&b["name"].as_str()));
            Ok(commands)
        }.await;
        transport.close().await?;
        result
    }

    pub(super) async fn native_subagents(
        &self,
        cwd: &str,
    ) -> Result<Vec<NativeSubagent>, AgentSessionError> {
        let mut transport = self.launch_transport(cwd, false)?;
        let result = async {
            transport.initialize().await?;
            child_pages(&mut transport).await
        }
        .await;
        transport.close().await?;
        result
    }
}

fn built_in_effort(id: &str) -> bool {
    matches!(
        id,
        "none" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "persistent"
    )
}

/// Check the effort and speed in `config` against the current session's `models`.
///
/// # Errors
/// Returns `Rejected` when an option is unsupported by the selected model.
pub(super) fn validate_session_model(
    config: &StoredAgentConfig,
    models: &[Value],
) -> Result<(), AgentSessionError> {
    // Local configuration may resolve an implicit model differently from the default.
    let effort = config
        .thinking_option_id
        .as_deref()
        .filter(|id| config.model.is_some() || !built_in_effort(id));
    if effort.is_none() && super::speed::selected(config) == "default" {
        return Ok(());
    }
    validate_model_options(config, models, effort)
}

/// Return `Rejected` if the model in `config` does not offer the requested speed or `effort`.
/// An absent `effort` skips reasoning validation for this catalog.
fn validate_model_options(
    config: &StoredAgentConfig,
    models: &[Value],
    effort: Option<&str>,
) -> Result<(), AgentSessionError> {
    let model = models.iter().find(|model| {
        config
            .model
            .as_ref()
            .map_or(model["isDefault"] == true, |id| model["id"] == *id)
    });
    // Hidden models may be absent from model/list. Let Codex resolve built-in levels there.
    if let Some(id) = effort
        && !model.map_or_else(
            || built_in_effort(id),
            |model| super::discovery::supports_effort(model, id),
        )
    {
        return Err(AgentSessionError::Rejected);
    }
    if super::speed::selected(config) == "default" {
        return Ok(());
    }
    let options = model
        .and_then(|model| model["speedOptions"].as_array())
        .ok_or(AgentSessionError::Rejected)?;
    super::speed::validate(config, options)
}

async fn child_pages(transport: &mut Transport) -> Result<Vec<NativeSubagent>, AgentSessionError> {
    let mut cursor: Option<String> = None;
    let mut seen = BTreeSet::new();
    let mut children = BTreeMap::new();
    loop {
        let response = transport.request("thread/list",json!({"cursor":cursor,"limit":100,
            "sortKey":"updated_at","sortDirection":"desc","sourceKinds":["subAgentThreadSpawn"],"modelProviders":[]})).await?;
        for thread in response["data"]
            .as_array()
            .ok_or(AgentSessionError::Failed)?
        {
            let Some(parent) = native_sessions::parent(thread)? else {
                continue;
            };
            let facts = native_sessions::descriptor(thread)?;
            let status = match thread.pointer("/status/type").and_then(Value::as_str) {
                Some("active") => "running",
                Some("systemError") => "failed",
                Some("idle" | "notLoaded") => "completed",
                _ => return Err(AgentSessionError::Failed),
            };
            let id = facts.provider_handle_id;
            let child = NativeSubagent {
                persistence: None,
                parent_id: parent,
                cwd: facts.cwd.clone(),
                id: id.clone(),
                descriptor: json!({"id":id,"provider":"codex","title":facts.title.or_else(||thread["agentNickname"].as_str().map(str::to_owned)),
                    "description":facts.first_prompt_preview,"status":status,"createdAt":native_sessions::timestamp(&thread["createdAt"])?,
                    "updatedAt":facts.last_activity_at,"toolCallId":null,"cwd":facts.cwd,"subtitle":thread["agentRole"].as_str(),"outcomeKnown":status != "completed"}),
            };
            if let Some(previous) = children.insert(id, child) {
                let current = children
                    .get(&previous.id)
                    .ok_or(AgentSessionError::Failed)?;
                if previous.parent_id != current.parent_id || previous.cwd != current.cwd {
                    return Err(AgentSessionError::Failed);
                }
            }
            if children.len() > 4096 {
                return Err(AgentSessionError::Failed);
            }
        }
        cursor = match &response["nextCursor"] {
            Value::Null => return Ok(children.into_values().collect()),
            Value::String(cursor) if !cursor.is_empty() => Some(cursor.clone()),
            _ => return Err(AgentSessionError::Failed),
        };
        if seen.len() >= 64 || !seen.insert(cursor.clone()) {
            return Err(AgentSessionError::Failed);
        }
    }
}

pub(super) struct Skill {
    pub(super) name: String,
    pub(super) description: String,
    pub(super) path: String,
}

pub(super) fn skills(response: &Value, cwd: &str) -> Result<Vec<Skill>, AgentSessionError> {
    let cwd = std::fs::canonicalize(cwd).map_err(|_| AgentSessionError::Failed)?;
    let mut result = BTreeMap::new();
    for entry in response["data"]
        .as_array()
        .ok_or(AgentSessionError::Failed)?
    {
        if entry["cwd"]
            .as_str()
            .and_then(|path| std::fs::canonicalize(path).ok())
            .as_ref()
            != Some(&cwd)
        {
            continue;
        }
        if !entry["errors"].as_array().is_some_and(Vec::is_empty) {
            return Err(AgentSessionError::Failed);
        }
        for skill in entry["skills"]
            .as_array()
            .ok_or(AgentSessionError::Failed)?
        {
            if skill["enabled"] != true {
                continue;
            }
            let name = native_sessions::text(skill, "name")?.to_owned();
            let path = native_sessions::text(skill, "path")?.to_owned();
            if !std::path::Path::new(&path).is_absolute() {
                return Err(AgentSessionError::Failed);
            }
            let description = skill["description"]
                .as_str()
                .ok_or(AgentSessionError::Failed)?
                .to_owned();
            result.entry(name.clone()).or_insert(Skill {
                name,
                description,
                path,
            });
        }
    }
    Ok(result.into_values().collect())
}

pub(super) fn fast(config: &StoredAgentConfig) -> bool {
    config
        .feature_values
        .as_ref()
        .and_then(|values| values.get("fast_mode"))
        .is_some_and(|value| value == true)
}

pub(super) fn modes() -> Vec<Value> {
    vec![
        json!({"id":"auto","label":"Default Permissions",
            "description":"Write in the workspace and request approval when needed",
            "icon":"Shield","colorTier":"moderate","isDefault":true}),
        json!({"id":"full-access","label":"Full Access",
            "description":"Run without sandbox restrictions or approval prompts",
            "icon":"ShieldOff","colorTier":"dangerous","isUnattended":true}),
    ]
}

/// Resolve native approval, sandbox mode and turn sandbox policy for `config`.
///
/// A `confined` process already runs under the Workspace's OS write sandbox, which refuses
/// nested Seatbelt profiles or user namespaces; its tool commands therefore run with full
/// access inside that outer boundary instead of failing.
pub(super) fn policy(config: &StoredAgentConfig, confined: bool) -> (Value, &str, Value) {
    let (approval, sandbox) = match config.mode_id.as_deref().unwrap_or("auto") {
        "auto" | "auto-review" => ("on-request", "workspace-write"),
        "full-access" => ("never", "danger-full-access"),
        _ => ("never", "read-only"),
    };
    let options = config.provider_options.as_ref();
    let mut approval = options
        .and_then(|options| options.get("approval_policy"))
        .cloned()
        .unwrap_or_else(|| json!(approval));
    provider_native::configuration::complete_codex_approval(&mut approval);
    let sandbox = if confined {
        "danger-full-access"
    } else {
        options
            .and_then(|options| options.get("sandbox_mode"))
            .and_then(Value::as_str)
            .unwrap_or(sandbox)
    };
    let mut policy = match sandbox {
        "workspace-write" => json!({"type":"workspaceWrite","networkAccess":false}),
        "danger-full-access" => json!({"type":"dangerFullAccess"}),
        _ => json!({"type":"readOnly","networkAccess":false}),
    };
    if sandbox == "workspace-write"
        && let Some(settings) = options.and_then(|options| options.get("sandbox_workspace_write"))
    {
        for (source, target) in WORKSPACE_FIELDS {
            if let Some(value) = settings.get(source) {
                policy[target] = value.clone();
            }
        }
    }
    (approval, sandbox, policy)
}

#[cfg(test)]
mod tests;
