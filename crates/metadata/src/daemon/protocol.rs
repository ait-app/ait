//! Wire request and response schemas.
//!
//! Paseo-shaped daemon configuration, status, diagnostics, update, and lifecycle messages.

use std::collections::BTreeMap;

use domain::storage::daemon_config::GitWorktreeSubcommand;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

/// Known mutable daemon configuration constraints were violated.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct InvalidDaemonConfig;

/// Request without method-specific parameters.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct EmptyRequest {}

/// One provider's availability in daemon status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderAvailability {
    /// Provider identifier.
    pub(crate) provider: String,
    /// Whether the provider can be started.
    pub(crate) available: bool,
    /// Safe diagnostic when unavailable.
    pub(crate) error: Option<String>,
}

/// Runtime relay configuration exposed by Paseo daemon status.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelayRuntimeConfig {
    /// Whether relay connections are enabled.
    enabled: bool,
    /// Internal relay endpoint.
    endpoint: String,
    /// Endpoint clients should use.
    public_endpoint: String,
    /// Whether the internal endpoint uses TLS.
    use_tls: bool,
    /// Whether the public endpoint uses TLS.
    public_use_tls: bool,
}

/// Current daemon process identity and availability.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DaemonStatus {
    /// Stable server identity.
    pub(crate) server_id: String,
    /// Running package version, when known.
    pub(crate) version: Option<String>,
    /// Operating-system process ID.
    pub(crate) pid: u32,
    /// Current executable path.
    pub(crate) node_path: String,
    /// RFC 3339 process start time.
    pub(crate) started_at: Option<String>,
    /// Bound listen address.
    pub(crate) listen: Option<String>,
    /// Relay runtime settings, absent when relay support is not installed.
    pub(crate) relay: Option<RelayRuntimeConfig>,
    /// Provider availability snapshot.
    pub(crate) providers: Vec<ProviderAvailability>,
}

/// Classification returned after rereading daemon configuration.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[expect(
    clippy::struct_field_names,
    reason = "field names are the Paseo wire schema"
)]
pub(crate) struct ConfigReloadResult {
    /// Configuration paths applied to live owners.
    pub(crate) applied_paths: Vec<String>,
    /// Changed paths that require a process restart.
    pub(crate) restart_required_paths: Vec<String>,
    /// Changed paths owned by launch-time overrides.
    pub(crate) override_controlled_paths: Vec<String>,
}

/// Human-readable daemon diagnostic report.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct DiagnosticsResult {
    /// Sanitized report without credentials or configuration values.
    pub(crate) diagnostic: String,
}

/// Result of attempting an installation-specific self-update.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DaemonUpdateResult {
    /// Whether an update was installed.
    pub(crate) success: bool,
    /// Safe failure description.
    pub(crate) error: Option<String>,
    /// Version before the attempt.
    pub(crate) previous_version: Option<String>,
    /// Installed version, when successful and discoverable.
    pub(crate) new_version: Option<String>,
}

/// Relay fields mutable through the daemon configuration RPC.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct MutableRelayConfig {
    /// Whether relay connections should be enabled.
    enabled: bool,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// MCP fields mutable through the daemon configuration RPC.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableMcpConfig {
    /// Whether the server's MCP endpoint is enabled.
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    /// Whether configured MCP tools are injected into agents.
    inject_into_agents: bool,
    /// Whether Agents on sibling Hosts of the account may call this Host; absent reads as off.
    #[serde(skip_serializing_if = "Option::is_none")]
    accept_peers: Option<bool>,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Browser-tools fields mutable through the daemon configuration RPC.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct MutableBrowserToolsConfig {
    /// Whether browser tools are enabled.
    enabled: bool,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Configured CORS origins.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableCorsConfig {
    /// Exact origins allowed by the daemon.
    allowed_origins: Vec<String>,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Git command concurrency limits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableGitConfig {
    /// Maximum process starts per second.
    max_processes_per_second: u32,
    /// Maximum simultaneous Git processes.
    max_process_concurrency: u32,
}

/// Client application settings surfaced with daemon configuration.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableAppConfig {
    /// Application base URL.
    base_url: String,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Additional model registered for a provider.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableProviderModel {
    /// Provider-specific model ID.
    id: String,
    /// Display label.
    label: String,
    /// Optional description.
    #[serde(skip_serializing_if = "Option::is_none")]
    description: Option<String>,
    /// Whether this model is the provider default.
    #[serde(skip_serializing_if = "Option::is_none")]
    is_default: Option<bool>,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Mutable configuration for one provider.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableProviderConfig {
    /// Paseo tool policy, whose provider-specific shape remains extensible.
    #[serde(skip_serializing_if = "Option::is_none")]
    paseo_tools: Option<Value>,
    /// Explicit provider enablement.
    #[serde(skip_serializing_if = "Option::is_none")]
    enabled: Option<bool>,
    /// Per-provider prompt suggestion switch; absent inherits the host setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_suggestions: Option<bool>,
    /// User-defined models.
    #[serde(skip_serializing_if = "Option::is_none")]
    additional_models: Option<Vec<MutableProviderModel>>,
    /// Forward-compatible provider fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// One provider candidate used for structured metadata generation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MutableMetadataProvider {
    /// Provider identifier.
    provider: String,
    /// Optional model ID.
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    /// Optional provider thinking option.
    #[serde(skip_serializing_if = "Option::is_none")]
    thinking_option_id: Option<String>,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Structured metadata generation settings.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct MutableMetadataGenerationConfig {
    /// Ordered provider candidates.
    providers: Vec<MutableMetadataProvider>,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// A boolean or a list of host/proxy names, as accepted by Paseo.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(untagged)]
enum BooleanOrStrings {
    /// Enable the built-in set.
    Enabled(bool),
    /// Explicit values.
    Values(Vec<String>),
}

/// Mutable daemon configuration returned to clients.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
// Each boolean is an independent setting of the wire configuration that clients read and patch.
#[allow(clippy::struct_excessive_bools)]
pub(crate) struct DaemonConfig {
    /// Relay configuration.
    #[serde(skip_serializing_if = "Option::is_none")]
    relay: Option<MutableRelayConfig>,
    /// MCP configuration.
    mcp: MutableMcpConfig,
    /// Allowed host names.
    #[serde(skip_serializing_if = "Option::is_none")]
    hostnames: Option<BooleanOrStrings>,
    /// CORS configuration.
    #[serde(skip_serializing_if = "Option::is_none")]
    cors: Option<MutableCorsConfig>,
    /// Trusted reverse proxies.
    #[serde(skip_serializing_if = "Option::is_none")]
    trusted_proxies: Option<BooleanOrStrings>,
    /// Git process limits.
    #[serde(skip_serializing_if = "Option::is_none")]
    git: Option<MutableGitConfig>,
    /// Client application settings.
    #[serde(skip_serializing_if = "Option::is_none")]
    app: Option<MutableAppConfig>,
    /// Provider catalog refresh timeout.
    #[serde(skip_serializing_if = "Option::is_none")]
    catalog_refresh_timeout_ms: Option<u64>,
    /// Browser tool configuration.
    browser_tools: MutableBrowserToolsConfig,
    /// Provider overrides.
    providers: BTreeMap<String, MutableProviderConfig>,
    /// Metadata generation settings.
    metadata_generation: MutableMetadataGenerationConfig,
    /// GitHub follow mode, automation limit and editable prompt templates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    github: Option<Value>,
    /// Whether merged workspaces are archived automatically.
    auto_archive_after_merge: bool,
    /// Git subcommand used for worktree operations on this Host.
    #[serde(default)]
    git_worktree_subcommand: GitWorktreeSubcommand,
    /// Whether terminal agent hooks are enabled.
    enable_terminal_agent_hooks: bool,
    /// Whether a finished turn of an Agent that another Agent, a schedule or a Bot started
    /// notifies; files written before the setting existed omit it, which means on.
    #[serde(default = "enabled")]
    background_agent_notifications: bool,
    /// Whether the next prompt a provider predicts after a turn is shown in the composer of an
    /// Agent a person started; files written before the setting existed omit it, which means on.
    #[serde(default = "enabled")]
    prompt_suggestions: bool,
    /// Text appended to the system prompt.
    append_system_prompt: String,
    /// Paseo terminal profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal_profiles: Option<Vec<Value>>,
    /// Paseo agent profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    agent_profiles: Option<Vec<Value>>,
    /// Skill selection settings.
    #[serde(skip_serializing_if = "Option::is_none")]
    skills: Option<Value>,
    /// Global plugin switch.
    #[serde(skip_serializing_if = "Option::is_none")]
    plugins_enabled: Option<bool>,
    /// Plugin source definitions.
    #[serde(skip_serializing_if = "Option::is_none")]
    plugins: Option<BTreeMap<String, Value>>,
    /// Forward-compatible Paseo fields.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

/// Serde default of a setting that is on unless the file turns it off.
const fn enabled() -> bool {
    true
}

impl Default for DaemonConfig {
    fn default() -> Self {
        Self {
            relay: Some(MutableRelayConfig {
                enabled: false,
                extra: Map::new(),
            }),
            mcp: MutableMcpConfig {
                enabled: Some(true),
                inject_into_agents: true,
                accept_peers: Some(false),
                extra: Map::new(),
            },
            hostnames: None,
            cors: Some(MutableCorsConfig {
                allowed_origins: Vec::new(),
                extra: Map::new(),
            }),
            trusted_proxies: Some(BooleanOrStrings::Values(vec!["loopback".to_owned()])),
            git: Some(MutableGitConfig {
                max_processes_per_second: 64,
                max_process_concurrency: 8,
            }),
            app: None,
            catalog_refresh_timeout_ms: None,
            browser_tools: MutableBrowserToolsConfig {
                enabled: false,
                extra: Map::new(),
            },
            providers: BTreeMap::new(),
            metadata_generation: MutableMetadataGenerationConfig {
                providers: Vec::new(),
                extra: Map::new(),
            },
            github: None,
            auto_archive_after_merge: false,
            git_worktree_subcommand: GitWorktreeSubcommand::default(),
            enable_terminal_agent_hooks: false,
            background_agent_notifications: true,
            prompt_suggestions: true,
            append_system_prompt: String::new(),
            terminal_profiles: None,
            agent_profiles: None,
            skills: None,
            plugins_enabled: Some(false),
            plugins: Some(BTreeMap::new()),
            extra: Map::new(),
        }
    }
}

impl DaemonConfig {
    /// Validate constraints enforced by Paseo's mutable configuration schema.
    ///
    /// # Errors
    /// Returns an error for empty IDs or non-positive limits.
    pub(crate) fn validate(&self) -> Result<(), InvalidDaemonConfig> {
        if self.git.as_ref().is_some_and(|git| {
            git.max_processes_per_second == 0 || git.max_process_concurrency == 0
        }) || self.catalog_refresh_timeout_ms == Some(0)
            || self.providers.iter().any(|(id, config)| {
                id.is_empty()
                    || config.additional_models.as_ref().is_some_and(|models| {
                        models
                            .iter()
                            .any(|model| model.id.is_empty() || model.label.is_empty())
                    })
            })
            || self.metadata_generation.providers.iter().any(|entry| {
                entry.provider.is_empty()
                    || entry.model.as_ref().is_some_and(String::is_empty)
                    || entry
                        .thinking_option_id
                        .as_ref()
                        .is_some_and(String::is_empty)
            })
        {
            return Err(InvalidDaemonConfig);
        }
        Ok(())
    }
}

/// Partial daemon configuration accepted by `daemon.config.set.request`.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct DaemonConfigPatch {
    /// Relay patch.
    #[serde(skip_serializing_if = "Option::is_none")]
    relay: Option<Value>,
    /// MCP patch.
    #[serde(skip_serializing_if = "Option::is_none")]
    mcp: Option<Value>,
    /// Browser tools patch.
    #[serde(skip_serializing_if = "Option::is_none")]
    browser_tools: Option<Value>,
    /// Provider patches.
    #[serde(skip_serializing_if = "Option::is_none")]
    providers: Option<BTreeMap<String, Value>>,
    /// Provider IDs to remove.
    #[serde(skip_serializing_if = "Option::is_none")]
    remove_providers: Option<Vec<String>>,
    /// Metadata generation patch.
    #[serde(skip_serializing_if = "Option::is_none")]
    metadata_generation: Option<Value>,
    /// GitHub follow mode, automation limit and editable prompt templates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    github: Option<Value>,
    /// Automatic archive setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    auto_archive_after_merge: Option<bool>,
    /// Replace just the Git worktree subcommand.
    #[serde(
        default,
        deserialize_with = "worktree_subcommand_patch",
        skip_serializing_if = "Option::is_none"
    )]
    git_worktree_subcommand: Option<GitWorktreeSubcommand>,
    /// Terminal hook setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    enable_terminal_agent_hooks: Option<bool>,
    /// Background Agent notification setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    background_agent_notifications: Option<bool>,
    /// Prompt suggestion setting.
    #[serde(skip_serializing_if = "Option::is_none")]
    prompt_suggestions: Option<bool>,
    /// System prompt suffix.
    #[serde(skip_serializing_if = "Option::is_none")]
    append_system_prompt: Option<String>,
    /// Replacement terminal profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    terminal_profiles: Option<Vec<Value>>,
    /// Replacement agent profiles.
    #[serde(skip_serializing_if = "Option::is_none")]
    agent_profiles: Option<Vec<Value>>,
    /// Global plugin switch.
    #[serde(skip_serializing_if = "Option::is_none")]
    plugins_enabled: Option<bool>,
    /// Replacement plugin sources.
    #[serde(skip_serializing_if = "Option::is_none")]
    plugins: Option<BTreeMap<String, Value>>,
    /// Unknown fields accepted by Paseo and ignored by its supported-patch picker.
    #[serde(flatten)]
    extra: Map<String, Value>,
}

// A patch can omit the name, but an explicit null is not a subcommand.
fn worktree_subcommand_patch<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<GitWorktreeSubcommand>, D::Error> {
    GitWorktreeSubcommand::deserialize(deserializer).map(Some)
}

impl DaemonConfigPatch {
    /// Validate the portions of the partial schema represented as extensible JSON.
    ///
    /// # Errors
    /// Returns an error when known fields have the wrong type or empty identifiers.
    pub(crate) fn validate(&self) -> Result<(), InvalidDaemonConfig> {
        validate_optional_object(self.relay.as_ref())?;
        validate_optional_object(self.mcp.as_ref())?;
        validate_optional_object(self.browser_tools.as_ref())?;
        validate_optional_object(self.metadata_generation.as_ref())?;
        validate_optional_bool(self.relay.as_ref(), "enabled")?;
        validate_optional_bool(self.mcp.as_ref(), "injectIntoAgents")?;
        validate_optional_bool(self.mcp.as_ref(), "acceptPeers")?;
        validate_optional_bool(self.browser_tools.as_ref(), "enabled")?;
        if let Some(metadata) = self.metadata_generation.as_ref() {
            let metadata = metadata.as_object().ok_or(InvalidDaemonConfig)?;
            if let Some(providers) = metadata.get("providers") {
                let providers = providers.as_array().ok_or(InvalidDaemonConfig)?;
                if providers.iter().any(|provider| {
                    provider
                        .as_object()
                        .and_then(|provider| provider.get("provider"))
                        .and_then(Value::as_str)
                        .is_none_or(str::is_empty)
                }) {
                    return Err(InvalidDaemonConfig);
                }
            }
        }
        if self.providers.as_ref().is_some_and(|providers| {
            providers
                .iter()
                .any(|(id, value)| id.is_empty() || invalid_provider_patch(value))
        }) || self
            .remove_providers
            .as_ref()
            .is_some_and(|providers| providers.iter().any(String::is_empty))
        {
            return Err(InvalidDaemonConfig);
        }
        Ok(())
    }
}

fn validate_optional_object(value: Option<&Value>) -> Result<(), InvalidDaemonConfig> {
    if value.is_some_and(|value| !value.is_object()) {
        return Err(InvalidDaemonConfig);
    }
    Ok(())
}

fn validate_optional_bool(value: Option<&Value>, field: &str) -> Result<(), InvalidDaemonConfig> {
    if value
        .and_then(Value::as_object)
        .and_then(|value| value.get(field))
        .is_some_and(|value| !value.is_boolean())
    {
        return Err(InvalidDaemonConfig);
    }
    Ok(())
}

fn invalid_provider_patch(value: &Value) -> bool {
    let Some(provider) = value.as_object() else {
        return true;
    };
    if provider
        .get("enabled")
        .is_some_and(|value| !value.is_boolean())
        || provider
            .get("promptSuggestions")
            .is_some_and(|value| !value.is_boolean())
    {
        return true;
    }
    if provider.get("shownModels").is_some_and(|models| {
        models.as_array().is_none_or(|models| {
            models
                .iter()
                .any(|model| model.as_str().is_none_or(str::is_empty))
        })
    }) {
        return true;
    }
    provider.get("additionalModels").is_some_and(|models| {
        models.as_array().is_none_or(|models| {
            models.iter().any(|model| {
                let Some(model) = model.as_object() else {
                    return true;
                };
                model
                    .get("id")
                    .and_then(Value::as_str)
                    .is_none_or(str::is_empty)
                    || model
                        .get("label")
                        .and_then(Value::as_str)
                        .is_none_or(str::is_empty)
            })
        })
    })
}

/// Daemon configuration response.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct DaemonConfigResult {
    /// Current normalized mutable configuration.
    pub(crate) config: DaemonConfig,
}

/// Daemon configuration mutation request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub(crate) struct DaemonConfigSetRequest {
    /// Partial configuration to merge.
    pub(crate) config: DaemonConfigPatch,
}

/// Server restart request.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct RestartRequest {
    /// Optional caller-supplied diagnostic reason.
    #[serde(default)]
    pub(crate) reason: Option<String>,
}

/// Accepted server lifecycle request.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct LifecycleResult {
    /// `restart_requested` or `shutdown_requested`.
    pub(crate) status: String,
    /// Normalized restart reason, when relevant.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) reason: Option<String>,
}

#[cfg(test)]
mod tests;
