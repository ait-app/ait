//! Trusted Bot execution facade; these operations are never advertised as client Agent RPCs.

use domain::bot::{AgentOwner, ExecutionConfig};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use super::agent_execution::AgentExecution;
use crate::service::agent_execution::Operation;
use provider_core::ports::bot_session::InstructionDelivery;
use provider_core::protocol::prompt::PromptImage;

/// An owner-checked operation on a hidden Agent.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub enum Action {
    /// Create the hidden Agent once, or reuse the existing one with the exact same owner; returns
    /// [`Created`].
    ///
    /// Its mode, tool preapprovals and system prompt follow the provider's
    /// [`BotSessionSupport`](provider_core::ports::bot_session::BotSessionSupport); `config.mode_id`
    /// is ignored.
    Create {
        /// Stable preallocated runtime identity.
        agent_id: String,
        /// Native configuration.
        config: ExecutionConfig,
        /// Bot instructions and workspace memory context.
        instructions: String,
        /// Freeze review inputs to the local checkout by excluding inherited tools.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        isolated_review: bool,
    },
    /// Admit a durable input using Provider's existing idempotency receipts.
    Send {
        /// Owner's hidden runtime.
        agent_id: String,
        /// Stable Bot receipt identity.
        message_id: String,
        /// Bounded input text.
        text: String,
        /// Pictures of the input. They reach the native session only when it takes pictures
        /// inline; the caller names them in `text` as well, so dropping them loses no input.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        images: Vec<PromptImage>,
        /// Optional provider-independent structured-output JSON Schema.
        #[serde(default)]
        output_schema: Option<Value>,
    },
    /// Read the committed Bot status and visible assistant messages without waiting for idle.
    Poll {
        /// Owner's hidden runtime.
        agent_id: String,
        /// Timeline position immediately before the current Bot input was admitted.
        after: TimelineCursor,
    },
    /// Read committed execution and permission state.
    Status {
        /// Owner's hidden runtime.
        agent_id: String,
    },
    /// Cancel the current turn.
    Cancel {
        /// Owner's hidden runtime.
        agent_id: String,
    },
    /// Archive and close the owned Agent when resetting or archiving its Bot.
    Close {
        /// Owner's hidden runtime.
        agent_id: String,
    },
    /// Release an idle native writer while retaining its resumable private identity.
    Release {
        /// Owner's hidden runtime.
        agent_id: String,
    },
    /// Deny a pending native permission request. Bot turns cannot grant permissions.
    Permission {
        /// Owner's hidden runtime.
        agent_id: String,
        /// Native permission identity.
        permission_id: String,
        /// Must be exactly `{"behavior":"deny"}`; additional permissions are forbidden.
        response: Value,
    },
}

/// A Provider timeline position used to delimit one Bot turn's output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TimelineCursor {
    /// Timeline generation identity.
    pub epoch: String,
    /// Last source sequence observed before the Bot input.
    pub seq: u64,
    /// Client input receipt identity admitted after this cursor, used to locate this turn's
    /// output if native history reconciliation replaces the timeline epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client_message_id: Option<String>,
}

/// Result of [`Action::Create`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Created {
    /// Whether the hidden Agent and its native session were created by this request.
    pub created: bool,
    /// How the caller must deliver the Bot's instructions to this session.
    pub instruction_delivery: InstructionDelivery,
    /// The existing Agent cannot reach the Bot's safe profile and was left unchanged;
    /// the caller must rotate to a new Agent.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub reset_required: bool,
}

impl AgentExecution {
    /// Execute a trusted Bot operation, verifying its durable owner and workspace.
    ///
    /// `owner` identifies the Bot conversation; `action` contains no credentials.
    /// # Errors
    /// Returns validation, owner mismatch, inactive workspace, storage or native execution errors.
    pub async fn bot(&self, owner: &AgentOwner, action: Action) -> Result<Value, model::ErrorCode> {
        let action = serde_json::to_value(action).map_err(|_| model::ErrorCode::InvalidMessage)?;
        self.execute(Operation::Bot, json!({"owner":owner,"operation":action}))
            .await
            .map_err(Into::into)
    }
}
