//! A bounded connection to the native server inside our own ACP process.
//! Endpoint discovery reads only the private log supplied when launching that process.

pub(super) mod bridge;
mod children;
pub(super) mod history;
mod orchestration;
mod schema;
pub(super) mod side;
mod stream;

use std::{io::Read, path::Path, sync::Arc, time::Duration};

use provider_core::ports::agent_session::AgentSessionError;
use reqwest::{
    Client as HttpClient, Response,
    header::{HeaderMap, HeaderName, HeaderValue},
};
use serde_json::{Value, json};
use tempfile::NamedTempFile;

const SERVICE: &str = "exa.language_server_pb.LanguageServerService";
const MAX_BODY: usize = 16 * 1024 * 1024;
/// AGY 1.6 rejects harness requests without its token and lets the launching process choose it.
/// AGY withholds this variable from tool shells; older versions ignore it and the header.
const TOKEN_VARIABLE: &str = "ANTIGRAVITY_SERVER_CSRF_TOKEN";
const TOKEN_HEADER: &str = "x-codeium-csrf-token";

/// Private native startup log, retained for the lifetime of the owning connection, and the
/// request token shared only with the process that writes it.
#[derive(Debug)]
pub(super) struct Prepared {
    log: Arc<NamedTempFile>,
    /// Marked sensitive, so debug output never contains it.
    token: HeaderValue,
}

impl Prepared {
    /// Create an owner-only log in the native state directory already allowed by confinement.
    pub(super) fn new(home: &Path) -> Result<Self, AgentSessionError> {
        let directory = home.join(".gemini/antigravity-cli/log");
        let log = tempfile::Builder::new()
            .prefix("ait-harness-")
            .suffix(".log")
            .tempfile_in(directory)
            .map_err(|_| AgentSessionError::Unavailable)?;
        let mut token = HeaderValue::try_from(uuid::Uuid::new_v4().to_string())
            .expect("UUID text is a valid header value");
        token.set_sensitive(true);
        Ok(Self {
            log: Arc::new(log),
            token,
        })
    }

    /// Configure only the process that will own this file and token, never a shared native setting.
    pub(super) fn configure(&self, command: &mut tokio::process::Command) {
        command.arg("--log-file").arg(self.log.path()).env(
            TOKEN_VARIABLE,
            self.token.to_str().expect("UUID text is visible ASCII"),
        );
    }

    /// Bind after native session creation has completed and confirm the exact conversation.
    /// Every failure is logged here with its reason, so a caller may drop the error.
    pub(super) async fn bind(self, root: &str) -> Result<Client, AgentSessionError> {
        self.connect(root).await.map_err(|failure| {
            tracing::warn!(
                reason = %failure.error,
                detail = %failure.detail,
                "Antigravity side questions, orchestration phase and child control are unavailable"
            );
            failure.error
        })
    }

    async fn connect(self, root: &str) -> Result<Client, BindFailure> {
        valid_id(root).map_err(|error| BindFailure::new(error, "invalid root conversation id"))?;
        let log = self.log.clone();
        let port = tokio::task::spawn_blocking(move || {
            let mut text = String::new();
            log.reopen()
                .map_err(|_| {
                    BindFailure::new(AgentSessionError::Failed, "failed to reopen harness log")
                })?
                .take(128 * 1024)
                .read_to_string(&mut text)
                .map_err(|_| {
                    BindFailure::new(AgentSessionError::Failed, "failed to read harness log")
                })?;
            http_port(&text).ok_or_else(|| {
                BindFailure::new(
                    AgentSessionError::Unavailable,
                    "missing HTTP listener port in harness log",
                )
            })
        })
        .await
        .map_err(|_| {
            BindFailure::new(AgentSessionError::Failed, "harness log read task failed")
        })??;
        let http = HttpClient::builder()
            .no_proxy()
            .default_headers(HeaderMap::from_iter([(
                HeaderName::from_static(TOKEN_HEADER),
                self.token,
            )]))
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(5))
            .build()
            .map_err(|_| {
                BindFailure::new(AgentSessionError::Failed, "failed to build HTTP client")
            })?;
        let client = Client {
            http,
            origin: format!("http://127.0.0.1:{port}/{SERVICE}"),
            root: root.to_owned(),
            _log: self.log,
        };
        let metadata = client
            .request_detailed("GetConversationMetadata", json!({"conversationId":root}))
            .await?;
        if metadata["metadata"]["rootConversationId"] != root {
            return Err(BindFailure::new(
                AgentSessionError::Rejected,
                "GetConversationMetadata rootConversationId did not match session",
            ));
        }
        Ok(client)
    }
}

#[derive(Debug)]
struct BindFailure {
    error: AgentSessionError,
    detail: String,
}

impl BindFailure {
    fn new(error: AgentSessionError, detail: impl Into<String>) -> Self {
        Self {
            error,
            detail: detail.into(),
        }
    }
}

fn connect_error_detail(method: &str, status: reqwest::StatusCode, body: &[u8]) -> String {
    let mut detail = format!("{method} HTTP {}", status.as_u16());
    if let Ok(parsed) = serde_json::from_slice::<Value>(body) {
        let code = parsed.get("code").and_then(Value::as_str);
        let message = parsed.get("message").and_then(Value::as_str);
        if let Some(code) = code {
            detail.push_str(": ");
            detail.push_str(&sanitize_detail(code, 64));
        }
        if let Some(message) = message {
            detail.push_str(" (");
            detail.push_str(&sanitize_detail(message, 160));
            detail.push(')');
        }
    }
    detail
}

fn sanitize_detail(text: &str, max_chars: usize) -> String {
    text.chars()
        .filter(|ch| !ch.is_control())
        .take(max_chars)
        .collect()
}

/// Opaque native `CascadeConfig` captured from the owned process's own trajectory.
///
/// Kept in memory only so `SendUserCascadeMessage` preserves the session's ACP permissions,
/// sandbox overrides, MCP servers, workspace URI and model selection. Debug formatting is
/// redacted because `cascadeConfig` may include session HTTP MCP authorization headers.
#[derive(Clone)]
pub(super) struct CascadeConfig(Arc<Value>);

impl std::fmt::Debug for CascadeConfig {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter.write_str("CascadeConfig(<redacted>)")
    }
}

impl CascadeConfig {
    /// Admit a non-empty native `cascadeConfig` object without inspecting or mutating its fields.
    pub(super) fn from_value(value: &Value) -> Option<Self> {
        value
            .as_object()
            .filter(|object| !object.is_empty())
            .map(|_| Self(Arc::new(value.clone())))
    }

    /// Borrow the retained native JSON object for `SendUserCascadeMessage`.
    pub(super) fn as_value(&self) -> &Value {
        &self.0
    }
}

/// The endpoint is private and carries no account credentials or persisted network locator.
#[derive(Clone, Debug)]
pub(super) struct Client {
    http: HttpClient,
    origin: String,
    root: String,
    _log: Arc<NamedTempFile>,
}

impl Client {
    async fn request(&self, method: &str, body: Value) -> Result<Value, AgentSessionError> {
        self.request_detailed(method, body)
            .await
            .map_err(|failure| failure.error)
    }

    async fn request_detailed(&self, method: &str, body: Value) -> Result<Value, BindFailure> {
        let response = self
            .http
            .post(format!("{}/{method}", self.origin))
            .header("Connect-Protocol-Version", "1")
            .timeout(Duration::from_secs(10))
            .json(&body)
            .send()
            .await
            .map_err(|_| {
                BindFailure::new(
                    AgentSessionError::Failed,
                    format!("{method} HTTP request failed"),
                )
            })?;
        let status = response.status();
        if !status.is_success() {
            let error = if status.is_server_error() {
                AgentSessionError::Failed
            } else {
                AgentSessionError::Rejected
            };
            let bytes = bounded(response).await.unwrap_or_default();
            return Err(BindFailure::new(
                error,
                connect_error_detail(method, status, &bytes),
            ));
        }
        let bytes = bounded(response).await.map_err(|error| {
            BindFailure::new(error, format!("{method} failed to read response"))
        })?;
        serde_json::from_slice(&bytes).map_err(|_| {
            BindFailure::new(
                AgentSessionError::Failed,
                format!("{method} invalid JSON response"),
            )
        })
    }

    /// Read native ancestry without admitting a prompt or creating a writer.
    async fn metadata(&self, id: &str) -> Result<Value, AgentSessionError> {
        valid_id(id)?;
        self.request("GetConversationMetadata", json!({"conversationId":id}))
            .await
    }

    /// Read a verified descendant's native trajectory and lifecycle snapshot.
    async fn trajectory(&self, id: &str) -> Result<Value, AgentSessionError> {
        self.verify(id).await?;
        self.request("GetCascadeTrajectory", json!({"cascadeId":id}))
            .await
    }

    async fn verify(&self, id: &str) -> Result<(), AgentSessionError> {
        valid_id(id)?;
        if id != self.root {
            let metadata = self.metadata(id).await?;
            if metadata["metadata"]["rootConversationId"] != self.root {
                return Err(AgentSessionError::Rejected);
            }
        }
        Ok(())
    }

    /// Ask the owning harness to steer the root conversation once; transport errors are never retried.
    pub(crate) async fn steer_root(
        &self,
        message: &str,
        client_message_id: Option<&str>,
        cascade_config: &CascadeConfig,
    ) -> Result<(), AgentSessionError> {
        if message.trim().is_empty() || message.len() > 64 * 1024 {
            return Err(AgentSessionError::Rejected);
        }
        let request_id = client_message_id
            .filter(|id| !id.is_empty() && id.len() <= 128 && !id.chars().any(char::is_control))
            .map_or_else(|| uuid::Uuid::new_v4().to_string(), str::to_owned);
        self.request(
            "SendUserCascadeMessage",
            json!({
                "cascadeId": self.root,
                "items": [{"text": message}],
                "clientMessageId": request_id,
                "cascadeConfig": cascade_config.as_value(),
            }),
        )
        .await?;
        Ok(())
    }

    /// Ask the owning harness to deliver guidance once; transport errors are never retried.
    async fn guide(
        &self,
        id: &str,
        message: &str,
        cascade_config: &CascadeConfig,
    ) -> Result<(), AgentSessionError> {
        self.verify(id).await?;
        if id == self.root || message.is_empty() || message.len() > 64 * 1024 {
            return Err(AgentSessionError::Rejected);
        }
        self.request(
            "SendUserCascadeMessage",
            json!({
                "cascadeId": id,
                "items": [{"text": message}],
                "clientMessageId": uuid::Uuid::new_v4().to_string(),
                "cascadeConfig": cascade_config.as_value(),
            }),
        )
        .await?;
        Ok(())
    }

    /// Request cancellation of one child, preserving its parent and siblings.
    async fn stop(&self, id: &str) -> Result<(), AgentSessionError> {
        self.verify(id).await?;
        if id == self.root {
            return Err(AgentSessionError::Rejected);
        }
        self.request(
            "CancelCascadeInvocation",
            json!({"cascadeId":id,
            "notifyParent":true,"killBackgroundTasks":false}),
        )
        .await?;
        Ok(())
    }

    /// Subscribe to native changes before loading snapshots so racing changes are retained.
    async fn subscribe(&self, id: &str) -> Result<stream::Events, AgentSessionError> {
        self.verify(id).await?;
        let body = serde_json::to_vec(&json!({"conversationId":id,
            "subscriberId":uuid::Uuid::new_v4().to_string()}))
        .map_err(|_| AgentSessionError::Failed)?;
        let length = u32::try_from(body.len()).map_err(|_| AgentSessionError::Rejected)?;
        let mut frame = vec![0];
        frame.extend_from_slice(&length.to_be_bytes());
        frame.extend_from_slice(&body);
        let request = self
            .http
            .post(format!("{}/StreamAgentStateUpdates", self.origin))
            .header("Content-Type", "application/connect+json")
            .header("Connect-Protocol-Version", "1")
            .body(frame);
        let response = tokio::time::timeout(Duration::from_secs(10), request.send())
            .await
            .map_err(|_| AgentSessionError::Failed)?
            .map_err(|_| AgentSessionError::Failed)?;
        stream::Events::new(response)
    }
}

fn valid_id(id: &str) -> Result<(), AgentSessionError> {
    uuid::Uuid::parse_str(id)
        .map(|_| ())
        .map_err(|_| AgentSessionError::Rejected)
}

fn http_port(log: &str) -> Option<u16> {
    log.lines().find_map(|line| {
        let (_, suffix) = line.split_once("Language server listening on random port at ")?;
        let port = suffix.strip_suffix(" for HTTP")?.parse::<u16>().ok()?;
        (port != 0).then_some(port)
    })
}

async fn bounded(mut response: Response) -> Result<Vec<u8>, AgentSessionError> {
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| AgentSessionError::Failed)?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_BODY {
            return Err(AgentSessionError::Failed);
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests;
