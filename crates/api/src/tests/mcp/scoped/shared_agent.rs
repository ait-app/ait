//! Exercise the Host policy and the real Codex adapter with its offline app-server fixture.
use super::*;
use crate::connection::rpc;
use crate::guest::{admit_visitor, policy};
use model::share::{Accepted, Outcome, ResourceKind, ShareRole, Visitor};
use uuid::Uuid;

async fn share_agent(scoped: &Scoped, id: &str) -> Visitor {
    let stored = scoped.rpc("share.set.request",json!({
        "resourceKind":"agent","resourceKey":id,"permission":"collaborator","audience":"people"
    })).await;
    let share_id = Uuid::new_v4();
    scoped.fixture.api.share_book().apply(Outcome {
        revision: 1,
        accepted: vec![Accepted {
            share_id,
            resource_kind: ResourceKind::Agent,
            resource_key: id.to_owned(),
            group_id: None,
            setting_id: serde_json::from_value(stored["share"]["settingId"].clone()).unwrap(),
            missing_recipients: vec![],
        }],
        ..Outcome::default()
    });
    Visitor {
        user_id: Uuid::new_v4(),
        owner_id: Some(Uuid::new_v4()),
        display_name: Some("Guest".into()),
        client: None,
        username: None,
        group_id: None,
        share_id,
        resource_kind: ResourceKind::Agent,
        resource_key: id.to_owned(),
        permission: ShareRole::Operate,
    }
}

fn assert_collaborator_methods(info: &ServerInfo) {
    assert!(
        info.implemented_capabilities
            .iter()
            .any(|name| name == "agent.message.send.request")
    );
    assert!(
        !info
            .implemented_capabilities
            .iter()
            .any(|name| name == "agent.get.request")
    );
}

#[tokio::test]
async fn a_live_owner_thread_reopens_without_mcp_before_single_agent_guest_input() {
    let scoped = Scoped::with_injection().await;
    let id = scoped.agent(json!({})).await;
    std::fs::write(
        scoped.cwd.join("native-config.json"),
        r#"{"mcp_servers":{"ait":{"enabled":true},"private":{"enabled":true}}}"#,
    )
    .unwrap();
    let state = &scoped.fixture.api.shared;
    let mut visitor = share_agent(&scoped, &id).await;
    let device_id = Uuid::new_v4();
    visitor.client = Some(Box::new(model::share::VerifiedClient {
        node_id: device_id,
        name: "Phone".into(),
        kind: model::share::ClientKind::Mobile,
    }));
    drop(admit_visitor(state, &visitor).await.unwrap());
    let session = admit_visitor(state, &visitor).await.unwrap();
    assert_collaborator_methods(&policy::server_info(&session, state));
    assert!(state.shares.list().get("timelineVisits").is_none());
    for _ in 0..2 {
        let page = policy::private::execute(
            &session,
            state,
            model::methods::Method::from("agent.timeline.get.request"),
            json!({"agentId":id,"limit":10}),
            policy::private::Private::AgentTimeline,
        )
        .await
        .unwrap();
        assert!(page["agent"].is_null());
        assert_eq!(page["agentRunning"], false);
    }
    let listed = state.shares.list();
    assert_visit(&listed, device_id, &visitor);
    let send = || model::Request {
        id: "input".to_owned(),
        method: "agent.message.send.request".into(),
        params: json!({"agentId":id,"text":"check this","messageId":Uuid::new_v4(),"author":{"kind":"owner"}}),
    };
    let policy::Decision::Forward(request) = policy::request(&session, state, send()).await else {
        panic!("single conversation text should be forwarded");
    };
    let result =
        rpc::execute_observed(state, request.method, request.params, session.actor(), None)
            .await
            .unwrap();
    assert_eq!(result["accepted"], true, "{result}");
    scoped
        .rpc(
            "agent.finish.wait.request",
            json!({"agentId":id,"timeoutMs":10_000}),
        )
        .await;
    let page = policy::private::execute(
        &session,
        state,
        model::methods::Method::from("agent.timeline.get.request"),
        json!({"agentId":id,"limit":10}),
        policy::private::Private::AgentTimeline,
    )
    .await
    .unwrap();
    let input = page["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| &entry["item"])
        .find(|item| item["text"] == "check this")
        .unwrap_or_else(|| panic!("{page}"));
    assert_eq!(input["author"]["kind"], "guest", "{input}");
    assert_eq!(input["author"]["userId"], json!(visitor.user_id));
    assert!(input["author"].get("deviceKind").is_none());
    assert_isolated_resume(&scoped);
    scoped
        .rpc(
            "share.remove.request",
            json!({"resourceKind":"agent","resourceKey":id}),
        )
        .await;
    assert!(session.cancellation().is_cancelled());
    assert!(state.shares.list().get("recentDevices").is_none());
    assert!(
        policy::server_info(&session, state)
            .implemented_capabilities
            .is_empty()
    );
    assert!(state.shares.list().get("timelineVisits").is_none());
    assert!(matches!(
        policy::request(&session, state, send()).await,
        policy::Decision::Refuse(_, model::ErrorCode::Forbidden)
    ));
    drop(session);
    scoped.stop().await;
}

fn assert_visit(listed: &Value, device_id: Uuid, visitor: &Visitor) {
    let visits = listed["timelineVisits"].as_array().unwrap();
    assert_eq!(visits.len(), 1);
    assert_eq!(visits[0]["deviceId"], json!(device_id));
    assert_eq!(visits[0]["deviceName"], "Phone");
    let devices = listed["recentDevices"].as_array().unwrap();
    assert_eq!(devices.len(), 1);
    assert_eq!(devices[0]["deviceId"], json!(device_id));
    assert_eq!(devices[0]["shareId"], json!(visitor.share_id));
    assert_eq!(visits[0]["displayName"], "Guest");
    assert_eq!(visits[0]["shareId"], json!(visitor.share_id));
    assert_eq!(visits[0]["userId"], json!(visitor.user_id));
    assert!(visits[0]["openedAt"].is_string());
}

fn assert_isolated_resume(scoped: &Scoped) {
    let calls: Vec<Value> = std::fs::read_to_string(scoped.cwd.join("native-requests.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let first = calls
        .iter()
        .find(|c| c["method"] == "thread/start")
        .unwrap();
    assert!(first["params"]["config"]["mcp_servers"]["ait"]["url"].is_string());
    let last = calls
        .iter()
        .rfind(|c| c["method"] == "thread/resume")
        .unwrap();
    let servers = &last["params"]["config"]["mcp_servers"];
    assert_eq!(servers["ait"], json!({"enabled":false}));
    assert_eq!(servers["private"], json!({"enabled":false}));
    let turn = calls.iter().rfind(|c| c["method"] == "turn/start").unwrap();
    assert_eq!(turn["pid"], last["pid"]);
    assert_ne!(turn["pid"], first["pid"]);
}
