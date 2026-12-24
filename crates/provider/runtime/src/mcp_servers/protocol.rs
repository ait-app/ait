//! Wire request and response schemas. Nothing here derives `Debug`: requests carry credentials.

use std::collections::BTreeMap;

use provider_core::ports::native_mcp::McpTransportKind;

use super::inventory::Status;

/// Connection kind as clients see it.
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Kind {
    Stdio,
    Http,
    Sse,
    Unknown,
}

impl From<McpTransportKind> for Kind {
    fn from(kind: McpTransportKind) -> Self {
        match kind {
            McpTransportKind::Stdio => Self::Stdio,
            McpTransportKind::Http => Self::Http,
            McpTransportKind::Sse => Self::Sse,
        }
    }
}

/// One managed CLI.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ProviderInfo {
    pub(super) id: String,
    pub(super) status: Status,
    pub(super) config_path: String,
    pub(super) transports: Vec<Kind>,
    pub(super) supports_cwd: bool,
}

/// Whether one CLI has a server.
#[derive(Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum State {
    Enabled,
    Disabled,
    Absent,
    Unsupported,
}

#[derive(serde::Serialize)]
pub(super) struct Cell {
    pub(super) provider: String,
    pub(super) state: State,
}

/// One server across every CLI, without secret values.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct ServerInfo {
    pub(super) name: String,
    #[serde(rename = "type")]
    pub(super) kind: Kind,
    pub(super) endpoint: String,
    pub(super) secret_keys: Vec<String>,
    pub(super) differs: bool,
    pub(super) cells: Vec<Cell>,
}

#[derive(serde::Serialize)]
pub(super) struct Snapshot {
    pub(super) providers: Vec<ProviderInfo>,
    pub(super) servers: Vec<ServerInfo>,
}

/// Values by variable or header name; `None` stands for a value the client does not see.
pub(super) type Secrets = BTreeMap<String, Option<String>>;

/// A server definition as clients read and write it.
#[derive(serde::Serialize, serde::Deserialize)]
#[serde(tag = "type", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Config {
    Stdio {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        #[serde(default)]
        env: Secrets,
    },
    Http {
        url: String,
        #[serde(default)]
        headers: Secrets,
    },
    Sse {
        url: String,
        #[serde(default)]
        headers: Secrets,
    },
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct GetRequest {
    pub(super) name: String,
    #[serde(default)]
    pub(super) provider: Option<String>,
}

#[derive(serde::Serialize)]
pub(super) struct GetResponse {
    pub(super) name: String,
    pub(super) provider: String,
    pub(super) config: Config,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SetEnabledRequest {
    pub(super) name: String,
    pub(super) provider: String,
    pub(super) enabled: bool,
}

#[derive(Clone, Copy, PartialEq, Eq, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Mode {
    Create,
    Update,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SaveRequest {
    pub(super) name: String,
    pub(super) mode: Mode,
    #[serde(default)]
    pub(super) source: Option<String>,
    pub(super) config: Config,
    pub(super) providers: Vec<String>,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RemoveRequest {
    pub(super) name: String,
}
