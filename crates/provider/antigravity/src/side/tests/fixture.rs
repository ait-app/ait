use std::sync::{Arc, Mutex};

use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

use super::*;

pub(super) const SIDE: &str = "ec673f93-9eb9-4603-bd56-abfe72a6b331";
type Requests = Arc<Mutex<Vec<(String, Value)>>>;

pub(super) struct Fixture {
    _directory: tempfile::TempDir,
    client: AntigravityClient,
    spec: SideRunnerSpec,
    origin: String,
    requests: Requests,
    updates: tokio::sync::broadcast::Sender<Value>,
    server: tokio::task::JoinHandle<()>,
}

impl Fixture {
    pub(super) async fn new(lose_receipt: bool) -> Self {
        let (directory, client, mut session) = crate::tests::fixture();
        session.config.model = Some("gemini-test".into());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let origin = format!("http://{}", listener.local_addr().unwrap());
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (updates, _) = tokio::sync::broadcast::channel(8);
        let recorded = requests.clone();
        let published = updates.clone();
        let server = tokio::spawn(async move {
            let mut connections = tokio::task::JoinSet::new();
            loop {
                tokio::select! {
                    next = listener.accept() => {
                        let Ok((socket, _)) = next else { break };
                        connections.spawn(handle(socket, recorded.clone(), published.clone(), lose_receipt));
                    }
                    Some(_) = connections.join_next(), if !connections.is_empty() => {}
                }
            }
        });
        Self {
            spec: SideRunnerSpec {
                session,
                directory: directory.path().join("btw"),
                environment: client.environment.clone(),
            },
            _directory: directory,
            client,
            origin,
            requests,
            updates,
            server,
        }
    }

    pub(super) fn requests(&self) -> Vec<(String, Value)> {
        self.requests.lock().unwrap().clone()
    }

    pub(super) fn connection(&self) -> acp::side::Connection {
        let mut command = tokio::process::Command::new("python3");
        command.args(["-c", "import sys; sys.stdin.read()"]);
        let transport = provider_native::acp_transport::Transport::spawn(
            command,
            &self.spec.session.cwd,
            std::time::Duration::from_secs(3),
            "antigravity",
        )
        .unwrap();
        harness::side::tests::connection(self.origin.clone(), transport)
    }

    pub(super) fn runner(&self) -> Runner {
        Runner {
            client: self.client.clone(),
            spec: self.spec.clone(),
            ready: Some(self.connection()),
            active: None,
            cleanup: Cleanup::default(),
            panel: Panel::default(),
            projection: projection::Projection::default(),
            accepted: false,
        }
    }

    pub(super) fn complete(&self, answer: &str) {
        self.updates
            .send(json!({"update":{
                "conversationId":SIDE,"fullyIdle":true,
                "executorMetadata":{"terminationReason":"EXECUTOR_TERMINATION_REASON_NO_TOOL_CALL"},
                "mainTrajectoryUpdate":{"stepsUpdate":{"indices":[2],"steps":[{
                    "type":"CORTEX_STEP_TYPE_PLANNER_RESPONSE","plannerResponse":{"response":answer}
                }]}}
            }}))
            .unwrap();
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
    }
}

async fn handle(
    mut socket: TcpStream,
    requests: Requests,
    updates: tokio::sync::broadcast::Sender<Value>,
    lose_receipt: bool,
) {
    let mut headers = Vec::new();
    while !headers.ends_with(b"\r\n\r\n") {
        headers.push(socket.read_u8().await.unwrap());
    }
    let headers = String::from_utf8(headers).unwrap();
    let method = headers
        .lines()
        .next()
        .unwrap()
        .split_whitespace()
        .nth(1)
        .unwrap()
        .trim_start_matches('/')
        .to_owned();
    let length: usize = headers
        .lines()
        .find_map(|line| {
            line.to_ascii_lowercase()
                .strip_prefix("content-length:")
                .map(|value| value.trim().parse().unwrap())
        })
        .unwrap();
    let mut bytes = vec![0; length];
    socket.read_exact(&mut bytes).await.unwrap();
    if method == "StreamAgentStateUpdates" {
        let mut incoming = updates.subscribe();
        socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: application/connect+json\r\nTransfer-Encoding: chunked\r\n\r\n").await.unwrap();
        while let Ok(update) = incoming.recv().await {
            let body = serde_json::to_vec(&update).unwrap();
            let mut frame = vec![0];
            frame.extend_from_slice(&u32::try_from(body.len()).unwrap().to_be_bytes());
            frame.extend(body);
            if socket
                .write_all(format!("{:x}\r\n", frame.len()).as_bytes())
                .await
                .is_err()
                || socket.write_all(&frame).await.is_err()
                || socket.write_all(b"\r\n").await.is_err()
            {
                break;
            }
        }
        return;
    }
    let body: Value = serde_json::from_slice(&bytes).unwrap();
    requests.lock().unwrap().push((method.clone(), body));
    if method == "SendUserCascadeMessage" && lose_receipt {
        return;
    }
    let response = match method.as_str() {
        "StartCascade" => json!({"cascadeId":SIDE}),
        "GetCascadeTrajectory" => {
            json!({"trajectory":{"cascadeId":SIDE,"trajectoryType":"CORTEX_TRAJECTORY_TYPE_SIDE_QUESTION",
            "parentReferences":[{"conversationId":"b9e44267-232e-4fa5-9b98-30e152ef5acb","referenceType":"CORTEX_TRAJECTORY_REFERENCE_TYPE_FORK"}]}})
        }
        "SendUserCascadeMessage" | "CancelCascadeInvocation" => json!({}),
        _ => panic!("unexpected method {method}"),
    };
    let response = serde_json::to_vec(&response).unwrap();
    socket.write_all(format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n", response.len()).as_bytes()).await.unwrap();
    socket.write_all(&response).await.unwrap();
}
