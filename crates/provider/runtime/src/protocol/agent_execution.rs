//! Native Agent execution requests using Paseo's canonical method and field names.

use std::collections::BTreeMap;

use domain::agent_runtime::{AgentPersistenceHandle, StoredAgentConfig};
use serde::Deserialize;

/// Every wire field a session configuration object may carry: [`SessionConfig`], a draft
/// configuration, or resume overrides. The flattened [`StoredAgentConfig`] prevents serde from
/// denying unknown fields, so handlers check keys against this list before decoding.
pub(crate) const SESSION_CONFIG_FIELDS: &[&str] = &[
    "provider",
    "cwd",
    "title",
    "modeId",
    "model",
    "thinkingOptionId",
    "systemPrompt",
    "featureValues",
    "providerOptions",
    "mcpServers",
    "toolPolicy",
];

/// Native session configuration. Advanced fields are validated before any side effect.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionConfig {
    /// Identity of a registered native provider adapter.
    pub(crate) provider: String,
    /// Absolute existing directory.
    pub(crate) cwd: String,
    /// Optional display title.
    pub(crate) title: Option<String>,
    /// Persistable native configuration.
    #[serde(flatten)]
    pub(crate) stored: StoredAgentConfig,
}

/// Explicit preset chosen before creating the Agent.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct CreateModelPreset {
    pub(crate) name: String,
    pub(crate) source: String,
    #[serde(default)]
    pub(crate) base_feature_values: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    pub(crate) base_thinking_option_id: Option<String>,
}

/// Create an independently owned native session.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CreateRequest {
    pub(crate) author: Option<Box<model::share::MessageAuthor>>,
    /// Durable key for retries and creation observers.
    pub(crate) idempotency_key: Option<String>,
    /// Optional first text turn, submitted after native registration commits.
    pub(crate) initial_prompt: Option<String>,
    /// Initial inline raster images.
    #[serde(default)]
    pub(crate) images: Vec<provider_core::protocol::prompt::PromptImage>,
    /// Initial contextual attachments.
    #[serde(default)]
    pub(crate) attachments: Vec<serde_json::Value>,
    /// Optional identity for the initial user input.
    pub(crate) client_message_id: Option<String>,
    /// Optional native structured output constraint.
    pub(crate) output_schema: Option<serde_json::Value>,
    /// Optional caller-selected UUID.
    pub(crate) agent_id: Option<String>,
    /// Native configuration.
    pub(crate) config: SessionConfig,
    /// An explicitly selected preset, resolved again from its owning store.
    pub(crate) model_preset: Option<CreateModelPreset>,
    /// Ephemeral native child environment, excluded from Agent persistence and responses.
    #[serde(default)]
    pub(crate) env: provider_core::ports::environment::AgentEnvironment,
    /// Existing active Workspace whose directory replaces the draft directory.
    pub(crate) workspace_id: Option<String>,
    /// Parent Agent used for inherited Workspace placement and parentage labeling.
    pub(crate) caller_agent_id: Option<String>,
    /// Register the caller as a waiter on the new Agent's initial turn. Absent for clients;
    /// after placement, whether the caller was registered.
    pub(crate) notify_caller: Option<bool>,
    /// Archive this Agent after its first native completed, failed, or cancelled turn.
    #[serde(default)]
    pub(crate) auto_archive: bool,
    /// Managed worktree selection that takes precedence over existing placement.
    pub(crate) worktree: Option<super::creation::WorktreeTarget>,
    /// Legacy Git placement, mutually exclusive with `worktree`.
    pub(crate) git: Option<super::creation::GitOptions>,
    /// Legacy name for a new managed worktree when `git` is omitted.
    pub(crate) worktree_name: Option<String>,
    /// Initial public labels.
    #[serde(default)]
    pub(crate) labels: BTreeMap<String, String>,
}

/// Restore a native identity without creating a new provider history.
#[derive(Debug, Clone, Deserialize)]
pub(crate) struct ResumeRequest {
    /// Native identity; unknown handles require a cwd in metadata or overrides.
    pub(crate) handle: AgentPersistenceHandle,
    /// Draft settings applied atomically when the interactive native session is restored.
    #[serde(default)]
    pub(crate) overrides: super::resume::Overrides,
}

/// Explicit delivery policy for an already active native turn.
#[derive(Debug, Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum ActiveTurnBehavior {
    /// Interrupt the active turn and deliver this input after its terminal acknowledgement.
    #[default]
    Interrupt,
    /// Ask the provider to admit text into the current turn, without interrupting it.
    ///
    /// A provider that refuses or cannot steer, or input already queued ahead of this one, leaves
    /// it queued until the active turn ends, exactly like [`Self::Queue`]; it never interrupts.
    Steer,
    /// Queue text behind the active turn and start it as the next turn, never interrupting.
    Queue,
    /// Admit text only when no turn is active or pending; otherwise refuse as busy.
    ///
    /// Never interrupts, steers or queues, and a refusal leaves no input receipt behind.
    Idle,
    /// Host-only idle delivery bound to one failed turn. Clients cannot select this policy.
    #[serde(skip)]
    ResumeQuota(uuid::Uuid),
}

/// Submit text, optionally steering the active native turn.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SendRequest {
    pub(crate) author: Option<Box<model::share::MessageAuthor>>,
    /// Full ID, unambiguous prefix, or exact title.
    pub(crate) agent_id: String,
    /// Nonempty text, at most 64 KiB.
    text: String,
    /// Omission interrupts ordinary foreground work; voice-owned turns remain exclusive. The MCP
    /// `agent_prompt` tool fills in `steer` instead, so Agent-to-Agent messages never interrupt.
    pub(crate) active_turn_behavior: Option<ActiveTurnBehavior>,
    /// Failure identity supplied by the host for one scheduled continuation.
    pub(crate) quota_failure_id: Option<String>,
    /// Client retry identity (Paseo's `messageId`).
    message_id: Option<String>,
    /// Inline raster images.
    #[serde(default)]
    images: Vec<provider_core::protocol::prompt::PromptImage>,
    /// Contextual attachments.
    #[serde(default)]
    attachments: Vec<serde_json::Value>,
    /// Optional structured output constraint.
    output_schema: Option<serde_json::Value>,
    /// The calling Agent, registered as a waiter on the turn this input starts.
    pub(crate) waiter_agent_id: Option<String>,
}

impl SendRequest {
    /// Consume the request's rich input after the caller resolves its Agent and delivery policy.
    #[must_use]
    pub(crate) fn into_prompt(self) -> provider_core::protocol::prompt::AgentPrompt {
        provider_core::protocol::prompt::AgentPrompt {
            author: self.author,
            text: self.text,
            images: self.images,
            attachments: self.attachments,
            client_message_id: self.message_id,
            host_generated_id: false,
            output_schema: self.output_schema,
        }
    }
}

/// Interrupt an active turn, optionally retaining queued next-turn inputs.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CancelRequest {
    /// Full ID, unambiguous prefix, or exact title.
    pub(crate) agent_id: String,
    /// When true, queued next-turn inputs remain pending and start after cancellation settles.
    #[serde(default)]
    pub(crate) keep_queue: bool,
}

/// Action to apply to one queued next-turn input.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum QueueUpdateAction {
    Edit,
    Remove,
    Steer,
}

/// Edit, remove, or promote one queued next-turn input.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QueueUpdateRequest {
    /// Full ID, unambiguous prefix, or exact title.
    pub(crate) agent_id: String,
    /// Queued input's client message ID.
    pub(crate) message_id: String,
    /// Requested queue mutation.
    pub(crate) action: QueueUpdateAction,
    /// Replacement message text (required for `edit`, forbidden otherwise).
    #[serde(default)]
    pub(crate) text: Option<String>,
}

/// Await native completion without occupying the Provider command lane.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WaitRequest {
    /// Full ID, unambiguous prefix, or exact title.
    pub(crate) agent_id: String,
    /// Positive timeout in milliseconds; omission waits until completion or caller cancellation.
    pub(crate) timeout_ms: Option<u64>,
    /// The calling Agent: registered as a waiter instead of blocking when it can be woken.
    pub(crate) waiter_agent_id: Option<String>,
}
