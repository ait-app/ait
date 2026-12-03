//! Agent wait notices through the real daemon: an Agent that created another one through MCP is
//! woken by one `agent_notice` input when that Agent finishes, also across a daemon restart.

use super::super::transport::{Socket, connect, receive, request};
use super::*;

/// What an observer of the waiter's timeline calls; `bot.ticket.answer.request` marks a client
/// that knows the newer input origins, so the notice keeps its origin.
const OBSERVER: &[&str] = &[
    "agent.timeline.set_subscription.request",
    "agent.timeline.get.request",
    "bot.ticket.answer.request",
];

const WAITERS: &str = "ait.agent.waiters";

/// Create an idle Agent whose first turn has ended.
async fn idle_agent(client: &Client, cwd: &std::path::Path) -> String {
    let created = client
        .tool(
            "agent_create",
            json!({"provider":"codex/offline-model","cwd":cwd,"title":"Waiting parent",
                "initialPrompt":"hello"}),
            None,
        )
        .await;
    let id = created["agentId"].as_str().unwrap().to_owned();
    assert_eq!(
        client.tool("agent_wait", json!({"agentId":id}), None).await["status"],
        "idle"
    );
    id
}

/// Have Agent `parent` create a child through MCP, which registers it as the child's waiter.
async fn notified_child(client: &Client, parent: &str) -> String {
    let created = client
        .tool(
            "agent_create",
            json!({"provider":"codex/offline-model","title":"Notifying child",
                "initialPrompt":"child task"}),
            Some(parent),
        )
        .await;
    assert_eq!(created["notifies"], true, "{created}");
    let child = created["agentId"].as_str().unwrap().to_owned();
    assert_eq!(
        created["agent"]["labels"][WAITERS],
        json!([parent]).to_string(),
        "{created}"
    );
    child
}

/// Subscribe an observer to the timeline of Agent `id`.
async fn observe(address: &str, id: &str) -> Socket {
    let mut observer = connect(address, OBSERVER).await;
    let subscribed = request(
        &mut observer,
        "agent.timeline.set_subscription.request",
        json!({"agentIds":[id]}),
    )
    .await;
    assert_eq!(subscribed["type"], "response", "{subscribed}");
    observer
}

fn is_notice(item: &Value) -> bool {
    item["type"] == "user_message" && item["origin"]["kind"] == "agent_notice"
}

/// The `agent_notice` input a timeline event of Agent `id` streams, if it streams one.
fn streamed_notice(event: &Value, id: &str) -> Option<Value> {
    let item = &event["params"]["event"]["item"];
    (event["type"] == "event" && event["params"]["agentId"] == id && is_notice(item))
        .then(|| item.clone())
}

/// Every `agent_notice` input in the timeline of Agent `id`, then those streamed to the
/// subscribed `observer` while it waited for the page.
async fn notices(observer: &mut Socket, id: &str) -> (Vec<Value>, Vec<Value>) {
    let mut streamed = Vec::new();
    let mut page = request(
        observer,
        "agent.timeline.get.request",
        json!({"agentId":id,"limit":0}),
    )
    .await;
    while page["type"] == "event" {
        streamed.extend(streamed_notice(&page, id));
        page = receive(observer).await;
    }
    let listed = page["result"]["entries"]
        .as_array()
        .unwrap_or_else(|| panic!("{page}"))
        .iter()
        .map(|entry| entry["item"].clone())
        .filter(is_notice)
        .collect();
    (listed, streamed)
}

/// The first `agent_notice` input of Agent `id`, already in its timeline or streamed to the
/// subscribed `observer`, once its notice turn has ended.
async fn notice_turn(client: &Client, observer: &mut Socket, id: &str) -> Value {
    let (listed, streamed) = notices(observer, id).await;
    let notice = match listed.into_iter().chain(streamed).next() {
        Some(notice) => notice,
        None => loop {
            if let Some(notice) = streamed_notice(&receive(observer).await, id) {
                break notice;
            }
        },
    };
    let turn = client.tool("agent_wait", json!({"agentId":id}), None).await;
    assert_eq!(turn["status"], "idle", "{turn}");
    // The offline Codex echoes its input: this turn ran on the notice.
    assert!(
        turn["lastMessage"]
            .as_str()
            .is_some_and(|reply| reply.starts_with("Echo: <ait-input kind=\"agent_notice\">")),
        "{turn}"
    );
    notice
}

/// Read Agent `child` until its waiters label is gone; the notices component removes it just
/// after the waiter admitted the notice. Removing the label pushes no event to wait for, so
/// this is a bounded spin of at most 1000 reads.
async fn released(client: &Client, child: &str) {
    for _ in 0..1000 {
        let read = client
            .tool("agent_get", json!({"agentId":child}), None)
            .await;
        if read["snapshot"]["labels"].get(WAITERS).is_none() {
            return;
        }
    }
    panic!("{child} kept its waiters");
}

fn assert_finished(notice: &Value, child: &str) {
    let text = notice["text"].as_str().unwrap();
    assert!(text.contains(child), "{text}");
    assert!(text.contains("finished"), "{text}");
    assert!(text.contains("Echo: child task"), "{text}");
}

#[tokio::test]
async fn a_waiting_agent_is_woken_when_its_child_finishes() {
    let NativeFixture { root, cwd, path } = NativeFixture::new();
    let log = root.path().join("server.log");
    let mut process = start_with_path(&root.path().join("state"), &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let client = Client::new(&address);
    let parent = idle_agent(&client, &cwd).await;
    let mut observer = observe(&address, &parent).await;

    let child = notified_child(&client, &parent).await;

    let notice = notice_turn(&client, &mut observer, &parent).await;
    assert_finished(&notice, &child);
    released(&client, &child).await;
    assert_eq!(notices(&mut observer, &parent).await.0.len(), 1);
    terminate(&mut process).await;
}

#[tokio::test]
async fn a_notice_survives_a_daemon_restart() {
    let NativeFixture { root, cwd, path } = NativeFixture::new();
    let state = root.path().join("state");
    let log = root.path().join("server.log");
    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let client = Client::new(&address);
    let parent = idle_agent(&client, &cwd).await;
    let child = notified_child(&client, &parent).await;
    // Without a caller this wait neither registers nor counts as the parent reading the end.
    assert_eq!(
        client
            .tool("agent_wait", json!({"agentId":child}), None)
            .await["status"],
        "idle"
    );
    // Stop within the notice's quiet period: the notice exists only in memory, the
    // registration only on the child's record.
    let read = client
        .tool("agent_get", json!({"agentId":child}), None)
        .await;
    assert!(read["snapshot"]["labels"].get(WAITERS).is_some(), "{read}");
    terminate(&mut process).await;

    let mut process = start_with_path(&state, &log, Some(&path));
    let address = ready(&mut process, &log).await;
    let client = Client::new(&address);
    let mut observer = observe(&address, &parent).await;
    let notice = notice_turn(&client, &mut observer, &parent).await;
    assert_finished(&notice, &child);
    released(&client, &child).await;
    assert_eq!(notices(&mut observer, &parent).await.0.len(), 1);
    terminate(&mut process).await;
}
