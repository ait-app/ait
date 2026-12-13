//! Short-lived MCP discovery. Never forward process output or server errors to clients.

use std::process::Stdio;
use std::time::Duration;

use reqwest::header::{ACCEPT, CONTENT_TYPE, HeaderMap, HeaderName, HeaderValue};
use reqwest::{Client, Response, StatusCode, redirect};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader, Take};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::time::timeout;

const MAX_BYTES: usize = 2 * 1024 * 1024;
const DEADLINE: Duration = Duration::from_secs(15);
const INVALID: &str = "Invalid MCP response";
const LIMIT: &str = "MCP discovery exceeded its size limit";
const IO: &str = "MCP server closed its connection";
const START: &str = "Could not start the MCP server";
const HTTP: &str = "Could not connect to the MCP endpoint";
const SESSION: &str = "mcp-session-id";
const VERSION: &str = "mcp-protocol-version";
type Result<T> = std::result::Result<T, &'static str>;

/// Probe one validated definition from the private registry and count advertised tools.
/// A stdio server starts with the environment a native session would give it.
/// Returns only fixed diagnostics on transport, initialization, timeout or catalog errors.
pub(super) async fn test(config: &Value) -> Result<usize> {
    timeout(DEADLINE, async {
        match config["type"].as_str() {
            Some("stdio") => stdio(config).await,
            Some("http") => http(config).await,
            _ => Err("Unsupported MCP transport"),
        }
    })
    .await
    .map_err(|_| "MCP connection timed out")?
}

trait Transport {
    fn request(&mut self, request: Value) -> impl Future<Output = Result<Value>> + Send;
}

async fn inspect(transport: &mut impl Transport) -> Result<usize> {
    transport
        .request(json!({
            "jsonrpc":"2.0", "id":1, "method":"initialize",
            "params":{
                "protocolVersion":"2025-11-25", "capabilities":{},
                "clientInfo":{"name":"ait", "version":env!("CARGO_PKG_VERSION")}
            }
        }))
        .await?;
    transport
        .request(json!({"jsonrpc":"2.0", "method":"notifications/initialized"}))
        .await?;
    let mut count = 0;
    let mut params = json!({});
    for id in 2..=33 {
        let page = transport
            .request(json!({
                "jsonrpc":"2.0", "id":id, "method":"tools/list", "params":params
            }))
            .await?;
        count += page["tools"].as_array().ok_or(INVALID)?.len();
        match &page["nextCursor"] {
            Value::Null => return Ok(count),
            Value::String(cursor) if cursor.len() <= 4096 => params = json!({"cursor":cursor}),
            _ => return Err(INVALID),
        }
    }
    Err(LIMIT)
}

fn decode(data: &[u8], id: &Value) -> Result<Option<Value>> {
    let mut message: Value = serde_json::from_slice(data).map_err(|_| INVALID)?;
    if message["jsonrpc"] != "2.0" {
        return Err(INVALID);
    }
    if message.get("id").is_none() && message["method"].is_string() {
        return Ok(None);
    }
    if &message["id"] != id || message.get("method").is_some() {
        return Err(INVALID);
    }
    if message.get("error").is_some() {
        return Err("MCP server rejected the request");
    }
    let result = message
        .get_mut("result")
        .filter(|value| value.is_object())
        .ok_or(INVALID)?;
    if id == 1
        && !matches!(
            result["protocolVersion"].as_str(),
            Some("2024-11-05" | "2025-03-26" | "2025-06-18" | "2025-11-25")
        )
    {
        return Err("Unsupported MCP protocol version");
    }
    Ok(Some(result.take()))
}

// On cancellation terminate the entire Unix process group, including wrappers such as npx.
struct Process(Child);

impl Drop for Process {
    fn drop(&mut self) {
        #[cfg(unix)]
        if let Some(pid) = self
            .0
            .id()
            .filter(|id| *id > 1)
            .and_then(|id| i32::try_from(id).ok())
            .and_then(rustix::process::Pid::from_raw)
        {
            let _ = rustix::process::kill_process_group(pid, rustix::process::Signal::KILL);
        }
    }
}

/// Start the stdio server in `config` as a native session would and count its tools.
///
/// Provider CLIs pass the daemon's environment, home directory included, to the servers they
/// start, so the server inherits it with the entry's `env` set on top. Package caches,
/// registry mirrors and proxy settings then apply as in a session. The server runs in an empty
/// temporary directory and its own process group, which is killed when the probe ends, and
/// its standard error is discarded.
///
/// # Errors
///
/// Returns a fixed diagnostic when the server cannot start or does not complete the handshake.
async fn stdio(config: &Value) -> Result<usize> {
    let directory = tempfile::tempdir().map_err(|_| START)?;
    let mut command = Command::new(config["command"].as_str().ok_or(START)?);
    command
        .current_dir(directory.path())
        .kill_on_drop(true)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(unix)]
    command.process_group(0);
    if let Some(args) = config["args"].as_array() {
        for arg in args {
            command.arg(arg.as_str().ok_or(START)?);
        }
    }
    if let Some(vars) = config["env"].as_object() {
        for (key, value) in vars {
            command.env(key, value.as_str().ok_or(START)?);
        }
    }
    let mut process = Process(command.spawn().map_err(|_| START)?);
    let stdin = process.0.stdin.take().ok_or(START)?;
    let stdout = process.0.stdout.take().ok_or(START)?;
    let reader = BufReader::new(stdout).take(MAX_BYTES as u64);
    inspect(&mut Pipes { stdin, reader }).await
}

struct Pipes {
    stdin: ChildStdin,
    reader: Take<BufReader<ChildStdout>>,
}

impl Transport for Pipes {
    async fn request(&mut self, request: Value) -> Result<Value> {
        let mut encoded = serde_json::to_vec(&request).map_err(|_| INVALID)?;
        encoded.push(b'\n');
        self.stdin.write_all(&encoded).await.map_err(|_| IO)?;
        let Some(id) = request.get("id") else {
            return Ok(Value::Null);
        };
        let mut data = Vec::new();
        loop {
            data.clear();
            if self
                .reader
                .read_until(b'\n', &mut data)
                .await
                .map_err(|_| IO)?
                == 0
            {
                return Err(IO);
            }
            if self.reader.limit() == 0 {
                return Err(LIMIT);
            }
            if let Some(value) = decode(&data, id)? {
                return Ok(value);
            }
        }
    }
}

pub(super) fn headers(config: &Value) -> Result<HeaderMap> {
    let mut headers = HeaderMap::new();
    if let Some(fields) = config["headers"].as_object() {
        for (key, value) in fields {
            let name = HeaderName::from_bytes(key.as_bytes()).map_err(|_| HTTP)?;
            if matches!(
                name.as_str(),
                "host"
                    | "content-length"
                    | "transfer-encoding"
                    | "connection"
                    | "upgrade"
                    | SESSION
                    | VERSION
            ) {
                return Err("Reserved MCP transport header");
            }
            let mut value = HeaderValue::from_str(value.as_str().ok_or(HTTP)?).map_err(|_| HTTP)?;
            value.set_sensitive(true);
            if headers.insert(name, value).is_some() {
                return Err("Duplicate MCP transport header");
            }
        }
    }
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("application/json, text/event-stream"),
    );
    headers.insert(CONTENT_TYPE, HeaderValue::from_static("application/json"));
    Ok(headers)
}

async fn http(config: &Value) -> Result<usize> {
    let url = config["url"].as_str().ok_or(HTTP)?;
    let client = Client::builder()
        .redirect(redirect::Policy::none())
        .build()
        .map_err(|_| HTTP)?;
    let mut connection = Http {
        client,
        url,
        headers: headers(config)?,
        remaining: MAX_BYTES,
    };
    let outcome = inspect(&mut connection).await;
    if connection.headers.contains_key(SESSION) {
        let _ = connection
            .client
            .delete(url)
            .headers(connection.headers)
            .timeout(Duration::from_secs(1))
            .send()
            .await;
    }
    outcome
}

struct Http<'a> {
    client: Client,
    url: &'a str,
    headers: HeaderMap,
    remaining: usize,
}

impl Transport for Http<'_> {
    async fn request(&mut self, request: Value) -> Result<Value> {
        let response = self
            .client
            .post(self.url)
            .headers(self.headers.clone())
            .json(&request)
            .send()
            .await
            .map_err(|_| HTTP)?;
        match response.status() {
            StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => {
                return Err("MCP authorization failed");
            }
            status if !status.is_success() => return Err("MCP endpoint returned an HTTP error"),
            _ => {}
        }
        let Some(id) = request.get("id") else {
            return Ok(Value::Null);
        };
        let session = response.headers().get(SESSION).cloned();
        let result = read_response(response, id, &mut self.remaining).await?;
        if id == 1 {
            if let Some(mut session) = session {
                session.set_sensitive(true);
                self.headers.insert(SESSION, session);
            }
            let version = result["protocolVersion"].as_str().ok_or(INVALID)?;
            self.headers.insert(
                VERSION,
                HeaderValue::from_str(version).map_err(|_| INVALID)?,
            );
        }
        Ok(result)
    }
}

async fn read_response(mut response: Response, id: &Value, remaining: &mut usize) -> Result<Value> {
    let stream = response
        .headers()
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split(';').next())
        .is_some_and(|media| media.trim().eq_ignore_ascii_case("text/event-stream"));
    let mut bytes = Vec::new();
    let mut event = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| IO)? {
        *remaining = remaining.checked_sub(chunk.len()).ok_or(LIMIT)?;
        if !stream {
            bytes.extend_from_slice(&chunk);
            continue;
        }
        for part in chunk.split_inclusive(|byte| *byte == b'\n') {
            bytes.extend_from_slice(part);
            if !bytes.ends_with(b"\n") {
                continue;
            }
            let line = bytes.trim_ascii_end();
            if let Some(data) = line.strip_prefix(b"data:") {
                event.extend_from_slice(data);
                event.push(b'\n');
            } else if line.is_empty() && !event.is_empty() {
                if !event.trim_ascii().is_empty()
                    && let Some(value) = decode(&event, id)?
                {
                    return Ok(value);
                }
                event.clear();
            }
            bytes.clear();
        }
    }
    decode(if stream { &event } else { &bytes }, id)?.ok_or(INVALID)
}

#[cfg(test)]
mod tests;
