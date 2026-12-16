//! A caller Agent does not raise its own permissions through MCP: not its mode, not that of
//! the Agents it created, and not by answering its own permission request.

use super::support::{rejected, structured};
use super::*;

impl Scoped {
    /// Start a Codex Agent at `mode` in the root Workspace through the host RPC, which may
    /// write the parent label; `prompt` is sent if given.
    pub(super) async fn agent_at(&self, mode: &str, labels: Value, prompt: Option<&str>) -> String {
        let mut params = json!({"workspaceId":self.workspace,"labels":labels,
            "config":{"provider":"codex","model":"offline-model","cwd":self.cwd,
                "title":"Moded Agent","modeId":mode}});
        if let Some(prompt) = prompt {
            params["initialPrompt"] = json!(prompt);
        }
        let created = self.rpc("agent.create.request", params).await;
        let agent = created["agent"]["id"]
            .as_str()
            .unwrap_or_else(|| panic!("{created}"))
            .to_owned();
        assert_eq!(self.mode(&agent).await, mode, "{created}");
        agent
    }

    /// The mode stored for `agent`.
    async fn mode(&self, agent: &str) -> Value {
        self.rpc("agent.get.request", json!({"agentId":agent}))
            .await["agent"]["currentModeId"]
            .clone()
    }

    /// Create a Codex Agent at `mode` through MCP as `caller` and wait until it is idle.
    async fn child_of(&self, caller: &str, mode: &str) -> String {
        let created = self
            .call(
                TOKEN,
                Some(caller),
                "agent_create",
                json!({"provider":"codex/offline-model","title":"Delegated child",
                    "initialPrompt":"work","settings":{"modeId":mode}}),
            )
            .await;
        let child = structured(&created)["agentId"]
            .as_str()
            .unwrap_or_else(|| panic!("{created}"))
            .to_owned();
        // A caller without an Agent blocks until the turn ends.
        let finished = self
            .call(TOKEN, None, "agent_wait", json!({"agentId":child}))
            .await;
        assert_eq!(structured(&finished)["status"], "idle", "{finished}");
        child
    }
}

/// The text of a tool call that was refused as a result.
fn refusal(response: &Value) -> &str {
    assert_eq!(response["result"]["isError"], true, "{response}");
    response["result"]["content"][0]["text"]
        .as_str()
        .unwrap_or_else(|| panic!("{response}"))
}

/// Assert that `response` refuses a mode or feature change above the caller's mode.
fn raised(response: &Value) {
    let text = refusal(response);
    assert!(
        text.starts_with("An Agent may not raise its own permission mode"),
        "{response}"
    );
}

#[tokio::test]
async fn a_controlled_agent_cannot_raise_its_own_mode() {
    let scoped = Scoped::start().await;
    let agent = scoped.agent_at("auto", json!({}), None).await;

    for (tool, arguments) in [
        (
            "agent_mode_set",
            json!({"agentId":agent,"modeId":"full-access"}),
        ),
        // A prefix resolves to the caller itself; the resolved Agent decides.
        (
            "agent_mode_set",
            json!({"agentId":&agent[..8],"modeId":"full-access"}),
        ),
        // The retired name is the same tool.
        (
            "set_agent_mode",
            json!({"agentId":agent,"modeId":"full-access"}),
        ),
        (
            "agent_update",
            json!({"agentId":agent,"settings":{"modeId":"full-access"}}),
        ),
        (
            "agent_update",
            json!({"agentId":agent,"title":"Must not change",
                "settings":{"modeId":"full-access"}}),
        ),
        (
            "agent_update",
            json!({"agentId":agent,"settings":{"features":{"permissionMode":"bypassPermissions"}}}),
        ),
    ] {
        raised(&scoped.call(TOKEN, Some(&agent), tool, arguments).await);
    }
    let snapshot = scoped
        .rpc("agent.get.request", json!({"agentId":agent}))
        .await;
    assert_eq!(snapshot["agent"]["currentModeId"], "auto", "{snapshot}");
    assert_eq!(snapshot["agent"]["title"], "Moded Agent", "{snapshot}");

    // Keeping its mode and changing what bears no permission stay possible.
    let kept = scoped
        .call(
            TOKEN,
            Some(&agent),
            "agent_mode_set",
            json!({"agentId":agent,"modeId":"auto"}),
        )
        .await;
    assert!(succeeded(&kept), "{kept}");
    let renamed = scoped
        .call(
            TOKEN,
            Some(&agent),
            "agent_update",
            json!({"agentId":agent,"title":"Renamed","labels":{"team":"web"}}),
        )
        .await;
    assert!(succeeded(&renamed), "{renamed}");

    // A call that names no caller Agent is the user's own tooling and is not judged.
    let external = scoped
        .call(
            TOKEN,
            None,
            "agent_mode_set",
            json!({"agentId":agent,"modeId":"full-access"}),
        )
        .await;
    assert!(succeeded(&external), "{external}");
    scoped.stop().await;
}

#[tokio::test]
async fn an_agent_token_holds_its_agent_to_the_rule_whatever_the_caller_header_says() {
    let scoped = Scoped::start().await;
    let agent = scoped.agent_at("auto", json!({}), None).await;
    let unattended = scoped.agent_at("full-access", json!({}), None).await;
    let token = scoped.fixture.agent_token(&agent);
    let secret = token.secret().expose_secret();
    let raise = json!({"agentId":agent,"modeId":"full-access"});

    // Leaving the header out does not turn the Agent into a caller without an Agent.
    raised(
        &scoped
            .call(secret, None, "agent_mode_set", raise.clone())
            .await,
    );
    // Nor does naming an Agent that runs unattended borrow its standing.
    rejected(
        &scoped
            .call(secret, Some(&unattended), "agent_mode_set", raise)
            .await,
        "Caller does not match credential",
    );
    assert_eq!(scoped.mode(&agent).await, "auto");
    scoped.stop().await;
}

#[tokio::test]
async fn a_controlled_agent_cannot_raise_the_agents_it_created() {
    let scoped = Scoped::start().await;
    let parent = scoped.agent_at("auto", json!({}), None).await;
    let child = scoped.child_of(&parent, "auto").await;
    let grandchild = scoped.child_of(&child, "auto").await;

    for descendant in [&child, &grandchild] {
        for (tool, arguments) in [
            (
                "agent_mode_set",
                json!({"agentId":descendant,"modeId":"full-access"}),
            ),
            (
                "agent_update",
                json!({"agentId":descendant,"title":"Must not change",
                    "settings":{"modeId":"full-access"}}),
            ),
            (
                "agent_update",
                json!({"agentId":descendant,
                    "settings":{"features":{"permissionMode":"bypassPermissions"}}}),
            ),
        ] {
            raised(&scoped.call(TOKEN, Some(&parent), tool, arguments).await);
        }
        let snapshot = scoped
            .rpc("agent.get.request", json!({"agentId":descendant}))
            .await;
        assert_eq!(snapshot["agent"]["currentModeId"], "auto", "{snapshot}");
        assert_eq!(snapshot["agent"]["title"], "Delegated child", "{snapshot}");
    }

    // An Agent outside the caller's lineage is not judged by this rule.
    let stranger = scoped.agent_at("auto", json!({}), None).await;
    let steered = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_mode_set",
            json!({"agentId":stranger,"modeId":"full-access"}),
        )
        .await;
    assert!(succeeded(&steered), "{steered}");
    scoped.stop().await;
}

#[tokio::test]
async fn a_controlled_agent_keeps_delegating_within_its_own_mode() {
    let scoped = Scoped::start().await;
    let parent = scoped.agent_at("auto", json!({}), None).await;
    let child = scoped.child_of(&parent, "auto").await;
    // A child the user raised above its parent may be brought back down by the parent.
    let raised_child = scoped
        .agent_at("full-access", json!({"ait.agent.parent-id":parent}), None)
        .await;

    for (tool, arguments) in [
        ("agent_get", json!({"agentId":child})),
        ("agent_activity_read", json!({"agentId":child})),
        ("agent_prompt", json!({"agentId":child,"prompt":"continue"})),
        ("agent_mode_set", json!({"agentId":child,"modeId":"auto"})),
        (
            "agent_update",
            json!({"agentId":child,"title":"Renamed","settings":{"modeId":"auto"}}),
        ),
        (
            "agent_mode_set",
            json!({"agentId":raised_child,"modeId":"full-access"}),
        ),
        (
            "agent_mode_set",
            json!({"agentId":raised_child,"modeId":"auto"}),
        ),
    ] {
        let response = scoped.call(TOKEN, Some(&parent), tool, arguments).await;
        assert!(succeeded(&response), "{tool}: {response}");
    }
    let lowered = scoped
        .rpc("agent.get.request", json!({"agentId":raised_child}))
        .await;
    assert_eq!(lowered["agent"]["currentModeId"], "auto", "{lowered}");
    scoped.stop().await;
}

#[tokio::test]
async fn an_unattended_agent_configures_itself_and_its_descendants() {
    let scoped = Scoped::start().await;
    let parent = scoped.agent_at("full-access", json!({}), None).await;
    let peer = scoped.child_of(&parent, "full-access").await;
    let child = scoped.child_of(&parent, "auto").await;
    assert_eq!(scoped.mode(&peer).await, "full-access");

    let raised_child = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_mode_set",
            json!({"agentId":child,"modeId":"full-access"}),
        )
        .await;
    assert_eq!(
        structured(&raised_child)["configuredModeId"],
        "full-access",
        "{raised_child}"
    );
    // Lowering itself is its own decision, and ends its standing to raise anything.
    let lowered = scoped
        .call(
            TOKEN,
            Some(&parent),
            "agent_mode_set",
            json!({"agentId":parent,"modeId":"auto"}),
        )
        .await;
    assert!(succeeded(&lowered), "{lowered}");
    assert_eq!(scoped.mode(&parent).await, "auto");
    raised(
        &scoped
            .call(
                TOKEN,
                Some(&parent),
                "agent_mode_set",
                json!({"agentId":parent,"modeId":"full-access"}),
            )
            .await,
    );
    scoped.stop().await;
}

#[tokio::test]
async fn an_agent_cannot_answer_its_own_permission_request() {
    let scoped = Scoped::start().await;
    let asker = scoped
        .agent_at("auto", json!({}), Some("permit-command"))
        .await;
    scoped.awaiting_permission(&asker).await;
    let pending = scoped
        .rpc("agent.get.request", json!({"agentId":asker}))
        .await["agent"]["pendingPermissions"][0]["id"]
        .clone();
    let answer =
        |agent: &str| json!({"agentId":agent,"requestId":pending,"response":{"behavior":"allow"}});

    for (tool, target) in [
        ("permission_respond", asker.as_str()),
        ("permission_respond", &asker[..8]),
        ("respond_to_permission", asker.as_str()),
    ] {
        let refused = scoped.call(TOKEN, Some(&asker), tool, answer(target)).await;
        assert!(
            refusal(&refused).starts_with("An Agent may not answer a permission request"),
            "{refused}"
        );
    }
    let still = scoped
        .rpc("agent.get.request", json!({"agentId":asker}))
        .await;
    assert_eq!(
        still["agent"]["pendingPermissions"][0]["id"], pending,
        "{still}"
    );

    // Another Agent answering it is the delegation that already existed.
    let reviewer = scoped.agent_at("auto", json!({}), None).await;
    let answered = scoped
        .call(TOKEN, Some(&reviewer), "permission_respond", answer(&asker))
        .await;
    assert_eq!(structured(&answered)["requestId"], pending, "{answered}");
    scoped.stop().await;
}
