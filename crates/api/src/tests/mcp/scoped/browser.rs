//! Browser discovery and execution through the same MCP and WebSocket routes as an Agent.
use super::*;

#[tokio::test]
async fn browser_tools_follow_live_opt_in_and_route_only_the_callers_workspace() {
    let scoped = Scoped::start().await;
    let agent = scoped.agent(json!({})).await;
    let issued = scoped.fixture.agent_token(&agent);
    let token = issued.secret().expose_secret();
    assert!(!scoped.tools(token).await.contains("browser_click"));
    scoped
        .rpc(
            "daemon.config.set.request",
            json!({"config":{"browserTools":{"enabled":true}}}),
        )
        .await;
    let tools = scoped.tools(token).await;
    assert_eq!(
        tools
            .iter()
            .filter(|name| name.starts_with("browser_"))
            .count(),
        23
    );
    scoped.setup(Value::Null).await;
    assert!(
        !scoped
            .tools(&scoped.bot_credential())
            .await
            .contains("browser_snapshot")
    );
    let missing = scoped
        .call(TOKEN, None, "browser_list_tabs", json!({}))
        .await;
    assert_eq!(missing["result"]["isError"], true);
    let unavailable = scoped
        .call(token, Some(&agent), "browser_list_tabs", json!({}))
        .await;
    assert_eq!(
        unavailable["result"]["structuredContent"]["error"]["code"],
        "browser_no_host"
    );
    let forged = scoped
        .call(
            token,
            Some(&agent),
            "browser_list_tabs",
            json!({"workspaceId":scoped.other}),
        )
        .await;
    assert_eq!(forged["error"]["code"], -32602);
    let mut socket = screenshot_host(&scoped.fixture).await;
    let tab = "11111111-1111-4111-8111-111111111111";
    let desktop = async {
        let event = receive(&mut socket).await;
        assert_eq!(event["params"]["workspaceId"], scoped.workspace);
        assert_eq!(event["params"]["agentId"], agent);
        assert_eq!(event["params"]["command"]["args"]["browserId"], tab);
        let screenshot = json!({
            "command":"screenshot", "browserId":tab, "width":1, "height":1,
            "mimeType":"image/png", "dataBase64":"AQID"
        });
        let reply = json!({
            "type":"response", "method":"browser.automation.execute.response",
            "request_id":event["params"]["requestId"], "params":{"ok":true,"result":screenshot}
        });
        send(&mut socket, reply).await;
    };
    let (image, ()) = tokio::join!(
        scoped.call(
            token,
            Some(&agent),
            "browser_screenshot",
            json!({"browserId":tab})
        ),
        desktop
    );
    assert_eq!(image["result"]["content"][1]["type"], "image");
    assert_eq!(image["result"]["content"][1]["data"], "AQID");
    scoped
        .rpc(
            "daemon.config.set.request",
            json!({"config":{"browserTools":{"enabled":false}}}),
        )
        .await;
    let closed = scoped
        .call(
            token,
            Some(&agent),
            "browser_screenshot",
            json!({"browserId":tab}),
        )
        .await;
    assert_eq!(closed["error"]["code"], -32602);
    drop(socket);
    scoped.stop().await;
}

async fn screenshot_host(fixture: &Fixture) -> Socket {
    let mut socket = fixture.socket().await;
    let mut offer = hello();
    offer["capabilities"] = json!([
        "browser.host.register.request",
        "browser.automation.execute.response",
        "subscription.release.request"
    ]);
    send(&mut socket, offer).await;
    receive(&mut socket).await;
    request(
        &mut socket,
        "browser.host.register.request",
        json!({"hostKind":"desktop","workspaceScoped":true,"supportedCommands":["screenshot"]}),
    )
    .await;
    socket
}
