//! `DeepSeek` Harness launcher for the shared bounded ACP transport.

use super::DeepSeekHarnessClient;
use provider_core::ports::agent_session::AgentSessionError;
use provider_native::acp_transport::Transport;

/// Launch an ACP process in `cwd` for an Agent of `workspace_id`, exported to the process.
pub(super) async fn spawn(
    client: &DeepSeekHarnessClient,
    cwd: &str,
    workspace_id: Option<&str>,
) -> Result<Transport, AgentSessionError> {
    let mut command = client.command().await?;
    command.args(["--profile", "acp"]);
    provider_native::workspace::export(&mut command, workspace_id);
    Transport::spawn(command, cwd, client.deadline, "deepseek-harness")
}
