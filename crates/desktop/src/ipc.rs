//! Bounded newline-delimited signaling with the local, same-user graphical host.

use std::path::Path;
use std::time::Duration;

use model::ErrorCode;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::time::timeout;
use uuid::Uuid;

use super::MAX_SDP;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Reply {
    Config {
        available: Option<bool>,
        control: bool,
        #[serde(default, rename = "iceServers")]
        ice_servers: Vec<IceServer>,
    },
    Answer {
        answer: String,
    },
    Reject,
    Busy,
    Unavailable,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct IceServer {
    urls: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    credential: Option<String>,
}

impl IceServer {
    fn valid(&self) -> bool {
        (1..=4).contains(&self.urls.len())
            && self.urls.iter().all(|url| {
                url.len() <= 512
                    && url.bytes().all(|b| b.is_ascii_graphic())
                    && !url.contains('@')
                    && url.split_once(':').is_some_and(|(scheme, rest)| {
                        !rest.is_empty() && matches!(scheme, "stun" | "stuns" | "turn" | "turns")
                    })
            })
            && [self.username.as_deref(), self.credential.as_deref()]
                .into_iter()
                .flatten()
                .all(|value| value.len() <= 512)
    }
}

/// Center unavailability leaves local overrides and LAN connections available.
async fn with_ice(mut request: Value, resolve: impl Future<Output = Value>) -> Value {
    if let Ok(Value::Array(servers)) = timeout(Duration::from_secs(5), resolve).await
        && !servers.is_empty()
    {
        request["iceServers"] = Value::Array(servers);
    }
    request
}

pub(super) async fn config(path: &Path, resolve: impl Future<Output = Value>) -> Value {
    let request = with_ice(json!({"type":"config"}), resolve).await;
    let result = timeout(
        // A cold ICE configuration lookup can spend five seconds contacting the account center.
        Duration::from_secs(7),
        exchange(path, &request, 32 * 1024),
    )
    .await;
    if let Ok(Ok((
        Reply::Config {
            available,
            control,
            ice_servers,
        },
        _,
    ))) = result
        && available != Some(false)
        && ice_servers.len() <= 4
        && ice_servers.iter().all(IceServer::valid)
    {
        return json!({"available":true,"control":control,"iceServers":ice_servers});
    }
    json!({"available":false,"control":false,"iceServers":[]})
}

pub(super) async fn offer(
    path: &Path,
    id: Uuid,
    sdp: &str,
    control: bool,
    resolve: impl Future<Output = Value>,
) -> Result<(String, Session), ErrorCode> {
    let request = json!({"type":"offer","sessionId":id.to_string(),"offer":sdp,"control":control});
    let request = with_ice(request, resolve).await;
    let (reply, session) = exchange(path, &request, (MAX_SDP * 2 + 1024) as u64).await?;
    match reply {
        Reply::Answer { answer } if !answer.is_empty() && answer.len() <= MAX_SDP => {
            Ok((answer, session))
        }
        Reply::Reject => Err(ErrorCode::DesktopDenied),
        Reply::Busy => Err(ErrorCode::ResourceExhausted),
        Reply::Unavailable | Reply::Config { .. } | Reply::Answer { .. } => {
            Err(ErrorCode::DesktopUnavailable)
        }
    }
}

#[cfg(unix)]
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
#[cfg(unix)]
use tokio::net::UnixStream;

pub(super) struct Session {
    #[cfg(unix)]
    stream: BufReader<UnixStream>,
}

impl Session {
    pub(super) async fn ended(&mut self) {
        #[cfg(unix)]
        {
            // EOF is the normal end; unexpected control bytes also terminate this lease.
            let _ = self.stream.read_u8().await;
        }
    }
}

#[cfg(unix)]
async fn exchange(path: &Path, request: &Value, limit: u64) -> Result<(Reply, Session), ErrorCode> {
    use std::os::unix::fs::{FileTypeExt, MetadataExt};

    let unavailable = ErrorCode::DesktopUnavailable;
    let parent = path.parent().ok_or(unavailable)?;
    let directory = tokio::fs::symlink_metadata(parent)
        .await
        .map_err(|_| unavailable)?;
    let socket = tokio::fs::symlink_metadata(path)
        .await
        .map_err(|_| unavailable)?;
    let uid = nix::unistd::Uid::effective().as_raw();
    if !directory.is_dir()
        || directory.uid() != uid
        || directory.mode() & 0o077 != 0
        || !socket.file_type().is_socket()
        || socket.uid() != uid
        || socket.mode() & 0o077 != 0
    {
        return Err(unavailable);
    }
    let mut stream = UnixStream::connect(path).await.map_err(|_| unavailable)?;
    if stream.peer_cred().map_err(|_| unavailable)?.uid() != uid {
        return Err(unavailable);
    }
    let mut line = serde_json::to_vec(request).map_err(|_| unavailable)?;
    line.push(b'\n');
    stream.write_all(&line).await.map_err(|_| unavailable)?;
    let mut stream = BufReader::new(stream);
    line.clear();
    (&mut stream)
        .take(limit)
        .read_until(b'\n', &mut line)
        .await
        .map_err(|_| unavailable)?;
    if !line.ends_with(b"\n") {
        return Err(unavailable);
    }
    let reply = serde_json::from_slice(&line).map_err(|_| unavailable)?;
    Ok((reply, Session { stream }))
}

#[cfg(not(unix))]
async fn exchange(
    _path: &Path,
    _request: &Value,
    _limit: u64,
) -> Result<(Reply, Session), ErrorCode> {
    Err(ErrorCode::DesktopUnavailable)
}

#[cfg(all(test, unix))]
mod tests;
