//! Bot permission profile: grantable MCP tool groups and allowed Agent session configurations.

use std::collections::{BTreeMap, BTreeSet, HashSet};

use serde::{Deserialize, Serialize};
use serde_json::Value;

const MAX_AGENT_CONFIGS: usize = 64;
const MAX_FEATURES: usize = 64;
const MAX_PROVIDERS: usize = 32;
const MAX_MODES: usize = 16;

/// Grantable MCP tool group; `Observe` is always granted.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToolGroup {
    /// Inspection and the Workspace notepad; cannot be disabled.
    Observe,
    /// Retired: granted both agent groups. Still parsed so saved profiles and older clients
    /// keep working; normalization replaces it with `CreateAgents` and `ManageAgents`.
    Agents,
    /// Start new Agents.
    CreateAgents,
    /// Prompt and reconfigure Agents.
    ManageAgents,
    /// Cancel, archive and kill Agents.
    Stop,
    /// Manage schedules and heartbeats.
    Schedules,
    /// Start and stop Workspace scripts.
    Scripts,
    /// Create and drive terminals.
    Terminals,
    /// Retired: still parsed so saved profiles load, but grants nothing and is dropped on save.
    Workspaces,
    /// Create worktree Workspaces in the root Workspace's project.
    CreateWorkspaces,
}

/// How a tool may be reached by Bot-scoped callers.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ToolAccess {
    /// Available when the group is granted.
    Group(ToolGroup),
    /// Visible only to Bot credentials, never to subtrees.
    BotOnly,
    /// Visible only to subtree credentials of Agents working on a Bot ticket, never to a
    /// Bot's hidden Agent or the host.
    Worker,
    /// Never granted to Bot-scoped callers.
    HostOnly,
}

/// Which kind of scoped credential asks for a tool.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Holder {
    /// A Bot's own hidden Agent.
    Bot,
    /// An Agent started inside a Bot's scope, or one of its descendants.
    Subtree,
    /// A subtree Agent whose `ait.bot.ticket` label assigns it to one of the Bot's tickets.
    Worker,
}

use ToolAccess::{BotOnly, Group, HostOnly, Worker};
use ToolGroup::{
    CreateAgents, CreateWorkspaces, ManageAgents, Observe, Schedules, Scripts, Stop, Terminals,
};

/// Every daemon MCP tool name with its access class; unknown names are `HostOnly`.
pub const TOOLS: &[(&str, ToolAccess)] = &[
    ("agent_list", Group(Observe)),
    ("agent_get", Group(Observe)),
    ("agent_activity_read", Group(Observe)),
    ("agent_wait", Group(Observe)),
    ("schedule_list", Group(Observe)),
    ("schedule_get", Group(Observe)),
    ("schedule_log_read", Group(Observe)),
    ("script_list", Group(Observe)),
    ("script_run_get", Group(Observe)),
    ("script_run_wait", Group(Observe)),
    ("terminal_list", Group(Observe)),
    ("profile_list", Group(Observe)),
    ("provider_list", Group(Observe)),
    ("provider_model_list", Group(Observe)),
    ("provider_usage_get", Group(Observe)),
    ("provider_get", Group(Observe)),
    ("permission_list", Group(Observe)),
    ("agent_create", Group(CreateAgents)),
    ("agent_prompt", Group(ManageAgents)),
    ("agent_update", Group(ManageAgents)),
    ("agent_mode_set", Group(ManageAgents)),
    ("agent_cancel", Group(Stop)),
    ("agent_archive", Group(Stop)),
    ("schedule_create", Group(Schedules)),
    ("schedule_update", Group(Schedules)),
    ("schedule_pause", Group(Schedules)),
    ("schedule_resume", Group(Schedules)),
    ("schedule_run", Group(Schedules)),
    ("schedule_delete", Group(Schedules)),
    ("heartbeat_create", Group(Schedules)),
    ("heartbeat_delete", Group(Schedules)),
    ("heartbeat_list", Group(Observe)),
    // The notepad belongs to the Workspace, so every scoped caller that reaches the Workspace
    // may read and write it (ADR-296).
    ("notepad_read", Group(Observe)),
    ("notepad_write", Group(Observe)),
    ("script_start", Group(Scripts)),
    ("script_stop", Group(Scripts)),
    ("terminal_create", Group(Terminals)),
    ("terminal_send", Group(Terminals)),
    ("terminal_capture", Group(Terminals)),
    ("terminal_kill", Group(Terminals)),
    ("bot_memory_read", BotOnly),
    ("bot_memory_update", BotOnly),
    ("bot_overview", BotOnly),
    ("bot_ticket_list", BotOnly),
    ("bot_ticket_update", BotOnly),
    ("bot_read", BotOnly),
    ("ticket_report", Worker),
    ("ticket_read", Worker),
    ("workspace_create", Group(CreateWorkspaces)),
    ("permission_respond", HostOnly),
    ("workspace_archive", HostOnly),
    ("workspace_rename", HostOnly),
    ("workspace_list", HostOnly),
    ("file_list", HostOnly),
    ("file_search", HostOnly),
    ("file_read", HostOnly),
    ("file_edit", HostOnly),
    ("file_write", HostOnly),
    ("file_create", HostOnly),
    ("file_rename", HostOnly),
    ("file_delete", HostOnly),
    ("host_list", HostOnly),
    ("browser_list_hosts", HostOnly),
    ("browser_list_tabs", HostOnly),
    ("browser_new_tab", HostOnly),
    ("browser_close_tab", HostOnly),
    ("browser_snapshot", HostOnly),
    ("browser_screenshot", HostOnly),
    ("browser_navigate", HostOnly),
    ("browser_back", HostOnly),
    ("browser_forward", HostOnly),
    ("browser_reload", HostOnly),
    ("browser_click", HostOnly),
    ("browser_fill", HostOnly),
    ("browser_type", HostOnly),
    ("browser_keypress", HostOnly),
    ("browser_hover", HostOnly),
    ("browser_select", HostOnly),
    ("browser_drag", HostOnly),
    ("browser_upload", HostOnly),
    ("browser_scroll", HostOnly),
    ("browser_resize", HostOnly),
    ("browser_wait", HostOnly),
    ("browser_logs", HostOnly),
    ("browser_evaluate", HostOnly),
];

/// Return the access class for `tool`, failing closed to `HostOnly`.
#[must_use]
pub fn tool_access(tool: &str) -> ToolAccess {
    TOOLS
        .iter()
        .find_map(|(name, access)| (*name == tool).then_some(*access))
        .unwrap_or(HostOnly)
}

/// Tool names that may ever be granted to a Bot's hidden Agent (all except `HostOnly` and
/// `Worker`).
pub fn grantable_tools() -> impl Iterator<Item = &'static str> {
    TOOLS
        .iter()
        .filter(|(_, access)| !matches!(access, HostOnly | Worker))
        .map(|(name, _)| *name)
}

/// Tool names only an Agent working on a Bot ticket may call (ADR-274, ADR-280).
pub fn worker_tools() -> impl Iterator<Item = &'static str> {
    TOOLS
        .iter()
        .filter(|(_, access)| matches!(access, Worker))
        .map(|(name, _)| *name)
}

/// Why a permission profile or mode request was refused.
#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum PermissionError {
    /// The profile violates bounds or identifier rules.
    #[error("invalid permission profile")]
    Invalid,
    /// The provider has no allowed modes.
    #[error("provider is not allowed")]
    Provider,
    /// The mode is not in the provider's allowed list.
    #[error("mode is not allowed")]
    Mode,
}

/// Which Agents the `ManageAgents` group may prompt and reconfigure.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ManageScope {
    /// Only Agents started in the Bot's scope, which carry `BOT_SCOPE_LABEL` with the root.
    Bot,
    /// Every Agent in the Bot's Workspaces, including ones the user started. Profiles saved
    /// before the field existed read as this, so their behavior does not change.
    #[default]
    All,
}

impl ManageScope {
    /// Whether this is the scope that profiles without the field read as; it is not written,
    /// so hosts and clients that predate the field keep reading those profiles.
    #[must_use]
    pub fn is_all(&self) -> bool {
        *self == Self::All
    }
}

/// How much of its Bot's permissions an external Channel's turns may use (ADR-1076).
///
/// The effective grant is the intersection with the Bot's own permissions, so a Channel never
/// gets more than the Bot. The built-in Ait channel is always `Same`.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ChannelAccess {
    /// Everything the Bot is granted. Channels saved before the field existed read as this.
    #[default]
    Same,
    /// Read-only Ait tools: observe-group reads and the Bot's overview and ticket list.
    Observe,
    /// Conversation only: no Ait tools.
    Chat,
}

/// Bot-only tools an `Observe` Channel may still use; both only read.
const OBSERVE_BOT_TOOLS: &[&str] = &["bot_overview", "bot_ticket_list"];

impl ChannelAccess {
    /// Whether this is the access that Channels without the field read as; it is not written,
    /// so hosts and clients that predate the field keep reading those Channels.
    #[must_use]
    pub fn is_same(&self) -> bool {
        *self == Self::Same
    }

    /// Whether a turn from a Channel with this access may use `tool`; the Bot's own grant is
    /// checked separately.
    #[must_use]
    pub fn allows(self, tool: &str) -> bool {
        match self {
            Self::Same => true,
            Self::Observe => match tool_access(tool) {
                Group(Observe) => tool != "notepad_write",
                BotOnly => OBSERVE_BOT_TOOLS.contains(&tool),
                Group(_) | Worker | HostOnly => false,
            },
            Self::Chat => false,
        }
    }
}

/// One complete, owner-approved launch. Context, title and task input belong to the caller.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AgentConfig {
    /// Provider identifier, without a model suffix.
    pub provider: String,
    /// Exact model identifier, including any provider-native slashes.
    pub model: String,
    /// Native permission mode for this model.
    pub mode_id: String,
    /// Explicit reasoning level, or null for a model without a reasoning selector.
    #[serde(deserialize_with = "Deserialize::deserialize")]
    pub thinking_option_id: Option<String>,
    /// Values of the provider's session toggles and selectors, fixed by the owner.
    pub feature_values: BTreeMap<String, Value>,
}

impl AgentConfig {
    fn valid(&self) -> bool {
        let exact = |id: &str| valid_identifier(id) && id.trim() == id;
        exact(&self.provider)
            && !self.provider.contains('/')
            && exact(&self.model)
            && exact(&self.mode_id)
            && self.thinking_option_id.as_deref().is_none_or(exact)
            && self.feature_values.len() <= MAX_FEATURES
            && self.feature_values.iter().all(|(key, value)| {
                exact(key) && (value.is_boolean() || value.as_str().is_some_and(exact))
            })
    }

    fn matches_schedule(&self, config: &Value) -> bool {
        config["provider"] == self.provider
            && config["model"] == self.model
            && config["modeId"] == self.mode_id
            && config["thinkingOptionId"].as_str() == self.thinking_option_id.as_deref()
            && match config.get("featureValues") {
                None => self.feature_values.is_empty(),
                Some(Value::Object(values)) => {
                    values.len() == self.feature_values.len()
                        && self
                            .feature_values
                            .iter()
                            .all(|(key, value)| values.get(key) == Some(value))
                }
                Some(_) => false,
            }
    }
}

/// User-configured Bot permission profile.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BotPermissions {
    /// Granted tool groups.
    pub groups: BTreeSet<ToolGroup>,
    /// The launch list, empty by default. Absent only on legacy profiles.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent_configs: Option<Vec<AgentConfig>>,
    /// Legacy per-provider grants. Must be empty whenever the launch list is present.
    pub modes: BTreeMap<String, Vec<String>>,
    /// Which Agents `ManageAgents` reaches; absent means [`ManageScope::All`].
    #[serde(default, skip_serializing_if = "ManageScope::is_all")]
    pub manage_scope: ManageScope,
}

impl Default for BotPermissions {
    /// New Bots manage only the Agents they started.
    fn default() -> Self {
        Self {
            groups: BTreeSet::from([Observe, CreateAgents, ManageAgents, Stop, Schedules]),
            agent_configs: Some(Vec::new()),
            modes: BTreeMap::new(),
            manage_scope: ManageScope::Bot,
        }
    }
}

/// Same rules as `model::valid_id`, which `domain` cannot depend on.
fn valid_identifier(value: &str) -> bool {
    !value.is_empty() && value.len() <= 128 && !value.chars().any(char::is_control)
}

fn valid_modes(modes: &[String]) -> bool {
    (1..=MAX_MODES).contains(&modes.len())
        && modes.iter().all(|mode| valid_identifier(mode))
        && modes.iter().collect::<BTreeSet<_>>().len() == modes.len()
}

impl BotPermissions {
    /// Insert `Observe`, split the retired `Agents` group into both agent groups, drop the
    /// retired `Workspaces` group, validate bounds and identifiers, and keep only each
    /// provider's first mode.
    ///
    /// # Errors
    ///
    /// Returns `PermissionError::Invalid` when there are more than 32 providers, a provider
    /// has no or more than 16 modes, modes repeat, or an identifier is empty, longer than
    /// 128 bytes or contains control characters. Exact lists must be bounded, distinct,
    /// well formed and free of legacy grants.
    pub fn normalized(mut self) -> Result<Self, PermissionError> {
        self.groups.insert(Observe);
        self.groups.remove(&ToolGroup::Workspaces);
        if self.groups.remove(&ToolGroup::Agents) {
            self.groups.extend([CreateAgents, ManageAgents]);
        }
        if let Some(configs) = &self.agent_configs {
            if !self.modes.is_empty() || configs.len() > MAX_AGENT_CONFIGS {
                return Err(PermissionError::Invalid);
            }
            let mut seen = HashSet::with_capacity(configs.len());
            if !configs
                .iter()
                .all(|config| config.valid() && seen.insert(config))
            {
                return Err(PermissionError::Invalid);
            }
        }
        let valid = self.modes.len() <= MAX_PROVIDERS
            && self
                .modes
                .iter()
                .all(|(provider, modes)| valid_identifier(provider) && valid_modes(modes));
        if valid {
            for modes in self.modes.values_mut() {
                modes.truncate(1);
            }
            Ok(self)
        } else {
            Err(PermissionError::Invalid)
        }
    }

    /// Whether `tool` may be used by a scoped credential of kind `holder`.
    #[must_use]
    pub fn allows(&self, tool: &str, holder: Holder) -> bool {
        match tool_access(tool) {
            HostOnly => false,
            BotOnly => holder == Holder::Bot,
            Worker => holder == Holder::Worker,
            Group(group) => {
                group == Observe
                    || self.groups.contains(&group)
                    || (matches!(group, CreateAgents | ManageAgents)
                        && self.groups.contains(&ToolGroup::Agents))
            }
        }
    }

    /// Return the mode of a stored new-Agent schedule permitted by this profile.
    /// Only legacy grants can supply an omitted mode.
    ///
    /// # Errors
    /// Refuses `config` if its session settings do not match a single grant.
    pub fn schedule_mode(&self, config: &Value) -> Result<String, PermissionError> {
        let Some(configs) = &self.agent_configs else {
            let provider = config["provider"]
                .as_str()
                .ok_or(PermissionError::Invalid)?;
            return self.mode(provider, config["modeId"].as_str());
        };
        if ["providerOptions", "systemPrompt", "mcpServers"]
            .iter()
            .any(|key| config.get(key).is_some())
        {
            return Err(PermissionError::Invalid);
        }
        configs
            .iter()
            .find(|entry| entry.matches_schedule(config))
            .map(|entry| entry.mode_id.clone())
            .ok_or(PermissionError::Mode)
    }

    /// Resolve the mode for `provider`; `None` selects its configured mode.
    ///
    /// # Errors
    ///
    /// Returns `PermissionError::Provider` when the provider has no configured mode and
    /// `PermissionError::Mode` when `requested` differs from it.
    pub fn mode(&self, provider: &str, requested: Option<&str>) -> Result<String, PermissionError> {
        let configured = self
            .modes
            .get(provider)
            .and_then(|modes| modes.first())
            .ok_or(PermissionError::Provider)?;
        match requested {
            Some(mode) if mode != configured => Err(PermissionError::Mode),
            _ => Ok(configured.clone()),
        }
    }

    /// Bots saved before permissions keep the legacy wire format until the owner opts in.
    /// They have the default groups and manage every Agent as before.
    #[must_use]
    pub fn legacy() -> Self {
        Self {
            agent_configs: None,
            manage_scope: ManageScope::All,
            ..Self::default()
        }
    }

    /// Observe-only profile used when a subtree has no current Bot.
    #[must_use]
    pub fn observe_only() -> Self {
        Self {
            groups: BTreeSet::from([Observe]),
            agent_configs: Some(Vec::new()),
            modes: BTreeMap::new(),
            manage_scope: ManageScope::Bot,
        }
    }
}

#[cfg(test)]
mod tests;
