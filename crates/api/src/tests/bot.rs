use crate::test_support::bots::service as bots;

use super::*;

mod compatibility;

async fn connect(fixture: &Fixture) -> Socket {
    let mut socket = fixture.socket().await;
    let mut offer = hello();
    offer["capabilities"] = json!(
        ::bot::capabilities::implemented_methods()
            .map(|method| method.name)
            .collect::<Vec<_>>()
    );
    send(&mut socket, offer).await;
    let reply = receive(&mut socket).await;
    assert!(
        reply["info"]["features"]
            .as_array()
            .unwrap()
            .contains(&json!("workspace-bots-v2"))
    );
    assert!(
        !reply["info"]["features"]
            .as_array()
            .unwrap()
            .contains(&json!("workspace-bots-v1"))
    );
    socket
}

#[tokio::test]
async fn installed_bot_rpc_survives_ui_disconnect_and_returns_durable_history() {
    let offline = tempfile::tempdir().unwrap();
    let root = tempfile::tempdir().unwrap();
    let fixture = Fixture::with_services(Services {
        bot: Some(bots(root.path())),
        ..testing::services(offline.path())
    })
    .await;
    let mut socket = connect(&fixture).await;
    let workspace = "wks_0123456789abcdef";
    let created = request(
        &mut socket,
        "bot.setup.request",
        json!({"workspaceId":workspace,"execution":{"provider":"test"}}),
    )
    .await;
    assert_eq!(created["type"], "response");
    let opened = request(
        &mut socket,
        "bot.conversation.open.request",
        json!({"workspaceId":workspace}),
    )
    .await;
    let conversation = opened["result"]["conversation"]["id"].clone();
    let accepted = request(
        &mut socket,
        "bot.message.send.request",
        json!({"workspaceId":workspace,"conversationId":conversation,"messageId":"stable","text":"hello"}),
    )
    .await;
    assert_eq!(accepted["result"]["accepted"], true);
    socket.close(None).await.unwrap();
    let mut restored = connect(&fixture).await;
    let history = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let value = request(
                &mut restored,
                "bot.history.get.request",
                json!({"workspaceId":workspace,"conversationId":conversation}),
            )
            .await;
            if value["result"]["turns"][0]["status"] == "completed" {
                break value;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(history["result"]["turns"][0]["reply"], "Bot answer");
    assert!(!history.to_string().contains("sessionId"));
    restored.close(None).await.unwrap();
    fixture.stop().await;
}
