//! Tool calls a sibling Host sends over a peer session: the receiving Host's rules for them.

use model::peer::{Identity, Request};
use relay::hub::bridge::{LocalApi, PeerRefusal};
use uuid::Uuid;

use super::support::reserved;
use super::*;
use crate::connection::bridge::InProcess;
use crate::mcp::peer::{PARENT_AGENT_LABEL, PARENT_SERVER_LABEL, serve};

/// The local parent label a remote parent must never be recorded under.
const LOCAL_PARENT_LABEL: &str = "ait.agent.parent-id";

pub(super) fn caller_host() -> Identity {
    Identity {
        host_id: Uuid::new_v4(),
        server_id: Uuid::new_v4(),
        name: "Workstation".to_owned(),
    }
}

pub(super) fn request(tool: &str, arguments: Value, caller: Option<&str>) -> Request {
    Request {
        tool: tool.to_owned(),
        arguments,
        caller: caller.map(str::to_owned),
    }
}

/// An `agent_create` a peer may send: placed in Workspace `workspace`.
fn create_in(workspace: &str) -> Value {
    json!({"workspaceId":workspace,"provider":"codex/offline-model","title":"Remote child",
        "initialPrompt":"work"})
}

fn refused(result: &Result<Value, PeerRefusal>, message: &str) {
    assert_eq!(
        *result,
        Err(PeerRefusal::Failed {
            code: -32602,
            message: message.to_owned()
        })
    );
}

/// The id of the Agent a successful `agent_create` result reports.
fn created_agent(result: &Value) -> &str {
    assert_eq!(result["isError"], false, "{result}");
    result["structuredContent"]["agentId"]
        .as_str()
        .unwrap_or_else(|| panic!("{result}"))
}

/// The refusal of a peer call this Host cannot run now.
fn busy(message: &str) -> Result<Value, PeerRefusal> {
    Err(PeerRefusal::Failed {
        code: -32_002,
        message: message.to_owned(),
    })
}

/// The text of a tool result that failed, as a peer receives it.
fn failure(result: Result<Value, PeerRefusal>) -> String {
    let result = result.expect("a tool result");
    assert_eq!(result["isError"], true, "{result}");
    result["content"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("{result}"))
        .to_owned()
}

impl Scoped {
    async fn configure(&self, mcp: Value) {
        self.rpc("daemon.config.set.request", json!({"config":{"mcp":mcp}}))
            .await;
    }

    pub(super) async fn accept_peers(&self) {
        self.configure(json!({"acceptPeers":true})).await;
    }

    pub(super) async fn peer(
        &self,
        from: &Identity,
        request: Request,
    ) -> Result<Value, PeerRefusal> {
        serve(&self.fixture.api.shared, from, request).await
    }

    async fn agent_count(&self) -> usize {
        let listed = self.call(TOKEN, None, "agent_list", json!({})).await;
        structured(&listed)["agents"]
            .as_array()
            .unwrap_or_else(|| panic!("{listed}"))
            .len()
    }

    pub(super) async fn agent_labels(&self, agent: &str) -> Value {
        self.rpc("agent.get.request", json!({"agentId":agent}))
            .await["agent"]["labels"]
            .clone()
    }
}

#[tokio::test]
async fn a_peer_creates_an_agent_with_its_remote_parent_labels() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = caller_host();
    let mut arguments = create_in(&scoped.workspace);
    arguments["labels"] = json!({"team":"remote"});

    let created = scoped
        .peer(&from, request("agent_create", arguments, Some("a-1")))
        .await
        .expect("a tool result");

    let agent = created_agent(&created);
    assert_eq!(
        created["content"][0]["text"],
        created["structuredContent"].to_string(),
        "the result has the shape of a local tools/call result"
    );
    let labels = scoped.agent_labels(agent).await;
    assert_eq!(labels[PARENT_SERVER_LABEL], from.server_id.to_string());
    assert_eq!(labels[PARENT_AGENT_LABEL], "a-1");
    assert_eq!(labels["team"], "remote", "the peer's own labels are kept");
    assert!(labels.get(LOCAL_PARENT_LABEL).is_none(), "{labels}");

    // Through the Hub bridge, without a calling Agent or with an empty id: no parent is recorded.
    let bridge = InProcess::new(&scoped.fixture.api.shared);
    for caller in [None, Some("")] {
        let orphan = bridge
            .peer(
                &from,
                request("agent_create", create_in(&scoped.workspace), caller),
            )
            .await
            .expect("a tool result");
        let labels = scoped.agent_labels(created_agent(&orphan)).await;
        for label in [PARENT_SERVER_LABEL, PARENT_AGENT_LABEL, LOCAL_PARENT_LABEL] {
            assert!(labels.get(label).is_none(), "{caller:?} {label}: {labels}");
        }
    }
    scoped.stop().await;
}

#[tokio::test]
async fn peers_are_confined_to_their_rules() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = caller_host();
    let created = scoped.agent_count().await;

    // Only current names of tools marked for peers.
    for tool in [
        "schedule_create",
        "host_list",
        "permission_respond",
        "create_agent",
    ] {
        refused(
            &scoped.peer(&from, request(tool, json!({}), None)).await,
            "Unknown or unavailable tool",
        );
    }
    // No second hop, and the host credential's schema without Bot-only arguments.
    let mut second_hop = create_in(&scoped.workspace);
    second_hop["hostId"] = json!(Uuid::new_v4());
    let mut ticket = create_in(&scoped.workspace);
    ticket["ticketId"] = json!("ticket");
    let mut parentage = create_in(&scoped.workspace);
    parentage["callerAgentId"] = json!("a-1");
    for arguments in [second_hop, ticket, parentage] {
        refused(
            &scoped
                .peer(&from, request("agent_create", arguments, Some("a-1")))
                .await,
            "Arguments do not match the tool input schema",
        );
    }
    refused(
        &scoped
            .peer(&from, request("agent_list", json!({"hostId":"x"}), None))
            .await,
        "Arguments do not match the tool input schema",
    );

    // Nothing to inherit placement from.
    let mut unplaced = create_in(&scoped.workspace);
    unplaced.as_object_mut().unwrap().remove("workspaceId");
    let text = failure(
        scoped
            .peer(&from, request("agent_create", unplaced, Some("a-1")))
            .await,
    );
    assert!(text.contains("workspaceId"), "{text}");
    let mut directory = create_in(&scoped.workspace);
    directory["cwd"] = json!(scoped.cwd);
    let text = failure(
        scoped
            .peer(&from, request("agent_create", directory, Some("a-1")))
            .await,
    );
    assert!(text.contains("cwd"), "{text}");
    let text = failure(
        scoped
            .peer(
                &from,
                request("workspace_create", json!({"isolation":"worktree"}), None),
            )
            .await,
    );
    assert!(
        text.contains("path") && text.contains("projectId"),
        "{text}"
    );

    // Labels in Ait's and Paseo's namespaces are written by this Host only.
    for labels in [
        json!({"ait.x":"1"}),
        json!({"paseo.parent-agent-id":"x"}),
        json!({PARENT_AGENT_LABEL:"x"}),
    ] {
        let mut arguments = create_in(&scoped.workspace);
        arguments["labels"] = labels;
        let text = failure(
            scoped
                .peer(&from, request("agent_create", arguments, Some("a-1")))
                .await,
        );
        assert_eq!(text, model::ErrorCode::Forbidden.message());
    }
    assert_eq!(scoped.agent_count().await, created, "nothing was created");

    // An explicit source is enough to create a Workspace.
    let workspace = scoped
        .peer(
            &from,
            request(
                "workspace_create",
                json!({"isolation":"local","path":scoped.other_cwd}),
                None,
            ),
        )
        .await
        .expect("a tool result");
    assert_eq!(workspace["isError"], false, "{workspace}");
    scoped.stop().await;
}

#[tokio::test]
async fn a_host_that_stopped_accepting_refuses_established_peers() {
    let scoped = Scoped::start().await;
    let from = caller_host();
    let create = || request("agent_create", create_in(&scoped.workspace), Some("a-1"));
    let created = scoped.agent_count().await;

    assert_eq!(
        scoped.peer(&from, create()).await,
        Err(PeerRefusal::Disabled),
        "a new Host does not accept"
    );
    scoped.accept_peers().await;
    scoped.configure(json!({"enabled":false})).await;
    assert_eq!(
        scoped.peer(&from, create()).await,
        Err(PeerRefusal::Disabled),
        "a disabled MCP endpoint accepts no peers"
    );
    scoped.configure(json!({"enabled":true})).await;
    scoped.configure(json!({"acceptPeers":false})).await;
    assert_eq!(
        scoped
            .peer(&from, request("agent_list", json!({}), None))
            .await,
        Err(PeerRefusal::Disabled),
        "acceptance ends with the setting, whatever the center last heard"
    );
    assert_eq!(scoped.agent_count().await, created, "nothing was created");
    scoped.stop().await;
}

#[tokio::test]
async fn a_peer_is_refused_rather_than_queued_when_the_call_budget_is_full() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let connections = scoped.fixture.api.shared.connections.clone();
    let held = connections
        .clone()
        .try_acquire_many_owned(u32::try_from(connections.available_permits()).unwrap())
        .expect("every call permit");

    assert_eq!(
        scoped
            .peer(&caller_host(), request("agent_list", json!({}), None))
            .await,
        busy("MCP request budget exhausted"),
        "not -32000, which tells the caller the call ran and its reply was too large"
    );
    let local = scoped.call(TOKEN, None, "agent_list", json!({})).await;
    assert_eq!(
        local["error"],
        json!({"code":-32_000,"message":"MCP request budget exhausted"}),
        "the MCP route keeps its own code: {local}"
    );
    drop(held);
    scoped.stop().await;
}

#[tokio::test]
async fn a_draining_host_tells_peers_it_cannot_run_their_calls() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    scoped.fixture.api.begin_shutdown();

    assert_eq!(
        scoped
            .peer(
                &caller_host(),
                request("agent_create", create_in(&scoped.workspace), Some("a-1")),
            )
            .await,
        busy("Server is draining")
    );
    scoped.stop().await;
}

#[tokio::test]
async fn nobody_else_writes_the_parent_labels() {
    let scoped = Scoped::start().await;
    let agent = scoped.agent(json!({})).await;
    let created = scoped.agent_count().await;
    // Current and retired names alike; `update_agent` also renames `name` to `title`.
    for (create_tool, update_tool) in [
        ("agent_create", "agent_update"),
        ("create_agent", "update_agent"),
    ] {
        for label in [PARENT_SERVER_LABEL, PARENT_AGENT_LABEL] {
            let mut create = create_in(&scoped.workspace);
            create["labels"] = json!({label:"x"});
            reserved(&scoped.call(TOKEN, None, create_tool, create).await);
            reserved(
                &scoped
                    .call(
                        TOKEN,
                        None,
                        update_tool,
                        json!({"agentId":agent,"labels":{label:"x"}}),
                    )
                    .await,
            );
        }
    }
    assert_eq!(scoped.agent_count().await, created, "nothing was created");
    assert!(
        scoped
            .agent_labels(&agent)
            .await
            .get(PARENT_AGENT_LABEL)
            .is_none(),
        "the refused update changed nothing"
    );
    scoped.stop().await;
}

async fn peer_ok(scoped: &Scoped, from: &Identity, tool: &str, args: Value) -> Value {
    let reply = scoped
        .peer(from, request(tool, args, None))
        .await
        .expect(tool);
    assert_eq!(reply["isError"], false, "{tool}: {reply}");
    reply
}

#[tokio::test]
async fn a_peer_refuses_bad_terminal_and_file_placement() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = caller_host();
    let agent = scoped.agent(json!({})).await;

    for (tool, args) in [
        ("terminal_create", json!({})),
        ("file_list", json!({})),
        ("file_read", json!({"path":"a.txt"})),
        (
            "file_list",
            json!({"workspaceId":scoped.other,"agentId":agent}),
        ),
        (
            "file_list",
            json!({"workspaceId":scoped.workspace,"cwd":scoped.other_cwd}),
        ),
    ] {
        let text = failure(scoped.peer(&from, request(tool, args, None)).await);
        assert!(!text.is_empty(), "{tool}");
    }

    refused(
        &scoped
            .peer(
                &from,
                request(
                    "file_list",
                    json!({"workspaceId":scoped.workspace,"hostId":"x"}),
                    None,
                ),
            )
            .await,
        "Arguments do not match the tool input schema",
    );
    scoped.stop().await;
}

#[tokio::test]
async fn a_peer_runs_terminals_with_agent_or_cwd_placement() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = caller_host();
    let agent = scoped.agent(json!({})).await;

    // Must strip agentId before terminal.create.request.
    let created_term = peer_ok(
        &scoped,
        &from,
        "terminal_create",
        json!({"agentId":agent,"name":"dbg"}),
    )
    .await;
    let terminal_id = created_term["structuredContent"]["terminal"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let listed_terms = peer_ok(&scoped, &from, "terminal_list", json!({"agentId":agent})).await;
    assert_eq!(
        listed_terms["structuredContent"]["terminals"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    peer_ok(
        &scoped,
        &from,
        "terminal_send",
        json!({"terminalId":terminal_id,"keys":"echo hi","literal":true,"submit":true}),
    )
    .await;
    peer_ok(
        &scoped,
        &from,
        "terminal_capture",
        json!({"terminalId":terminal_id}),
    )
    .await;
    peer_ok(
        &scoped,
        &from,
        "terminal_kill",
        json!({"terminalId":terminal_id}),
    )
    .await;
    peer_ok(&scoped, &from, "terminal_create", json!({"cwd":scoped.cwd})).await;
    scoped.stop().await;
}

async fn seed_and_check_file_listing(scoped: &Scoped, from: &Identity, agent: &str) {
    let created = peer_ok(
        scoped,
        from,
        "file_create",
        json!({"workspaceId":scoped.workspace,"path":"sub/hello.txt","kind":"file","content":"line1\nline2\nline3\n","createParents":true}),
    )
    .await;
    assert_eq!(created["structuredContent"]["path"], "sub/hello.txt");

    let listed = peer_ok(
        scoped,
        from,
        "file_list",
        json!({"workspaceId":scoped.workspace,"path":"sub","offset":0,"limit":1}),
    )
    .await;
    assert_eq!(
        listed["structuredContent"]["entries"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(listed["structuredContent"]["total"], 1);

    let searched = peer_ok(
        scoped,
        from,
        "file_search",
        json!({"agentId":agent,"query":"hello"}),
    )
    .await;
    assert!(
        searched["structuredContent"]["entries"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["path"] == "sub/hello.txt"),
        "{searched}"
    );
}

#[tokio::test]
async fn a_peer_reads_edits_and_deletes_workspace_files() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = caller_host();
    let agent = scoped.agent(json!({})).await;
    seed_and_check_file_listing(&scoped, &from, &agent).await;

    let read = peer_ok(
        &scoped,
        &from,
        "file_read",
        json!({"cwd":scoped.cwd,"path":"sub/hello.txt","offset":1,"limit":2}),
    )
    .await;
    assert_eq!(read["structuredContent"]["content"], "line1\nline2\n");
    assert_eq!(read["structuredContent"]["nextOffset"], 3);
    let rev = read["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_owned();

    let conflict_write = scoped
        .peer(
            &from,
            request(
                "file_write",
                json!({"workspaceId":scoped.workspace,"path":"sub/hello.txt","content":"overwrite"}),
                None,
            ),
        )
        .await
        .expect("file_write conflict");
    assert_eq!(conflict_write["isError"], true, "{conflict_write}");
    assert_eq!(conflict_write["structuredContent"]["conflict"], true);

    let edited = peer_ok(
        &scoped,
        &from,
        "file_edit",
        json!({"workspaceId":scoped.workspace,"path":"sub/hello.txt","oldText":"line2","newText":"LINE2","expectedRevision":rev}),
    )
    .await;
    assert_eq!(edited["structuredContent"]["replacements"], 1);
    let rev2 = edited["structuredContent"]["revision"]
        .as_str()
        .unwrap()
        .to_owned();

    peer_ok(
        &scoped,
        &from,
        "file_write",
        json!({"workspaceId":scoped.workspace,"path":"sub/hello.txt","content":"final\n","expectedRevision":rev2}),
    )
    .await;
    let renamed = peer_ok(
        &scoped,
        &from,
        "file_rename",
        json!({"workspaceId":scoped.workspace,"path":"sub/hello.txt","name":"bye.txt"}),
    )
    .await;
    assert_eq!(renamed["structuredContent"]["renamedPath"], "sub/bye.txt");
    peer_ok(
        &scoped,
        &from,
        "file_delete",
        json!({"workspaceId":scoped.workspace,"path":"sub/bye.txt"}),
    )
    .await;
    scoped.stop().await;
}

#[tokio::test]
async fn peer_refuses_mutating_terminal_and_file_calls_on_read_only_workspace() {
    let scoped = Scoped::start().await;
    scoped.accept_peers().await;
    let from = caller_host();
    let created = scoped
        .call(
            TOKEN,
            None,
            "workspace_create",
            json!({"isolation":"readonly","path":scoped.other_cwd}),
        )
        .await;
    let sealed = structured(&created)["workspace"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    let ro_agent = scoped
        .agent_in(&sealed, &scoped.other_cwd, json!({}), None)
        .await;
    let ro_term = scoped.terminal(&sealed, &scoped.other_cwd).await;
    std::fs::write(
        std::path::Path::new(&scoped.other_cwd).join("doc.txt"),
        "hello",
    )
    .unwrap();

    for (tool, args) in [
        ("terminal_create", json!({"workspaceId":sealed})),
        ("terminal_create", json!({"agentId":ro_agent})),
        (
            "terminal_send",
            json!({"terminalId":ro_term,"keys":"ls","submit":true}),
        ),
        ("terminal_kill", json!({"terminalId":ro_term})),
        (
            "file_write",
            json!({"workspaceId":sealed,"path":"doc.txt","content":"no"}),
        ),
        (
            "file_edit",
            json!({"agentId":ro_agent,"path":"doc.txt","oldText":"hello","newText":"no"}),
        ),
        (
            "file_create",
            json!({"workspaceId":sealed,"path":"new.txt","kind":"file"}),
        ),
        (
            "file_rename",
            json!({"workspaceId":sealed,"path":"doc.txt","name":"nope.txt"}),
        ),
        (
            "file_delete",
            json!({"workspaceId":sealed,"path":"doc.txt"}),
        ),
    ] {
        let text = failure(scoped.peer(&from, request(tool, args, None)).await);
        assert!(text.contains("read-only"), "{tool}: {text}");
    }

    // Reads still succeed on a read-only workspace.
    for (tool, args) in [
        ("terminal_list", json!({"workspaceId":sealed})),
        ("file_list", json!({"workspaceId":sealed})),
        ("file_read", json!({"workspaceId":sealed,"path":"doc.txt"})),
    ] {
        let ok = scoped
            .peer(&from, request(tool, args, None))
            .await
            .expect(tool);
        assert_eq!(ok["isError"], false, "{tool}: {ok}");
    }
    scoped.stop().await;
}
