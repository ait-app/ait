use crate::{DeepSeekHarnessClient, PROVIDER};
use axum::{
    Json, Router,
    extract::{
        State, WebSocketUpgrade,
        ws::{Message, WebSocket},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use domain::agent_runtime::StoredAgentConfig;
use futures_util::{SinkExt, StreamExt};
use provider_core::ports::agent_session::{AgentSession, AgentSessionSpec, AgentTurnEvent};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
};
use tokio::{sync::broadcast, task::JoinHandle};

#[derive(Clone)]
struct Host {
    cwd: String,
    requests: Arc<Mutex<Vec<Value>>>,
    /// Signalled after each recorded request.
    received: Arc<tokio::sync::Notify>,
    frames: broadcast::Sender<Value>,
    records: Arc<Mutex<Vec<Value>>>,
    sessions: Arc<Mutex<Value>>,
    snapshot_fields: Arc<Mutex<Value>>,
    presets: Arc<Mutex<Value>>,
    balance: Arc<Mutex<Value>>,
    replies: Arc<Mutex<BTreeMap<String, Value>>>,
    failure: Arc<Mutex<Option<(String, String)>>>,
    /// Event logs of sessions forked from the seeded `session`, by id.
    forks: Arc<Mutex<BTreeMap<String, Vec<Value>>>>,
}

pub(super) struct Fixture {
    directory: tempfile::TempDir,
    server: JoinHandle<()>,
    host: Host,
    pub(super) client: DeepSeekHarnessClient,
    pub(super) spec: AgentSessionSpec,
}

impl Fixture {
    pub(super) async fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        let cwd = directory.path().to_str().unwrap().to_owned();
        let host = Host {
            cwd: cwd.clone(),
            presets: Arc::new(Mutex::new(
                json!({"presets":[{"id":"team/review.v2","name":"Team review","isDefault":true},{"id":"broken","broken":"missing plugin","isDefault":false}]}),
            )),
            requests: Arc::default(),
            received: Arc::default(),
            records: Arc::new(Mutex::new(vec![
                json!({"type":"event","event":{"seq":0,"type":"permission/preset","time":1_700_000_000_000_i64,"data":{"preset":"workspace-write"}}}),
            ])),
            frames: broadcast::channel(128).0,
            sessions: Arc::new(Mutex::new(Value::Null)),
            snapshot_fields: Arc::new(Mutex::new(json!({}))),
            balance: Arc::new(Mutex::new(json!({"status":"ready",
                "value":[{"currency":"CNY","balance":"12.34"}],
                "bonusWallets":[{"currency":"USD","balance":"0.50"}]}))),
            replies: Arc::default(),
            failure: Arc::default(),
            forks: Arc::default(),
        };
        let app = Router::new()
            .route("/", get(auth))
            .route("/api/remote.mux", get(upgrade))
            .route("/api/{*endpoint}", post(rpc))
            .with_state(host.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            axum::serve(listener, app).await.unwrap();
        });
        let program = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("tests/fixtures/deepseek_harness_native.sh");
        let mut client = DeepSeekHarnessClient::new(program);
        client.environment = BTreeMap::from([
            ("AIT_DSH_FIXTURE_PORT".into(), port.to_string()),
            ("DSH_HOME".into(), cwd.clone()),
            (
                "AIT_DSH_FIXTURE_ARGS".into(),
                directory.path().join("dsh.args").to_str().unwrap().into(),
            ),
            (
                "AIT_DSH_FIXTURE_PATCHES".into(),
                directory
                    .path()
                    .join("patches.jsonl")
                    .to_str()
                    .unwrap()
                    .into(),
            ),
        ])
        .try_into()
        .unwrap();
        Self {
            directory,
            server,
            host,
            client,
            spec: AgentSessionSpec {
                provider: PROVIDER.into(),
                cwd,
                config: StoredAgentConfig::default(),
                confinement: None,
                prompt_suggestions: false,
                workspace_id: None,
            },
        }
    }

    /// Directory owning the launcher's argument and overlay records.
    pub(super) fn root(&self) -> &std::path::Path {
        self.directory.path()
    }
    pub(super) fn set_presets(&self, roster: Value) {
        *self.host.presets.lock().unwrap() = roster;
    }
    pub(super) fn seed_records(&self, records: Vec<Value>) {
        *self.host.records.lock().unwrap() = records;
    }
    /// Serve `records` as the event log of the forked session `id`.
    pub(super) fn seed_fork(&self, id: &str, records: Vec<Value>) {
        self.host.forks.lock().unwrap().insert(id.into(), records);
    }
    pub(super) fn set_sessions(&self, rows: Value) {
        *self.host.sessions.lock().unwrap() = rows;
    }
    pub(super) fn set_snapshot_fields(&self, fields: Value) {
        *self.host.snapshot_fields.lock().unwrap() = fields;
    }
    pub(super) fn set_balance(&self, balance: Value) {
        *self.host.balance.lock().unwrap() = balance;
    }
    pub(super) fn reply(&self, method: &str, value: Value) {
        self.host
            .replies
            .lock()
            .unwrap()
            .insert(method.into(), value);
    }
    pub(super) fn clear_reply(&self, method: &str) {
        self.host.replies.lock().unwrap().remove(method);
    }
    pub(super) fn fail(&self, method: &str, scenario: &str) {
        *self.host.failure.lock().unwrap() = Some((method.into(), scenario.into()));
    }
    pub(super) fn history(&self, seq: u64, kind: &str, data: Value) {
        let mut frame = json!({"type":"item","streamId":"history","value":{"type":"event","event":{"seq":seq,"type":kind,"time":1_700_000_000_000_u64+seq}}});
        frame["value"]["event"]["data"] = data;
        self.host
            .records
            .lock()
            .unwrap()
            .push(frame["value"].clone());
        self.send(frame);
    }
    pub(super) fn interaction(&self, frame: Value) {
        let mut envelope = json!({"type":"item","streamId":"events"});
        envelope["value"] = frame;
        self.send(envelope);
    }
    pub(super) fn send(&self, frame: Value) {
        self.host.frames.send(frame).unwrap();
    }
    /// Wait until the Host has received a request for `method`.
    pub(super) async fn requested(&self, method: &str) {
        tokio::time::timeout(std::time::Duration::from_secs(5), async {
            loop {
                let received = self.host.received.notified();
                if !self.requests(method).is_empty() {
                    return;
                }
                received.await;
            }
        })
        .await
        .expect("native request should arrive");
    }
    pub(super) fn requests(&self, method: &str) -> Vec<Value> {
        self.host
            .requests
            .lock()
            .unwrap()
            .iter()
            .filter(|request| request["method"] == method)
            .map(|request| request["payload"]["args"].clone())
            .collect()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.server.abort();
        let _ = self.directory.path();
    }
}

async fn auth() -> impl IntoResponse {
    (
        StatusCode::SEE_OTHER,
        [
            ("set-cookie", "dsh=fixture; HttpOnly; SameSite=Strict"),
            ("location", "/"),
        ],
    )
}
async fn upgrade(State(host): State<Host>, headers: HeaderMap, ws: WebSocketUpgrade) -> Response {
    if headers.get("cookie").and_then(|value| value.to_str().ok()) != Some("dsh=fixture") {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |socket| stream(socket, host))
}
async fn stream(socket: WebSocket, host: Host) {
    let (mut writer, mut reader) = socket.split();
    let mut frames = host.frames.subscribe();
    loop {
        let value = tokio::select! {
            received=reader.next()=> {
                let Some(Ok(Message::Text(text)))=received else { break; };
                let request:Value=serde_json::from_str(&text).unwrap();
                if request["type"] == "cancel" { continue; }
                host.requests.lock().unwrap().push(json!({
                    "method":request["endpoint"],"payload":request["payload"]}));
                let value=match request["endpoint"].as_str() {
                    Some("$events")=>json!({"type":"ready","clientId":"client"}),
                    Some("session/follow")=>snapshot(&host, request["payload"]["args"]["request"]["address"]["sessionId"].as_str().unwrap_or("session")),
                    Some("session/control")=>json!({"type":"baseline","value":{"projections":{}}}),
                    _=>break,
                };
                json!({"type":"item","streamId":request["streamId"],"value":value})
            },
            frame=frames.recv()=>{ let Ok(frame)=frame else { break; }; frame }
        };
        if writer
            .send(Message::Text(value.to_string().into()))
            .await
            .is_err()
        {
            break;
        }
    }
}
async fn rpc(State(host): State<Host>, headers: HeaderMap, Json(request): Json<Value>) -> Response {
    if headers.get("cookie").and_then(|value| value.to_str().ok()) != Some("dsh=fixture") {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    host.requests.lock().unwrap().push(request.clone());
    host.received.notify_waiters();
    let failure = host.failure.lock().unwrap().clone();
    if let Some((method, scenario)) = failure
        && request["method"] == method
    {
        match scenario.as_str() {
            "404" => return StatusCode::NOT_FOUND.into_response(),
            "401" => return (StatusCode::UNAUTHORIZED, "fixture-secret").into_response(),
            "500" => return (StatusCode::INTERNAL_SERVER_ERROR, "fixture-secret").into_response(),
            "malformed" => return "fixture-secret".into_response(),
            "missing" => return Json(json!({"type":"server-response","rpcId":request["rpcId"],"result":{"ok":true}})).into_response(),
            "correlation" => return Json(json!({"type":"server-response","rpcId":"wrong","result":{"ok":true,"value":null}})).into_response(),
            "rejected" => return Json(json!({"type":"server-response","rpcId":request["rpcId"],"result":{"ok":false,"error":{"message":"fixture-secret"}}})).into_response(),
            "large" => return "x".repeat(2 * 1024 * 1024 + 1).into_response(),
            "timeout" => tokio::time::sleep(std::time::Duration::from_secs(2)).await,
            _ => panic!("unknown fixture scenario"),
        }
    }
    let reply = host
        .replies
        .lock()
        .unwrap()
        .get(request["method"].as_str().unwrap())
        .cloned();
    if let Some(value) = reply {
        return Json(json!({"type":"server-response","rpcId":request["rpcId"],"result":{"ok":true,"value":value}})).into_response();
    }
    let value = match request["method"].as_str() {
        Some("agentPresets/list") => host.presets.lock().unwrap().clone(),
        Some("settings/describe") => {
            json!({"namespaces":[{"ns":"llm-deepseek","value":{"apiKeyEnv":"DEEPSEEK_API_KEY"}}]})
        }
        Some("credentials/describe") => {
            json!({"DEEPSEEK_API_KEY":{"configured":false,"writable":true}})
        }
        Some("account/getBalance") => host.balance.lock().unwrap().clone(),
        Some("permissionPresets/catalog") => {
            json!({"options":[{"value":"read-only","name":"Read only"},{"value":"workspace-write","name":"Workspace write"},{"value":"custom-policy","name":"Custom policy"}]})
        }
        Some("session/list") => session_list(&host),
        Some("session/projections") => {
            let snapshot = snapshot(
                &host,
                request["payload"]["args"]["request"]["sessionId"]
                    .as_str()
                    .unwrap(),
            );
            json!({"asOfSeq":snapshot["cursor"],
                "values":snapshot["projections"]["values"]})
        }
        Some("models/catalog" | "session/modelCatalog") => {
            json!({"default":{"provider":"local","model":"test"},"groups":[{"id":"local","name":"Local","models":[{"id":"test","name":"Test","reasoning":{"defaultEffort":"low","efforts":[{"id":"low","name":"Low"},{"id":"high","name":"High"}]}}]}]})
        }
        Some("session/events" | "session/page") => {
            let args = &request["payload"]["args"]["request"];
            let before = args["beforeSeq"].as_u64().unwrap_or_else(|| {
                u64::try_from(args["throughSeq"].as_i64().unwrap() + 1).unwrap()
            });
            page(
                &records(&host, args["address"]["sessionId"].as_str().unwrap()),
                before,
            )
        }
        Some("session/fork") => fork(&host, &request["payload"]["args"]["request"]),
        Some("session/create") => create(&host, &request["payload"]["args"]["request"]),
        Some("session/selectModel") => {
            let mut model = request["payload"]["args"]["request"].clone();
            model.as_object_mut().unwrap().remove("sessionId");
            json!({"selected":model})
        }
        Some("commands/execute") => json!({"result":{"kind":"success"}}),
        Some("session/prompt" | "session/cancel") => json!({"accepted":true}),
        // DSH returns JavaScript undefined, so JSON serialization omits `value`.
        Some("$events/result") => {
            return Json(
                json!({"type":"server-response","rpcId":request["rpcId"],"result":{"ok":true}}),
            )
            .into_response();
        }
        Some("session/attachment") => {
            json!({"attachment":{"attachmentId":"image","mediaType":"image/png"},"data":"aGVsbG8="})
        }
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    Json(json!({"type":"server-response","rpcId":request["rpcId"],"result":{"ok":true,"value":value}})).into_response()
}

pub(super) async fn next(session: &mut dyn AgentSession) -> AgentTurnEvent {
    next_within(session, std::time::Duration::from_secs(5)).await
}

pub(super) async fn next_within(
    session: &mut dyn AgentSession,
    limit: std::time::Duration,
) -> AgentTurnEvent {
    tokio::time::timeout(limit, async {
        loop {
            if let Some(event) = session.poll_turn().unwrap() {
                return event;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("native event should arrive")
}

fn session_list(host: &Host) -> Value {
    let sessions = host.sessions.lock().unwrap().clone();
    if !sessions.is_null() {
        return json!({"items":sessions});
    }
    let snapshot = snapshot(host, "session");
    let mut items = vec![json!({"sessionId":snapshot["header"]["id"],
        "cwd":snapshot["header"]["cwd"],"origin":snapshot["header"]["origin"],
        "parentSessionId":snapshot["header"]["parentSession"],
        "updatedAt":1_700_000_000_000_i64,"blank":false})];
    items.extend(host.forks.lock().unwrap().keys().map(|id| {
        json!({"sessionId":id,"cwd":host.cwd,"parentSessionId":"session",
            "updatedAt":1_700_000_000_000_i64,"blank":false})
    }));
    json!({"items":items})
}

/// Create like DSH: reuse a blank session, but answer a started one with a new session.
fn create(host: &Host, request: &Value) -> Value {
    let preset = &request["agentPreset"];
    if preset.is_string() {
        host.snapshot_fields.lock().unwrap()["projections"] = json!({"values":{
            "agentPreset":preset,"permissions":{"currentValue":"workspace-write"},
            "modelSelection":{"next":null}}});
    }
    let started = session_list(host)["items"]
        .as_array()
        .unwrap()
        .iter()
        .any(|item| item["sessionId"] == request["sessionId"] && item["blank"] == false);
    let id = if started {
        "minted"
    } else {
        request["sessionId"].as_str().unwrap_or("session")
    };
    json!({"sessionId":id,"agentPreset":preset})
}

/// Fork like DSH: copy the inclusive prefix, then mark its inherited end of seed.
fn fork(host: &Host, request: &Value) -> Value {
    let at = request["atSeq"].as_u64().unwrap();
    let mut child: Vec<Value> = records(host, request["sessionId"].as_str().unwrap())
        .into_iter()
        .take_while(|record| record["event"]["seq"].as_u64().unwrap() <= at)
        .collect();
    child.push(
        json!({"type":"event","event":{"seq":at+1,"type":"session/end-seed",
        "time":child.last().unwrap()["event"]["time"],"data":{"inherited":true}}}),
    );
    host.forks.lock().unwrap().insert("fork".into(), child);
    json!({"sessionId":"fork"})
}

/// The event log of a forked session, or the seeded log for any other id.
fn records(host: &Host, id: &str) -> Vec<Value> {
    host.forks
        .lock()
        .unwrap()
        .get(id)
        .cloned()
        .unwrap_or_else(|| host.records.lock().unwrap().clone())
}

fn page(records: &[Value], before: u64) -> Value {
    let end = records
        .iter()
        .position(|r| r["event"]["seq"].as_u64().unwrap() >= before)
        .unwrap_or(records.len());
    let start = end.saturating_sub(2);
    json!({"records":records[start..end],"hasMore":start>0})
}
fn snapshot(host: &Host, id: &str) -> Value {
    let records = records(host, id);
    let cut = records
        .last()
        .map_or(-1, |r| r["event"]["seq"].as_i64().unwrap());
    let page = page(&records, u64::try_from(cut + 1).unwrap());
    let mut snapshot = json!({"type":"snapshot","header":{"id":id,"cwd":host.cwd,"createdAt":1_700_000_000_000_i64},"cursor":cut,"records":page["records"],"hasMore":page["hasMore"],"projections":{"values":{"permissions":{"options":[{"value":"read-only","name":"Read only"},{"value":"workspace-write","name":"Workspace write"},{"value":"danger-full-access","name":"Full access"}],"currentValue":"workspace-write"},"modelSelection":{"next":null}}}});
    snapshot.as_object_mut().unwrap().extend(
        host.snapshot_fields
            .lock()
            .unwrap()
            .as_object()
            .unwrap()
            .clone(),
    );
    snapshot
}
