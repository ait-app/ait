use std::collections::VecDeque;
use std::sync::{Arc, Mutex};

use provider_core::ports::agent_session::AgentTurnEvent;
use provider_core::protocol::prompt::{AgentPrompt, PromptImage};
use provider_native::images::ImageStore;
use serde_json::json;

use super::*;
use crate::acp::projection::{PendingSteer, Projection};

#[test]
fn projection_emits_steered_user_message_only_when_pending_and_flushes_assistant_first() {
    let dir = TempDir::new().unwrap();
    let images = ImageStore::new(dir.path().to_path_buf());
    let steers = Arc::new(Mutex::new(VecDeque::new()));
    let mut projection = Projection::new("turn-1", images)
        .with_session("sess-1")
        .with_pending_steers(steers.clone());

    // Initial prompt echo is ignored when no steer is pending.
    projection
        .update(&json!({
            "sessionUpdate": "user_message_chunk",
            "content": { "type": "text", "text": "initial prompt" }
        }))
        .unwrap();
    assert!(projection.stream.events.is_empty());

    // Stream assistant text with native step ID, then receive a steered prompt.
    projection
        .update(&json!({
            "sessionUpdate": "agent_message_chunk",
            "messageId": "step-3",
            "content": { "type": "text", "text": "working " }
        }))
        .unwrap();
    steers.lock().unwrap().push_back(PendingSteer {
        client_message_id: Some("client-steer-1".to_owned()),
        text: "change course".to_owned(),
        image_sources: vec!["/images/red.png".to_owned()],
    });
    // An unrelated user_message_chunk while a steer is pending must not corrupt matching.
    projection
        .update(&json!({
            "sessionUpdate": "user_message_chunk",
            "content": { "type": "text", "text": "unrelated noise" }
        }))
        .unwrap();
    projection
        .update(&json!({
            "sessionUpdate": "user_message_chunk",
            "content": { "type": "text", "text": "change course" }
        }))
        .unwrap();
    projection
        .update(&json!({
            "sessionUpdate": "agent_message_chunk",
            "messageId": "step-5",
            "content": { "type": "text", "text": "done" }
        }))
        .unwrap();
    projection.finish(false);

    let timeline: Vec<_> = projection
        .stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(item) => Some(item),
            _ => None,
        })
        .collect();
    assert_eq!(timeline.len(), 3);
    assert_eq!(timeline[0].key, "native:antigravity:sess-1:step-3");
    assert_eq!(timeline[0].item["type"], "assistant_message");
    assert_eq!(
        timeline[0].item["messageId"],
        "native:antigravity:sess-1:step-3"
    );
    assert_eq!(timeline[1].item["type"], "user_message");
    assert_eq!(timeline[1].item["text"], "change course");
    assert_eq!(timeline[1].item["clientMessageId"], "client-steer-1");
    assert_eq!(timeline[1].item["imageSources"], json!(["/images/red.png"]));
    assert_eq!(timeline[2].key, "native:antigravity:sess-1:step-5");
    assert!(steers.lock().unwrap().is_empty());
}

#[test]
fn image_only_steer_flushes_preceding_assistant_message_and_preserves_sources() {
    let dir = TempDir::new().unwrap();
    let images = ImageStore::new(dir.path().to_path_buf());
    let mut projection = Projection::new("turn-img", images).with_session("sess-img");

    projection
        .update(&json!({
            "sessionUpdate": "agent_message_chunk",
            "messageId": "step-2",
            "content": { "type": "text", "text": "waiting on timer" }
        }))
        .unwrap();
    projection.emit_steered_user_message(
        "",
        &["/images/only.png".to_owned()],
        Some("img-only-1"),
        None,
    );
    projection
        .update(&json!({
            "sessionUpdate": "agent_message_chunk",
            "messageId": "step-4",
            "content": { "type": "text", "text": "saw red" }
        }))
        .unwrap();
    projection.finish(false);

    let timeline: Vec<_> = projection
        .stream
        .events
        .iter()
        .filter_map(|event| match event {
            AgentTurnEvent::Timeline(item) => Some(item),
            _ => None,
        })
        .collect();
    assert_eq!(timeline.len(), 3);
    assert_eq!(timeline[0].item["type"], "assistant_message");
    assert_eq!(timeline[0].item["text"], "waiting on timer");
    assert_eq!(timeline[1].item["type"], "user_message");
    assert_eq!(timeline[1].item["text"], "");
    assert_eq!(timeline[1].item["clientMessageId"], "img-only-1");
    assert_eq!(
        timeline[1].item["imageSources"],
        json!(["/images/only.png"])
    );
    assert_eq!(timeline[2].item["type"], "assistant_message");
    assert_eq!(timeline[2].item["text"], "saw red");
}

#[test]
fn live_and_replay_projections_share_canonical_keys_for_native_step_messages() {
    let dir = TempDir::new().unwrap();
    let images = ImageStore::new(dir.path().to_path_buf());
    let mut live = Projection::new("live-uuid", images.clone()).with_session("sess-42");
    let mut replay = Projection::new("replay-1", images).with_session("sess-42");

    let updates = [
        json!({
            "sessionUpdate": "tool_call",
            "toolCallId": "call-7",
            "name": "run_command",
            "status": "in_progress",
            "rawInput": { "CommandLine": "echo hi" }
        }),
        json!({
            "sessionUpdate": "tool_call_update",
            "toolCallId": "call-7",
            "status": "completed",
            "rawOutput": "hi"
        }),
        json!({
            "sessionUpdate": "agent_message_chunk",
            "messageId": "step-9",
            "content": { "type": "text", "text": "all set" }
        }),
    ];
    for update in &updates {
        live.update(update).unwrap();
        replay.update(update).unwrap();
    }
    live.finish(false);
    replay.finish(false);

    let keys = |projection: &Projection| {
        projection
            .stream
            .events
            .iter()
            .filter_map(|event| match event {
                AgentTurnEvent::Timeline(item) => Some(item.key.clone()),
                _ => None,
            })
            .collect::<Vec<_>>()
    };
    let live_keys = keys(&live);
    let replay_keys = keys(&replay);
    // Tool keys remain turn-scoped so repeated native IDs across turns cannot collide in the
    // timeline; assistant messages with native step IDs share identical canonical keys.
    assert_eq!(live_keys[0], "native:live-uuid:tool:call-7");
    assert_eq!(replay_keys[0], "native:replay-1:tool:call-7");
    assert_eq!(live_keys[1], "native:antigravity:sess-42:step-9");
    assert_eq!(replay_keys[1], live_keys[1]);
}

#[tokio::test]
async fn steer_input_returns_busy_without_harness_or_for_rich_prompts() {
    let (_dir, client, spec) = fixture("");
    let mut session = open(&client, &spec, None).await.unwrap();
    assert_eq!(
        session
            .control_settings(&StoredAgentConfig::default())
            .unwrap()["capabilities"]["supportsSteer"],
        json!(false)
    );
    let turn = session.start_turn("hello", &spec.config).await.unwrap();
    assert_eq!(
        session.steer_turn(&turn, "follow up").await,
        Err(AgentSessionError::Busy)
    );
    let rich = AgentPrompt {
        images: vec![PromptImage {
            data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII="
                .to_owned(),
            mime_type: "image/png".to_owned(),
        }],
        ..AgentPrompt::text("look")
    };
    assert_eq!(
        session.steer_input(&turn, &rich).await,
        Err(AgentSessionError::Busy)
    );
    let _ = finish(&mut session).await;
    session.close().await.unwrap();
}
