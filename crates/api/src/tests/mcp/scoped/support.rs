//! Served API fixture for Bot and subtree credentials on the Agent MCP route.

use std::collections::{BTreeMap, BTreeSet};
use std::os::unix::fs::symlink;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

use ::bot::mcp::Scopes;
use ::bot::ports::Executor;
use ::bot::service::Bots;
use domain::ConversationId;
use domain::bot::{AgentOwner, BOT_SCOPE_LABEL, BotState};
use model::agent_wait::{Observed, WaitObserver};
use model::bot::Store;
use model::peer::Peers;
use persistence::storage::bot::FileStore;
use provider::ports::mcp_scope::{McpAccess, McpScopes, McpSubject};
use provider::service::agent_manager::AgentManager;
use provider::service::bot_execution::Action;

use super::*;
use crate::connection::rpc;
use crate::testing::{self, Pty, Registries};

/// Hidden Agent identity the simulated Bot conversation was opened with.
pub(super) const BOT_SESSION: &str = "bot-hidden-session";

/// Every read the API reported to the notices component: waiter, target and what it saw.
#[derive(Debug, Default)]
pub(super) struct Reads(Mutex<Vec<(String, String, Observed)>>);

impl Reads {
    /// The reads reported so far, oldest first.
    pub(super) fn taken(&self) -> Vec<(String, String, Observed)> {
        std::mem::take(&mut *self.0.lock().unwrap())
    }
}

impl WaitObserver for Reads {
    fn observed(&self, waiter: &str, target: &str, seen: Observed) {
        self.0
            .lock()
            .unwrap()
            .push((waiter.to_owned(), target.to_owned(), seen));
    }
}

/// Bot native sessions: without [`Turns::run`] every turn fails to open; with it, turns stay
/// running until [`Turns::release`] and then complete with a reply.
#[derive(Debug, Default)]
pub(super) struct Turns {
    run: AtomicBool,
    released: AtomicBool,
}

impl Turns {
    /// Let Bot turns open and run, holding each one running until [`Turns::release`].
    pub(super) fn run(&self) {
        self.run.store(true, Ordering::SeqCst);
    }

    /// Let every running and later Bot turn complete.
    pub(super) fn release(&self) {
        self.released.store(true, Ordering::SeqCst);
    }
}

#[async_trait::async_trait]
impl Executor for Turns {
    async fn execute(&self, _: AgentOwner, action: Action) -> Result<Value, model::ErrorCode> {
        if !self.run.load(Ordering::SeqCst) {
            return Ok(json!({"status":"idle","lastMessage":null}));
        }
        Ok(match action {
            Action::Create { .. } => json!({"created":true,"instructionDelivery":"system_prompt"}),
            Action::Status { .. } | Action::Poll { .. } if self.released.load(Ordering::SeqCst) => {
                json!({"status":"idle","lastMessage":"reported"})
            }
            Action::Status { .. } | Action::Poll { .. } => json!({"status":"running"}),
            Action::Send { .. }
            | Action::Release { .. }
            | Action::Close { .. }
            | Action::Cancel { .. }
            | Action::Permission { .. } => json!({}),
        })
    }
}

/// A served API with Bot, schedule, terminal, metadata and offline Codex provider services.
///
/// The Bot's root Workspace is a Git checkout in its own project; `other` is an unrelated
/// Workspace in a second project that no scoped credential may reach.
pub(super) struct Scoped {
    pub(super) fixture: Fixture,
    pub(super) scopes: Arc<Scopes>,
    /// The served Bot service, for feeding notifications as the daemon does.
    pub(super) bots: Bots,
    /// The Bot service's native sessions.
    pub(super) turns: Arc<Turns>,
    /// What the API reported that waiting Agents read.
    pub(super) reads: Arc<Reads>,
    /// Mark fixture terminal processes naturally exited without closing their retained screens.
    pub(super) terminal_exited: Arc<AtomicBool>,
    store: Arc<FileStore>,
    pub(super) workspace: String,
    pub(super) cwd: PathBuf,
    pub(super) other: String,
    pub(super) other_cwd: PathBuf,
    _root: tempfile::TempDir,
}

/// Initialize `directory` as a Git checkout with one commit, so worktrees can branch off it.
fn git_checkout(directory: &std::path::Path) {
    for arguments in [
        &["init", "--quiet", "--initial-branch=main"][..],
        &[
            "-c",
            "user.name=Ait",
            "-c",
            "user.email=ait@example.invalid",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "--quiet",
            "--allow-empty",
            "--message=initial",
        ],
    ] {
        let status = std::process::Command::new("git")
            .args(arguments)
            .current_dir(directory)
            .status()
            .unwrap();
        assert!(status.success(), "git {arguments:?}");
    }
}

fn session_mcp(
    data: &std::path::Path,
    listener: &TcpListener,
    scopes: &Arc<Scopes>,
    tokens: Arc<AgentTokens>,
) -> provider::service::agent_mcp::AgentMcp {
    provider::service::agent_mcp::AgentMcp::new(
        listener.local_addr().unwrap(),
        tokens,
        Arc::new(
            persistence::storage::daemon_config::FileDaemonConfigStore::with_defaults(
                data.join("config.json"),
            ),
        ),
    )
    .with_scopes(scopes.clone())
}

/// Offline Codex Agents recorded in `registries`, with session injection through `mcp`.
fn provider(
    base: &std::path::Path,
    registries: &Registries,
    mcp: Option<provider::service::agent_mcp::AgentMcp>,
) -> provider::Service {
    let data = base.join("data");
    let codex = base.join("codex");
    symlink(
        std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../provider/codex/tests/fixtures/codex_app_server.py"),
        &codex,
    )
    .unwrap();
    let mut manager = AgentManager::new(Box::new(registries.agents.clone())).with_timeline(
        provider::storage::timeline::Timeline::open(&data.join("timeline.sqlite3")).unwrap(),
    );
    if let Some(mcp) = mcp {
        manager = manager.with_agent_mcp(mcp);
    }
    provider_builtin::configured(&data, |name| {
        (name == "AIT_SERVER_CODEX_BIN").then(|| codex.clone().into_os_string())
    })
    .register(&mut manager)
    .unwrap();
    testing::provider(base, registries, manager)
}

impl Scoped {
    pub(super) async fn start() -> Self {
        Self::start_as("stable", None).await
    }

    /// Start with `server_id` as this daemon's id and, when given, `peers` answering for the
    /// account's sibling Hosts in place of the Hub link.
    pub(super) async fn start_as(server_id: &str, peers: Option<Arc<dyn Peers>>) -> Self {
        Self::start_inner(server_id, peers, false).await
    }

    /// Enable session injection for tests that check the actual native launch configuration.
    pub(super) async fn with_injection() -> Self {
        Self::start_inner("stable", None, true).await
    }

    async fn start_inner(server_id: &str, peers: Option<Arc<dyn Peers>>, inject: bool) -> Self {
        let root = tempfile::tempdir().unwrap();
        // Canonical paths keep macOS temporary directories under `/var` consistent.
        let base = root.path().canonicalize().unwrap();
        let data = base.join("data");
        let cwd = base.join("work");
        let other_cwd = base.join("elsewhere");
        for directory in [&data, &cwd, &other_cwd] {
            std::fs::create_dir_all(directory).unwrap();
        }
        git_checkout(&cwd);
        let registries = Registries::new(&data);
        let directory = testing::directory(&data, &registries);
        let open = |path: &PathBuf| {
            directory
                .open_workspace(path.to_str().unwrap(), "2026-11-06T00:00:00Z")
                .unwrap()
                .workspace_id
        };
        let (workspace, other) = (open(&cwd), open(&other_cwd));
        let scopes = Scopes::new();
        let store = Arc::new(FileStore::new(data.join("bots")));
        let turns = Arc::new(Turns::default());
        let bots = testing::bots(store.clone(), &registries, turns.clone(), scopes.clone());
        let pty = Pty::default();
        let terminal_exited = pty.exited.clone();
        let reads = Arc::new(Reads::default());
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let tokens = AgentTokens::new();
        let mcp = inject.then(|| session_mcp(&data, &listener, &scopes, tokens.clone()));
        let mut api = Api::new(
            listener.local_addr().unwrap(),
            server_id.to_owned(),
            "instance".to_owned(),
            TOKEN.into(),
            Services {
                browser: ::browser::broker::Broker::default(),
                bot: bots.clone(),
                filesystem: testing::filesystem(&data),
                metadata: testing::metadata(&data, &registries, directory),
                provider: provider(&base, &registries, mcp),
                schedule: testing::schedules(&data),
                terminal: testing::terminals(&registries, pty),
                voice: ::voice::service::Speech::new(None, None, None),
                wait_observer: Some(reads.clone()),
            },
        )
        .unwrap()
        .with_agent_tokens(tokens)
        .unwrap();
        if let Some(peers) = peers {
            api = api.with_peers(peers);
        }
        Self {
            fixture: Fixture::serve(listener, api),
            scopes,
            bots,
            turns,
            reads,
            terminal_exited,
            store,
            workspace,
            cwd,
            other,
            other_cwd,
            _root: root,
        }
    }

    pub(super) async fn rpc(&self, method: &str, params: Value) -> Value {
        rpc::execute(
            &self.fixture.api.shared,
            model::methods::Method::from(method),
            params,
        )
        .await
        .unwrap_or_else(|error| panic!("{method}: {error:?}"))
    }

    /// Set up the Workspace Bot with `permissions` (`null` keeps the defaults).
    pub(super) async fn setup(&self, permissions: Value) {
        let mut params = json!({"workspaceId":self.workspace,"execution":{"provider":"codex"}});
        if !permissions.is_null() {
            params["permissions"] = permissions;
        }
        self.rpc("bot.setup.request", params).await;
    }

    pub(super) async fn permissions(&self, permissions: Value) {
        self.rpc(
            "bot.permissions.update.request",
            json!({"workspaceId":self.workspace,"permissions":permissions}),
        )
        .await;
    }

    pub(super) async fn bot(&self, method: &str) {
        self.rpc(method, json!({"workspaceId":self.workspace}))
            .await;
    }

    /// Simulate opening the current Bot's hidden Agent of a conversation it does not have,
    /// which reads and reaches only what it started, like an external conversation (ADR-280).
    pub(super) fn bot_credential(&self) -> String {
        self.bot_credential_in(ConversationId::generate())
    }

    /// Open the owner's conversation and simulate opening its hidden Agent, which reaches
    /// every Agent in scope.
    pub(super) async fn owner_credential(&self) -> String {
        self.bot_credential_in(self.conversation().await)
    }

    /// Open the current Bot's `owner` conversation and return its id.
    pub(super) async fn conversation(&self) -> ConversationId {
        let opened = self
            .rpc(
                "bot.conversation.open.request",
                json!({"workspaceId":self.workspace}),
            )
            .await;
        serde_json::from_value(opened["conversation"]["id"].clone()).unwrap()
    }

    /// Simulate opening the current Bot's hidden Agent of `conversation`.
    pub(super) fn bot_credential_in(&self, conversation: ConversationId) -> String {
        self.bot_credential_of(&self.workspace, conversation)
    }

    /// Simulate opening the hidden session of `conversation` for the Bot of `workspace`.
    pub(super) fn bot_credential_of(
        &self,
        workspace: &str,
        conversation: ConversationId,
    ) -> String {
        let bot = self
            .store
            .catalog()
            .unwrap()
            .bots
            .into_iter()
            .find(|bot| {
                bot.workspace_id == workspace && !matches!(bot.state, BotState::Retired { .. })
            })
            .unwrap();
        let owner = serde_json::to_value(AgentOwner {
            bot_id: bot.id,
            conversation_id: conversation,
            workspace_id: workspace.to_owned(),
        })
        .unwrap();
        self.issue(BOT_SESSION, true, Some(&owner), &BTreeMap::new())
    }

    /// Simulate opening the native session of Bot-scoped Agent `agent_id`.
    pub(super) fn subtree_credential(&self, agent_id: &str) -> String {
        let labels = BTreeMap::from([(BOT_SCOPE_LABEL.to_owned(), self.workspace.clone())]);
        self.issue(agent_id, false, None, &labels)
    }

    /// Simulate opening the native session of Agent `agent_id` with the labels it was created
    /// with, as the provider does when it starts the session.
    pub(super) async fn session_credential(&self, agent_id: &str) -> String {
        let agent = self
            .rpc("agent.get.request", json!({"agentId":agent_id}))
            .await;
        let labels: BTreeMap<String, String> =
            serde_json::from_value(agent["agent"]["labels"].clone()).unwrap();
        self.issue(agent_id, false, None, &labels)
    }

    fn issue(
        &self,
        agent_id: &str,
        internal: bool,
        owner: Option<&Value>,
        labels: &BTreeMap<String, String>,
    ) -> String {
        match self.scopes.access(&McpSubject {
            agent_id,
            internal,
            owner,
            labels,
        }) {
            McpAccess::Scoped { token, .. } => token.expose_secret().to_owned(),
            other => panic!("expected a scoped credential, got {other:?}"),
        }
    }

    /// Start an Agent in the root Workspace through the host RPC, outside MCP label rules.
    pub(super) async fn agent(&self, labels: Value) -> String {
        self.agent_in(&self.workspace, &self.cwd, labels, None)
            .await
    }

    /// Start an Agent in `workspace` at `cwd` through the host RPC, sending `prompt` if given.
    pub(super) async fn agent_in(
        &self,
        workspace: &str,
        cwd: &std::path::Path,
        labels: Value,
        prompt: Option<&str>,
    ) -> String {
        let mut params = json!({"workspaceId":workspace,"labels":labels,
            "config":{"provider":"codex","model":"offline-model","cwd":cwd,
                "title":"Scoped Agent"}});
        if let Some(prompt) = prompt {
            params["initialPrompt"] = json!(prompt);
        }
        let created = self.rpc("agent.create.request", params).await;
        created["agent"]["id"]
            .as_str()
            .unwrap_or_else(|| panic!("{created}"))
            .to_owned()
    }

    /// Start a terminal in `workspace` at `cwd` through the host RPC.
    pub(super) async fn terminal(&self, workspace: &str, cwd: &std::path::Path) -> String {
        let created = self
            .rpc(
                "terminal.create.request",
                json!({"workspaceId":workspace,"cwd":cwd}),
            )
            .await;
        created["terminal"]["id"]
            .as_str()
            .unwrap_or_else(|| panic!("{created}"))
            .to_owned()
    }

    pub(super) async fn subtree_agent(&self) -> String {
        self.agent(json!({BOT_SCOPE_LABEL:self.workspace})).await
    }

    pub(super) async fn post(
        &self,
        bearer: &str,
        caller: Option<&str>,
        method: &str,
        params: Value,
    ) -> reqwest::Response {
        let mut request = reqwest::Client::builder()
            .no_proxy()
            .build()
            .unwrap()
            .post(self.fixture.url(crate::mcp::PATH))
            .bearer_auth(bearer)
            .header("accept", "application/json, text/event-stream")
            .json(&json!({"jsonrpc":"2.0","id":1,"method":method,"params":params}));
        if let Some(caller) = caller {
            request = request.header("x-ait-agent-id", caller);
        }
        request.send().await.unwrap()
    }

    pub(super) async fn call(
        &self,
        bearer: &str,
        caller: Option<&str>,
        tool: &str,
        arguments: Value,
    ) -> Value {
        self.post(
            bearer,
            caller,
            "tools/call",
            json!({"name":tool,"arguments":arguments}),
        )
        .await
        .json()
        .await
        .unwrap()
    }

    pub(super) async fn tools(&self, bearer: &str) -> BTreeSet<String> {
        let listed: Value = self
            .post(bearer, None, "tools/list", json!({}))
            .await
            .json()
            .await
            .unwrap();
        listed["result"]["tools"]
            .as_array()
            .unwrap_or_else(|| panic!("{listed}"))
            .iter()
            .map(|tool| tool["name"].as_str().unwrap().to_owned())
            .collect()
    }

    pub(super) async fn listing_status(&self, bearer: &str) -> StatusCode {
        self.post(bearer, None, "tools/list", json!({}))
            .await
            .status()
    }

    pub(super) async fn stop(self) {
        self.fixture.stop().await;
    }
}

pub(super) fn succeeded(response: &Value) -> bool {
    response["result"]["isError"] == false
}

pub(super) fn rejected(response: &Value, message: &str) {
    assert_eq!(response["error"]["code"], -32602, "{response}");
    assert_eq!(response["error"]["message"], message, "{response}");
}

pub(super) fn codex_modes(modes: &[&str]) -> Value {
    json!({"groups":["observe","agents","stop","schedules"],"modes":{"codex":modes}})
}

/// Assert that a tool call failed with the scope violation message.
pub(super) fn forbidden(response: &Value) {
    assert_eq!(response["result"]["isError"], true, "{response}");
    assert_eq!(
        response["result"]["content"][0]["text"],
        model::ErrorCode::Forbidden.message(),
        "{response}"
    );
}

/// Assert that a host-credential call was refused for naming a reserved label.
pub(super) fn reserved(response: &Value) {
    rejected(
        response,
        "Labels starting with ait. or paseo. are written by Ait only",
    );
}

/// The structured tool result of a successful call.
pub(super) fn structured(response: &Value) -> &Value {
    assert!(succeeded(response), "{response}");
    &response["result"]["structuredContent"]
}
